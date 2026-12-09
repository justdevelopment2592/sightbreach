import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT || 8787);
const MAX_QUEUE_PLAYERS = Math.max(2, Math.min(8, Number(process.env.MAX_QUEUE_PLAYERS || 8)));
const MIN_READY_PLAYERS = 2;
const QUEUE_TIMEOUT_MS = Math.max(5_000, Number(process.env.QUEUE_READY_TIMEOUT_MS || 30_000)); // 30s auto-ready!

const VALID_ROLES = new Set(['duelist', 'controller', 'initiator', 'sentinel']);
const VALID_TEAMS = new Set(['CT', 'T']);

let clientSeq = 1;
let roomSeq = 1;

/** @type {Map<string, any>} */
const clients = new Map();
/** @type {Array<any>} */
let queue = [];
let queueStartedAt = 0;
let queueInterval = null;
/** @type {Map<string, any>} */
const rooms = new Map();

function sanitizeCallsign(raw, fallbackNum) {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 _-]/g, '')
    .trim()
    .slice(0, 14);
  return cleaned || `OP-${String(fallbackNum).padStart(2, '0')}`;
}

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore transient closed-socket send errors
  }
}

function getClientReadyRemainingMs(c) {
  if (!c || c.ready) return 0;
  if (!c.joinedQueueAt) return QUEUE_TIMEOUT_MS;
  return Math.max(0, QUEUE_TIMEOUT_MS - (Date.now() - c.joinedQueueAt));
}

function getQueueRemainingMs() {
  if (queue.length === 0) return QUEUE_TIMEOUT_MS;
  // Report earliest unready player's remaining auto-ready time (or 0 if all queued are ready)
  const unready = queue.filter((c) => !c.ready);
  if (unready.length === 0) return 0;
  return Math.min(...unready.map((c) => getClientReadyRemainingMs(c)));
}

function broadcastQueueUpdate() {
  const readyCount = queue.filter((c) => c.ready).length;
  const players = queue.map((c, idx) => ({
    playerId: c.id,
    callsign: c.callsign,
    role: c.role,
    preferredTeam: c.preferredTeam,
    skinId: c.skinId,
    ready: Boolean(c.ready),
    readyInSec: Math.ceil(getClientReadyRemainingMs(c) / 1000),
    isLeader: idx === 0
  }));

  for (const member of queue) {
    const myRemMs = getClientReadyRemainingMs(member);
    sendJson(member.ws, {
      type: 'queue_update',
      count: queue.length,
      readyCount,
      minReadyPlayers: MIN_READY_PLAYERS,
      maxPlayers: MAX_QUEUE_PLAYERS,
      yourReady: Boolean(member.ready),
      remainingSec: Math.ceil(myRemMs / 1000),
      remainingMs: myRemMs,
      totalSec: Math.round(QUEUE_TIMEOUT_MS / 1000),
      players
    });
  }
}

function stopQueueTimerIfEmpty() {
  if (queue.length === 0) {
    queueStartedAt = 0;
    if (queueInterval) {
      clearInterval(queueInterval);
      queueInterval = null;
    }
  }
}

function removeFromQueue(client) {
  const idx = queue.indexOf(client);
  if (idx === -1) return false;
  queue.splice(idx, 1);
  client.ready = false;
  client.joinedQueueAt = 0;
  if (queue.length === 0) {
    stopQueueTimerIfEmpty();
  } else {
    broadcastQueueUpdate();
  }
  return true;
}

function assignBalancedRoster(members) {
  // Always balanced 4v4 (8 total slots: human players + AI bots filling remaining slots).
  // Respect each player's preferredTeam first (up to 4 per side) so 2 players picking the same team
  // spawn right beside each other and see each other immediately, while opposite choices face off!
  const teamSize = 4;
  const ctMembers = [];
  const tMembers = [];

  for (const m of members) {
    const wantCT = m.preferredTeam === 'CT';
    const ctFull = ctMembers.length >= teamSize;
    const tFull = tMembers.length >= teamSize;

    let team;
    if (wantCT && !ctFull) {
      team = 'CT';
    } else if (!wantCT && !tFull) {
      team = 'T';
    } else if (!ctFull) {
      team = 'CT';
    } else {
      team = 'T';
    }

    const bucket = team === 'CT' ? ctMembers : tMembers;
    const slotIndex = bucket.length;
    const entry = {
      playerId: m.id,
      actorId: `${team}_${slotIndex}`,
      team,
      slotIndex,
      callsign: m.callsign,
      role: m.role,
      skinId: m.skinId
    };
    bucket.push(entry);
  }

  return {
    teamSize,
    roster: [...ctMembers, ...tMembers]
  };
}

