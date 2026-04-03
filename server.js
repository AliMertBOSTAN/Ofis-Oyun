const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

// ─── Config (hot-reload) ──────────────────────────────────────────────────────
const CONFIG_PATH = path.join(__dirname, 'game.config.js');

function loadConfig() {
  delete require.cache[require.resolve(CONFIG_PATH)];
  const raw = require(CONFIG_PATH);
  // Türetilmiş değerler
  raw.KICK_RADIUS = raw.PLAYER_RADIUS + raw.BALL_RADIUS + 4;
  return raw;
}

const C = loadConfig();

let reloadTimer = null;
fs.watch(CONFIG_PATH, () => {
  // Kısa debounce: dosya kaydedilince birden fazla event gelebilir
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    try {
      const fresh = loadConfig();
      Object.assign(C, fresh);
      console.log('[config] game.config.js yeniden yüklendi.');
      // Bağlı istemcilere güncel config'i gönder
      io.emit('config', buildConfigPayload());
    } catch (e) {
      console.error('[config] Yükleme hatası:', e.message);
    }
  }, 100);
});

// ─── Lobby Singleton ──────────────────────────────────────────────────────────
const lobby = {
  players: new Map(),
  ball: { x: C.FIELD_WIDTH / 2, y: C.FIELD_HEIGHT / 2, vx: 0, vy: 0 },
  score: { red: 0, blue: 0 },
  phase: 'lobby',
  goalCooldown: 0,
  currentTick: 0,
  hostId: null,
  settings: { timeLimit: 5, goalLimit: 3 },
  matchTicks: 0,
  lastToucher: null, // socket id of last player to touch ball
};

function addRating(player, delta) {
  player.rating = Math.max(0, Math.min(10, player.rating + delta));
}

function makePlayer(id, name, team) {
  const pos = spawnPosition(team, lobby.players);
  return {
    id,
    name,
    team,
    x: pos.x,
    y: pos.y,
    vx: 0,
    vy: 0,
    input: { up: false, down: false, left: false, right: false, space: false, shift: false, kick: false },
    powerCharge: 0,
    dashCooldown: 0,
    kickPrev: false,
    // stats
    rating: 5.0,
    goals: 0,
    ownGoals: 0,
    passes: 0,
    shots: 0,
    noTouchTicks: 0,
    lastContactTick: -1,
  };
}

function spawnPosition(team, players) {
  if (team === 'spectator') return { x: C.FIELD_WIDTH / 2, y: C.FIELD_HEIGHT / 2 };
  const isRed = team === 'red';
  const baseX = isRed ? C.FIELD_WIDTH * 0.25 : C.FIELD_WIDTH * 0.75;
  const teammates = [...players.values()].filter(p => p.team === team);
  const idx = teammates.length;
  const spacing = 60;
  const offsetY = (idx - Math.floor(idx / 2)) * spacing * (idx % 2 === 0 ? 1 : -1);
  return {
    x: baseX,
    y: C.FIELD_HEIGHT / 2 + offsetY,
  };
}

function resetPositions() {
  lobby.ball = { x: C.FIELD_WIDTH / 2, y: C.FIELD_HEIGHT / 2, vx: 0, vy: 0 };
  const redPlayers  = [...lobby.players.values()].filter(p => p.team === 'red');
  const bluePlayers = [...lobby.players.values()].filter(p => p.team === 'blue');

  const placeTeam = (team, players, baseX) => {
    const count = players.length;
    players.forEach((p, i) => {
      const spread = (count - 1) * 60;
      p.x = baseX;
      p.y = C.FIELD_HEIGHT / 2 - spread / 2 + i * 60;
      p.vx = 0;
      p.vy = 0;
      p.powerCharge = 0;
    });
  };

  placeTeam('red',  redPlayers,  C.FIELD_WIDTH * 0.25);
  placeTeam('blue', bluePlayers, C.FIELD_WIDTH * 0.75);
  lobby.lastToucher = null;
}

