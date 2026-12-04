# Your Rust task: build the maze generator in Rust, run it as WebAssembly

The game already works. Right now every level comes from `generateLevelJS` in `src/level.js`. Your job is to write the **level generator** in Rust and compile it to WebAssembly (WASM) so the browser runs your code.

You won't need to change any game code. When the page loads, it looks for `pkg/maze_gen.js`. If it finds it, it tests your generator and switches over. The chip in the top-right corner changes from `engine: JS` to `engine: Rust → WASM`.

This is a good first Rust + WASM project. It covers a grid, a seeded random number generator, two graph algorithms, and one function the browser calls. There's no graphics or DOM code.

> `src/level.js` has a working JavaScript version. Read it if you get stuck, or skip it if you'd rather work it out yourself.

---

## 1. Setup (one time)

You already have Rust 1.95. You still need:

```bash
rustup target add wasm32-unknown-unknown
```

```bash
cargo install wasm-pack
```

Then, from the project root:

```bash
cargo new --lib maze-gen
```

In `maze-gen/Cargo.toml`:
- under `[lib]`, set `crate-type = ["cdylib", "rlib"]`. `cdylib` is what WASM needs, and `rlib` lets `cargo test` run natively.
- add `wasm-bindgen` as a dependency.

To build, run this from the project root:

```bash
wasm-pack build maze-gen --target web --out-dir ../pkg
```

That writes `pkg/maze_gen.js` and `pkg/maze_gen_bg.wasm`, which is exactly where the game looks. After each build, **hard-reload** the page (Cmd+Shift+R). Browsers hold on to old modules.

---

## 2. The contract

The game calls exactly this. The names, argument order and types must match. The JS side is `loadGenerator()` in `src/level.js`.

```rust
#[wasm_bindgen]
pub fn generate_level(cols: u32, rows: u32, seed: u32,
                      cheese_count: u32, trap_count: u32, loops: u32) -> Level

#[wasm_bindgen]
pub struct Level { /* your private fields */ }

#[wasm_bindgen]
impl Level {
    pub fn cols(&self) -> u32
    pub fn rows(&self) -> u32
    pub fn start(&self) -> u32        // cell where the mouse hole is
    pub fn walls(&self) -> Vec<u8>    // one per cell → arrives in JS as a Uint8Array
    pub fn cheese(&self) -> Vec<u32>  // cell indices  → Uint32Array
    pub fn traps(&self) -> Vec<u32>   // cell indices  → Uint32Array
}
```

These are plain methods, not `#[wasm_bindgen(getter)]` properties. The JS calls `level.cols()`, `level.walls()` and so on.

### Data format

- Cells are numbered row by row: `index = row * cols + col`. Cell 0 is the top-left.
- `walls[i]` is a bitmask of which sides of cell `i` have a wall: **N = 1, E = 2, S = 4, W = 8**. 15 is a closed box. 0 is open on every side.
- A wall between two cells is recorded on **both** of them. If cell A has its E bit set, the cell to its right has its W bit set.

---

## 3. Rules every level must follow

The game checks every level you return (`validateLevel` in `src/level.js`). If a check fails, it logs which one and uses a JS level instead, so a broken level never ruins a game.

1. `walls.len() == cols * rows`, and every value is in `0..=15`.
2. The outer border is closed.
3. Neighbouring cells agree about the wall between them.
4. **Every cell can be reached from the start.** Carve a *perfect* maze first (exactly one path between any two cells). Then knock out `loops` extra interior walls so some routes have alternatives.
5. `start` is `0`, the top-left cell.
6. Exactly `cheese_count` cheese, each on its own cell, never on the start or on a trap.
7. Up to `trap_count` traps (place as many as the rules allow). Each goes on its own cell, never on the start, never on a cheese, and **never one step from the start**, so the first step out of the hole is always safe.
8. **Solvable**: from the start, every cheese can be reached without stepping on any trap. This is the core of the task. Traps are invisible and stay armed after they're found, so a trap that blocks the only route to a cheese makes the level impossible.
9. **Deterministic**: the same arguments always produce the same level. The game calls your function twice with the same seed and compares the results.

The game chooses the sizes. Level 1 is 12×8 with 3 cheese and 6 traps, growing to 28×16 with 9 cheese by level 9. After that the size stays the same and each level adds one more trap.

---

## 4. What you'll need

These are named here, not written out:

- **A seeded PRNG.** Write your own: xorshift32, SplitMix64 and PCG are each about five lines. Skip the `rand` crate. On `wasm32-unknown-unknown` it needs extra feature flags for `getrandom`, and you don't want OS randomness anyway, because the seed has to decide everything.
  - xorshift gets stuck if its state is 0, so handle `seed == 0`.
- **Maze carving.** Use a randomized depth-first search ("recursive backtracker") with a `Vec` as an explicit stack. Real recursion can overflow the stack on big grids. For a different feel, try randomized Prim's, Kruskal's with union–find, or Wilson's.
- **A Fisher–Yates shuffle** for picking random cells.
- **Breadth-first search** with `std::collections::VecDeque`, with a way to treat some cells as blocked (the traps).
- **Placing traps:** shuffle the candidate cells. For each one, add a trap and run a BFS that avoids traps. If a cheese has become unreachable, remove that trap again.

---

## 5. Done when

- [ ] `wasm-pack build maze-gen --target web --out-dir ../pkg` succeeds.
- [ ] After a hard reload, the chip reads **`engine: Rust → WASM`** and the console says `[maze] Using the Rust/WASM generator.`
- [ ] You can play through several levels with no `[maze]` warnings in the console.
- [ ] `cargo test` (run inside `maze-gen/`) checks rules 2, 3, 4, 8 and 9 over a few hundred seeds and several sizes, including tiny ones like 2×2 and 1×5.
- [ ] Loading `?seed=1234` gives the same first maze on every reload.

---

## 6. Stretch goals

- **Race it.** In the browser console, run `whiskerMaze.bench(500)`. It generates 500 large levels in JS and in your Rust and reports both times. Is Rust faster? Why might the gap be smaller than you'd expect? (Hint: crossing between JS and WASM and copying the `Vec`s both cost time.)
- **Readable panics.** Add the `console_error_panic_hook` crate so Rust panics show a real message in the console instead of `RuntimeError: unreachable`.
- **Meaner traps.** Prefer trap cells on the *shortest* route to a cheese, as long as rule 8 still holds, so players have to find the detour.
- **A different maze style.** Swap in Wilson's algorithm and compare: depth-first search gives long winding corridors, Wilson's gives an unbiased mix.

---

## Gotchas

- **Serve over http**, not `file://`. Browsers won't load ES modules or WASM from `file://`. See the README.
- Use **`--target web`**. wasm-pack's default (`bundler`) output needs a bundler like webpack, and this project doesn't use one.
- **Integer overflow:** hashing and PRNG math overflow on purpose, so use `wrapping_mul` and `wrapping_add`. `cargo test` builds in debug mode, which *panics* on overflow, even though the release WASM build wouldn't.
- `?engine=js` in the URL forces the JS generator so you can compare the two.
- The `404 … pkg/maze_gen.js` line in the console is expected until your first build.