function launchMatchBatch(batch, reason) {
  if (!Array.isArray(batch) || batch.length < MIN_READY_PLAYERS) return;

  // Remove launched players from queue
  const batchSet = new Set(batch);
  queue = queue.filter((c) => !batchSet.has(c));
  for (const c of batch) {
    c.ready = false;
    c.joinedQueueAt = 0;
  }
  if (queue.length === 0) {
    stopQueueTimerIfEmpty();
  }

  const roomId = `room_${roomSeq++}_${Date.now().toString(36).slice(-4)}`;
  const { teamSize, roster } = assignBalancedRoster(batch);
  const hostId = batch[0].id;

  const room = {
    id: roomId,
    hostId,
    teamSize,
    createdAt: Date.now(),
    members: new Map()
  };

  for (const client of batch) {
    const info = roster.find((r) => r.playerId === client.id);
    client.roomId = roomId;
    client.actorId = info.actorId;
    client.team = info.team;
    room.members.set(client.id, client);
  }

  rooms.set(roomId, room);

  for (const client of batch) {
    const info = roster.find((r) => r.playerId === client.id);
    sendJson(client.ws, {
      type: 'match_start',
      roomId,
      reason,
      teamSize,
      hostId,
      isHost: client.id === hostId,
      yourPlayerId: client.id,
      yourActorId: info.actorId,
      yourTeam: info.team,
      roster
    });
  }

  console.log(
    `[SIGHTBREACH-WS] Room ${roomId} launched (${batch.length} humans, ${teamSize}v${teamSize}, reason=${reason})`
  );

  if (queue.length > 0) {
    broadcastQueueUpdate();
  }
}

function checkAndLaunchReadyMatch() {
  if (queue.length >= MAX_QUEUE_PLAYERS) {
    const batch = queue.slice(0, MAX_QUEUE_PLAYERS);
    for (const c of batch) c.ready = true;
    broadcastQueueUpdate();
    launchMatchBatch(batch, 'FULL_8');
    return true;
  }

  const readyPlayers = queue.filter((c) => c.ready);
  if (readyPlayers.length >= MIN_READY_PLAYERS) {
    const batch = readyPlayers.slice(0, MAX_QUEUE_PLAYERS);
    broadcastQueueUpdate();
    launchMatchBatch(batch, 'READY_MATCH');
    return true;
  }

  return false;
}

function startQueueTimer() {
  if (queueInterval) return;
  queueInterval = setInterval(() => {
    if (queue.length === 0) {
      stopQueueTimerIfEmpty();
      return;
    }
    // After 30 seconds in queue, each player is automatically set to READY!
    const now = Date.now();
    for (const c of queue) {
      if (!c.ready && c.joinedQueueAt && now - c.joinedQueueAt >= QUEUE_TIMEOUT_MS) {
        c.ready = true;
      }
    }
    if (!checkAndLaunchReadyMatch()) {
      broadcastQueueUpdate();
    }
  }, 1000);
}

