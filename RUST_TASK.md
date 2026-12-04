# Your Rust task: write one function, `distances`

`distances` finds the shortest route through the maze. Given a starting cell, it returns how many steps it takes to reach every other cell, never stepping on a "blocked" cell. This is called a breadth-first search (BFS).

**Why the game needs it:** it keeps every level winnable. Each time the game places a trap, it calls `distances` with all the traps blocked. If any cheese has become unreachable, it takes that trap back out. It runs a few hundred times per level.

The game has a JavaScript version now. When you build yours, the game tests it and switches over, and the chip in the top-right corner changes from `pathfinding: JS` to `pathfinding: Rust → WASM`.

---

## The function

```rust
#[wasm_bindgen]
pub fn distances(cols: u32, rows: u32, walls: &[u8], from: u32, blocked: &[u32]) -> Vec<i32>
```

**Inputs**

- `cols`, `rows`: the size of the grid. Cells are numbered row by row: `index = row * cols + col`. Cell 0 is the top-left.
- `walls`: one number per cell, showing which sides of that cell have a wall: **N = 1, E = 2, S = 4, W = 8**, added together. For example, `5` (N + S) is a corridor running left–right.
  - From cell `i`: north is `i - cols`, east is `i + 1`, south is `i + cols`, west is `i - 1`.
  - The outer border always has walls, so you can never step off the grid through an open side.
- `from`: the cell to start from. It's never in `blocked`.
- `blocked`: cells you may never step onto (the traps). It can be empty.

**Output:** a `Vec<i32>` with one entry per cell:
- `from` is `0`.
- Every other cell is the fewest steps needed to reach it.
- `-1` means it can't be reached. Blocked cells are always `-1`.

## Worked example

```
+---+---+
| 0 | 1 |      walls = [11, 11, 12, 6]
+   +   +      (cell 0 = N+E+W = 1+2+8 = 11, and so on)
| 2   3 |
+---+---+
```

| Call | Answer |
| --- | --- |
| `distances(2, 2, &[11, 11, 12, 6], 0, &[])` | `[0, 3, 1, 2]` |
| `distances(2, 2, &[11, 11, 12, 6], 0, &[2])` | `[0, -1, -1, -1]` |
| `distances(2, 2, &[11, 11, 12, 6], 3, &[])` | `[2, 1, 1, 0]` |

These three make good first `#[test]`s.

---

## Steps

**1. Set up (one time).** You already have Rust, so you only need the WebAssembly target and `wasm-pack`:

```bash
rustup target add wasm32-unknown-unknown
```

```bash
cargo install wasm-pack
```

```bash
cd ~/browser-mouse-game && cargo new --lib maze-gen && cd maze-gen && cargo add wasm-bindgen
```

Then add this to `maze-gen/Cargo.toml`:

```toml
[lib]
crate-type = ["cdylib", "rlib"]
```

**2. Write the function** in `maze-gen/src/lib.rs`, with `use wasm_bindgen::prelude::*;` at the top. Test it with `cargo test` until the three examples pass.

**3. Build it** from the project root:

```bash
wasm-pack build maze-gen --target web --out-dir ../pkg
```

**4. Hard-reload the game** (Cmd+Shift+R) and check the chip.

## What you'll need

- `std::collections::VecDeque` for the queue: `push_back` to add a cell, `pop_front` to take the next one.
- A `vec![-1; cols * rows]` is both your answer and your record of which cells you've already visited.
- To check blocked cells quickly, turn `blocked` into a `Vec<bool>` (one per cell) before you start.
- Rust indexes with `usize`, so you'll write `as usize` a few times.

## How the game checks your function

Before using your function, the game runs it on 64 test mazes, starting with tiny ones (1×1, 1×5, 2×2) and compares every answer with the JavaScript version. If anything differs, it keeps using JavaScript, and the console tells you which maze, which cell, what you returned and what it expected. On small mazes it prints the whole answer. If your code crashes, it says so and suggests the usual causes.

## Done when

- [ ] `cargo test` passes the three examples above.
- [ ] After a hard reload, the chip reads **`pathfinding: Rust → WASM`** and the console says `[maze] Using the Rust/WASM distances().`

## Extra, if you want more

- **Race it.** In the browser console, run `whiskerMaze.bench(5000)` to time 5,000 calls in JS and in Rust on the biggest maze. Rust may not win by much. Copying the walls into WebAssembly on every call has a cost, and that's worth knowing.
- **Put it online.** `pkg/` is in `.gitignore`. To make the live GitHub Pages version use your Rust code, delete that line and commit the `pkg/` folder.

## Gotchas

- The `404 … pkg/maze_gen.js` line in the console is expected until your first build.
- Serve the game over http (`python3 -m http.server 8000`), not by opening the file. Browsers won't load modules from `file://`.
- Use `--target web`. wasm-pack's default output needs a bundler, and this project doesn't use one.
- Browsers cache the old module, so after each build, hard-reload.
- `?engine=js` in the URL forces the JavaScript version, so you can compare the two.