function resetMatchStats() {
  [...lobby.players.values()].forEach(p => {
    p.rating = 5.0;
    p.goals = 0;
    p.ownGoals = 0;
    p.passes = 0;
    p.shots = 0;
    p.noTouchTicks = 0;
    p.lastContactTick = -1;
  });
  lobby.lastToucher = null;
}

// ─── Physics ──────────────────────────────────────────────────────────────────
function applyInput(player) {
  const inp = player.input;

  // Normal movement
  if (inp.up)    player.vy -= C.PLAYER_ACCEL;
  if (inp.down)  player.vy += C.PLAYER_ACCEL;
  if (inp.left)  player.vx -= C.PLAYER_ACCEL;
  if (inp.right) player.vx += C.PLAYER_ACCEL;

  // Power Shot
  if (inp.space) {
    player.powerCharge = Math.min(player.powerCharge + 1, C.MAX_POWER_CHARGE);
  } else {
    if (player.powerCharge > 0) {
      triggerPowerShot(player);
    }
    player.powerCharge = 0;
  }

  // Düz Şut (X tuşu) — basıldığı tick'te bir kez tetiklenir
  if (inp.kick && !player.kickPrev) {
    triggerKick(player);
  }
  player.kickPrev = !!inp.kick;

  // Dash
  if (inp.shift) {
    if (player.dashCooldown === 0) {
      const dx = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
      const dy = (inp.down  ? 1 : 0) - (inp.up   ? 1 : 0);
      if (dx !== 0 || dy !== 0) {
        const len = Math.sqrt(dx * dx + dy * dy);
        player.vx += (dx / len) * C.DASH_FORCE;
        player.vy += (dy / len) * C.DASH_FORCE;
        player.dashCooldown = C.DASH_COOLDOWN;
      }
    }
  }

  // Dash cooldown tick
  if (player.dashCooldown > 0) player.dashCooldown--;
}

function triggerKick(player) {
  const ball = lobby.ball;
  const dx = ball.x - player.x;
  const dy = ball.y - player.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > C.KICK_RADIUS * 1.8) return;
  const nx = dx / dist;
  const ny = dy / dist;
  ball.vx += nx * C.KICK_FORCE;
  ball.vy += ny * C.KICK_FORCE;
  player.shots++;
  addRating(player, 0.3);
  lobby.lastToucher = player.id;
  player.noTouchTicks = 0;
}

function triggerPowerShot(player) {
  const ball = lobby.ball;
  const dx = ball.x - player.x;
  const dy = ball.y - player.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist > C.KICK_RADIUS * 1.8) return;
  const ratio = player.powerCharge / C.MAX_POWER_CHARGE;
  const force = C.POWER_SHOT_BASE * ratio;
  ball.vx += (dx / dist) * force;
  ball.vy += (dy / dist) * force;
  // Şut puanı: şarj oranına göre 0.3-1.0 arası
  if (ratio > 0.1) {
    player.shots++;
    addRating(player, 0.3 + ratio * 0.7);
    lobby.lastToucher = player.id;
    player.noTouchTicks = 0;
  }
}

function clampSpeed(player) {
  const speed = Math.sqrt(player.vx * player.vx + player.vy * player.vy);
  if (speed > C.MAX_PLAYER_SPEED) {
    player.vx = (player.vx / speed) * C.MAX_PLAYER_SPEED;
    player.vy = (player.vy / speed) * C.MAX_PLAYER_SPEED;
  }
}

function applyPlayerFriction(player) {
  player.vx *= C.PLAYER_FRICTION;
  player.vy *= C.PLAYER_FRICTION;
}

function postCollidePlayer(player) {
  const pr = C.PLAYER_RADIUS;
  const postR = 5; // görsel ile aynı boyut
  const minDist = pr + postR;
  const goalTop    = (C.FIELD_HEIGHT - C.GOAL_WIDTH) / 2;
  const goalBottom = (C.FIELD_HEIGHT + C.GOAL_WIDTH) / 2;
  const posts = [
    { x: 0,             y: goalTop    },
    { x: 0,             y: goalBottom },
    { x: C.FIELD_WIDTH, y: goalTop    },
    { x: C.FIELD_WIDTH, y: goalBottom },
  ];
  for (const post of posts) {
    const dx = player.x - post.x;
    const dy = player.y - post.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < minDist && dist > 0.001) {
      const nx = dx / dist;
      const ny = dy / dist;
      player.x = post.x + nx * minDist;
      player.y = post.y + ny * minDist;
      const dot = player.vx * nx + player.vy * ny;
      if (dot < 0) {
        player.vx -= (1 + C.WALL_RESTITUTION) * dot * nx;
        player.vy -= (1 + C.WALL_RESTITUTION) * dot * ny;
      }
    }
  }
}

