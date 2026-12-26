// Regenerates src/openings-data.json (position -> opening name) from the chess-openings package.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { eco } = require(resolve('node_modules/chess-openings/dist/chess/openings/eco.js'));
const out = {};
for (const [fen, entry] of Object.entries(eco)) out[fen.split(' ').slice(0, 3).join(' ')] = entry.name;
writeFileSync('src/openings-data.json', JSON.stringify(out));
console.log(Object.keys(out).length, 'positions');
