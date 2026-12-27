import { playShoot, playEmpty, playReload, playHit, playDamage } from './audio.js';
import { initVision, startDetectionLoop, evaluateShot } from './vision.js';

const WEAPON_CONFIG = {
  smg: { label: 'Submachine Gun', maxAmmo: 40, fireRateMs: 120, reloadMs: 1500 },
  pistol: { label: 'Tactical Pistol', maxAmmo: 12, fireRateMs: 280, reloadMs: 1100 },
  sniper: { label: 'Sniper Rifle', maxAmmo: 5, fireRateMs: 850, reloadMs: 1900 }
};

const WEAPON_SVGS = {
  smg: `
    <defs>
      <linearGradient id="woodBody" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#8b5a2b"/>
        <stop offset="100%" stop-color="#4e3015"/>
      </linearGradient>
      <linearGradient id="goldTrim" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#f6d365"/>
        <stop offset="100%" stop-color="#d4a017"/>
      </linearGradient>
    </defs>
    <!-- Barrel & Front Receiver pointing upper-left -->
    <polygon points="72,82 260,152 246,192 58,108" fill="url(#woodBody)" stroke="#2a1808" stroke-width="2"/>
    <polygon points="72,82 260,152 254,164 66,92" fill="url(#goldTrim)"/>
    <!-- Stock & Grip -->
    <polygon points="246,192 355,235 355,280 218,280 205,212" fill="url(#woodBody)" stroke="#2a1808" stroke-width="2"/>
    <polygon points="175,160 208,175 190,265 156,255" fill="#232730"/>
    <!-- Holographic Sight on top -->
    <polygon points="128,68 182,88 188,124 134,104" fill="url(#goldTrim)" stroke="#705206" stroke-width="2"/>
    <polygon points="138,76 172,89 175,112 141,99" fill="rgba(0,240,255,0.22)" stroke="#e0c050" stroke-width="1.5"/>
    <circle cx="156" cy="94" r="2.5" fill="#ff3b30"/>
    <!-- Gloved Hand -->
    <path d="M115,175 Q138,145 162,162 L182,215 L128,235 Z" fill="#181b22" stroke="#303642" stroke-width="2"/>
  `,
  pistol: `
    <polygon points="95,90 250,158 232,195 82,115" fill="#2c323d" stroke="#111" stroke-width="2"/>
    <polygon points="95,90 250,158 244,170 89,100" fill="#d4a017"/>
    <polygon points="210,180 260,205 245,280 185,280" fill="#1a1e26"/>
    <polygon points="140,86 175,102 175,120 140,104" fill="#d4a017"/>
    <circle cx="157" cy="102" r="2" fill="#30d158"/>
    <path d="M150,182 Q175,160 198,178 L215,245 L158,255 Z" fill="#181b22" stroke="#303642" stroke-width="2"/>
  `,
  sniper: `
    <polygon points="28,60 285,168 272,202 18,78" fill="#262c36" stroke="#111" stroke-width="2"/>
    <polygon points="28,60 285,168 280,178 23,68" fill="#00f0ff" opacity="0.8"/>
    <polygon points="265,198 358,242 358,280 225,280" fill="#1c2028"/>
    <!-- Long Scope -->
    <polygon points="105,54 205,96 196,126 96,84" fill="#141820" stroke="#4a5568" stroke-width="2"/>
    <ellipse cx="101" cy="69" rx="7" ry="15" fill="rgba(0,240,255,0.35)" stroke="#00f0ff" stroke-width="1.5"/>
    <path d="M135,172 Q158,148 182,165 L198,228 L145,242 Z" fill="#181b22" stroke="#303642" stroke-width="2"/>
  `
};

