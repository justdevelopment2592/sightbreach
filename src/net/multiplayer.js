const STORAGE_WS_KEY = 'sightbreach_ws_url';
const STORAGE_CALLSIGN_KEY = 'sightbreach_callsign';
export const DEFAULT_PROD_WS_URL = 'wss://sightbreach-ws.onrender.com';
export const MAX_QUEUE_PLAYERS = 7;
export const QUEUE_TIMEOUT_SEC = 120; // 2 minutes

function isLocalHostname(host) {
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.startsWith('192.168.') ||
    host.startsWith('10.') ||
    host.endsWith('.local')
  );
}

export function getDefaultWsUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const qp = params.get('ws');
    if (qp && /^wss?:\/\//i.test(qp.trim())) {
      localStorage.setItem(STORAGE_WS_KEY, qp.trim());
      return qp.trim();
    }
  } catch {
    // Ignore URL/storage read errors
  }

  try {
    const saved = localStorage.getItem(STORAGE_WS_KEY);
    if (saved && /^wss?:\/\//i.test(saved.trim())) {
      const trimmed = saved.trim();
      // Auto-migrate previous placeholder URL to live Render WebSocket server
      if (trimmed === 'wss://ws.sightbreach.just-developer.online') {
        localStorage.setItem(STORAGE_WS_KEY, DEFAULT_PROD_WS_URL);
        return DEFAULT_PROD_WS_URL;
      }
      return trimmed;
    }
  } catch {
    // Ignore
  }

  if (import.meta.env?.VITE_WS_URL) {
    return String(import.meta.env.VITE_WS_URL).trim();
  }

  const host = window.location.hostname || 'localhost';
  if (isLocalHostname(host)) {
    return `ws://${host}:8787`;
  }
  return DEFAULT_PROD_WS_URL;
}

export function warmupMatchmakingServer() {
  try {
    if (!navigator.onLine) return;
    const wsUrl = getDefaultWsUrl();
    const healthUrl = wsUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:').replace(/\/$/, '') + '/health';
    fetch(healthUrl, { mode: 'cors', cache: 'no-store' }).catch(() => {});
  } catch {
    // Ignore warm-up errors when offline
  }
}

export function saveWsUrl(url) {
  const clean = String(url || '').trim();
  try {
    if (clean && /^wss?:\/\//i.test(clean)) {
      localStorage.setItem(STORAGE_WS_KEY, clean);
    } else if (!clean) {
      localStorage.removeItem(STORAGE_WS_KEY);
    }
  } catch {
    // Ignore
  }
  return getDefaultWsUrl();
}

export function getSavedCallsign() {
  try {
    const existing = localStorage.getItem(STORAGE_CALLSIGN_KEY);
    if (existing && existing.trim()) return existing.trim().toUpperCase().slice(0, 14);
    const generated = `OP-${Math.floor(1000 + Math.random() * 9000)}`;
    localStorage.setItem(STORAGE_CALLSIGN_KEY, generated);
    return generated;
  } catch {
    return 'OPERATOR';
  }
}

export function saveCallsign(name) {
  const clean = String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, '')
    .trim()
    .slice(0, 14);
  const finalName = clean || 'OPERATOR';
  try {
    localStorage.setItem(STORAGE_CALLSIGN_KEY, finalName);
  } catch {
    // Ignore
  }
  return finalName;
}

export class MultiplayerClient {
  constructor() {
    this.ws = null;
    this.serverUrl = getDefaultWsUrl();
    this.playerId = null;
    this.roomId = null;
    this.isHost = false;
    this.connected = false;
    this.inQueue = false;
    this.inMatch = false;
    this.pingMs = null;

    this._queueParams = null;
    this._localQueueStartedAt = 0;
    this._localQueueTimer = null;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._lastQueueServerUpdate = 0;

    // Callbacks
    this.onQueueUpdate = null;
    this.onMatchStart = null;
    this.onAutoStartAI = null;
    this.onSnapshot = null;
    this.onWorldEvent = null;
    this.onRemoteInput = null;
    this.onRemoteAction = null;
    this.onPlayerLeft = null;
    this.onHostMigrated = null;
    this.onPing = null;
  }

  setServerUrl(url) {
    this.serverUrl = saveWsUrl(url);
    return this.serverUrl;
  }

