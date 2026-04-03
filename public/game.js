'use strict';

// ─── State ────────────────────────────────────────────────────────────────────
const socket = io();
let config = null;
let myPlayerId = null;
let myTeam = null;
let latestState = null;
let joined = false;

const keys = { up: false, down: false, left: false, right: false, space: false, shift: false, kick: false };

// Canvas
const canvas = document.getElementById('gameCanvas');
const ctx    = canvas.getContext('2d');
let scaleX = 1, scaleY = 1;

// Smooth display positions
const displayBall = { x: 0, y: 0 };
const displayPlayers = new Map(); // id → {x, y}

// ─── Lobby DOM ────────────────────────────────────────────────────────────────
const lobbyEl    = document.getElementById('lobby');
const gameEl     = document.getElementById('game');
const nameInput  = document.getElementById('nameInput');
const btnRed     = document.getElementById('btnRed');
const btnBlue    = document.getElementById('btnBlue');
const btnSpec    = document.getElementById('btnSpectator');
const btnStart   = document.getElementById('btnStart');
const startHint  = document.getElementById('startHint');
const playerList = document.getElementById('playerList');
const scoreRed      = document.getElementById('scoreRed');
const scoreBlue     = document.getElementById('scoreBlue');
const matchTimer    = document.getElementById('matchTimer');
const goalOverlay   = document.getElementById('goalOverlay');
const matchEndOverlay = document.getElementById('matchEndOverlay');
const matchSettings = document.getElementById('matchSettings');
const timeLimitInput = document.getElementById('timeLimitInput');
const goalLimitInput = document.getElementById('goalLimitInput');
const chatInput     = document.getElementById('chatInput');
const chatMessages  = document.getElementById('chatMessages');

let selectedTeam = null;
let lobbyPlayers = {}; // id → {name, team}
let amIHost = false;
let hostPlayerId = null;

function selectTeam(team) {
  selectedTeam = team;
  btnRed.classList.toggle('selected',  team === 'red');
  btnBlue.classList.toggle('selected', team === 'blue');
  btnSpec.classList.toggle('selected', team === 'spectator');
}

btnRed.addEventListener('click',  () => selectTeam('red'));
btnBlue.addEventListener('click', () => selectTeam('blue'));
btnSpec.addEventListener('click', () => selectTeam('spectator'));

[btnRed, btnBlue, btnSpec].forEach(btn => {
  btn.addEventListener('click', () => {
    if (!nameInput.value.trim()) { nameInput.focus(); return; }
    if (!joined) joinGame();
  });
});

btnStart.addEventListener('click', () => {
  socket.emit('start_game', {
    timeLimit: parseInt(timeLimitInput.value) || 0,
    goalLimit: parseInt(goalLimitInput.value) || 0,
  });
});

function joinGame() {
  const name = nameInput.value.trim();
  if (!name || !selectedTeam) return;
  socket.emit('join', { name, team: selectedTeam });
}

function updateLobbyList() {
  playerList.innerHTML = '';
  const counts = { red: 0, blue: 0, spectator: 0 };
  Object.entries(lobbyPlayers).forEach(([id, p]) => {
    const li = document.createElement('li');
    li.className = p.team;
    const teamIcon = p.team === 'red' ? '🔴' : p.team === 'blue' ? '🔵' : '👁';
    const hostIcon = id === hostPlayerId ? ' 👑' : '';
    li.textContent = `${teamIcon} ${p.name}${hostIcon}`;
    playerList.appendChild(li);
    counts[p.team]++;
  });
  const canStart = counts.red >= 1 && counts.blue >= 1;

  // Sadece host görebilir/kullanabilir
  btnStart.style.display    = amIHost ? '' : 'none';
  matchSettings.style.display = amIHost ? '' : 'none';
  btnStart.disabled = !canStart;

  if (!amIHost) {
    startHint.textContent = hostPlayerId && lobbyPlayers[hostPlayerId]
      ? `${lobbyPlayers[hostPlayerId].name} maçı başlatacak`
      : 'Host bekleniyor...';
  } else {
    startHint.textContent = canStart
      ? 'Hazır! Oyunu başlatabilirsin.'
      : 'Her takımda en az 1 oyuncu gerekli';
  }
}

// ─── Socket Events ────────────────────────────────────────────────────────────
socket.on('config', (cfg) => {
  config = cfg;
  resizeCanvas();
});

socket.on('join_ack', ({ success, playerId, reason }) => {
  if (!success) { alert(reason); return; }
  myPlayerId = playerId;
  myTeam = selectedTeam;
  joined = true;
  // Disable name/team buttons
  nameInput.disabled = true;
  [btnRed, btnBlue, btnSpec].forEach(b => b.disabled = true);
});

