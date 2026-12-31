// Packs everything into one offline HTML file.  Run: node build.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
const VERSION = '1.11.1'; // shown at the bottom left of the app
process.chdir(import.meta.dirname);
const read = f => fs.readFileSync(f, 'utf8');
const { Chess } = createRequire(import.meta.url)('./vendor/chess.js');

const book = {};
const key = fen => fen.split(' ').slice(0, 3).join(' ');
for (const l of 'abcde') for (const row of read(`vendor/openings/${l}.tsv`).trim().split('\n').slice(1)) {
  const [eco, name, pgn] = row.split('\t'), ch = new Chess();
  for (const t of pgn.split(/\s+/)) if (!/^\d+\.$/.test(t)) { ch.move(t); book[key(ch.fen())] ??= 0; }
  book[key(ch.fen())] = `${eco} ${name}`;
}
const css = [...read('vendor/pieces.css').matchAll(/piece\.(\w+)\.(\w+)\s*\{\s*background-image:\s*(url\([^)]*\))/g)]
  .map(([, type, color, url]) => `.${color[0]}${type === 'knight' ? 'n' : type[0]}{background-image:${url}}`).join('\n');
if (css.split('\n').length !== 12) throw new Error('expected 12 pieces');

const parts = {
  VERSION,
  CSS: read('src/style.css') + css,
  ENGINE_JS: read('vendor/stockfish-19-lite-single.js'),
  ENGINE_WASM: fs.readFileSync('vendor/stockfish-19-lite-single.wasm').toString('base64'),
  APP: `const {Chess}=(()=>{const exports={};${read('vendor/chess.js').replace(/\/\/# sourceMappingURL.*/, '')};return exports})();\nconst BOOK=${JSON.stringify(book)};\n${read('src/core.js')}\n${read('src/app.js')}`,
};
for (const [k, v] of Object.entries(parts)) if (/<\/(script|style)/i.test(v)) throw new Error(k + ' contains a closing tag');
const html = read('src/index.html').replace(/<!--(\w+)-->|\/\*(CSS|APP)\*\//g, (m, a, b) => parts[a || b] ?? m);
fs.writeFileSync('Chess Analyzer.html', html);
fs.mkdirSync('docs', { recursive: true });
fs.writeFileSync('docs/index.html', html); // the copy GitHub Pages serves
console.log(`Chess Analyzer.html  ${(html.length / 1e6).toFixed(1)} MB, ${Object.keys(book).length} book positions`);