const SILHOUETTE_SVGS = {
  smg: `<path d="M10 18 L82 14 L86 22 L66 24 L62 38 L52 38 L54 25 L36 25 L32 39 L22 39 L26 24 L10 24 Z M38 9 L58 9 L60 15 L36 15 Z" fill="#ffffff"/>`,
  pistol: `<path d="M28 12 L84 12 L86 22 L54 22 L48 39 L34 39 L40 22 L28 22 Z" fill="#ffffff"/>`,
  sniper: `<path d="M4 20 L108 17 L110 23 L76 24 L70 36 L60 36 L62 24 L36 24 L30 37 L20 37 L24 24 L4 24 Z M38 10 L74 10 L74 16 L38 16 Z" fill="#ffffff"/>`
};

const state = {
  ws: null,
  playerId: null,
  room: null,
  selectedMode: 'ffa',
  shirtColor: 'none',
  weapon: 'smg',
  ammo: { smg: 40, pistol: 12, sniper: 5 },
  reloading: false,
  lastShotAt: 0,
  manualTargetId: null,
  cameraStarted: false,
  respawnInterval: null
};

const $ = (id) => document.getElementById(id);

const screens = {
  home: $('screen-home'),
  lobby: $('screen-lobby'),
  game: $('screen-game')
};

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const urlParams = new URLSearchParams(window.location.search);
const prefillRoom = urlParams.get('room');
if (prefillRoom) {
  $('room-code-input').value = prefillRoom.toUpperCase().slice(0, 4);
}

