import type { PositionAnalysis, Score } from './classify';
import { parsePgn, type Game } from './pgn';

/** A reviewed game kept on this device. Labels aren't stored, so they always use the app's current rules. */
export interface SavedGame {
  key: string;
  pgn: string;
  nodes: number;
  savedAt: number;
  white: string;
  black: string;
  result: string;
  moves: number;
  analyses: PositionAnalysis[];
}

const DB_NAME = 'pgn-review';
const STORE = 'games';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(request ? request.result : undefined); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  });
}

/** The same moves from the same position are the same game, whatever the PGN's comments or tags say. */
export const gameKey = (game: Game) => `${game.startFen}|${game.moves.map((m) => m.uci).join(' ')}`;

const playerName = (name: string | undefined, fallback: string) => (name && name !== '?' ? name : fallback);

function makeRecord(game: Game, pgn: string, nodes: number, analyses: PositionAnalysis[], savedAt: number): SavedGame {
  return {
    key: gameKey(game), pgn, nodes, savedAt, analyses,
    white: playerName(game.headers.White, 'White'), black: playerName(game.headers.Black, 'Black'),
    result: game.headers.Result && game.headers.Result !== '*' ? game.headers.Result : '', moves: game.moves.length,
  };
}

export async function saveGame(game: Game, pgn: string, nodes: number, analyses: PositionAnalysis[]) {
  await withStore('readwrite', (store) => store.put(makeRecord(game, pgn, nodes, analyses, Date.now())));
  // Asks the browser not to clear these when space runs low. It can say no, which changes nothing else.
  void navigator.storage?.persist?.().catch(() => undefined);
}

export const findGame = (key: string) => withStore<SavedGame>('readonly', (store) => store.get(key));
export const deleteGame = (key: string) => withStore('readwrite', (store) => { store.delete(key); });
export async function listGames() {
  const games = (await withStore<SavedGame[]>('readonly', (store) => store.getAll())) ?? [];
  return games.sort((a, b) => b.savedAt - a.savedAt);
}

export function exportText(games: SavedGame[]) {
  return JSON.stringify({ app: 'pgn-review', version: 1, games });
}

const isScore = (s: unknown): s is Score => {
  const v = s as { cp?: unknown; mate?: unknown } | null;
  return !!v && (typeof v.cp === 'number' || typeof v.mate === 'number');
};

function isAnalysis(a: unknown): a is PositionAnalysis {
  const v = a as PositionAnalysis | null;
  if (!v || !isScore(v.score) || !Array.isArray(v.lines)) return false;
  if (!v.lines.length) return v.terminal === true;
  return v.lines.every((l) => typeof l?.move === 'string' && isScore(l.score) && Array.isArray(l.pv) && l.pv.every((m) => typeof m === 'string'));
}

/** Adds games from a backup file. Anything that doesn't check out against its own PGN is skipped. */
export async function importText(text: string) {
  let entries: unknown;
  try {
    entries = (JSON.parse(text) as { games?: unknown }).games;
  } catch { throw new Error("This isn't a PGN Review backup file."); }
  if (!Array.isArray(entries)) throw new Error("This isn't a PGN Review backup file.");

  let added = 0, skipped = 0;
  for (const entry of entries as Partial<SavedGame>[]) {
    try {
      const game = parsePgn(String(entry.pgn));
      const analyses = entry.analyses;
      if (!Array.isArray(analyses) || analyses.length !== game.fens.length || !analyses.every(isAnalysis) || typeof entry.nodes !== 'number') throw new Error('Invalid');
      const record = makeRecord(game, String(entry.pgn), entry.nodes, analyses, typeof entry.savedAt === 'number' ? entry.savedAt : Date.now());
      await withStore('readwrite', (store) => store.put(record));
      added++;
    } catch { skipped++; }
  }
  return { added, skipped };
}
