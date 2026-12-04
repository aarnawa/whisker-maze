// Level generation, the rules every level must follow, and the loader that
// switches pathfinding (`distances`) to Rust/WebAssembly once it's built (see RUST_TASK.md).
//
// A level looks like this:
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

// The one function the Rust task replaces. It starts as the JS version below and
// becomes the Rust one if pkg/maze_gen.js is built and passes the self-check.
let distancesImpl = distancesJS;

/** Steps from `from` to every cell (breadth-first). Cells in `blocked` are never entered. -1 = unreachable. */
export function distances(level, from, blocked = null) {
  return distancesImpl(level, from, blocked);
}

function distancesJS(level, from, blocked = null) {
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

/**
 * Switches `distances` to the Rust version in pkg/maze_gen.js if it has been
 * built and gives the same answers as the JavaScript one. Returns 'rust' or 'js'.
 */
export async function loadRustDistances(prefer = 'auto') {
  if (prefer === 'js') return 'js';

  let wasm;
  try {
    wasm = await import(new URL('../pkg/maze_gen.js', import.meta.url).href);
    await wasm.default();
  } catch {
    console.info('[maze] No Rust distances() built yet (pkg/maze_gen.js), so pathfinding runs in JavaScript. See RUST_TASK.md.');
    return 'js';
  }
  if (typeof wasm.distances !== 'function') {
    console.warn('[maze] pkg/maze_gen.js loaded, but it has no `distances` function. Is it `pub` and marked #[wasm_bindgen]? Using JavaScript.');
    return 'js';
  }

  const rust = (level, from, blocked = null) =>
    wasm.distances(level.cols, level.rows, level.walls, from, Uint32Array.from(blocked ?? []));

  const problem = checkAgainstJS(rust);
  if (problem) {
    console.warn(`[maze] Your Rust distances() ${problem}\nUsing the JavaScript version until that's fixed.`);
    return 'js';
  }
  distancesImpl = rust;
  console.info('[maze] Using the Rust/WASM distances().');
  return 'rust';
}

const preview = (arr) => (arr.length <= 16 ? [...arr].join(', ') : `${[...arr].slice(0, 12).join(', ')}, … ${arr.length} in all`);

// Runs the Rust function on 64 mazes, tiny ones first, and compares every answer
// with the JavaScript version. Returns a description of the first difference.
function checkAgainstJS(rust) {
  const rand = mulberry32(99);
  const sizes = [[1, 1], [1, 5], [5, 1], [2, 2], [3, 3], [12, 8], [20, 12], [28, 16]];
  for (const [cols, rows] of sizes) {
    for (let seed = 1; seed <= 8; seed++) {
      const total = cols * rows;
      const level = generateLevelJS({ cols, rows, seed, cheeseCount: 0, trapCount: 0, loops: Math.round(total * 0.07) });
      const from = Math.floor(rand() * total);
      const blocked = new Set();
      if (seed > 2) {
        for (let i = 0; i < total * 0.15; i++) {
          const cell = Math.floor(rand() * total);
          if (cell !== from) blocked.add(cell);
        }
      }
      const where = `on a ${cols}×${rows} maze (walls [${preview(level.walls)}]) from cell ${from}` +
        (blocked.size ? ` with blocked [${preview([...blocked])}]` : ' with nothing blocked');

      let got;
      try {
        got = rust(level, from, blocked);
      } catch (err) {
        return `crashed ${where}:\n${err}\n(A Rust panic shows up as "unreachable". Look for an index out of bounds, or a subtraction that went below zero.)`;
      }
      const want = distancesJS(level, from, blocked);
      if (!got || got.length !== want.length) {
        return `returned ${got?.length} values ${where}. Expected ${want.length}, one per cell.`;
      }
      for (let i = 0; i < want.length; i++) {
        if (got[i] !== want[i]) {
          const full = total <= 25 ? `\n  you returned: [${[...got].join(', ')}]\n  expected:     [${[...want].join(', ')}]` : '';
          return `gave cell ${i} the value ${got[i]} ${where}. Expected ${want[i]}.${full}`;
        }
      }
    }
  }
  return null;
}

/** Console helper: whiskerMaze.bench(5000) times distances() on a big maze in JS (and Rust, if loaded). */
export function bench(n = 2000) {
  const level = generateLevelJS({ cols: 28, rows: 16, seed: 1, cheeseCount: 9, trapCount: 30, loops: 31 });
  const blocked = new Set(level.traps);
  const time = (fn) => {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) fn(level, 0, blocked);
    return +(performance.now() - t0).toFixed(1);
  };
  const result = { calls: n, jsMs: time(distancesJS) };
  if (distancesImpl !== distancesJS) result.rustMs = time(distancesImpl);
  console.table(result);
  return result;
}
