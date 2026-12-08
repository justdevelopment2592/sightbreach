import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT || 8787);
const MAX_QUEUE_PLAYERS = Math.max(2, Math.min(7, Number(process.env.MAX_QUEUE_PLAYERS || 7)));
const QUEUE_TIMEOUT_MS = Math.max(5_000, Number(process.env.QUEUE_TIMEOUT_MS || 120_000)); // 2 minutes default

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

function getQueueRemainingMs() {
  if (queue.length === 0 || !queueStartedAt) return QUEUE_TIMEOUT_MS;
  return Math.max(0, QUEUE_TIMEOUT_MS - (Date.now() - queueStartedAt));
}

function broadcastQueueUpdate() {
  const remainingMs = getQueueRemainingMs();
  const payload = {
    type: 'queue_update',
    count: queue.length,
    maxPlayers: MAX_QUEUE_PLAYERS,
    remainingSec: Math.ceil(remainingMs / 1000),
    remainingMs,
    totalSec: Math.round(QUEUE_TIMEOUT_MS / 1000),
    players: queue.map((c, idx) => ({
      playerId: c.id,
      callsign: c.callsign,
      role: c.role,
      preferredTeam: c.preferredTeam,
      skinId: c.skinId,
      isLeader: idx === 0
    }))
  };
  for (const member of queue) {
    sendJson(member.ws, payload);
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
  if (queue.length === 0) {
    stopQueueTimerIfEmpty();
  } else {
    broadcastQueueUpdate();
  }
  return true;
}

function assignBalancedRoster(members) {
  // Up to 6 humans -> balanced 3v3 (bots fill empty slots)
  // 7 humans -> balanced 4v4 (4 humans vs 3 humans + 1 AI bot)
  const teamSize = members.length > 6 ? 4 : 3;
  const ctMembers = [];
  const tMembers = [];

  for (const m of members) {
    const wantCT = m.preferredTeam === 'CT';
    const ctFull = ctMembers.length >= teamSize;
    const tFull = tMembers.length >= teamSize;

    let team;
    if (wantCT && !ctFull && ctMembers.length <= tMembers.length) {
      team = 'CT';
    } else if (!wantCT && !tFull && tMembers.length <= ctMembers.length) {
      team = 'T';
    } else if (!ctFull && (ctMembers.length <= tMembers.length || tFull)) {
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

function launchQueuedMatch(reason) {
  if (queue.length === 0) return;

  // Slice up to MAX_QUEUE_PLAYERS (7) into one match room
  const batch = queue.splice(0, MAX_QUEUE_PLAYERS);
  if (queue.length > 0) {
    queueStartedAt = Date.now();
  } else {
    stopQueueTimerIfEmpty();
  }

  // Solo player after 2-minute timeout -> tell client to auto-start local AI match
  if (batch.length === 1) {
    const solo = batch[0];
    sendJson(solo.ws, {
      type: 'queue_timeout_ai',
      reason: reason || 'NO_PLAYERS_FOUND',
      message: 'No other players joined within 2:00 — starting match with AI bots!'
    });
    return;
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

function startQueueTimer() {
  if (queueInterval) return;
  queueInterval = setInterval(() => {
    if (queue.length === 0) {
      stopQueueTimerIfEmpty();
      return;
    }
    const remainingMs = getQueueRemainingMs();
    if (remainingMs <= 0) {
      launchQueuedMatch(queue.length === 1 ? 'NO_PLAYERS_FOUND' : 'TIMEOUT_MATCH');
    } else {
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
          queue.push(client);
          if (queue.length === 1) {
            queueStartedAt = Date.now();
            startQueueTimer();
          }
        }

        if (queue.length >= MAX_QUEUE_PLAYERS) {
          broadcastQueueUpdate();
          launchQueuedMatch('FULL_7');
        } else {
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