  joinQueue({ callsign, role, preferredTeam, skinId }) {
    this.cancelQueue(false);
    this.leaveRoom();

    this.serverUrl = getDefaultWsUrl();
    this.inQueue = true;
    this.inMatch = false;
    this._queueParams = {
      callsign: saveCallsign(callsign),
      role: role || 'duelist',
      preferredTeam: preferredTeam === 'T' ? 'T' : 'CT',
      skinId: skinId || 'matte'
    };
    this._localQueueStartedAt = Date.now();
    this._lastQueueServerUpdate = 0;

    this._emitLocalQueueState('CONNECTING TO MATCHMAKING SERVER...');
    this._startLocalFallbackTicker();
    this._connectAndQueue();
  }

  cancelQueue(notifyServer = true) {
    const wasInQueue = this.inQueue;
    this.inQueue = false;
    this._stopTimers();
    if (notifyServer && wasInQueue && this.connected) {
      this._send({ type: 'queue_leave' });
    }
    if (!this.inMatch) {
      this._closeSocket();
    }
  }

  forceStartWithAI(reason = 'MANUAL_AI') {
    if (!this.inQueue) return;
    this.cancelQueue(true);
    this.onAutoStartAI?.({
      reason,
      message: 'Starting match with AI bots'
    });
  }

  leaveRoom() {
    if (this.inMatch && this.connected) {
      this._send({ type: 'room_leave' });
    }
    this.inMatch = false;
    this.roomId = null;
    this.isHost = false;
    this._stopPingLoop();
    if (!this.inQueue) {
      this._closeSocket();
    }
  }

  sendStateSnapshot(snapshot) {
    if (!this.inMatch || !this.isHost || !this.connected) return;
    this._send({ type: 'state_snapshot', snapshot });
  }

  sendWorldEvent(event) {
    if (!this.inMatch || !this.isHost || !this.connected) return;
    this._send({ type: 'world_event', event });
  }

  sendPlayerInput(input) {
    if (!this.inMatch || this.isHost || !this.connected) return;
    this._send({ type: 'player_input', input });
  }

  sendPlayerAction(action) {
    if (!this.inMatch || this.isHost || !this.connected) return;
    this._send({ type: 'player_action', action });
  }