function connectWs() {
  if (state.ws && state.ws.readyState <= 1) return Promise.resolve(state.ws);

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}`);

  return new Promise((resolve, reject) => {
    ws.onopen = () => {
      state.ws = ws;
      resolve(ws);
    };
    ws.onerror = () => reject(new Error('Could not connect to game server.'));
    ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data);
      handleServerMessage(msg);
    };
    ws.onclose = () => {
      state.ws = null;
    };
  });
}

function sendMsg(type, payload = {}) {
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(JSON.stringify({ type, ...payload }));
  }
}

function handleServerMessage(msg) {
  switch (msg.type) {
    case 'error_msg':
      $('home-error').textContent = msg.message;
      break;

    case 'joined_room':
      state.playerId = msg.playerId;
      state.room = msg.room;
      $('home-error').textContent = '';
      if (state.room.started) {
        enterGame();
      } else {
        renderLobby();
        showScreen('lobby');
      }
      break;

    case 'room_state':
      state.room = msg.room;
      if (msg.killEvent) {
        addKillFeedItem(msg.killEvent);
      }
      if (state.room.started) {
        updateGameHud();
        renderScoreboard();
      } else {
        renderLobby();
      }
      break;

    case 'game_started':
      state.room = msg.room;
      enterGame();
      break;

    case 'match_reset':
      state.room = msg.room;
      $('respawn-overlay').classList.add('hidden');
      updateGameHud();
      renderScoreboard();
      break;

    case 'hit_confirm':
      playHit(msg.isHeadshot, msg.isKill);
      showHitMarker(msg.damage, msg.isHeadshot, msg.isKill, msg.targetName);
      if (navigator.vibrate) navigator.vibrate(25);
      break;

    case 'took_damage':
      playDamage();
      flashDamage();
      if (navigator.vibrate) navigator.vibrate(msg.isKill ? [120, 60, 120] : 80);
      if (msg.isKill) {
        showRespawnOverlay(msg.shooterName, msg.respawnMs);
      }
      break;

    case 'player_respawned':
      state.room = msg.room;
      if (msg.playerId === state.playerId) {
        $('respawn-overlay').classList.add('hidden');
        if (state.respawnInterval) clearInterval(state.respawnInterval);
      }
      updateGameHud();
      break;
  }
}

// HOME EVENTS
$('home-color-picker').addEventListener('click', (e) => {
  const btn = e.target.closest('.color-chip');
  if (!btn) return;
  document.querySelectorAll('#home-color-picker .color-chip').forEach((c) => c.classList.remove('active'));
  btn.classList.add('active');
  state.shirtColor = btn.dataset.color;
});

$('mode-ffa').addEventListener('click', () => {
  state.selectedMode = 'ffa';
  $('mode-ffa').classList.add('active');
  $('mode-tdm').classList.remove('active');
});

$('mode-tdm').addEventListener('click', () => {
  state.selectedMode = 'tdm';
  $('mode-tdm').classList.add('active');
  $('mode-ffa').classList.remove('active');
});

$('btn-create').addEventListener('click', async () => {
  const name = $('player-name').value.trim() || 'Player';
  try {
    await connectWs();
    sendMsg('create_room', { name, mode: state.selectedMode, shirtColor: state.shirtColor });
  } catch (err) {
    $('home-error').textContent = err.message;
  }
});

$('btn-join').addEventListener('click', async () => {
  const name = $('player-name').value.trim() || 'Player';
  const code = $('room-code-input').value.trim().toUpperCase();
  if (code.length !== 4) {
    $('home-error').textContent = 'Enter a 4-letter room code.';
    return;
  }
  try {
    await connectWs();
    sendMsg('join_room', { name, code, shirtColor: state.shirtColor });
  } catch (err) {
    $('home-error').textContent = err.message;
  }
});

// LOBBY EVENTS
function renderLobby() {
  const room = state.room;
  if (!room) return;
  const me = room.players.find((p) => p.id === state.playerId);
  const isHost = room.hostId === state.playerId;

  $('lobby-code').textContent = room.code;
  $('lobby-mode-label').textContent = `Mode: ${room.mode === 'tdm' ? 'Team Deathmatch' : 'Free-For-All'}`;
  $('btn-toggle-mode').classList.toggle('hidden', !isHost);
  $('btn-start-match').classList.toggle('hidden', !isHost);
  $('waiting-host-msg').classList.toggle('hidden', isHost);

  const tdmBar = $('lobby-team-bar');
  tdmBar.classList.toggle('hidden', room.mode !== 'tdm');
  if (me && room.mode === 'tdm') {
    $('btn-team-red').classList.toggle('active', me.team === 'red');
    $('btn-team-blue').classList.toggle('active', me.team === 'blue');
  }

  const list = $('lobby-players');
  list.innerHTML = '';
  room.players.forEach((p) => {
    const row = document.createElement('div');
    row.className = `player-row ${room.mode === 'tdm' ? p.team : ''}`;
    const colorTag = p.shirtColor !== 'none' ? ` • ${p.shirtColor.toUpperCase()}` : '';
    row.innerHTML = `
      <span><strong>${escapeHtml(p.name)}</strong>${p.isHost ? ' (Host)' : ''}</span>
      <span style="font-size:12px;color:#9aa4b8">${room.mode === 'tdm' ? p.team.toUpperCase() : 'FFA'}${colorTag}</span>
    `;
    list.appendChild(row);
  });
}

$('btn-copy-link').addEventListener('click', async () => {
  if (!state.room) return;
  const shareUrl = `${window.location.origin}/?room=${state.room.code}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Join my CamStrike AR match!', url: shareUrl });
      return;
    } catch {
      // Fallback to clipboard
    }
  }
  await navigator.clipboard.writeText(shareUrl);
  $('btn-copy-link').textContent = 'Copied!';
  setTimeout(() => { $('btn-copy-link').textContent = 'Share Link'; }, 1500);
});

$('btn-toggle-mode').addEventListener('click', () => {
  if (!state.room) return;
  const next = state.room.mode === 'ffa' ? 'tdm' : 'ffa';
  sendMsg('change_mode', { mode: next });
});

$('btn-team-red').addEventListener('click', () => sendMsg('update_player', { team: 'red' }));
$('btn-team-blue').addEventListener('click', () => sendMsg('update_player', { team: 'blue' }));
$('btn-start-match').addEventListener('click', () => sendMsg('start_game'));