function wallCollidePlayer(player) {
  const r = C.PLAYER_RADIUS;
  const m = C.PLAYER_BOUNDARY_MARGIN;
  if (player.x - r < -m)                   { player.x = -m + r;                  player.vx =  Math.abs(player.vx) * C.WALL_RESTITUTION; }
  if (player.x + r > C.FIELD_WIDTH  + m)   { player.x = C.FIELD_WIDTH  + m - r;  player.vx = -Math.abs(player.vx) * C.WALL_RESTITUTION; }
  if (player.y - r < -m)                   { player.y = -m + r;                  player.vy =  Math.abs(player.vy) * C.WALL_RESTITUTION; }
  if (player.y + r > C.FIELD_HEIGHT + m)   { player.y = C.FIELD_HEIGHT + m - r;  player.vy = -Math.abs(player.vy) * C.WALL_RESTITUTION; }
}

function handleBallCollision(player) {
  const ball = lobby.ball;
  const dx = ball.x - player.x;
  const dy = ball.y - player.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const minDist = C.PLAYER_RADIUS + C.BALL_RADIUS;
  if (dist < minDist && dist > 0.001) {
    const nx = dx / dist;
    const ny = dy / dist;
    // Positional separation: push ball out of overlap
    ball.x += nx * (minDist - dist);
    ball.y += ny * (minDist - dist);

    // Temas istatistikleri — tikde bir kez işle
    if (player.lastContactTick !== lobby.currentTick) {
      player.lastContactTick = lobby.currentTick;
      player.noTouchTicks = 0;

      if (lobby.lastToucher !== null && lobby.lastToucher !== player.id) {
        const prev = lobby.players.get(lobby.lastToucher);
        if (prev && prev.team !== 'spectator') {
          if (prev.team === player.team) {
            // Başarılı pas
            prev.passes++;
            addRating(prev, 1.0);
          } else {
            // Rakip topa dokundu — önceki oyuncu eksi
            addRating(prev, -0.5);
          }
        }
      }
      lobby.lastToucher = player.id;
      // Top ayağında tutma — küçük bonus
      addRating(player, 0.05 / C.TICK_RATE);
    }

    // Oyuncunun topa doğru olan hız bileşenini topa aktar (duruyorken de iyi hissettirir)
    const playerDot = player.vx * nx + player.vy * ny;
    if (playerDot > 0) {
      ball.vx += nx * playerDot * C.PLAYER_BALL_TRANSFER;
      ball.vy += ny * playerDot * C.PLAYER_BALL_TRANSFER;
    }
    // Topun kendi hızını oyuncudan yansıt
    const dot = ball.vx * nx + ball.vy * ny;
    if (dot < 0) {
      ball.vx -= (1 + C.WALL_RESTITUTION) * dot * nx;
      ball.vy -= (1 + C.WALL_RESTITUTION) * dot * ny;
    }
  }
}

function postCollideBall() {
  const ball = lobby.ball;
  const postR = 5;
  const minDist = C.BALL_RADIUS + postR;
  const goalTop    = (C.FIELD_HEIGHT - C.GOAL_WIDTH) / 2;
  const goalBottom = (C.FIELD_HEIGHT + C.GOAL_WIDTH) / 2;
  const posts = [
    { x: 0,             y: goalTop    },
    { x: 0,             y: goalBottom },
    { x: C.FIELD_WIDTH, y: goalTop    },
    { x: C.FIELD_WIDTH, y: goalBottom },
  ];
  for (const post of posts) {
    const dx = ball.x - post.x;
    const dy = ball.y - post.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < minDist && dist > 0.001) {
      const nx = dx / dist;
      const ny = dy / dist;
      ball.x = post.x + nx * minDist;
      ball.y = post.y + ny * minDist;
      const dot = ball.vx * nx + ball.vy * ny;
      if (dot < 0) {
        ball.vx -= (1 + C.WALL_RESTITUTION) * dot * nx;
        ball.vy -= (1 + C.WALL_RESTITUTION) * dot * ny;
      }
    }
  }
}