  _send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send failure
    }
  }

  _connectAndQueue() {
    this._closeSocket();

    if (!this.inQueue) return;
    if (!navigator.onLine) {
      this._emitLocalQueueState('OFFLINE — WAITING FOR CONNECTION OR AUTO-AI');
      return;
    }

    let ws;
    try {
      ws = new WebSocket(this.serverUrl);
    } catch {
      this._emitLocalQueueState('INVALID WS URL — AUTO-AI ON TIMEOUT');
      return;
    }

    this.ws = ws;
    let opened = false;

    const connectGuard = setTimeout(() => {
      if (!opened && this.ws === ws) {
        try {
          ws.close();
        } catch {
          // Ignore
        }
      }
    }, 18000);

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      clearTimeout(connectGuard);
      opened = true;
      this.connected = true;
      this._startPingLoop();
      if (this.inQueue && this._queueParams) {
        this._send({
          type: 'queue_join',
          ...this._queueParams
        });
      }
    });

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this._handleMessage(msg);
    });

    ws.addEventListener('close', () => {
      clearTimeout(connectGuard);
      if (this.ws !== ws) return;
      this.connected = false;
      this.ws = null;
      this._stopPingLoop();

      if (this.inQueue) {
        this._emitLocalQueueState('WS SERVER UNREACHABLE — RETRYING (AUTO-AI AT 00:00)');
        this._scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // Close handler will manage fallback & retry cleanly
    });
  }

  _handleMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'welcome': {
        this.playerId = msg.playerId || this.playerId;
        break;
      }

      case 'pong': {
        if (typeof msg.ts === 'number') {
          this.pingMs = Math.max(1, Math.round(Date.now() - msg.ts));
          this.onPing?.(this.pingMs);
        }
        break;
      }

      case 'queue_update': {
        if (!this.inQueue) return;
        this._lastQueueServerUpdate = Date.now();
        this.onQueueUpdate?.({
          status:
            msg.count >= 2
              ? `MATCHMAKING ACTIVE — ${msg.count}/${msg.maxPlayers} OPERATORS READY`
              : `SEARCHING FOR PLAYERS (${msg.count}/${msg.maxPlayers}) — AUTO-AI AT 00:00`,
          count: msg.count,
          maxPlayers: msg.maxPlayers || MAX_QUEUE_PLAYERS,
          remainingSec: msg.remainingSec,
          totalSec: msg.totalSec || QUEUE_TIMEOUT_SEC,
          players: Array.isArray(msg.players) ? msg.players : [],
          serverConnected: true,
          serverUrl: this.serverUrl
        });
        break;
      }

      case 'queue_timeout_ai': {
        if (!this.inQueue) return;
        this.inQueue = false;
        this._stopTimers();
        this._closeSocket();
        this.onAutoStartAI?.({
          reason: msg.reason || 'NO_PLAYERS_FOUND',
          message: msg.message || 'No other players found in 2:00 — starting AI match'
        });
        break;
      }

      case 'match_start': {
        this.inQueue = false;
        this.inMatch = true;
        this._stopTimers();
        this.roomId = msg.roomId;
        this.playerId = msg.yourPlayerId || this.playerId;
        this.isHost = Boolean(msg.isHost);
        this.onMatchStart?.(msg);
        break;
      }

      case 'state_snapshot': {
        if (!this.inMatch || this.isHost) return;
        this.onSnapshot?.(msg.snapshot);
        break;
      }

      case 'world_event': {
        if (!this.inMatch || this.isHost) return;
        this.onWorldEvent?.(msg.event);
        break;
      }

      case 'player_input': {
        if (!this.inMatch || !this.isHost) return;
        this.onRemoteInput?.(msg);
        break;
      }

      case 'player_action': {
        if (!this.inMatch || !this.isHost) return;
        this.onRemoteAction?.(msg);
        break;
      }

      case 'player_left': {
        if (!this.inMatch) return;
        this.onPlayerLeft?.(msg);
        break;
      }

      case 'host_migrated': {
        if (!this.inMatch) return;
        this.isHost = Boolean(msg.isHost);
        this.onHostMigrated?.(msg);
        break;
      }

      default:
        break;
    }
  }

  _emitLocalQueueState(status) {
    const elapsedSec = Math.floor((Date.now() - this._localQueueStartedAt) / 1000);
    const remainingSec = Math.max(0, QUEUE_TIMEOUT_SEC - elapsedSec);
    const p = this._queueParams || {
      callsign: getSavedCallsign(),
      role: 'duelist',
      preferredTeam: 'CT'
    };
    this.onQueueUpdate?.({
      status,
      count: 1,
      maxPlayers: MAX_QUEUE_PLAYERS,
      remainingSec,
      totalSec: QUEUE_TIMEOUT_SEC,
      players: [
        {
          playerId: this.playerId || 'local',
          callsign: p.callsign,
          role: p.role,
          preferredTeam: p.preferredTeam,
          isLeader: true
        }
      ],
      serverConnected: this.connected,
      serverUrl: this.serverUrl
    });
  }

  _startLocalFallbackTicker() {
    this._stopTimers();
    this._localQueueTimer = setInterval(() => {
      if (!this.inQueue) {
        this._stopTimers();
        return;
      }
      // When server is connected and actively sending queue updates, let server drive the countdown
      if (this.connected && Date.now() - this._lastQueueServerUpdate < 3500) {
        return;
      }

      const elapsedSec = Math.floor((Date.now() - this._localQueueStartedAt) / 1000);
      const remainingSec = Math.max(0, QUEUE_TIMEOUT_SEC - elapsedSec);

      if (remainingSec <= 0) {
        this.inQueue = false;
        this._stopTimers();
        this._closeSocket();
        this.onAutoStartAI?.({
          reason: 'NO_PLAYERS_FOUND',
          message: 'No players found in 2:00 — auto-starting AI match!'
        });
        return;
      }

      this._emitLocalQueueState(
        this.connected
          ? `SEARCHING FOR PLAYERS (1/${MAX_QUEUE_PLAYERS}) — AUTO-AI AT 00:00`
          : 'WS SERVER OFFLINE — RETRYING (AUTO-AI AT 00:00)'
      );
    }, 1000);
  }

  _scheduleReconnect() {
    if (this._reconnectTimer || !this.inQueue) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this.inQueue && !this.connected) {
        this._connectAndQueue();
      }
    }, 6000);
  }

  _startPingLoop() {
    this._stopPingLoop();
    this._pingTimer = setInterval(() => {
      if (this.connected) {
        this._send({ type: 'ping', ts: Date.now() });
      }
    }, 5000);
  }

  _stopPingLoop() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _stopTimers() {
    if (this._localQueueTimer) {
      clearInterval(this._localQueueTimer);
      this._localQueueTimer = null;
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _closeSocket() {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      this.connected = false;
      try {
        old.close();
      } catch {
        // Ignore
      }
    }
  }
}
