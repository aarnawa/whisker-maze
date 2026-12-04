import { loadGenerator, bench, validateLevel, generateLevelJS, N, E, S, W } from './level.js';
import { createSound } from './audio.js';

// ---- Tunables. Distances are in maze cells (1 = one cell), so everything scales with the window.
const MOUSE_R = 0.22;      // the mouse's collision radius
const WALL_T = 0.12;       // wall thickness
const TRAP_R = 0.3;        // get this close to a trap's centre and it snaps (corridors are too narrow to sneak past)
const CHEESE_R = 0.38;     // pickup distance
const SENSE_R = 1.35;      // whiskers twitch when a hidden trap is this close; 0 turns the hint off
const KEY_SPEED = 4.5;     // cells per second with the arrow keys / WASD
const FOLLOW_SPEED = 9;    // cells per second when the browser won't lock the pointer
const MAX_STEP = 6;        // the furthest the mouse can travel in one frame
const SNAP_PAUSE = 1.1;    // seconds the mouse lies flat before going home

const MOVE_KEYS = {
  ArrowLeft: [-1, 0], KeyA: [-1, 0],
  ArrowRight: [1, 0], KeyD: [1, 0],
  ArrowUp: [0, -1], KeyW: [0, -1],
  ArrowDown: [0, 1], KeyS: [0, 1],
};

const query = new URLSearchParams(location.search);
const stage = document.getElementById('stage');
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const overlay = document.getElementById('overlay');
const hud = {
  level: document.getElementById('hud-level'),
  cheese: document.getElementById('hud-cheese'),
  snaps: document.getElementById('hud-snaps'),
  time: document.getElementById('hud-time'),
  sound: document.getElementById('hud-sound'),
  engine: document.getElementById('hud-engine'),
  seed: document.getElementById('hud-seed'),
};
const sound = createSound();

let generator = null;

const game = {
  phase: 'loading',        // loading | title | playing | paused | snapped | won
  levelNo: 1,
  seed: 0,
  level: null,
  cheeseSet: new Set(),
  trapSet: new Set(),
  collected: new Set(),
  revealed: new Set(),     // traps the player has already stepped on: drawn, and still armed
  snapsLevel: 0,
  time: 0,
  snapTimer: 0,
  snappedTrap: -1,
  wonAt: 0,
  shake: 0,
  danger: 0,               // 0..1, how hard the whiskers twitch
  mouse: { x: 0.5, y: 0.5, angle: 0, speed: 0, squash: 0 },
  pending: { x: 0, y: 0 }, // pointer-lock movement not yet applied
  pointer: null,           // follow mode: where the real cursor is, in cells
  keys: new Set(),
  inputMode: 'lock',       // 'lock' (pointer lock) or 'follow' (fallback: chase the visible cursor)
  lockEverWorked: false,
  effects: [],
};

const view = { cell: 32, ox: 0, oy: 0, w: 0, h: 0, dpr: 1 };
let floorCanvas = null;

// ---------------------------------------------------------------- levels

function levelParams(n, seed) {
  const cols = Math.min(10 + 2 * n, 28);
  const rows = Math.min(7 + n, 16);
  const cells = cols * rows;
  return {
    cols, rows, seed,
    cheeseCount: Math.min(2 + n, 9),
    trapCount: Math.round(cells * 0.05) + n,
    loops: Math.round(cells * 0.07),
  };
}