function playerPlayerCollisions() {
  const active = [...lobby.players.values()].filter(p => p.team !== 'spectator');
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const minDist = C.PLAYER_RADIUS * 2;
      if (dist < minDist && dist > 0.001) {
        const nx = dx / dist;
        const ny = dy / dist;
        const overlap = (minDist - dist) / 2;
        a.x -= nx * overlap;
        a.y -= ny * overlap;
        b.x += nx * overlap;
        b.y += ny * overlap;
        const dot = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
        a.vx -= dot * nx;
        a.vy -= dot * ny;
        b.vx += dot * nx;
        b.vy += dot * ny;
      }
    }
  }
}

function wallCollideBall() {
  const ball = lobby.ball;
  const r = C.BALL_RADIUS;
  const goalTop    = (C.FIELD_HEIGHT - C.GOAL_WIDTH) / 2;
  const goalBottom = (C.FIELD_HEIGHT + C.GOAL_WIDTH) / 2;

  // Left wall
  if (ball.x - r < 0) {
    const inGoal = ball.y > goalTop && ball.y < goalBottom;
    if (!inGoal) {
      ball.x = r;
      ball.vx = Math.abs(ball.vx) * C.WALL_RESTITUTION;
    }
  }
  // Right wall
  if (ball.x + r > C.FIELD_WIDTH) {
    const inGoal = ball.y > goalTop && ball.y < goalBottom;
    if (!inGoal) {
      ball.x = C.FIELD_WIDTH - r;
      ball.vx = -Math.abs(ball.vx) * C.WALL_RESTITUTION;
    }
  }
  // Top wall
  if (ball.y - r < 0)              { ball.y = r;                   ball.vy =  Math.abs(ball.vy) * C.WALL_RESTITUTION; }
  // Bottom wall
  if (ball.y + r > C.FIELD_HEIGHT) { ball.y = C.FIELD_HEIGHT - r; ball.vy = -Math.abs(ball.vy) * C.WALL_RESTITUTION; }
}

function checkGoal() {
  const ball = lobby.ball;
  const goalTop    = (C.FIELD_HEIGHT - C.GOAL_WIDTH) / 2;
  const goalBottom = (C.FIELD_HEIGHT + C.GOAL_WIDTH) / 2;

  let scorer = null;
  const r = C.BALL_RADIUS;
  if (ball.x + r < 0 && ball.y > goalTop && ball.y < goalBottom) {
    scorer = 'blue';
  } else if (ball.x - r > C.FIELD_WIDTH && ball.y > goalTop && ball.y < goalBottom) {
    scorer = 'red';
  }

  if (scorer) {
    lobby.score[scorer]++;
    // Maç bitiren gol mü?
    const isWinningGoal = lobby.settings.goalLimit > 0 &&
      lobby.score[scorer] >= lobby.settings.goalLimit;
    // Gol/kendi kalesi istatistikleri
    const lastP = lobby.players.get(lobby.lastToucher);
    if (lastP && lastP.team !== 'spectator') {
      if (lastP.team === scorer) {
        lastP.goals++;
        addRating(lastP, isWinningGoal ? 4.0 : 2.0);
      } else {
        lastP.ownGoals++;
        addRating(lastP, -2.0);
      }
    }
    lobby.phase = 'goal';
    lobby.goalCooldown = C.GOAL_COOLDOWN;
    io.emit('goal', { scorer, score: { ...lobby.score }, isWinningGoal });
  }
}

