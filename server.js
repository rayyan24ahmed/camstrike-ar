import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const WEAPONS = {
  pistol: { body: 25, head: 50 },
  smg: { body: 15, head: 30 },
  sniper: { body: 60, head: 100 }
};

const RESPAWN_MS = 5000;
const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function generateId() {
  return Math.random().toString(36).slice(2, 10);
}

function send(ws, type, payload = {}) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ type, ...payload }));
  }
}

function serializeRoom(room) {
  const players = [];
  for (const p of room.players.values()) {
    players.push({
      id: p.id,
      name: p.name,
      team: p.team,
      shirtColor: p.shirtColor,
      hp: p.hp,
      maxHp: 100,
      kills: p.kills,
      deaths: p.deaths,
      alive: p.alive,
      isHost: p.id === room.hostId
    });
  }
  return {
    code: room.code,
    mode: room.mode,
    started: room.started,
    hostId: room.hostId,
    players
  };
}

function broadcastRoom(room, type = 'room_state', extra = {}) {
  const state = serializeRoom(room);
  for (const p of room.players.values()) {
    send(p.ws, type, { room: state, ...extra });
  }
}

function pickBalancedTeam(room) {
  let red = 0;
  let blue = 0;
  for (const p of room.players.values()) {
    if (p.team === 'red') red++;
    else if (p.team === 'blue') blue++;
  }
  return red <= blue ? 'red' : 'blue';
}

function getEligibleEnemies(room, shooter) {
  const enemies = [];
  for (const p of room.players.values()) {
    if (p.id === shooter.id) continue;
    if (!p.alive) continue;
    if (room.mode === 'tdm' && p.team === shooter.team) continue;
    enemies.push(p);
  }
  return enemies;
}

function resolveTarget(room, shooter, { targetId, detectedColor }) {
  const enemies = getEligibleEnemies(room, shooter);
  if (enemies.length === 0) return null;

  if (targetId) {
    const exact = enemies.find((e) => e.id === targetId);
    if (exact) return exact;
  }

  if (detectedColor && detectedColor !== 'none') {
    const colorMatches = enemies.filter((e) => e.shirtColor === detectedColor);
    if (colorMatches.length > 0) {
      return colorMatches[0];
    }
  }

  // Deterministic in 1v1 or when only 1 enemy is alive; fallback to first alive enemy otherwise.
  return enemies[0];
}

function cleanupPlayer(ws) {
  const code = ws.roomCode;
  if (!code || !rooms.has(code)) return;
  const room = rooms.get(code);
  const player = room.players.get(ws.playerId);
  if (!player) return;

  if (player.respawnTimer) {
    clearTimeout(player.respawnTimer);
  }
  room.players.delete(ws.playerId);

  if (room.players.size === 0) {
    rooms.delete(code);
    return;
  }

  if (room.hostId === ws.playerId) {
    const nextHost = room.players.values().next().value;
    room.hostId = nextHost.id;
  }

  broadcastRoom(room, 'room_state');
}

