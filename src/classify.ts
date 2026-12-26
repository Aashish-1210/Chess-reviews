import { Chess, type Square } from 'chess.js';
import type { Game, GameMove } from './pgn';

/** Always from the point of view of the side to move. `mate: 0` means that side has been mated. */
export type Score = { cp: number } | { mate: number };
export interface EngineLine { move: string; score: Score; pv: string[] }
export interface PositionAnalysis { lines: EngineLine[]; terminal?: boolean; score: Score }

export type Label = 'book' | 'brilliant' | 'great' | 'best' | 'star' | 'good' | 'inaccuracy' | 'mistake' | 'miss' | 'blunder';
export const LABELS: Label[] = ['book', 'brilliant', 'great', 'best', 'star', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder'];

export interface MoveReview { label: Label; loss: number; accuracy: number; bestMove: string; isBest: boolean; sacrificed?: string }

/** Extra information for the labels that depend on more than the move itself. */
export interface ReviewContext {
  /** Analysis of the position before the opponent's previous move. */
  prevBefore?: PositionAnalysis;
  /** The move follows known opening theory. */
  inBook?: boolean;
}

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
export const pieceValue = (type: string) => VALUE[type];
export const PIECE_NAMES: Record<string, string> = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

const scoreToCp = (s: Score) =>
  'cp' in s ? s.cp : s.mate === 0 ? -10000 : Math.sign(s.mate) * (10000 - Math.abs(s.mate));

/** Chance of winning (0-100) for the side the score belongs to, using Lichess's published curve. */
export function winPercent(s: Score): number {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * scoreToCp(s))) - 1);
}

export const negate = (s: Score): Score => ('cp' in s ? { cp: -s.cp } : { mate: -s.mate });