function buildState() {
  const timeLeft = lobby.settings.timeLimit > 0
    ? Math.max(0, lobby.settings.timeLimit * 60 - Math.floor(lobby.matchTicks / C.TICK_RATE))
    : null;
  return {
    players: [...lobby.players.values()].map(p => ({
      id:            p.id,
      name:          p.name,
      team:          p.team,
      x:             p.x,
      y:             p.y,
      powerCharge:   p.powerCharge / C.MAX_POWER_CHARGE,
      dashCooldown:  p.dashCooldown / C.DASH_COOLDOWN,
    })),
    ball:     { x: lobby.ball.x, y: lobby.ball.y },
    score:    { ...lobby.score },
    phase:    lobby.phase,
    hostId:   lobby.hostId,
    settings: { ...lobby.settings },
    timeLeft,
  };
}

function endMatch() {
  const { red, blue } = lobby.score;
  const winner = red > blue ? 'red' : blue > red ? 'blue' : 'draw';

  const leaderboard = [...lobby.players.values()]
    .filter(p => p.team !== 'spectator')
    .map(p => ({
      name:     p.name,
      team:     p.team,
      rating:   Math.round(p.rating * 10) / 10,
      goals:    p.goals,
      ownGoals: p.ownGoals,
      passes:   p.passes,
      shots:    p.shots,
    }))
    .sort((a, b) => b.rating - a.rating);

  lobby.phase = 'match_end';
  io.emit('match_end', { winner, score: { ...lobby.score }, leaderboard });
  io.emit('game_state', buildState());
  setTimeout(() => {
    lobby.phase = 'lobby';
    lobby.score = { red: 0, blue: 0 };
    lobby.matchTicks = 0;
    resetPositions();
    io.emit('game_state', buildState());
  }, 8000);
}

// ─── Game Loop ────────────────────────────────────────────────────────────────
setInterval(() => {
  lobby.currentTick++;

  if (lobby.phase === 'match_end') {
    io.emit('game_state', buildState());
    return;
  }

  if (lobby.phase === 'goal') {
    lobby.goalCooldown--;
    if (lobby.goalCooldown <= 0) {
      if (lobby.settings.goalLimit > 0 &&
          (lobby.score.red >= lobby.settings.goalLimit || lobby.score.blue >= lobby.settings.goalLimit)) {
        endMatch();
        return;
      }
      resetPositions();
      lobby.phase = 'playing';
    }
    io.emit('game_state', buildState());
    return;
  }

  if (lobby.phase !== 'playing') {
    io.emit('game_state', buildState());
    return;
  }

  lobby.matchTicks++;
  if (lobby.settings.timeLimit > 0) {
    const limitTicks = lobby.settings.timeLimit * 60 * C.TICK_RATE;
    if (lobby.matchTicks >= limitTicks) {
      endMatch();
      return;
    }
  }

  const active = [...lobby.players.values()].filter(p => p.team !== 'spectator');

  for (const player of active) {
    applyInput(player);
    clampSpeed(player);
    player.x += player.vx;
    player.y += player.vy;
    wallCollidePlayer(player);
    postCollidePlayer(player);
    applyPlayerFriction(player);
    handleBallCollision(player);
  }

  playerPlayerCollisions();

  // Ball movement with sub-stepping to prevent tunneling
  const SUBSTEPS = 4;
  lobby.ball.vx *= C.BALL_FRICTION;
  lobby.ball.vy *= C.BALL_FRICTION;
  for (let s = 0; s < SUBSTEPS; s++) {
    lobby.ball.x += lobby.ball.vx / SUBSTEPS;
    lobby.ball.y += lobby.ball.vy / SUBSTEPS;
    wallCollideBall();
    postCollideBall();
    for (const player of active) {
      handleBallCollision(player);
    }
  }

  checkGoal();

  // No-touch cezası: 10 saniye top değmezse her saniye -0.1
  const NO_TOUCH_THRESHOLD = 10 * C.TICK_RATE;
  for (const player of active) {
    player.noTouchTicks++;
    if (player.noTouchTicks > NO_TOUCH_THRESHOLD) {
      addRating(player, -0.1 / C.TICK_RATE);
    }
  }

  io.emit('game_state', buildState());

}, 1000 / C.TICK_RATE);

