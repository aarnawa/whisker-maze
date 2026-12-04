# Whisker Maze

A browser game where your cursor becomes a mouse. Collect the cheese and avoid the hidden mousetraps.

Total time: 13 minutes

## How to run

1. Clone the repo:
   ```bash
   git clone https://github.com/aarnawa/whisker-maze.git
   cd whisker-maze
   ```
2. Start a local server. Browsers won't load the game's modules from `file://`.
   ```bash
   python3 -m http.server 8000
   ```
3. Open http://localhost:8000 and click the maze to start.

## Basic principles

- **You are the mouse.** Clicking the maze locks your cursor, and the mouse moves with it. Walls are solid. Press Esc to pause. Arrow keys and WASD work too.
- **Collect all the cheese** to finish the level. Each level is bigger, with more cheese and more traps.
- **Traps are invisible.** Step on one and it snaps: you go back to the start and lose all the cheese you collected on that level.
- **Sprung traps stay visible**, and they're still armed.
- **Watch the whiskers.** They tremble and turn red when a hidden trap is close.
- **Every level can be won.** Traps never block the only route to a cheese.