// GAME & CAMERA
async function enterGame() {
  showScreen('game');
  updateGameHud();
  renderScoreboard();

  if (!state.cameraStarted) {
    state.cameraStarted = true;
    const video = $('camera-feed');
    const canvas = $('vision-canvas');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      video.srcObject = stream;
      await video.play();
      await initVision((status) => { $('ai-status').textContent = status; });
      startDetectionLoop(video, canvas, (locked) => {
        $('crosshair').classList.toggle('locked', locked);
      });
    } catch (err) {
      $('ai-status').textContent = 'Camera Blocked';
      alert('Camera permission is required to play CamStrike AR. Please allow camera access and reload.');
    }
  }
}

function renderWeaponModel() {
  $('weapon-svg').innerHTML = WEAPON_SVGS[state.weapon];
  $('weapon-silhouette').innerHTML = SILHOUETTE_SVGS[state.weapon];
  $('weapon-label').textContent = WEAPON_CONFIG[state.weapon].label;
}

function updateGameHud() {
  if (!state.room) return;
  const me = state.room.players.find((p) => p.id === state.playerId);
  if (me) {
    $('hp-value').textContent = me.hp;
    const fill = $('hp-bar-fill');
    fill.style.width = `${me.hp}%`;
    fill.style.background = me.hp > 50 ? '#ffffff' : me.hp > 25 ? '#ffd60a' : '#ff3b30';
  }

  const tdmEl = $('tdm-score');
  if (state.room.mode === 'tdm') {
    tdmEl.classList.remove('hidden');
    let redKills = 0;
    let blueKills = 0;
    state.room.players.forEach((p) => {
      if (p.team === 'red') redKills += p.kills;
      if (p.team === 'blue') blueKills += p.kills;
    });
    tdmEl.querySelector('.red-score').textContent = redKills;
    tdmEl.querySelector('.blue-score').textContent = blueKills;
  } else {
    tdmEl.classList.add('hidden');
  }

  const cfg = WEAPON_CONFIG[state.weapon];
  $('ammo-current').textContent = state.reloading ? '...' : state.ammo[state.weapon];
  $('ammo-max').textContent = cfg.maxAmmo;
  renderWeaponModel();
}

// WEAPONS & SHOOTING
document.querySelectorAll('.weapon-chip[data-weapon]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (state.reloading) return;
    document.querySelectorAll('.weapon-chip[data-weapon]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.weapon = btn.dataset.weapon;
    updateGameHud();
  });
});

$('btn-target-lock').addEventListener('click', () => {
  if (!state.room) return;
  const me = state.room.players.find((p) => p.id === state.playerId);
  const enemies = state.room.players.filter(
    (p) => p.id !== state.playerId && (state.room.mode !== 'tdm' || p.team !== me?.team)
  );
  if (enemies.length === 0) return;

  if (!state.manualTargetId) {
    state.manualTargetId = enemies[0].id;
    $('btn-target-lock').textContent = `LOCK: ${enemies[0].name}`;
  } else {
    const idx = enemies.findIndex((e) => e.id === state.manualTargetId);
    if (idx === -1 || idx === enemies.length - 1) {
      state.manualTargetId = null;
      $('btn-target-lock').textContent = 'LOCK: AUTO';
    } else {
      state.manualTargetId = enemies[idx + 1].id;
      $('btn-target-lock').textContent = `LOCK: ${enemies[idx + 1].name}`;
    }
  }
});

$('btn-reload').addEventListener('click', () => {
  const cfg = WEAPON_CONFIG[state.weapon];
  if (state.reloading || state.ammo[state.weapon] === cfg.maxAmmo) return;
  state.reloading = true;
  playReload();
  updateGameHud();
  setTimeout(() => {
    state.ammo[state.weapon] = cfg.maxAmmo;
    state.reloading = false;
    updateGameHud();
  }, cfg.reloadMs);
});

