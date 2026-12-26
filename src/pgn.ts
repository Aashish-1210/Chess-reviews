import { Chess } from 'chess.js';

export interface GameMove {
  san: string; uci: string; from: string; to: string;
  color: 'w' | 'b'; piece: string; captured?: string;
  fenBefore: string; fenAfter: string;
}
export interface Game {
  headers: Record<string, string>;
  startFen: string;
  moves: GameMove[];
  /** fens[i] is the position after i moves, so fens[0] is the start. */
  fens: string[];
}

export class PgnError extends Error {}

export function parsePgn(text: string): Game {
  const trimmed = text.trim();
  if (!trimmed) throw new PgnError('Paste a PGN first.');
  // A PGN file can hold several games. Each one starts with an [Event ...] tag.
  const starts = [...trimmed.matchAll(/^\s*\[Event\s/gm)];
  if (starts.length > 1) throw new PgnError(`This PGN contains ${starts.length} games. Paste just one at a time.`);

  const chess = new Chess();
  try {
    chess.loadPgn(trimmed);
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    throw new PgnError(`Couldn't read this PGN. ${detail}`);
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(chess.getHeaders())) if (v != null) headers[k] = String(v);

  const variant = headers.Variant;
  if (variant && !/^(standard|from position)$/i.test(variant))
    throw new PgnError(`Only standard chess is supported, and this game is "${variant}".`);

  const history = chess.history({ verbose: true });
  if (!history.length) throw new PgnError('No moves found in this PGN.');

  const moves: GameMove[] = history.map((m) => ({
    san: m.san, from: m.from, to: m.to, color: m.color, piece: m.piece, captured: m.captured,
    uci: m.from + m.to + (m.promotion ?? ''), fenBefore: m.before, fenAfter: m.after,
  }));
  return { headers, startFen: moves[0].fenBefore, moves, fens: [moves[0].fenBefore, ...moves.map((m) => m.fenAfter)] };
}

export interface LineMove { san: string; uci: string; from: string; to: string; fen: string; color: 'w' | 'b'; moveNumber: number }

/** Turns an engine line (UCI moves) into readable moves, stopping at anything illegal. */
export function expandLine(fen: string, pv: string[]): LineMove[] {
  const chess = new Chess(fen);
  const out: LineMove[] = [];
  for (const uci of pv) {
    const moveNumber = chess.moveNumber();
    try {
      const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      out.push({ san: m.san, uci, from: m.from, to: m.to, fen: m.after, color: m.color, moveNumber });
    } catch { break; }
  }
  return out;
}