function randomSeed() {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

const cellX = (cell) => (cell % game.level.cols) + 0.5;
const cellY = (cell) => Math.floor(cell / game.level.cols) + 0.5;

function loadLevel(n) {
  const seedParam = query.get('seed');
  game.seed = seedParam !== null ? (Number(seedParam) + n - 1) >>> 0 : randomSeed();
  const params = levelParams(n, game.seed);
  const level = generator.generate(params);
  if (generator.engine === 'js') {
    const errors = validateLevel(level, params);
    if (errors.length) console.warn('[maze] JS level broke the rules:', errors);
  }

  game.level = level;
  game.levelNo = n;
  game.cheeseSet = new Set(level.cheese);
  game.trapSet = new Set(level.traps);
  game.collected.clear();
  game.revealed.clear();
  game.snapsLevel = 0;
  game.time = 0;
  game.effects = [];
  placeAtStart();
  hud.seed.textContent = `seed ${game.seed}`;
  hud.seed.title = `Add ?seed=${game.seed} to the URL to replay these mazes`;
  layout();
  updateHud();
}

function placeAtStart() {
  const { start, walls } = game.level;
  const m = game.mouse;
  m.x = cellX(start);
  m.y = cellY(start);
  m.squash = 0;
  m.speed = 0;
  const w = walls[start];
  m.angle = !(w & E) ? 0 : !(w & S) ? Math.PI / 2 : !(w & W) ? Math.PI : -Math.PI / 2;
  game.pending.x = game.pending.y = 0;
}

// ---------------------------------------------------------------- phases & overlay

const TITLE_HTML = `
  <div class="card">
    <div class="eyebrow">A maze for your cursor</div>
    <h1>Whisker Maze</h1>
    <p>Your cursor is a mouse now. Sniff out every piece of cheese, but watch your step: the floor is hiding traps you can't see.</p>
    <ul>
      <li><b>Move your mouse</b> to scurry. Walls are solid.</li>
      <li>Step on a hidden trap and it <b class="danger">snaps</b>: you're sent back to your hole and drop all your cheese.</li>
      <li>Sprung traps stay visible. Your <b>whiskers twitch</b> when one you haven't found is close.</li>
    </ul>
    <span class="cta">Click to start</span>
    <p class="fine">Esc pauses · arrow keys or WASD work too · M mutes</p>
  </div>`;

function showOverlay(html) {
  overlay.innerHTML = html;
  overlay.hidden = !html;
}

function setPhase(phase, note) {
  game.phase = phase;
  stage.classList.toggle('playing', phase === 'playing' || phase === 'snapped');
  if (phase === 'title') {
    showOverlay(TITLE_HTML);
  } else if (phase === 'paused') {
    showOverlay(`
      <div class="card">
        <div class="eyebrow">Paused</div>
        <h2>Catching your breath</h2>
        <p>${note ?? 'Your cheese is safe while the game is paused.'}</p>
        <span class="cta">Click to keep scurrying</span>
      </div>`);
  } else if (phase === 'won') {
    const snaps = game.snapsLevel;
    showOverlay(`
      <div class="card">
        <div class="eyebrow">Level ${game.levelNo} cleared</div>
        <h2>${snaps === 0 ? 'Not a single snap. Impressive.' : 'Every crumb is yours.'}</h2>
        <div class="stats">
          <div><b>${fmtTime(game.time)}</b><span>time</span></div>
          <div><b>${snaps}</b><span>${snaps === 1 ? 'snap' : 'snaps'}</span></div>
          <div><b>${game.level.cheese.length}</b><span>cheese</span></div>
        </div>
        <span class="cta">Click for level ${game.levelNo + 1}</span>
      </div>`);
  } else {
    showOverlay('');
  }
}

const isLocked = () => document.pointerLockElement === stage;

// Start (or resume) play. With a mouse, that means grabbing the pointer first.
function begin() {
  if (game.inputMode === 'lock' && !isLocked()) requestLock();
  else setPhase('playing');
}

function requestLock() {
  if (!stage.requestPointerLock) return switchToFollow();
  try {
    const result = stage.requestPointerLock();
    if (result && typeof result.catch === 'function') result.catch(onLockError);
  } catch (err) {
    onLockError(err);
  }
}

function onLockError() {
  if (isLocked()) return;
  if (!game.lockEverWorked) {
    switchToFollow();
  } else if (game.phase !== 'playing') {
    // Browsers refuse to re-lock for a moment after Esc.
    setPhase('paused', 'Your browser needs a second before it hands the cursor back. Click again.');
  }
}

function switchToFollow() {
  if (game.inputMode === 'follow') return;
  game.inputMode = 'follow';
  console.info('[maze] Pointer lock unavailable: the mouse will chase your cursor instead.');
  if (game.phase !== 'won') setPhase('playing');
}

function nextLevel() {
  loadLevel(game.levelNo + 1);
  if (game.inputMode === 'lock' && !isLocked()) setPhase('paused');
  begin();
}

// ---------------------------------------------------------------- input

stage.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  sound.unlock();
  if (game.phase === 'title' || game.phase === 'paused') begin();
  else if (game.phase === 'won' && performance.now() - game.wonAt > 450) nextLevel();
  else if (game.phase === 'playing' && game.inputMode === 'lock' && !isLocked()) requestLock();
});