socket.on('player_joined', ({ id, name, team }) => {
  lobbyPlayers[id] = { name, team };
  updateLobbyList();
});

socket.on('player_left', ({ id }) => {
  delete lobbyPlayers[id];
  updateLobbyList();
});

socket.on('game_state', (state) => {
  // Snap display positions on first receive
  if (!latestState) {
    displayBall.x = state.ball.x;
    displayBall.y = state.ball.y;
  }
  latestState = state;

  // Host takibi
  hostPlayerId = state.hostId;
  amIHost = myPlayerId !== null && myPlayerId === state.hostId;

  // Sync lobby list from state
  lobbyPlayers = {};
  state.players.forEach(p => { lobbyPlayers[p.id] = { name: p.name, team: p.team }; });
  updateLobbyList();

  // Oyun başladı → oyun ekranına geç
  if (state.phase !== 'lobby' && joined && gameEl.style.display === 'none') {
    lobbyEl.style.display = 'none';
    gameEl.style.display  = 'flex';
    canvas.focus();
  }

  // Maç bitti → lobiye dön
  if (state.phase === 'lobby' && gameEl.style.display !== 'none') {
    gameEl.style.display  = 'none';
    lobbyEl.style.display = 'flex';
    matchEndOverlay.style.display = 'none';
    matchTimer.textContent = '';
  }

  scoreRed.textContent  = state.score.red;
  scoreBlue.textContent = state.score.blue;

  // Süre göstergesi
  if (state.timeLeft !== null && state.phase === 'playing') {
    const m = Math.floor(state.timeLeft / 60);
    const s = state.timeLeft % 60;
    matchTimer.textContent = `  ${m}:${String(s).padStart(2, '0')}`;
    matchTimer.style.color = state.timeLeft <= 30 ? '#f87171' : '#d1d5db';
  } else {
    matchTimer.textContent = '';
  }
});

let goalOverlayTimeout = null;
socket.on('goal', ({ scorer, score }) => {
  goalOverlay.style.display = 'block';
  goalOverlay.style.color   = scorer === 'red' ? '#ef4444' : '#3b82f6';
  goalOverlay.textContent   = scorer === 'red' ? '🔴 GOL!' : '🔵 GOL!';
  if (goalOverlayTimeout) clearTimeout(goalOverlayTimeout);
  goalOverlayTimeout = setTimeout(() => {
    goalOverlay.style.display = 'none';
  }, 2500);
});

socket.on('start_error', (msg) => alert(msg));

socket.on('match_end', ({ winner, score, leaderboard }) => {
  const winText = winner === 'red'  ? '🔴 Kırmızı Kazandı!'
                : winner === 'blue' ? '🔵 Mavi Kazandı!'
                : '🤝 Berabere!';
  const winColor = winner === 'red' ? '#ef4444' : winner === 'blue' ? '#3b82f6' : '#9ca3af';

  const rows = (leaderboard || []).map((p, i) => {
    const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
    const teamColor = p.team === 'red' ? '#fca5a5' : '#93c5fd';
    const ownGoalText = p.ownGoals > 0 ? ` <span class="lb-og">(${p.ownGoals} kendi)</span>` : '';
    return `<tr>
      <td class="lb-rank">${medal}</td>
      <td class="lb-name" style="color:${teamColor}">${p.name}</td>
      <td class="lb-rating">${p.rating.toFixed(1)}</td>
      <td>${p.goals}${ownGoalText}</td>
      <td>${p.passes}</td>
      <td>${p.shots}</td>
    </tr>`;
  }).join('');

  matchEndOverlay.style.display = 'flex';
  matchEndOverlay.innerHTML = `<div class="match-end-box">
    <div class="match-end-title" style="color:${winColor}">${winText}</div>
    <div class="match-end-score">${score.red} — ${score.blue}</div>
    <table class="leaderboard">
      <thead><tr>
        <th></th><th>Oyuncu</th><th>Puan</th><th>Gol</th><th>Pas</th><th>Şut</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="match-end-sub">Lobi'ye dönülüyor...</div>
  </div>`;
});

socket.on('chat', ({ name, team, message }) => {
  const div = document.createElement('div');
  div.className = `msg ${team}`;
  div.textContent = `${name}: ${message}`;
  chatMessages.appendChild(div);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  // Keep max 50 messages
  while (chatMessages.children.length > 50) chatMessages.removeChild(chatMessages.firstChild);
});

// ─── Input ────────────────────────────────────────────────────────────────────
const KEY_MAP = {
  ArrowUp: 'up',    KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  Space: 'space',
  ShiftLeft: 'shift', ShiftRight: 'shift',
  KeyX: 'kick',
};