const server = http.createServer((req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host}`);
  let filePath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
  const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.playerId = generateId();
  ws.roomCode = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (msg.type) {
      case 'create_room': {
        cleanupPlayer(ws);
        const code = generateRoomCode();
        const mode = msg.mode === 'tdm' ? 'tdm' : 'ffa';
        const room = {
          code,
          mode,
          started: false,
          hostId: ws.playerId,
          players: new Map()
        };
        const player = {
          id: ws.playerId,
          name: String(msg.name || 'Player').trim().slice(0, 16) || 'Player',
          team: mode === 'tdm' ? 'red' : 'ffa',
          shirtColor: msg.shirtColor || 'none',
          hp: 100,
          kills: 0,
          deaths: 0,
          alive: true,
          respawnTimer: null,
          ws
        };
        room.players.set(player.id, player);
        rooms.set(code, room);
        ws.roomCode = code;
        send(ws, 'joined_room', { playerId: player.id, room: serializeRoom(room) });
        break;
      }

      case 'join_room': {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          send(ws, 'error_msg', { message: `Room "${code}" not found.` });
          return;
        }
        if (room.players.size >= 12) {
          send(ws, 'error_msg', { message: 'Room is full (max 12 players).' });
          return;
        }
        cleanupPlayer(ws);
        const player = {
          id: ws.playerId,
          name: String(msg.name || 'Player').trim().slice(0, 16) || 'Player',
          team: room.mode === 'tdm' ? pickBalancedTeam(room) : 'ffa',
          shirtColor: msg.shirtColor || 'none',
          hp: 100,
          kills: 0,
          deaths: 0,
          alive: true,
          respawnTimer: null,
          ws
        };
        room.players.set(player.id, player);
        ws.roomCode = code;
        send(ws, 'joined_room', { playerId: player.id, room: serializeRoom(room) });
        broadcastRoom(room, 'room_state');
        break;
      }

      case 'update_player': {
        const room = rooms.get(ws.roomCode);
        if (!room) return;
        const player = room.players.get(ws.playerId);
        if (!player) return;

        if (msg.shirtColor) player.shirtColor = msg.shirtColor;
        if (room.mode === 'tdm' && (msg.team === 'red' || msg.team === 'blue')) {
          player.team = msg.team;
        }
        broadcastRoom(room, 'room_state');
        break;
      }

      case 'change_mode': {
        const room = rooms.get(ws.roomCode);
        if (!room || room.hostId !== ws.playerId) return;
        room.mode = msg.mode === 'tdm' ? 'tdm' : 'ffa';
        let idx = 0;
        for (const p of room.players.values()) {
          p.team = room.mode === 'tdm' ? (idx % 2 === 0 ? 'red' : 'blue') : 'ffa';
          idx++;
        }
        broadcastRoom(room, 'room_state');
        break;
      }

      case 'start_game': {
        const room = rooms.get(ws.roomCode);
        if (!room || room.hostId !== ws.playerId) return;
        room.started = true;
        for (const p of room.players.values()) {
          if (p.respawnTimer) clearTimeout(p.respawnTimer);
          p.hp = 100;
          p.kills = 0;
          p.deaths = 0;
          p.alive = true;
        }
        broadcastRoom(room, 'game_started');
        break;
      }

      case 'reset_match': {
        const room = rooms.get(ws.roomCode);
        if (!room || room.hostId !== ws.playerId) return;
        for (const p of room.players.values()) {
          if (p.respawnTimer) clearTimeout(p.respawnTimer);
          p.hp = 100;
          p.kills = 0;
          p.deaths = 0;
          p.alive = true;
        }
        broadcastRoom(room, 'match_reset');
        break;
      }

      case 'shoot_hit': {
        const room = rooms.get(ws.roomCode);
        if (!room || !room.started) return;
        const shooter = room.players.get(ws.playerId);
        if (!shooter || !shooter.alive) return;

        const target = resolveTarget(room, shooter, {
          targetId: msg.targetId,
          detectedColor: msg.detectedColor
        });
        if (!target) return;

        const weaponStats = WEAPONS[msg.weapon] || WEAPONS.pistol;
        const isHeadshot = Boolean(msg.isHeadshot);
        const damage = isHeadshot ? weaponStats.head : weaponStats.body;

        target.hp = Math.max(0, target.hp - damage);
        const isKill = target.hp === 0;

        if (isKill) {
          target.alive = false;
          target.deaths += 1;
          shooter.kills += 1;
          target.respawnTimer = setTimeout(() => {
            if (!room.players.has(target.id)) return;
            target.hp = 100;
            target.alive = true;
            broadcastRoom(room, 'player_respawned', { playerId: target.id });
          }, RESPAWN_MS);
        }

        send(shooter.ws, 'hit_confirm', {
          targetId: target.id,
          targetName: target.name,
          damage,
          isHeadshot,
          isKill
        });

        send(target.ws, 'took_damage', {
          shooterId: shooter.id,
          shooterName: shooter.name,
          damage,
          newHp: target.hp,
          isHeadshot,
          isKill,
          respawnMs: RESPAWN_MS
        });

        broadcastRoom(room, 'room_state', isKill ? {
          killEvent: {
            shooterName: shooter.name,
            targetName: target.name,
            weapon: msg.weapon || 'pistol',
            isHeadshot
          }
        } : {});
        break;
      }
    }
  });

  ws.on('close', () => cleanupPlayer(ws));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CamStrike AR server running on http://localhost:${PORT}`);
});
