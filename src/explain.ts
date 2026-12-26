import { Chess, type Square } from 'chess.js';
import { exchangeGain, formatScore, pieceValue, PIECE_NAMES, winPercent, type MoveReview, type PositionAnalysis } from './classify';
import { expandLine, type GameMove } from './pgn';
import { detectTactic, lineEndsInMate, TACTIC_NAMES } from './tactics';

const BAD = ['inaccuracy', 'mistake', 'miss', 'blunder'];

/**
 * A short plain-English reason for a move's label, using rules rather than AI.
 * Returns null when no rule has something true and useful to say.
 */
export function explainMove(move: GameMove, before: PositionAnalysis, after: PositionAnalysis, review: MoveReview, prev?: GameMove): string | null {
  if (after.terminal) return 'mate' in after.score ? 'Checkmate.' : 'Stalemate, so the game is a draw.';
  const top = before.lines[0];
  if (review.label === 'book') return null;
  return BAD.includes(review.label) ? explainBad(move, before, after, review) : explainGood(move, before, review, top.score, prev);
}

function explainBad(move: GameMove, before: PositionAnalysis, after: PositionAnalysis, review: MoveReview) {
  const top = before.lines[0];
  const alreadyBeingMated = 'mate' in top.score && top.score.mate < 0;
  const reply = after.lines[0];
  if (reply && 'mate' in after.score && after.score.mate > 0 && !alreadyBeingMated && lineEndsInMate(move.fenAfter, reply))
    return `This allows mate in ${after.score.mate}.`;
  if ('mate' in top.score && top.score.mate > 0 && lineEndsInMate(move.fenBefore, top))
    return `This misses mate in ${top.score.mate}, starting with ${expandLine(move.fenBefore, [top.move])[0]?.san}.`;

  const loses = loseMaterial(move, after);
  const missed = missedMaterial(move, top.move);
  const pattern = namedPattern(move, before, after, review);
  if (pattern) return pattern;
  if (review.label === 'miss') return missed ?? 'This misses the chance to punish the previous move.';
  if (loses) return loses;
  if (missed) return missed;

  return `The evaluation goes from ${formatScore(move.fenBefore, before)} to ${formatScore(move.fenAfter, after)}.`;
}

/** Names a fork, pin, skewer or discovered attack, in the line the move allowed or the one it passed up. */
function namedPattern(move: GameMove, before: PositionAnalysis, after: PositionAnalysis, review: MoveReview) {
  const isPattern = (kind?: string) => kind === 'fork' || kind === 'pin' || kind === 'skewer' || kind === 'discovered';
  const article = (kind: string) => (kind === 'discovered' ? 'a discovered attack' : `a ${TACTIC_NAMES[kind as keyof typeof TACTIC_NAMES]}`);
  const reply = after.lines[0];
  const paid = move.captured ? pieceValue(move.captured) : 0;
  const allowed = reply && review.label !== 'miss' ? detectTactic(move.fenAfter, reply, paid) : null;
  if (allowed && isPattern(allowed.kind)) return `This allows ${article(allowed.kind)} with ${allowed.san}.`;
  const missed = detectTactic(move.fenBefore, before.lines[0]);
  if (missed && isPattern(missed.kind)) return `This misses ${article(missed.kind)} with ${missed.san}.`;
  return null;
}

/** "Bxf3 wins the knight on f3", if the opponent's best reply takes material for free. */
function loseMaterial(move: GameMove, after: PositionAnalysis) {
  const reply = after.lines[0]?.pv[0];
  if (!reply) return null;
  const chess = new Chess(move.fenAfter);
  const square = reply.slice(2, 4) as Square;
  const victim = chess.get(square);
  if (!victim || victim.color !== move.color) return null;
  const gain = exchangeGain(chess, square);
  const paidFor = move.captured ? pieceValue(move.captured) : 0;
  if (gain - paidFor < 1) return null;
  const san = expandLine(move.fenAfter, [reply])[0]?.san;
  return `${san} wins the ${PIECE_NAMES[victim.type]} on ${square}.`;
}

/** "Missed Qxd5, which wins the rook", if the best move took material for free. */
function missedMaterial(move: GameMove, best: string) {
  const chess = new Chess(move.fenBefore);
  const square = best.slice(2, 4) as Square;
  const victim = chess.get(square);
  if (!victim || victim.color === move.color || exchangeGain(chess, square) < 2) return null;
  return `This misses ${expandLine(move.fenBefore, [best])[0]?.san}, which wins the ${PIECE_NAMES[victim.type]}.`;
}

function explainGood(move: GameMove, before: PositionAnalysis, review: MoveReview, topScore: PositionAnalysis['score'], prev?: GameMove) {
  const mateSoon = review.isBest && 'mate' in topScore && topScore.mate > 0 && lineEndsInMate(move.fenBefore, before.lines[0]) ? topScore.mate : null;
  if (review.label === 'brilliant') {
    const piece = review.sacrificed ? PIECE_NAMES[review.sacrificed] : 'material';
    return mateSoon ? `Sacrifices the ${piece} to force mate in ${mateSoon}.` : `A sound sacrifice of the ${piece}.`;
  }
  if (mateSoon) return `Starts a forced mate in ${mateSoon}.`;
  if (before.lines.length === 1) return 'The only legal move.';
  if (review.label === 'great') {
    return winPercent(topScore) >= 60 ? 'The only move that keeps the advantage.' : 'The only move that holds the position.';
  }
  // Taking back a piece just captured only restores the balance, so it doesn't "win" anything.
  const recapture = !!prev?.captured && prev.to === move.to;
  if (review.label === 'best' && move.captured && !recapture) {
    const chess = new Chess(move.fenBefore);
    if (exchangeGain(chess, move.to as Square) >= 2) return `Wins the ${PIECE_NAMES[move.captured]}.`;
  }
  return null;
}
