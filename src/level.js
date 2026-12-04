// Level generation, the rules every level must follow, and the loader that
// switches to the Rust/WebAssembly generator once it exists (see RUST_TASK.md).
//
// A level looks like this, whichever language made it:
//   { cols, rows, start, walls: Uint8Array, cheese: number[], traps: number[] }
// Cells are numbered row by row (index = row * cols + col), and walls[i] is a
// bitmask of the sides of cell i that have a wall.

export const N = 1, E = 2, S = 4, W = 8;

const DIRS = [
  { bit: N, dc: 0, dr: -1, opp: S },
  { bit: E, dc: 1, dr: 0, opp: W },
  { bit: S, dc: 0, dr: 1, opp: N },
  { bit: W, dc: -1, dr: 0, opp: E },
];

// Seeded PRNG (mulberry32): the same seed always gives the same level.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function neighbor(cols, rows, cell, d) {
  const c = cell % cols, r = (cell - c) / cols;
  const nc = c + d.dc, nr = r + d.dr;
  return nc < 0 || nr < 0 || nc >= cols || nr >= rows ? -1 : nr * cols + nc;
}

/** Steps from `from` to every cell (breadth-first). Cells in `blocked` are never entered. -1 = unreachable. */
export function distances(level, from, blocked = null) {
  const { cols, rows, walls } = level;
  const dist = new Int32Array(cols * rows).fill(-1);
  const queue = [from];
  dist[from] = 0;
  for (let head = 0; head < queue.length; head++) {
    const cell = queue[head];
    for (const d of DIRS) {
      if (walls[cell] & d.bit) continue;
      const next = neighbor(cols, rows, cell, d);
      if (next === -1 || dist[next] !== -1 || (blocked && blocked.has(next))) continue;
      dist[next] = dist[cell] + 1;
      queue.push(next);
    }
  }
  return dist;
}

/** The JavaScript generator. The Rust one replaces this (RUST_TASK.md). */
export function generateLevelJS({ cols, rows, seed, cheeseCount, trapCount, loops }) {
  const rand = mulberry32(seed);
  const total = cols * rows;
  const walls = new Uint8Array(total).fill(N | E | S | W);
  const start = 0;
  const open = (cell, d) => {
    walls[cell] &= ~d.bit;
    walls[neighbor(cols, rows, cell, d)] &= ~d.opp;
  };

  // 1. A perfect maze: randomized depth-first search with an explicit stack.
  const visited = new Uint8Array(total);
  const stack = [start];
  visited[start] = 1;
  while (stack.length) {
    const cell = stack[stack.length - 1];
    const options = DIRS.filter((d) => {
      const n = neighbor(cols, rows, cell, d);
      return n !== -1 && !visited[n];
    });
    if (!options.length) {
      stack.pop();
      continue;
    }
    const d = options[Math.floor(rand() * options.length)];
    open(cell, d);
    const next = neighbor(cols, rows, cell, d);
    visited[next] = 1;
    stack.push(next);
  }

  // 2. Knock out extra walls so there are loops, i.e. ways around a trap.
  for (let made = 0, tries = 0; made < loops && tries < loops * 20; tries++) {
    const cell = Math.floor(rand() * total);
    const d = DIRS[Math.floor(rand() * 4)];
    if (!(walls[cell] & d.bit) || neighbor(cols, rows, cell, d) === -1) continue;
    open(cell, d);
    made++;
  }

  const level = { cols, rows, start, walls, cheese: [], traps: [] };
  const dist = distances(level, start);

  // 3. Cheese: random cells, preferring ones at least 3 steps from the hole.
  const spots = shuffle([...Array(total).keys()].filter((c) => c !== start), rand);
  level.cheese = [...spots.filter((c) => dist[c] >= 3), ...spots.filter((c) => dist[c] < 3)].slice(0, cheeseCount);

  // 4. Traps: try random cells, and keep a trap only if every cheese is still
  //    reachable without stepping on any trap. Never on the first step out of the hole.
  const cheeseSet = new Set(level.cheese);
  const traps = new Set();
  const candidates = shuffle([...Array(total).keys()].filter((c) => dist[c] >= 2 && !cheeseSet.has(c)), rand);
  for (const cell of candidates) {
    if (traps.size >= trapCount) break;
    traps.add(cell);
    const safe = distances(level, start, traps);
    if (level.cheese.some((c) => safe[c] === -1)) traps.delete(cell);
  }
  level.traps = [...traps];
  return level;
}

