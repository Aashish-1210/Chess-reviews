import { Chess, type Square } from 'chess.js';
import { exchangeGain, pieceValue, type EngineLine } from './classify';

export type TacticKind = 'backRank' | 'mate' | 'hanging' | 'fork' | 'pin' | 'skewer' | 'discovered';
export interface Tactic { kind: TacticKind; /** The move that carries out the tactic, such as Nc7+. */ san: string }

type Color = 'w' | 'b';
const ORTHOGONAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];

const xy = (s: string) => [s.charCodeAt(0) - 97, Number(s[1]) - 1];
const name = (x: number, y: number) => (x >= 0 && x < 8 && y >= 0 && y < 8 ? (String.fromCharCode(97 + x) + (y + 1)) as Square : null);

const slidesAlong = (type: string, [dx, dy]: number[]) =>
  type === 'q' || (type === 'r' && (dx === 0 || dy === 0)) || (type === 'b' && dx !== 0 && dy !== 0);
const directions = (type: string) => (type === 'r' ? ORTHOGONAL : type === 'b' ? DIAGONAL : type === 'q' ? [...ORTHOGONAL, ...DIAGONAL] : []);

/** Occupied squares along a direction, nearest first. */
function piecesAlong(chess: Chess, from: string, [dx, dy]: number[]) {
  const found: Square[] = [];
  let [x, y] = xy(from);
  for (;;) {
    x += dx; y += dy;
    const s = name(x, y);
    if (!s) return found;
    if (chess.get(s)) found.push(s);
  }
}

/** The squares holding pieces that the piece on `square` attacks, whatever their colour. */
function attackedPieces(chess: Chess, square: Square): Square[] {
  const piece = chess.get(square)!;
  const [x, y] = xy(square);
  const offsets = piece.type === 'n' ? KNIGHT
    : piece.type === 'k' ? [...ORTHOGONAL, ...DIAGONAL]
    : piece.type === 'p' ? [[-1, piece.color === 'w' ? 1 : -1], [1, piece.color === 'w' ? 1 : -1]]
    : null;
  if (offsets) return offsets.map(([dx, dy]) => name(x + dx, y + dy)).filter((s): s is Square => !!s && !!chess.get(s));
  return directions(piece.type).flatMap((d) => piecesAlong(chess, square, d).slice(0, 1));
}

/** The attacker gains from hitting this piece: it's worth more than what attacks it, or nothing defends it. */
function isRealTarget(chess: Chess, target: Square, attackerValue: number) {
  const piece = chess.get(target)!;
  return piece.type === 'k' || pieceValue(piece.type) > attackerValue || !chess.isAttacked(target, piece.color);
}

/** The pieces forked by the piece on `to`, if there are at least two. */
function forkTargets(chess: Chess, to: Square, attacker: Color): Square[] {
  const value = pieceValue(chess.get(to)!.type);
  const targets = attackedPieces(chess, to).filter((s) => {
    const p = chess.get(s)!;
    return p.color !== attacker && p.type !== 'p' && isRealTarget(chess, s, value);
  });
  return targets.length >= 2 ? targets : [];
}

/** Looks along each line from a long-range piece for two enemy pieces in a row. */
function pinOrSkewer(chess: Chess, to: Square, attacker: Color): { kind: 'pin' | 'skewer'; front: Square; back: Square } | null {
  const piece = chess.get(to)!;
  for (const d of directions(piece.type)) {
    const [front, back] = piecesAlong(chess, to, d);
    if (!front || !back) continue;
    const f = chess.get(front)!, b = chess.get(back)!;
    if (f.color === attacker || b.color === attacker) continue;
    if (f.type !== 'k' && pieceValue(b.type) > pieceValue(f.type)) return { kind: 'pin', front, back };
    if (b.type !== 'p' && pieceValue(f.type) > pieceValue(b.type)) return { kind: 'skewer', front, back };
  }
  return null;
}

/** The long-range piece and its target, if moving away from `from` opens a line between them. */
function discoveredAttack(chess: Chess, from: Square, attacker: Color): { slider: Square; target: Square } | null {
  for (const d of [...ORTHOGONAL, ...DIAGONAL]) {
    const behind = piecesAlong(chess, from, d)[0];
    const ahead = piecesAlong(chess, from, [-d[0], -d[1]])[0];
    if (!behind || !ahead) continue;
    const slider = chess.get(behind)!, target = chess.get(ahead)!;
    if (slider.color === attacker && target.color !== attacker && slidesAlong(slider.type, d)
      && target.type !== 'p' && isRealTarget(chess, ahead, pieceValue(slider.type))) return { slider: behind, target: ahead };
  }
  return null;
}