stage.addEventListener('mousemove', (e) => {
  if (isLocked()) {
    if (game.phase !== 'playing') return;
    const clamp = (v) => Math.max(-250, Math.min(250, v)); // ignore the odd giant spike
    game.pending.x += clamp(e.movementX) / view.cell;
    game.pending.y += clamp(e.movementY) / view.cell;
  } else if (game.inputMode === 'follow') {
    const r = stage.getBoundingClientRect();
    game.pointer = {
      x: (e.clientX - r.left - view.ox) / view.cell,
      y: (e.clientY - r.top - view.oy) / view.cell,
    };
  }
});
stage.addEventListener('mouseleave', () => { game.pointer = null; });

document.addEventListener('pointerlockchange', () => {
  if (isLocked()) {
    game.lockEverWorked = true;
    if (game.phase === 'title' || game.phase === 'paused') setPhase('playing');
  } else if (game.phase === 'playing') {
    setPhase('paused');
  }
});
document.addEventListener('pointerlockerror', onLockError);

window.addEventListener('keydown', (e) => {
  if (e.code === 'KeyM' && !e.repeat) toggleSound();
  if (MOVE_KEYS[e.code]) {
    e.preventDefault();
    game.keys.add(e.code);
  }
  if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
    e.preventDefault();
    sound.unlock();
    if (game.phase === 'title' || game.phase === 'paused') setPhase('playing');
    else if (game.phase === 'won') { loadLevel(game.levelNo + 1); setPhase('playing'); }
  }
  if (e.code === 'Escape' && game.phase === 'playing' && !isLocked()) setPhase('paused');
});
window.addEventListener('keyup', (e) => game.keys.delete(e.code));
window.addEventListener('blur', () => {
  game.keys.clear();
  if (game.phase === 'playing' && !isLocked()) setPhase('paused');
});

hud.sound.addEventListener('click', toggleSound);
function toggleSound() {
  const muted = sound.toggle();
  hud.sound.textContent = muted ? 'Sound off' : 'Sound on';
}

// ---------------------------------------------------------------- simulation

function update(dt) {
  game.shake = Math.max(0, game.shake - dt * 3);
  updateEffects(dt);
  const m = game.mouse;

  if (game.phase === 'snapped') {
    game.snapTimer += dt;
    m.squash = Math.min(1, game.snapTimer / 0.08);
    if (game.snapTimer >= SNAP_PAUSE) respawn();
    return;
  }
  if (game.phase !== 'playing') {
    game.pending.x = game.pending.y = 0;
    m.speed *= 0.85;
    return;
  }

  game.time += dt;
  let dx = game.pending.x, dy = game.pending.y;
  game.pending.x = game.pending.y = 0;

  let kx = 0, ky = 0;
  for (const code of game.keys) {
    kx += MOVE_KEYS[code][0];
    ky += MOVE_KEYS[code][1];
  }
  if (kx || ky) {
    const len = Math.hypot(kx, ky);
    dx += (kx / len) * KEY_SPEED * dt;
    dy += (ky / len) * KEY_SPEED * dt;
  }
  if (game.inputMode === 'follow' && game.pointer) {
    const tx = game.pointer.x - m.x, ty = game.pointer.y - m.y;
    const d = Math.hypot(tx, ty);
    if (d > 0.03) {
      const step = Math.min(d, FOLLOW_SPEED * dt);
      dx += (tx / d) * step;
      dy += (ty / d) * step;
    }
  }

  const x0 = m.x, y0 = m.y;
  moveMouse(dx, dy);
  if (game.phase !== 'playing') return; // snapped or won mid-move

  const mx = m.x - x0, my = m.y - y0;
  const moved = Math.hypot(mx, my);
  m.speed = m.speed * 0.8 + (moved / Math.max(dt, 1e-3)) * 0.2;
  if (moved > 0.003) {
    const target = Math.atan2(my, mx);
    const diff = Math.atan2(Math.sin(target - m.angle), Math.cos(target - m.angle));
    m.angle += diff * Math.min(1, dt * 16);
  }

  let near = 0;
  if (SENSE_R > 0) {
    for (const cell of game.trapSet) {
      if (game.revealed.has(cell)) continue;
      const d = Math.hypot(m.x - cellX(cell), m.y - cellY(cell));
      if (d < SENSE_R) near = Math.max(near, Math.sqrt(1 - d / SENSE_R));
    }
  }
  game.danger += (near - game.danger) * Math.min(1, dt * 8);
  updateHud();
}