export function moveAccuracy(loss: number): number {
  return Math.min(100, Math.max(0, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
}

/** Material the side to move can win by capturing on `square`, trading least valuable pieces first. */
export function exchangeGain(chess: Chess, square: Square): number {
  const victim = chess.get(square);
  if (!victim) return 0;
  const attackers = chess.moves({ verbose: true }).filter((m) => m.to === square && !m.flags.includes('e'));
  if (!attackers.length) return 0;
  const attacker = attackers.reduce((a, b) => (VALUE[b.piece] < VALUE[a.piece] ? b : a));
  chess.move({ from: attacker.from, to: attacker.to, promotion: attacker.promotion });
  const gain = VALUE[victim.type] - exchangeGain(chess, square);
  chess.undo();
  return Math.max(0, gain);
}

/** The piece `owner` stands to lose most from immediately. It must be the opponent's turn in `chess`. */
function materialAtRisk(chess: Chess, owner: 'w' | 'b') {
  let risk = 0;
  let piece: string | undefined;
  let square: Square | undefined;
  for (const row of chess.board()) for (const p of row) {
    if (!p || p.color !== owner || p.type === 'p' || p.type === 'k') continue;
    const gain = exchangeGain(chess, p.square);
    if (gain > risk) { risk = gain; piece = p.type; square = p.square; }
  }
  return { risk, piece, square };
}

/**
 * Whether taking the piece on `square` immediately costs the taker at least as much elsewhere, as when
 * the attacker is pinned to something bigger. That makes the piece safe, so leaving it there is no sacrifice.
 */
function takingBackfires(chess: Chess, square: Square, risk: number) {
  const attackers = chess.moves({ verbose: true }).filter((m) => m.to === square);
  if (!attackers.length) return false;
  const taker = chess.turn();
  const attacker = attackers.reduce((a, b) => (VALUE[b.piece] < VALUE[a.piece] ? b : a));
  chess.move({ from: attacker.from, to: attacker.to, promotion: attacker.promotion });
  const backfires = chess.board().some((row) => row.some((p) =>
    p && p.color === taker && p.type !== 'k' && p.square !== square && exchangeGain(chess, p.square) >= risk));
  chess.undo();
  return backfires;
}

/** The same position with the other side to move, or null if that would be illegal (the mover is in check). */
function passTurn(fen: string): Chess | null {
  if (new Chess(fen).isCheck()) return null;
  const parts = fen.split(' ');
  parts[1] = parts[1] === 'w' ? 'b' : 'w';
  parts[3] = '-';
  return new Chess(parts.join(' '), { skipValidation: true });
}

interface Tactics { sacrifice: number; sacrificed?: string; routine: boolean }

function tactics(move: GameMove, prev?: GameMove): Tactics {
  const before = passTurn(move.fenBefore);
  const riskBefore = before ? materialAtRisk(before, move.color).risk : 0;
  const after = new Chess(move.fenAfter);
  const { risk: riskAfter, piece, square } = materialAtRisk(after, move.color);
  const capturedValue = move.captured ? VALUE[move.captured] : 0;
  let sacrifice = riskAfter - riskBefore - capturedValue;
  if (sacrifice >= 2 && square && takingBackfires(after, square, riskAfter)) sacrifice = 0;

  const recapture = !!prev?.captured && prev.to === move.to;
  const evenOrBetterCapture = !!move.captured && capturedValue >= exchangeGain(after, move.to as Square);
  const escape = riskBefore - riskAfter >= 2;
  return { sacrifice, sacrificed: piece, routine: recapture || evenOrBetterCapture || escape || after.isCheckmate() };
}

const forcedMateLength = (s: Score) => ('mate' in s && s.mate > 0 ? s.mate : Infinity);

/** How much chance of winning (0-100) a move gives up compared with the engine's top move. */
function measure(move: GameMove, before: PositionAnalysis, after: PositionAnalysis) {
  const top = before.lines[0];
  const sameSearch = before.lines.find((l) => l.move === move.uci);
  // Prefer the score from the same search as the best move, so both are directly comparable.
  const playedWin = winPercent(sameSearch ? sameSearch.score : negate(after.score));
  const bestWin = winPercent(top.score);
  return { bestWin, playedWin, loss: move.uci === top.move ? 0 : Math.max(0, bestWin - playedWin) };
}

/** Reviews one move. Requires analysis of the position before and after it. */
export function reviewMove(move: GameMove, before: PositionAnalysis, after: PositionAnalysis, prev?: GameMove, context: ReviewContext = {}): MoveReview {
  const top = before.lines[0];
  const { bestWin, playedWin, loss } = measure(move, before, after);
  const isBest = move.uci === top.move;
  const only = before.lines.length === 1;
  const second = before.lines[1];
  let sacrificed: string | undefined;

  let label: Label;
  if (isBest) label = 'best';
  else if (loss < 2) label = 'star';
  else if (loss < 5) label = 'good';
  else if (loss < 10) label = 'inaccuracy';
  else if (loss < 20) label = 'mistake';
  else label = 'blunder';

  // A miss gives back what the opponent's error handed over, without ending up worse than before it.
  if (prev && context.prevBefore?.lines.length && loss >= 5) {
    const gift = measure(prev, context.prevBefore, before).loss;
    const winBeforeGift = 100 - winPercent(context.prevBefore.score);
    if (gift >= 10 && playedWin >= winBeforeGift - 5) label = 'miss';
  }

  // Only the moves worth upgrading need the slower tactical checks.
  if (!only && second && loss < 2 && playedWin >= 50) {
    const t = tactics(move, prev);
    // A sacrifice doesn't count if the game was already decided, unless it's what forces the fastest mate.
    const fasterMate = forcedMateLength(top.score) < forcedMateLength(second.score);
    const undecided = winPercent(second.score) < 97;
    if (t.sacrifice >= 2 && !t.routine && (undecided || (isBest && fasterMate))) {
      label = 'brilliant';
      sacrificed = t.sacrificed;
    }
  }
  if (label === 'best' && !only && second && bestWin - winPercent(second.score) >= 15 && playedWin >= 30) {
    if (!tactics(move, prev).routine) label = 'great';
  }
  // A known opening move that's a real error still gets called out.
  if (context.inBook && loss < 10) label = 'book';
  return { label, loss, accuracy: moveAccuracy(loss), bestMove: top.move, isBest, sacrificed };
}

/** Analysis of a finished position, which the engine can't search. Returns null if the game can go on. */
export function terminalAnalysis(fen: string): PositionAnalysis | null {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) return { lines: [], terminal: true, score: { mate: 0 } };
  if (chess.isStalemate()) return { lines: [], terminal: true, score: { cp: 0 } };
  return null;
}

/** White's chance of winning (0-100) at a position. */
export function whiteWinPercent(fen: string, a: PositionAnalysis): number {
  const w = winPercent(a.score);
  return fen.split(' ')[1] === 'w' ? w : 100 - w;
}

/** Display text for a score, from White's point of view. */
export function formatScore(fen: string, a: PositionAnalysis): string {
  const whiteToMove = fen.split(' ')[1] === 'w';
  const s = whiteToMove ? a.score : negate(a.score);
  if ('mate' in s) {
    if (s.mate === 0) return whiteToMove ? '0-1' : '1-0';
    return `${s.mate > 0 ? '+' : '-'}M${Math.abs(s.mate)}`;
  }
  // Rounding first stops tiny negatives showing as "-0.0".
  const v = Math.round(s.cp / 10) / 10;
  return `${v > 0 ? '+' : ''}${Math.abs(v) === 0 ? '0.0' : v.toFixed(1)}`;
}

export type Phase = 'opening' | 'middlegame' | 'endgame';
export const PHASES: Phase[] = ['opening', 'middlegame', 'endgame'];

/** The stage of the game for a position: endgame at 6 or fewer pieces (not pawns or kings), otherwise opening up to move 10. */
export function gamePhase(fen: string): Phase {
  const [board, , , , , fullmove] = fen.split(' ');
  const pieces = board.replace(/[^nbrqNBRQ]/g, '').length;
  if (pieces <= 6) return 'endgame';
  return Number(fullmove) <= 10 ? 'opening' : 'middlegame';
}