$('btn-fire').addEventListener('click', () => {
  const me = state.room?.players.find((p) => p.id === state.playerId);
  if (!me || !me.alive || state.reloading) return;

  const now = performance.now();
  const cfg = WEAPON_CONFIG[state.weapon];
  if (now - state.lastShotAt < cfg.fireRateMs) return;

  if (state.ammo[state.weapon] <= 0) {
    playEmpty();
    return;
  }

  state.lastShotAt = now;
  state.ammo[state.weapon] -= 1;
  updateGameHud();

  playShoot(state.weapon);
  triggerRecoilAndFlash();

  const result = evaluateShot($('camera-feed'));
  if (result.hit) {
    sendMsg('shoot_hit', {
      targetId: state.manualTargetId,
      detectedColor: result.detectedColor,
      isHeadshot: result.isHeadshot,
      weapon: state.weapon
    });
  }
});

function triggerRecoilAndFlash() {
  const rig = $('weapon-rig');
  const flash = $('muzzle-flash');
  rig.classList.add('recoil');
  flash.classList.add('show');
  setTimeout(() => {
    rig.classList.remove('recoil');
    flash.classList.remove('show');
  }, 85);
}

function showHitMarker(damage, isHeadshot, isKill, targetName) {
  const hm = $('hit-marker');
  const pop = $('hit-popup');
  hm.classList.add('show');
  pop.textContent = isKill
    ? `ELIMINATED ${targetName}!`
    : isHeadshot
      ? `HEADSHOT -${damage}`
      : `HIT -${damage}`;
  pop.classList.add('show');
  setTimeout(() => {
    hm.classList.remove('show');
    pop.classList.remove('show');
  }, 450);
}

function flashDamage() {
  const el = $('damage-flash');
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 220);
}

function showRespawnOverlay(shooterName, respawnMs) {
  $('eliminated-by').textContent = `Tagged by ${shooterName}`;
  $('respawn-overlay').classList.remove('hidden');
  let secs = Math.ceil(respawnMs / 1000);
  $('respawn-seconds').textContent = secs;
  if (state.respawnInterval) clearInterval(state.respawnInterval);
  state.respawnInterval = setInterval(() => {
    secs -= 1;
    $('respawn-seconds').textContent = Math.max(0, secs);
    if (secs <= 0) clearInterval(state.respawnInterval);
  }, 1000);
}

function addKillFeedItem({ shooterName, targetName, weapon, isHeadshot }) {
  const feed = $('kill-feed');
  const item = document.createElement('div');
  item.className = 'kill-item';
  item.textContent = `${shooterName} [${weapon.toUpperCase()}${isHeadshot ? ' HS' : ''}] ${targetName}`;
  feed.prepend(item);
  setTimeout(() => item.remove(), 4000);
}

// SCOREBOARD
$('btn-scoreboard').addEventListener('click', () => {
  renderScoreboard();
  $('scoreboard-modal').classList.remove('hidden');
});
$('btn-close-scoreboard').addEventListener('click', () => {
  $('scoreboard-modal').classList.add('hidden');
});
$('btn-reset-match').addEventListener('click', () => {
  sendMsg('reset_match');
  $('scoreboard-modal').classList.add('hidden');
});

function renderScoreboard() {
  if (!state.room) return;
  const isHost = state.room.hostId === state.playerId;
  $('btn-reset-match').classList.toggle('hidden', !isHost);

  const list = $('scoreboard-list');
  list.innerHTML = '';
  const sorted = [...state.room.players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  sorted.forEach((p) => {
    const row = document.createElement('div');
    row.className = `player-row ${state.room.mode === 'tdm' ? p.team : ''}`;
    row.innerHTML = `
      <span><strong>${escapeHtml(p.name)}</strong> (${p.hp} HP)</span>
      <span>${p.kills} K / ${p.deaths} D</span>
    `;
    list.appendChild(row);
  });
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