function removeFromRoom(client) {
  if (!client.roomId) return;
  const room = rooms.get(client.roomId);
  const leftActorId = client.actorId;
  client.roomId = null;
  client.actorId = null;
  client.team = null;

  if (!room) return;
  room.members.delete(client.id);

  if (room.members.size === 0) {
    rooms.delete(room.id);
    console.log(`[SIGHTBREACH-WS] Room ${room.id} closed (empty)`);
    return;
  }

  // Notify remaining players so disconnected slot converts cleanly back to AI bot
  for (const peer of room.members.values()) {
    sendJson(peer.ws, {
      type: 'player_left',
      playerId: client.id,
      actorId: leftActorId,
      callsign: client.callsign
    });
  }

  // Host migration if host left
  if (room.hostId === client.id) {
    const nextHost = room.members.values().next().value;
    if (nextHost) {
      room.hostId = nextHost.id;
      for (const peer of room.members.values()) {
        sendJson(peer.ws, {
          type: 'host_migrated',
          newHostId: nextHost.id,
          newHostActorId: nextHost.actorId,
          isHost: peer.id === nextHost.id
        });
      }
      console.log(`[SIGHTBREACH-WS] Room ${room.id} migrated host -> ${nextHost.id}`);
    }
  }
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        service: 'sightbreach-ws',
        status: 'ok',
        connected: clients.size,
        queued: queue.length,
        maxQueuePlayers: MAX_QUEUE_PLAYERS,
        queueRemainingSec: queue.length > 0 ? Math.ceil(getQueueRemainingMs() / 1000) : Math.round(QUEUE_TIMEOUT_MS / 1000),
        activeRooms: rooms.size
      })
    );
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  const num = clientSeq++;
  const id = `p_${num}_${Math.random().toString(36).slice(2, 6)}`;
  const client = {
    id,
    ws,
    callsign: `OP-${String(num).padStart(2, '0')}`,
    role: 'duelist',
    preferredTeam: 'CT',
    skinId: 'matte',
    ready: false,
    joinedQueueAt: 0,
    roomId: null,
    actorId: null,
    team: null,
    isAlive: true
  };
  clients.set(id, client);

  sendJson(ws, {
    type: 'welcome',
    playerId: id,
    maxPlayers: MAX_QUEUE_PLAYERS,
    queueTimeoutSec: Math.round(QUEUE_TIMEOUT_MS / 1000)
  });

  ws.on('pong', () => {
    client.isAlive = true;
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'ping': {
        sendJson(ws, { type: 'pong', ts: msg.ts || Date.now() });
        break;
      }

      case 'queue_join': {
        removeFromRoom(client);
        client.callsign = sanitizeCallsign(msg.callsign, num);
        client.role = VALID_ROLES.has(msg.role) ? msg.role : 'duelist';
        client.preferredTeam = VALID_TEAMS.has(msg.preferredTeam) ? msg.preferredTeam : 'CT';
        client.skinId = typeof msg.skinId === 'string' ? msg.skinId.slice(0, 24) : 'matte';

        if (!queue.includes(client)) {
          client.ready = false;
          client.joinedQueueAt = Date.now();
          queue.push(client);
          if (queue.length === 1) {
            queueStartedAt = Date.now();
          }
          startQueueTimer();
        }

        if (!checkAndLaunchReadyMatch()) {
          broadcastQueueUpdate();
        }
        break;
      }

      case 'queue_ready': {
        if (!queue.includes(client)) break;
        client.ready = Boolean(msg.ready);
        if (!client.ready) {
          // Reset player's 30s auto-ready countdown if they manually unready
          client.joinedQueueAt = Date.now();
        }
        if (!checkAndLaunchReadyMatch()) {
          broadcastQueueUpdate();
        }
        break;
      }

      case 'queue_leave': {
        removeFromQueue(client);
        break;
      }

      case 'room_leave': {
        removeFromRoom(client);
        break;
      }

      case 'state_snapshot': {
        if (!client.roomId) return;
        const room = rooms.get(client.roomId);
        if (!room || room.hostId !== client.id) return;
        const packet = JSON.stringify({
          type: 'state_snapshot',
          snapshot: msg.snapshot
        });
        for (const peer of room.members.values()) {
          if (peer.id !== client.id && peer.ws.readyState === WebSocket.OPEN) {
            peer.ws.send(packet);
          }
        }
        break;
      }

      case 'world_event': {
        if (!client.roomId) return;
        const room = rooms.get(client.roomId);
        if (!room || room.hostId !== client.id) return;
        const packet = JSON.stringify({
          type: 'world_event',
          event: msg.event
        });
        for (const peer of room.members.values()) {
          if (peer.id !== client.id && peer.ws.readyState === WebSocket.OPEN) {
            peer.ws.send(packet);
          }
        }
        break;
      }

      case 'player_input': {
        if (!client.roomId) return;
        const room = rooms.get(client.roomId);
        if (!room || room.hostId === client.id) return;
        const host = room.members.get(room.hostId);
        if (!host) return;
        sendJson(host.ws, {
          type: 'player_input',
          fromPlayerId: client.id,
          actorId: client.actorId,
          input: msg.input
        });
        break;
      }

      case 'player_action': {
        if (!client.roomId) return;
        const room = rooms.get(client.roomId);
        if (!room || room.hostId === client.id) return;
        const host = room.members.get(room.hostId);
        if (!host) return;
        sendJson(host.ws, {
          type: 'player_action',
          fromPlayerId: client.id,
          actorId: client.actorId,
          action: msg.action
        });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    removeFromQueue(client);
    removeFromRoom(client);
    clients.delete(id);
  });

  ws.on('error', () => {
    removeFromQueue(client);
    removeFromRoom(client);
    clients.delete(id);
  });
});

// Keepalive heartbeat so dead mobile/Wi-Fi sockets are pruned cleanly
const heartbeat = setInterval(() => {
  for (const client of clients.values()) {
    if (!client.isAlive) {
      client.ws.terminate();
      continue;
    }
    client.isAlive = false;
    try {
      client.ws.ping();
    } catch {
      // Ignore
    }
  }
}, 25_000);

wss.on('close', () => {
  clearInterval(heartbeat);
});

server.listen(PORT, () => {
  console.log(
    `[SIGHTBREACH-WS] Matchmaking & Multiplayer server listening on ws://0.0.0.0:${PORT} (max=${MAX_QUEUE_PLAYERS}, timeout=${Math.round(QUEUE_TIMEOUT_MS / 1000)}s)`
  );
});