function isBackRankMate(chess: Chess, lastMoveTo: string) {
  const mated = chess.turn();
  const kingSquare = chess.findPiece({ type: 'k', color: mated })[0];
  const [kx, ky] = xy(kingSquare);
  if (ky !== (mated === 'w' ? 0 : 7)) return false;
  const checker = chess.get(lastMoveTo as Square);
  if (!checker || !['r', 'q'].includes(checker.type) || xy(lastMoveTo)[1] !== ky) return false;
  // The king is shut in by its own pieces on the rank in front of it.
  const forward = mated === 'w' ? 1 : -1;
  const blockers = [-1, 0, 1].filter((dx) => {
    const s = name(kx + dx, ky + forward);
    return s && chess.get(s)?.color === mated;
  });
  return blockers.length >= 2;
}

function material(fen: string, color: Color) {
  const VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
  let total = 0;
  for (const c of fen.split(' ')[0]) {
    const value = VALUES[c.toLowerCase()];
    if (value) total += (c === c.toUpperCase()) === (color === 'w') ? value : -value;
  }
  return total;
}

/** Whether an engine line is a forced mate that really plays out to checkmate on the board. */
export function lineEndsInMate(fen: string, line: EngineLine) {
  if (!('mate' in line.score) || line.score.mate <= 0) return false;
  const chess = new Chess(fen);
  try {
    for (const uci of line.pv) chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch { return false; }
  return chess.isCheckmate();
}

/**
 * Names the tactic in an engine line, from the side to move's point of view. Each pattern must be
 * shown in full by the line itself, and win at least 2 points of material, or it isn't named at all.
 * `alreadyPaid` is material the other side has just taken, which the tactic only wins back.
 */
export function detectTactic(fen: string, line: EngineLine, alreadyPaid = 0): Tactic | null {
  const attacker = fen.split(' ')[1] as Color;
  const start = material(fen, attacker);

  if ('mate' in line.score && line.score.mate > 0) {
    if (!lineEndsInMate(fen, line)) return null;
    const chess = new Chess(fen);
    const moves = line.pv.map((uci) => chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }));
    const last = moves[moves.length - 1];
    return isBackRankMate(chess, last.to) ? { kind: 'backRank', san: last.san } : { kind: 'mate', san: moves[0].san };
  }

  const chess = new Chess(fen);
  const played: { san: string; from: Square; to: Square; fen: string; captured: boolean }[] = [];
  for (const uci of line.pv.slice(0, 8)) {
    try {
      const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      played.push({ san: m.san, from: m.from, to: m.to, fen: m.after, captured: !!m.captured });
    } catch { break; }
  }
  if (!played.length) return null;
  const first = played[0];

  // Free material comes first, since taking it doesn't need any pattern to explain it.
  const root = new Chess(fen);
  if (root.get(first.to) && exchangeGain(root, first.to) - alreadyPaid >= 2) return { kind: 'hanging', san: first.san };

  // A line can stop in mid-exchange, so finish off any capture still available on the last square.
  const last = played[played.length - 1];
  const end = new Chess(last.fen);
  const pendingSwap = exchangeGain(end, last.to) * (end.turn() === attacker ? 1 : -1);
  if (material(last.fen, attacker) - start + pendingSwap - alreadyPaid < 2) return null;

  // The attacker's first and second moves are where a tactic gets set up.
  for (const i of [0, 2]) {
    const move = played[i];
    if (!move) break;
    const reply = played[i + 1];
    const next = played[i + 2];
    const position = new Chess(move.fen);

    // Fork: the same piece goes on to capture one of the two things it attacked.
    if (next?.captured && next.from === move.to && forkTargets(position, move.to, attacker).includes(next.to))
      return { kind: 'fork', san: move.san };

    // Discovered attack: the piece that was uncovered makes the capture.
    const discovered = discoveredAttack(position, move.from, attacker);
    if (discovered && next?.captured && next.from === discovered.slider && next.to === discovered.target)
      return { kind: 'discovered', san: move.san };

    const lined = pinOrSkewer(position, move.to, attacker);
    // Skewer: the front piece moves away, and the same attacker captures the piece behind it.
    if (lined?.kind === 'skewer' && reply?.from === lined.front && next?.captured && next.from === move.to && next.to === lined.back)
      return { kind: 'skewer', san: move.san };
    // Pin: the pinned piece stays where it is and gets captured there.
    if (lined?.kind === 'pin') {
      const after = played.slice(i + 1);
      const taken = after.findIndex((m, j) => j % 2 === 1 && m.captured && m.to === lined.front);
      const stayed = taken >= 0 && after.slice(0, taken).every((m, j) => j % 2 === 1 || m.from !== lined.front);
      if (stayed) return { kind: 'pin', san: move.san };
    }
  }
  return null;
}

export const TACTIC_NAMES: Record<TacticKind, string> = {
  backRank: 'back-rank mate', mate: 'forced mate', hanging: 'free piece', fork: 'fork', pin: 'pin', skewer: 'skewer', discovered: 'discovered attack',
};
