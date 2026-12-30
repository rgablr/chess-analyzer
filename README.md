# Chess Analyzer

Double-click `Chess Analyzer.html`. That one file is the whole app and works offline; you can copy it anywhere.

- The only online feature is loading your Chess.com games, which sends the username you pick to Chess.com's public API.
  While the page is open it also checks once a minute for newly finished games; untick the box there to stop that.
- Saved analyses (the latest 100) live in the browser you use, on this computer. Use "Back up to a file" to keep a copy.
- To change the app, edit `src/`, then run `node build.mjs` (the version number is at the top of that file). Tests: `node --test`.

Built with Stockfish.js 19 lite (GPL-3.0, source: https://github.com/nmrugg/stockfish.js), chess.js (BSD-2-Clause),
Cburnett pieces from chessground (GPL-3.0) and Lichess chess-openings (CC0). Because Stockfish is GPL-3.0,
sharing the app means sharing it under GPL-3.0 with its source; the licence is in `vendor/GPL-3.0.txt`.