// Move in small steps so a fast flick can't tunnel through a wall or skip a trap.
function moveMouse(dx, dy) {
  let len = Math.hypot(dx, dy);
  if (len < 1e-6) return;
  if (len > MAX_STEP) {
    dx *= MAX_STEP / len;
    dy *= MAX_STEP / len;
    len = MAX_STEP;
  }
  const steps = Math.ceil(len / (MOUSE_R * 0.5));
  const m = game.mouse;
  for (let i = 0; i < steps; i++) {
    m.x += dx / steps;
    m.y += dy / steps;
    collideWalls();
    if (checkCell()) return;
  }
}

function collideWalls() {
  const { cols, rows, walls } = game.level;
  const m = game.mouse;
  const h = WALL_T / 2;
  for (let pass = 0; pass < 2; pass++) {
    const c0 = Math.floor(m.x), r0 = Math.floor(m.y);
    for (let r = r0 - 1; r <= r0 + 1; r++) {
      if (r < 0 || r >= rows) continue;
      for (let c = c0 - 1; c <= c0 + 1; c++) {
        if (c < 0 || c >= cols) continue;
        const w = walls[r * cols + c];
        if (w & N) pushOut(m, c - h, r - h, c + 1 + h, r + h);
        if (w & S) pushOut(m, c - h, r + 1 - h, c + 1 + h, r + 1 + h);
        if (w & W) pushOut(m, c - h, r - h, c + h, r + 1 + h);
        if (w & E) pushOut(m, c + 1 - h, r - h, c + 1 + h, r + 1 + h);
      }
    }
  }
  m.x = Math.min(Math.max(m.x, MOUSE_R), cols - MOUSE_R);
  m.y = Math.min(Math.max(m.y, MOUSE_R), rows - MOUSE_R);
}

// Push a circle out of a rectangle (a wall).
function pushOut(m, x0, y0, x1, y1) {
  const px = Math.min(Math.max(m.x, x0), x1);
  const py = Math.min(Math.max(m.y, y0), y1);
  const dx = m.x - px, dy = m.y - py;
  const d2 = dx * dx + dy * dy;
  if (d2 >= MOUSE_R * MOUSE_R) return;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    m.x = px + (dx / d) * MOUSE_R;
    m.y = py + (dy / d) * MOUSE_R;
  } else {
    const l = m.x - x0, r = x1 - m.x, t = m.y - y0, b = y1 - m.y;
    const min = Math.min(l, r, t, b);
    if (min === l) m.x = x0 - MOUSE_R;
    else if (min === r) m.x = x1 + MOUSE_R;
    else if (min === t) m.y = y0 - MOUSE_R;
    else m.y = y1 + MOUSE_R;
  }
}

// Traps and cheese sit in the middle of their cell. Returns true if play stopped.
function checkCell() {
  const { cols, rows } = game.level;
  const m = game.mouse;
  const col = Math.floor(m.x), row = Math.floor(m.y);
  if (col < 0 || row < 0 || col >= cols || row >= rows) return false;
  const cell = row * cols + col;
  const d = Math.hypot(m.x - (col + 0.5), m.y - (row + 0.5));
  if (game.trapSet.has(cell) && d < TRAP_R) {
    snap(cell);
    return true;
  }
  if (game.cheeseSet.has(cell) && !game.collected.has(cell) && d < CHEESE_R) {
    game.collected.add(cell);
    sound.cheese();
    addCrumbs(col + 0.5, row + 0.5);
    addText(col + 0.5, row + 0.2, '+1', '#ffc93c', 0.42);
    updateHud();
    if (game.collected.size === game.level.cheese.length) {
      game.wonAt = performance.now();
      sound.win();
      setPhase('won');
      return true;
    }
  }
  return false;
}

function snap(cell) {
  game.phase = 'snapped';
  game.snapTimer = 0;
  game.snappedTrap = cell;
  game.revealed.add(cell);
  game.snapsLevel++;
  game.shake = 1;
  game.danger = 0;
  game.lockedAtSnap = isLocked();
  sound.snap();
  addText(cellX(cell), cellY(cell) - 0.45, 'SNAP!', '#ef5b4f', 0.7);
  const lost = game.collected.size;
  if (lost) addText(cellX(cell), cellY(cell) + 0.6, `dropped ${lost} cheese`, '#f3e9d7', 0.3);
  updateHud();
}

function respawn() {
  game.collected.clear();
  game.snappedTrap = -1;
  placeAtStart();
  addPoof(game.mouse.x, game.mouse.y);
  sound.squeak();
  // If the player pressed Esc while flattened, come back paused.
  setPhase(game.lockedAtSnap && !isLocked() ? 'paused' : 'playing');
  updateHud();
}