window.addEventListener('keydown', (e) => {
  if (document.activeElement.tagName === 'INPUT') return;
  const k = KEY_MAP[e.code];
  if (k) { keys[k] = true; e.preventDefault(); }
});

window.addEventListener('keyup', (e) => {
  if (document.activeElement.tagName === 'INPUT') return;
  const k = KEY_MAP[e.code];
  if (k) { keys[k] = false; e.preventDefault(); }
});

// Chat enter
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const msg = chatInput.value.trim();
    if (msg) { socket.emit('chat', { message: msg }); chatInput.value = ''; }
    chatInput.blur();
  }
  if (e.key === 'Escape') chatInput.blur();
});

// Press T to focus chat
window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyT' && document.activeElement !== chatInput && gameEl.style.display !== 'none') {
    e.preventDefault();
    chatInput.focus();
  }
});

// ─── Input Loop (send every frame) ───────────────────────────────────────────
function inputLoop() {
  if (myPlayerId && myTeam !== 'spectator') {
    socket.emit('input', { ...keys });
  }
  requestAnimationFrame(inputLoop);
}
requestAnimationFrame(inputLoop);

// ─── Rendering ────────────────────────────────────────────────────────────────
function resizeCanvas() {
  if (!config) return;
  const margin = config.player_boundary_margin || 0;
  const worldW = config.field.width  + margin * 2;
  const worldH = config.field.height + margin * 2;
  const aspect = worldW / worldH;
  let w = window.innerWidth;
  let h = window.innerHeight;
  if (w / h > aspect) w = h * aspect;
  else                h = w / aspect;
  canvas.width  = Math.floor(w);
  canvas.height = Math.floor(h);
  scaleX = canvas.width  / worldW;
  scaleY = canvas.height / worldH;
}

window.addEventListener('resize', resizeCanvas);

function sx(x) { const m = (config?.player_boundary_margin || 0); return (x + m) * scaleX; }
function sy(y) { const m = (config?.player_boundary_margin || 0); return (y + m) * scaleY; }
function sr(r) { return r * scaleX; } // uniform scale (field is always wider)

function drawField() {
  const W = canvas.width, H = canvas.height;
  // Saha koordinatlarında köşe noktaları (margin offset dahil)
  const fx = sx(0), fy = sy(0);
  const fw = sx(config.field.width) - fx;
  const fh = sy(config.field.height) - fy;

  // Tüm canvas arka planı (saha dışı alan)
  ctx.fillStyle = '#1a1a2e';
  ctx.fillRect(0, 0, W, H);

  // Saha zemini
  ctx.fillStyle = '#2d6a4f';
  ctx.fillRect(fx, fy, fw, fh);

  // Şeritler (saha içinde)
  const stripes = 8;
  const sw = fw / stripes;
  for (let i = 0; i < stripes; i++) {
    if (i % 2 === 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.06)';
      ctx.fillRect(fx + i * sw, fy, sw, fh);
    }
  }

  // Saha sınır çizgisi
  ctx.strokeStyle = 'rgba(255,255,255,0.6)';
  ctx.lineWidth = 2;
  ctx.strokeRect(fx + 2, fy + 2, fw - 4, fh - 4);

  // Orta çizgi
  ctx.beginPath();
  ctx.moveTo(fx + fw / 2, fy + 2);
  ctx.lineTo(fx + fw / 2, fy + fh - 2);
  ctx.stroke();

  // Orta daire
  ctx.beginPath();
  ctx.arc(fx + fw / 2, fy + fh / 2, sr(70), 0, Math.PI * 2);
  ctx.stroke();

  // Orta nokta
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.beginPath();
  ctx.arc(fx + fw / 2, fy + fh / 2, sr(4), 0, Math.PI * 2);
  ctx.fill();

  // Kaleler
  drawGoal('left');
  drawGoal('right');
}

function drawGoal(side) {
  if (!config) return;
  // Kale, saha koordinatında 0 ile GOAL_DEPTH arasında (sol) veya FIELD_WIDTH-GOAL_DEPTH ile FIELD_WIDTH arasında (sağ)
  const goalTopWorld  = (config.field.height - config.goal_width) / 2;
  const goalBotWorld  = goalTopWorld + config.goal_width;
  const gx  = side === 'left' ? sx(-config.goal_depth) : sx(config.field.width);
  const gd  = sx(config.goal_depth) - sx(0);   // piksel cinsinden derinlik
  const gy  = sy(goalTopWorld);
  const gh  = sy(goalBotWorld) - gy;

  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 2;
  ctx.fillRect(gx, gy, gd, gh);
  ctx.strokeRect(gx, gy, gd, gh);

  // Kale direkleri (saha çizgisindeki köşeler)
  const postR = sr(5);
  const postX = side === 'left' ? sx(0) : sx(config.field.width);
  const postColor = side === 'left' ? '#ef4444' : '#3b82f6';
  [sy(goalTopWorld), sy(goalBotWorld)].forEach(py => {
    ctx.beginPath();
    ctx.arc(postX, py, postR, 0, Math.PI * 2);
    ctx.fillStyle = postColor;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });
}