/** Checks a level against the rules in RUST_TASK.md. Returns a list of problems (empty = valid). */
export function validateLevel(level, params) {
  const errors = [];
  const add = (msg) => errors.length < 12 && errors.push(msg);
  const { cols, rows, walls, start, cheese, traps } = level;
  if (cols !== params.cols || rows !== params.rows) {
    add(`size is ${cols}x${rows}, expected ${params.cols}x${params.rows}`);
    return errors;
  }
  const total = cols * rows;
  if (!walls || walls.length !== total) {
    add(`walls has ${walls?.length} entries, expected ${total}`);
    return errors;
  }
  if (start !== 0) add(`start is ${start}, expected 0 (top-left cell)`);
  const inRange = (c) => Number.isInteger(c) && c >= 0 && c < total;

  for (let cell = 0; cell < total; cell++) {
    const w = walls[cell];
    const c = cell % cols, r = (cell - c) / cols;
    if (w > 15) add(`cell ${cell}: wall value ${w} is not a 4-bit mask`);
    if (r === 0 && !(w & N)) add(`cell ${cell}: missing border wall N`);
    if (r === rows - 1 && !(w & S)) add(`cell ${cell}: missing border wall S`);
    if (c === 0 && !(w & W)) add(`cell ${cell}: missing border wall W`);
    if (c === cols - 1 && !(w & E)) add(`cell ${cell}: missing border wall E`);
    if (c < cols - 1 && !!(w & E) !== !!(walls[cell + 1] & W)) add(`cells ${cell} and ${cell + 1} disagree about the wall between them`);
    if (r < rows - 1 && !!(w & S) !== !!(walls[cell + cols] & N)) add(`cells ${cell} and ${cell + cols} disagree about the wall between them`);
  }
  if (errors.length) return errors;

  const dist = distances(level, start);
  const unreachable = dist.filter((d) => d === -1).length;
  if (unreachable) add(`${unreachable} cells can't be reached from the start`);

  const cheeseSet = new Set(cheese);
  if (cheese.length !== params.cheeseCount) add(`${cheese.length} cheese, expected ${params.cheeseCount}`);
  if (cheeseSet.size !== cheese.length) add('two cheese share a cell');
  for (const c of cheese) {
    if (!inRange(c)) add(`cheese at ${c} is outside the grid`);
    else if (c === start) add('cheese on the start cell');
  }

  const trapSet = new Set(traps);
  if (traps.length > params.trapCount) add(`${traps.length} traps, at most ${params.trapCount} allowed`);
  if (trapSet.size !== traps.length) add('two traps share a cell');
  for (const t of traps) {
    if (!inRange(t)) add(`trap at ${t} is outside the grid`);
    else if (cheeseSet.has(t)) add(`trap and cheese share cell ${t}`);
    else if (dist[t] < 2) add(`trap at ${t} is on the start cell or one step from it`);
  }

  const safe = distances(level, start, trapSet);
  const blocked = cheese.filter((c) => inRange(c) && safe[c] === -1);
  if (blocked.length) add(`cheese at ${blocked.join(', ')} can't be reached without stepping on a trap`);
  return errors;
}

function sameLevel(a, b) {
  const eq = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  return a.cols === b.cols && a.rows === b.rows && a.start === b.start &&
    eq(a.walls, b.walls) && eq(a.cheese, b.cheese) && eq(a.traps, b.traps);
}

// Copies a level out of WebAssembly memory and frees the Rust-side struct.
function readWasmLevel(lvl) {
  try {
    return {
      cols: lvl.cols(),
      rows: lvl.rows(),
      start: lvl.start(),
      walls: Uint8Array.from(lvl.walls()),
      cheese: Array.from(lvl.cheese()),
      traps: Array.from(lvl.traps()),
    };
  } finally {
    lvl.free?.();
  }
}

const JS_GENERATOR = { engine: 'js', generate: generateLevelJS, generateRaw: generateLevelJS };

/**
 * Uses the Rust generator from pkg/maze_gen.js if it has been built and passes
 * a self-check; otherwise the JavaScript one. `prefer` = 'auto' | 'js'.
 */
export async function loadGenerator(prefer = 'auto') {
  if (prefer === 'js') return JS_GENERATOR;

  let wasm;
  try {
    wasm = await import(new URL('../pkg/maze_gen.js', import.meta.url).href);
    await wasm.default();
  } catch {
    console.info('[maze] No Rust generator built yet (pkg/maze_gen.js), so levels come from JavaScript. See RUST_TASK.md.');
    return JS_GENERATOR;
  }
  if (typeof wasm.generate_level !== 'function') {
    console.warn('[maze] pkg/maze_gen.js loaded but has no generate_level export. Using JavaScript.');
    return JS_GENERATOR;
  }

  const generateRaw = (p) =>
    readWasmLevel(wasm.generate_level(p.cols, p.rows, p.seed >>> 0, p.cheeseCount, p.trapCount, p.loops));

  try {
    const probe = { cols: 12, rows: 8, seed: 2024, cheeseCount: 3, trapCount: 6, loops: 7 };
    const a = generateRaw(probe);
    const errors = validateLevel(a, probe);
    if (!sameLevel(a, generateRaw(probe))) errors.push('the same seed gave two different levels (must be deterministic)');
    if (errors.length) {
      console.warn('[maze] Rust generator failed its self-check, using JavaScript instead:\n - ' + errors.join('\n - '));
      return JS_GENERATOR;
    }
  } catch (err) {
    console.warn('[maze] Rust generator crashed during its self-check, using JavaScript instead:', err);
    return JS_GENERATOR;
  }

  console.info('[maze] Using the Rust/WASM generator.');
  return {
    engine: 'rust',
    generateRaw,
    generate(p) {
      try {
        const level = generateRaw(p);
        const errors = validateLevel(level, p);
        if (!errors.length) return level;
        console.warn(`[maze] Rust level (seed ${p.seed}) broke the rules, using a JavaScript level instead:\n - ` + errors.join('\n - '));
      } catch (err) {
        console.warn(`[maze] Rust generator crashed (seed ${p.seed}), using a JavaScript level instead:`, err);
      }
      return generateLevelJS(p);
    },
  };
}

/** Console helper: whiskerMaze.bench(500) times big levels in JS (and Rust, if loaded). */
export function bench(generator, n = 300) {
  const params = (seed) => ({ cols: 28, rows: 16, seed, cheeseCount: 9, trapCount: 30, loops: 31 });
  const time = (fn) => {
    const t0 = performance.now();
    for (let i = 1; i <= n; i++) fn(params(i));
    return +(performance.now() - t0).toFixed(1);
  };
  const result = { levels: n, jsMs: time(generateLevelJS) };
  if (generator.engine === 'rust') result.rustMs = time(generator.generateRaw);
  console.table(result);
  return result;
}