// ---------------------------------------------------------------- effects

function addText(x, y, text, color, size) {
  game.effects.push({ kind: 'text', x, y, text, color, size, life: 1.1, max: 1.1 });
}
function addCrumbs(x, y) {
  for (let i = 0; i < 12; i++) {
    const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 1.8;
    game.effects.push({
      kind: 'crumb', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      r: 0.025 + Math.random() * 0.03, life: 0.55, max: 0.55,
    });
  }
}
function addPoof(x, y) {
  game.effects.push({ kind: 'ring', x, y, life: 0.45, max: 0.45 });
}
function updateEffects(dt) {
  for (const fx of game.effects) {
    fx.life -= dt;
    if (fx.kind === 'text') fx.y -= dt * 0.45;
    if (fx.kind === 'crumb') {
      fx.x += fx.vx * dt;
      fx.y += fx.vy * dt;
      fx.vx *= 0.9;
      fx.vy *= 0.9;
    }
  }
  game.effects = game.effects.filter((fx) => fx.life > 0);
}

// ---------------------------------------------------------------- HUD

const hudCache = {};
function setHud(key, value, html = false) {
  if (hudCache[key] === value) return;
  hudCache[key] = value;
  if (html) hud[key].innerHTML = value;
  else hud[key].textContent = value;
}
function fmtTime(s) {
  const t = Math.floor(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
function updateHud() {
  const total = game.level.cheese.length, got = game.collected.size;
  setHud('level', String(game.levelNo));
  setHud('snaps', String(game.snapsLevel));
  setHud('time', fmtTime(game.time));
  setHud('cheese',
    Array.from({ length: total }, (_, i) => `<i class="pip${i < got ? ' on' : ''}"></i>`).join('') +
    `<span class="count">${got}/${total}</span>`, true);
}

// ---------------------------------------------------------------- drawing

function layout() {
  const rect = stage.getBoundingClientRect();
  view.dpr = Math.min(window.devicePixelRatio || 1, 2);
  view.w = rect.width;
  view.h = rect.height;
  canvas.width = Math.max(1, Math.round(rect.width * view.dpr));
  canvas.height = Math.max(1, Math.round(rect.height * view.dpr));
  if (!game.level) return;
  const pad = 28;
  const { cols, rows } = game.level;
  view.cell = Math.max(10, Math.floor(Math.min((view.w - pad * 2) / cols, (view.h - pad * 2) / rows)));
  view.ox = Math.round((view.w - cols * view.cell) / 2);
  view.oy = Math.round((view.h - rows * view.cell) / 2);
  floorCanvas = renderFloor();
}

// The floor, walls and mouse hole never change during a level, so draw them once.
function renderFloor() {
  const { cols, rows, walls, start } = game.level;
  const c = view.cell;
  const off = document.createElement('canvas');
  off.width = canvas.width;
  off.height = canvas.height;
  const g = off.getContext('2d');
  g.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  g.translate(view.ox, view.oy);

  // Linoleum floor with a soft drop shadow.
  g.save();
  g.shadowColor = 'rgba(0, 0, 0, 0.55)';
  g.shadowBlur = 40;
  g.shadowOffsetY = 12;
  g.fillStyle = '#1d2a29';
  g.fillRect(0, 0, cols * c, rows * c);
  g.restore();
  const tile = c / 2;
  g.fillStyle = '#223231';
  for (let y = 0; y < rows * 2; y++) {
    for (let x = (y % 2); x < cols * 2; x += 2) g.fillRect(x * tile, y * tile, tile, tile);
  }

  // Mouse hole in the start cell, against one of its walls.
  const w0 = walls[start];
  const rot = w0 & N ? 0 : w0 & W ? -Math.PI / 2 : w0 & E ? Math.PI / 2 : Math.PI;
  g.save();
  g.translate(cellX(start) * c, cellY(start) * c);
  g.rotate(rot);
  g.scale(c, c);
  g.fillStyle = 'rgba(0, 0, 0, 0.25)';
  g.beginPath();
  g.ellipse(0, -0.5, 0.36, 0.42, 0, 0, Math.PI);
  g.fill();
  g.fillStyle = '#0b0807';
  g.beginPath();
  g.ellipse(0, -0.5, 0.27, 0.3, 0, 0, Math.PI);
  g.fill();
  g.restore();

  // Walls: one path, stroked as a shadow, a body and a highlight.
  const path = new Path2D();
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      const w = walls[r * cols + col], x = col * c, y = r * c;
      if (w & N) { path.moveTo(x, y); path.lineTo(x + c, y); }
      if (w & W) { path.moveTo(x, y); path.lineTo(x, y + c); }
      if (w & S) { path.moveTo(x, y + c); path.lineTo(x + c, y + c); }
      if (w & E) { path.moveTo(x + c, y); path.lineTo(x + c, y + c); }
    }
  }
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = WALL_T * c;
  g.save();
  g.translate(c * 0.035, c * 0.06);
  g.strokeStyle = 'rgba(0, 0, 0, 0.45)';
  g.stroke(path);
  g.restore();
  g.strokeStyle = '#e9dcc2';
  g.stroke(path);
  g.save();
  g.translate(-c * 0.012, -c * 0.014);
  g.lineWidth = WALL_T * c * 0.35;
  g.strokeStyle = 'rgba(255, 255, 255, 0.4)';
  g.stroke(path);
  g.restore();
  return off;
}