function drawPlayer(p) {
  const x  = sx(p.x);
  const y  = sy(p.y);
  const r  = sr(config.player_radius);
  const isMe = p.id === myPlayerId;

  // Shadow
  ctx.beginPath();
  ctx.ellipse(x, y + r * 0.9, r * 0.8, r * 0.25, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fill();

  // Body
  const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  if (p.team === 'red') {
    grad.addColorStop(0, '#ff6b6b');
    grad.addColorStop(1, '#c0392b');
  } else {
    grad.addColorStop(0, '#74b9ff');
    grad.addColorStop(1, '#2980b9');
  }
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Outline (thicker for self)
  ctx.strokeStyle = isMe ? '#fff' : 'rgba(255,255,255,0.5)';
  ctx.lineWidth   = isMe ? 2.5 : 1.5;
  ctx.stroke();

  // Name
  ctx.fillStyle   = '#fff';
  ctx.font        = `bold ${Math.max(9, sr(10))}px Segoe UI, sans-serif`;
  ctx.textAlign   = 'center';
  ctx.textBaseline = 'bottom';
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur  = 4;
  ctx.fillText(p.name, x, y - r - 2);
  ctx.shadowBlur  = 0;
  ctx.textBaseline = 'alphabetic';

  // Power bar (space held)
  const bw = r * 2;
  const bh = Math.max(4, sr(5));
  const bx = x - r;
  let by = y + r + 3;

  if (p.powerCharge > 0) {
    // Background
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.fillRect(bx, by, bw, bh);
    // Fill: yellow → red gradient
    const pg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    pg.addColorStop(0, '#ffd700');
    pg.addColorStop(1, '#ff2200');
    ctx.fillStyle = pg;
    ctx.fillRect(bx, by, bw * p.powerCharge, bh);
    by += bh + 2;
  }

  // Dash cooldown bar (always shown, green = ready)
  const dh = Math.max(3, sr(4));
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.fillRect(bx, by, bw, dh);

  const dashReady = 1 - p.dashCooldown; // 1 = ready, 0 = just used
  if (dashReady > 0) {
    ctx.fillStyle = dashReady >= 1 ? '#22c55e' : '#86efac';
    ctx.fillRect(bx, by, bw * dashReady, dh);
  }
}

function drawBall(ball) {
  const x = sx(ball.x);
  const y = sy(ball.y);
  const r = sr(config.ball_radius);

  // Shadow
  ctx.beginPath();
  ctx.ellipse(x, y + r * 0.8, r * 0.7, r * 0.22, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fill();

  // Ball gradient
  const bg = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.05, x, y, r);
  bg.addColorStop(0, '#ffffff');
  bg.addColorStop(0.6, '#e0e0e0');
  bg.addColorStop(1, '#999');
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = '#333';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

const LERP = 0.4;

function render(state) {
  if (!config) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawField();

  // Interpolate ball
  displayBall.x += (state.ball.x - displayBall.x) * LERP;
  displayBall.y += (state.ball.y - displayBall.y) * LERP;

  // Interpolate players
  state.players.forEach(p => {
    if (p.team === 'spectator') return;
    if (!displayPlayers.has(p.id)) {
      displayPlayers.set(p.id, { x: p.x, y: p.y });
    }
    const dp = displayPlayers.get(p.id);
    dp.x += (p.x - dp.x) * LERP;
    dp.y += (p.y - dp.y) * LERP;
    drawPlayer({ ...p, x: dp.x, y: dp.y });
  });
  // Clean up disconnected players
  const activeIds = new Set(state.players.map(p => p.id));
  for (const id of displayPlayers.keys()) {
    if (!activeIds.has(id)) displayPlayers.delete(id);
  }

  drawBall(displayBall);
}

function renderLoop() {
  if (latestState) render(latestState);
  requestAnimationFrame(renderLoop);
}
requestAnimationFrame(renderLoop);

// Initial resize when config arrives is handled in 'config' event above.
// Fallback resize on load:
window.addEventListener('load', resizeCanvas);