// ─── Socket Events ────────────────────────────────────────────────────────────
function buildConfigPayload() {
  return {
    field:                  { width: C.FIELD_WIDTH, height: C.FIELD_HEIGHT },
    player_radius:          C.PLAYER_RADIUS,
    ball_radius:            C.BALL_RADIUS,
    goal_width:             C.GOAL_WIDTH,
    goal_depth:             C.GOAL_DEPTH,
    max_power:              C.MAX_POWER_CHARGE,
    dash_cooldown:          C.DASH_COOLDOWN,
    tick_rate:              C.TICK_RATE,
    player_boundary_margin: C.PLAYER_BOUNDARY_MARGIN,
  };
}

io.on('connection', (socket) => {
  console.log(`[+] Connected: ${socket.id}`);
  socket.emit('config', buildConfigPayload());

  socket.on('join', ({ name, team }) => {
    if (!name || !['red', 'blue', 'spectator'].includes(team)) {
      socket.emit('join_ack', { success: false, reason: 'Geçersiz isim veya takım.' });
      return;
    }
    const trimmed = String(name).trim().slice(0, 20) || 'Oyuncu';
    const player = makePlayer(socket.id, trimmed, team);
    lobby.players.set(socket.id, player);

    if (lobby.hostId === null) {
      lobby.hostId = socket.id;
    }

    socket.emit('join_ack', { success: true, playerId: socket.id });
    io.emit('player_joined', { id: socket.id, name: trimmed, team });
    io.emit('game_state', buildState());
  });

  socket.on('change_team', ({ team }) => {
    if (!['red', 'blue', 'spectator'].includes(team)) return;
    if (lobby.phase !== 'lobby') return;
    const player = lobby.players.get(socket.id);
    if (!player) return;
    player.team = team;
    io.emit('game_state', buildState());
  });

  socket.on('input', (inp) => {
    const player = lobby.players.get(socket.id);
    if (!player || player.team === 'spectator') return;
    player.input = {
      up:    !!inp.up,
      down:  !!inp.down,
      left:  !!inp.left,
      right: !!inp.right,
      space: !!inp.space,
      shift: !!inp.shift,
      kick:  !!inp.kick,
    };
  });

  socket.on('start_game', ({ timeLimit, goalLimit } = {}) => {
    if (socket.id !== lobby.hostId) return;
    if (lobby.phase !== 'lobby') return;
    const redCount  = [...lobby.players.values()].filter(p => p.team === 'red').length;
    const blueCount = [...lobby.players.values()].filter(p => p.team === 'blue').length;
    if (redCount < 1 || blueCount < 1) {
      socket.emit('start_error', 'Her takımda en az 1 oyuncu olmalı!');
      return;
    }
    lobby.settings.timeLimit = Math.max(0, parseInt(timeLimit) || 0);
    lobby.settings.goalLimit = Math.max(0, parseInt(goalLimit) || 0);
    lobby.matchTicks = 0;
    resetMatchStats();
    resetPositions();
    lobby.phase = 'playing';
    io.emit('game_state', buildState());
  });

  socket.on('chat', ({ message }) => {
    const player = lobby.players.get(socket.id);
    if (!player) return;
    const safe = String(message).trim().slice(0, 150);
    if (!safe) return;
    io.emit('chat', { name: player.name, team: player.team, message: safe });
  });

  socket.on('disconnect', () => {
    console.log(`[-] Disconnected: ${socket.id}`);
    const wasHost = lobby.hostId === socket.id;
    lobby.players.delete(socket.id);
    if (wasHost) {
      const remaining = [...lobby.players.keys()];
      lobby.hostId = remaining.length > 0
        ? remaining[Math.floor(Math.random() * remaining.length)]
        : null;
    }
    io.emit('player_left', { id: socket.id });
    io.emit('game_state', buildState());
  });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Haxball II sunucu başladı → http://localhost:${PORT}`);
  console.log(`LAN adresi → http://<IP>:${PORT}`);
});