function render(now) {
  const g = ctx;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  if (!game.level || !floorCanvas) return;

  const sx = game.shake ? (Math.random() - 0.5) * game.shake * 12 : 0;
  const sy = game.shake ? (Math.random() - 0.5) * game.shake * 12 : 0;
  g.setTransform(1, 0, 0, 1, sx * view.dpr, sy * view.dpr);
  g.drawImage(floorCanvas, 0, 0);
  g.setTransform(view.dpr, 0, 0, view.dpr, sx * view.dpr, sy * view.dpr);
  g.translate(view.ox, view.oy);

  for (const cell of game.revealed) drawTrap(g, cell);
  game.level.cheese.forEach((cell, i) => {
    if (!game.collected.has(cell)) drawCheese(g, cell, now, i);
  });
  drawMouse(g, now);
  drawEffects(g);

  if (game.inputMode === 'follow' && game.pointer && game.phase === 'playing') {
    const c = view.cell;
    g.strokeStyle = 'rgba(243, 233, 215, 0.35)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(game.pointer.x * c, game.pointer.y * c, Math.max(5, c * 0.12), 0, Math.PI * 2);
    g.stroke();
  }
}

function drawCheese(g, cell, now, i) {
  const c = view.cell;
  const bob = Math.sin(now / 420 + i * 1.7) * 0.03;
  g.save();
  g.translate(cellX(cell) * c, cellY(cell) * c);
  g.scale(c, c);

  const glow = g.createRadialGradient(0, 0, 0, 0, 0, 0.5);
  glow.addColorStop(0, 'rgba(255, 201, 60, 0.3)');
  glow.addColorStop(1, 'rgba(255, 201, 60, 0)');
  g.fillStyle = glow;
  g.fillRect(-0.5, -0.5, 1, 1);

  g.fillStyle = 'rgba(0, 0, 0, 0.3)';
  g.beginPath();
  g.ellipse(0.02, 0.2, 0.25, 0.05, 0, 0, Math.PI * 2);
  g.fill();

  g.translate(0, bob);
  g.lineJoin = 'round';
  g.lineWidth = 0.02;
  g.strokeStyle = 'rgba(120, 72, 0, 0.6)';
  // side face
  g.fillStyle = '#f2ad25';
  g.beginPath();
  g.moveTo(-0.25, -0.01); g.lineTo(0.25, -0.01); g.lineTo(0.25, 0.16); g.lineTo(-0.25, 0.16);
  g.closePath();
  g.fill(); g.stroke();
  // top face
  g.fillStyle = '#ffd45a';
  g.beginPath();
  g.moveTo(-0.25, -0.01); g.lineTo(0.25, -0.01); g.lineTo(0.13, -0.2);
  g.closePath();
  g.fill(); g.stroke();
  // holes
  g.fillStyle = '#cf8a17';
  for (const [x, y, r] of [[-0.13, 0.07, 0.035], [0.06, 0.05, 0.026], [0.17, 0.11, 0.02], [0.05, -0.08, 0.022]]) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

function drawTrap(g, cell) {
  const c = view.cell;
  const closing = cell === game.snappedTrap && game.phase === 'snapped';
  const p = closing ? Math.min(1, game.snapTimer / 0.07) : 0;
  g.save();
  g.translate(cellX(cell) * c, cellY(cell) * c);
  g.scale(c, c);

  const glow = g.createRadialGradient(0, 0, 0.05, 0, 0, 0.5);
  glow.addColorStop(0, 'rgba(239, 91, 79, 0.32)');
  glow.addColorStop(1, 'rgba(239, 91, 79, 0)');
  g.fillStyle = glow;
  g.fillRect(-0.5, -0.5, 1, 1);

  // wooden base
  g.fillStyle = '#b5814c';
  g.strokeStyle = '#6b4422';
  g.lineWidth = 0.02;
  g.beginPath();
  if (g.roundRect) g.roundRect(-0.27, -0.17, 0.54, 0.34, 0.04);
  else g.rect(-0.27, -0.17, 0.54, 0.34);
  g.fill();
  g.stroke();
  g.strokeStyle = 'rgba(107, 68, 34, 0.45)';
  g.lineWidth = 0.01;
  for (const y of [-0.09, 0.01, 0.1]) {
    g.beginPath();
    g.moveTo(-0.23, y);
    g.quadraticCurveTo(0, y + 0.02, 0.23, y - 0.01);
    g.stroke();
  }
  // bait pedal and crumb
  g.fillStyle = '#d9dde0';
  g.fillRect(0.07, -0.055, 0.14, 0.11);
  g.fillStyle = '#ffc93c';
  g.beginPath();
  g.moveTo(0.1, 0.03); g.lineTo(0.18, 0.03); g.lineTo(0.15, -0.035);
  g.closePath();
  g.fill();
  // springs
  g.strokeStyle = '#cfd4d8';
  g.lineWidth = 0.022;
  for (const y of [-0.11, 0.11]) {
    g.beginPath();
    g.arc(0, y, 0.035, 0, Math.PI * 2);
    g.stroke();
  }
  // the snapping bar swings from one end over the hinge to the other
  const edge = -0.24 * Math.cos(Math.PI * p);
  g.strokeStyle = '#eef0f2';
  g.lineWidth = 0.032;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(0, -0.15); g.lineTo(edge, -0.15); g.lineTo(edge, 0.15); g.lineTo(0, 0.15);
  g.stroke();
  g.restore();
}

function drawMouse(g, now) {
  const m = game.mouse;
  const c = view.cell;
  const squash = m.squash;
  g.save();
  g.translate(m.x * c, m.y * c);
  g.scale(c, c);

  // shadow, offset down-right regardless of which way the mouse faces
  g.save();
  g.translate(0.03, 0.05);
  g.rotate(m.angle);
  g.fillStyle = 'rgba(0, 0, 0, 0.3)';
  g.beginPath();
  g.ellipse(-0.04, 0, 0.29, 0.17, 0, 0, Math.PI * 2);
  g.fill();
  g.restore();

  g.rotate(m.angle);
  if (squash) g.scale(1 + squash * 0.12, 1 + squash * 0.32);

  // tail
  const wiggle = Math.sin(now / 110) * (0.03 + Math.min(m.speed, 8) * 0.012);
  g.strokeStyle = '#d99aa3';
  g.lineWidth = 0.035;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(-0.24, 0);
  g.bezierCurveTo(-0.37, wiggle * 2.2, -0.47, -wiggle * 2.2, -0.6, wiggle * 1.2);
  g.stroke();

  // body
  g.fillStyle = '#aaa29b';
  g.beginPath();
  g.ellipse(-0.06, 0, 0.22, 0.16, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = 'rgba(255, 255, 255, 0.13)';
  g.beginPath();
  g.ellipse(-0.09, -0.045, 0.13, 0.06, 0, 0, Math.PI * 2);
  g.fill();

  // ears
  for (const s of [-1, 1]) {
    g.fillStyle = '#9b938c';
    g.beginPath();
    g.arc(0.07, s * 0.125, 0.075, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#f0b2ba';
    g.beginPath();
    g.arc(0.075, s * 0.125, 0.045, 0, Math.PI * 2);
    g.fill();
  }

  // head
  g.fillStyle = '#b5aea7';
  g.beginPath();
  g.moveTo(0.03, -0.11);
  g.quadraticCurveTo(0.21, -0.1, 0.28, 0);
  g.quadraticCurveTo(0.21, 0.1, 0.03, 0.11);
  g.quadraticCurveTo(-0.02, 0, 0.03, -0.11);
  g.fill();

  // eyes (little x's while flattened)
  for (const s of [-1, 1]) {
    const ex = 0.165, ey = s * 0.052;
    if (squash > 0.5) {
      g.strokeStyle = '#1a1412';
      g.lineWidth = 0.014;
      g.beginPath();
      g.moveTo(ex - 0.02, ey - 0.02); g.lineTo(ex + 0.02, ey + 0.02);
      g.moveTo(ex + 0.02, ey - 0.02); g.lineTo(ex - 0.02, ey + 0.02);
      g.stroke();
    } else {
      g.fillStyle = '#1a1412';
      g.beginPath();
      g.arc(ex, ey, 0.023, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255, 255, 255, 0.85)';
      g.beginPath();
      g.arc(ex + 0.007, ey - 0.008, 0.008, 0, Math.PI * 2);
      g.fill();
    }
  }

  // nose
  g.fillStyle = '#ee8796';
  g.beginPath();
  g.arc(0.28, 0, 0.024, 0, Math.PI * 2);
  g.fill();

  // whiskers: they tremble (and redden) when a hidden trap is close
  const d = game.phase === 'playing' ? game.danger : 0;
  g.strokeStyle = d > 0.04
    ? `rgba(255, ${Math.round(236 - 150 * d)}, ${Math.round(222 - 160 * d)}, 0.9)`
    : 'rgba(255, 240, 226, 0.7)';
  g.lineWidth = 0.012;
  for (const s of [-1, 1]) {
    for (let k = 0; k < 3; k++) {
      const jitter = d * 0.45 * Math.sin(now / 22 + k * 2.1 + s * 1.3);
      const a = s * (0.45 + k * 0.35) + jitter;
      const x0 = 0.25, y0 = s * 0.025;
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x0 + Math.cos(a) * 0.18, y0 + Math.sin(a) * 0.18);
      g.stroke();
    }
  }
  g.restore();

  // dizzy stars while flattened
  if (game.phase === 'snapped') {
    g.fillStyle = '#ffd45a';
    for (let i = 0; i < 3; i++) {
      const a = now / 180 + (i * Math.PI * 2) / 3;
      drawStar(g, (m.x + Math.cos(a) * 0.26) * c, (m.y - 0.1 + Math.sin(a) * 0.12) * c, c * 0.06);
    }
  }
}

function drawStar(g, x, y, r) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const rr = i % 2 ? r * 0.4 : r;
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
  g.fill();
}

function drawEffects(g) {
  const c = view.cell;
  for (const fx of game.effects) {
    const alpha = Math.max(0, fx.life / fx.max);
    g.globalAlpha = alpha;
    if (fx.kind === 'text') {
      g.font = `800 ${Math.round(fx.size * c)}px ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineWidth = Math.max(3, c * 0.08);
      g.strokeStyle = 'rgba(14, 10, 8, 0.85)';
      g.strokeText(fx.text, fx.x * c, fx.y * c);
      g.fillStyle = fx.color;
      g.fillText(fx.text, fx.x * c, fx.y * c);
    } else if (fx.kind === 'crumb') {
      g.fillStyle = '#ffd45a';
      g.beginPath();
      g.arc(fx.x * c, fx.y * c, fx.r * c, 0, Math.PI * 2);
      g.fill();
    } else if (fx.kind === 'ring') {
      g.strokeStyle = '#f3e9d7';
      g.lineWidth = 2;
      g.beginPath();
      g.arc(fx.x * c, fx.y * c, (0.2 + (1 - alpha) * 0.45) * c, 0, Math.PI * 2);
      g.stroke();
    }
  }
  g.globalAlpha = 1;
}

// ---------------------------------------------------------------- main loop

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (game.level) update(dt);
  render(now);
  requestAnimationFrame(frame);
}

new ResizeObserver(() => layout()).observe(stage);

async function init() {
  generator = await loadGenerator(query.get('engine') === 'js' ? 'js' : 'auto');
  const rust = generator.engine === 'rust';
  hud.engine.textContent = rust ? 'engine: Rust → WASM' : 'engine: JS';
  hud.engine.classList.toggle('rust', rust);
  hud.engine.title = rust
    ? 'Levels are generated by your Rust code, compiled to WebAssembly.'
    : 'Levels are generated in JavaScript. Build the Rust generator (RUST_TASK.md) to switch.';
  hud.sound.textContent = sound.muted ? 'Sound off' : 'Sound on';

  // Console helpers for the Rust task.
  window.whiskerMaze = {
    engine: generator.engine,
    bench: (n) => bench(generator, n),
    validateLevel,
    generateLevelJS,
    level: () => game.level,
    game,
  };

  loadLevel(1);
  setPhase('title');
  requestAnimationFrame(frame);
}

init();
