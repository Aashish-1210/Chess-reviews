import { gamePhase, pieceValue, type MoveReview, type Phase, type PositionAnalysis } from './classify';
import type { BookInfo } from './openings';
import type { Game } from './pgn';
import { detectTactic, type TacticKind } from './tactics';

export interface Moment {
  ply: number;
  label: string;
  /** Allowed: see the opponent's reply. Missed: see what could have been played instead. */
  show: 'allowed' | 'missed';
}

export interface Finding {
  id: string;
  title: string;
  tip: string;
  /** Total chance of winning lost to this, so the costliest problem comes first. */
  cost: number;
  moments: Moment[];
}

export interface Report {
  moves: number;
  errors: number;
  findings: Finding[];
  strengths: string[];
  phases: { phase: Phase; accuracy: number; moves: number }[];
  weakestPhase: Phase | null;
  opening: { name?: string; leftBookAt?: string; firstError?: Moment } | null;
}

const MISSED: Partial<Record<TacticKind, [string, string]>> = {
  mate: ['Missed forced mates', 'Before every move, check your forcing moves first: checks, then captures, then threats.'],
  backRank: ['Missed back-rank mates', 'When the enemy king sits behind its own pawns, look for a rook or queen reaching its back rank.'],
  hanging: ['Missed free material', "After each opponent move, ask what it left undefended. Take what's free unless you can see a catch."],
  fork: ['Missed forks', 'Look for squares where one piece attacks two things at once, especially knight moves with check.'],
  pin: ['Missed pins', 'Look for an enemy piece standing in front of its king or queen, and put a bishop, rook or queen on that line.'],
  skewer: ['Missed skewers', 'Look for a king or queen with another piece behind it on a line. Attack the front one and win the one behind.'],
  discovered: ['Missed discovered attacks', 'When your piece blocks your own rook, bishop or queen, look for a strong move that opens that line.'],
};
const ALLOWED: Partial<Record<TacticKind, [string, string]>> = {
  mate: ['Allowed forced mates', "Before you move, check your king's safety: which checks could your opponent give next?"],
  backRank: ['Allowed back-rank mates', 'Make an escape square for your king with a pawn move (like h3), or keep a rook guarding the back rank.'],
  hanging: ['Left pieces undefended', 'Before you let go of a piece, check that nothing can capture it for free, and what your move stopped defending.'],
  fork: ['Allowed forks', "Check where your opponent's knights and queen can land next, and avoid leaving two targets a single move apart."],
  pin: ['Walked into pins', 'Avoid leaving a piece in front of your king or queen on an open line.'],
  skewer: ['Walked into skewers', 'Keep your king and queen off open lines where a valuable piece has something loose behind it.'],
  discovered: ['Allowed discovered attacks', "Watch for your opponent's pieces lined up behind another of their pieces, aimed at yours."],
};
const QUIET: [string, string] = ['Errors with no named tactic', 'None of these fits a pattern the app can confirm. Open each one to compare it with the best line.'];

const PHASE_TIPS: Record<Phase, string> = {
  opening: 'Focus on the basics of your opening: develop your pieces, castle early, and learn the first few moves of the lines you keep reaching.',
  middlegame: 'Practise tactics puzzles, and spend a moment each move on what your opponent is threatening.',
  endgame: 'Study the key endgames, like king and pawn, and basic rook endings. Activate your king once the queens are gone.',
};
export const phaseTip = (phase: Phase) => PHASE_TIPS[phase];

const isError = (r: MoveReview) => ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(r.label);

function moveLabel(game: Game, i: number) {
  const move = game.moves[i];
  const number = move.fenBefore.split(' ')[5];
  return `${number}${move.color === 'w' ? '.' : '...'} ${move.san}`;
}

/** Works out what one side most needs to work on, from a finished analysis of the game. */
export function buildReport(game: Game, reviews: (MoveReview | undefined)[], analyses: (PositionAnalysis | undefined)[], book: BookInfo, side: 'w' | 'b'): Report {
  const findings = new Map<string, Finding>();
  const note = (id: string, [title, tip]: [string, string], cost: number, moment: Moment) => {
    const f = findings.get(id) ?? { id, title, tip, cost: 0, moments: [] };
    f.cost += cost;
    f.moments.push(moment);
    findings.set(id, f);
  };

  let moves = 0, errors = 0, brilliant = 0, great = 0, punished = 0;
  const byPhase = new Map<Phase, number[]>();
  let firstOpeningError: Moment | undefined;
  let leftBookAt: string | undefined;

  game.moves.forEach((move, i) => {
    if (move.color !== side) return;
    const review = reviews[i], before = analyses[i], after = analyses[i + 1];
    if (!review || !before?.lines.length || !after) return;
    moves++;
    const phase = gamePhase(move.fenBefore);
    byPhase.set(phase, [...(byPhase.get(phase) ?? []), review.accuracy]);
    if (review.label === 'brilliant') brilliant++;
    if (review.label === 'great') great++;
    if (!book.inBook[i] && leftBookAt === undefined && book.inBook[i - 1] !== false && i <= 1 + book.inBook.lastIndexOf(true)) leftBookAt = moveLabel(game, i);

    const prevReview = reviews[i - 1];
    if (prevReview && prevReview.loss >= 10 && review.isBest) punished++;

    if (!isError(review)) return;
    errors++;
    const ply = i + 1;
    const label = moveLabel(game, i);
    if (phase === 'opening' && !firstOpeningError) firstOpeningError = { ply, label, show: 'missed' };

    const top = before.lines[0];
    const missed = detectTactic(move.fenBefore, top);
    const allowed = after.lines[0] ? detectTactic(move.fenAfter, after.lines[0], move.captured ? pieceValue(move.captured) : 0) : null;

    if (allowed && ALLOWED[allowed.kind] && !(review.label === 'miss')) {
      note(`allowed-${allowed.kind}`, ALLOWED[allowed.kind]!, review.loss, { ply, label, show: 'allowed' });
    } else if (missed && MISSED[missed.kind]) {
      note(`missed-${missed.kind}`, MISSED[missed.kind]!, review.loss, { ply, label, show: 'missed' });
    } else {
      note('quiet', QUIET, review.loss, { ply, label, show: 'missed' });
    }
  });

  const phases = (['opening', 'middlegame', 'endgame'] as Phase[]).flatMap((phase) => {
    const list = byPhase.get(phase);
    return list ? [{ phase, moves: list.length, accuracy: list.reduce((a, b) => a + b, 0) / list.length }] : [];
  });
  // A phase only counts as weakest with enough moves to mean something, and a clear gap from the others.
  const solid = phases.filter((p) => p.moves >= 3);
  const lowest = solid.reduce<(typeof solid)[number] | null>((a, b) => (!a || b.accuracy < a.accuracy ? b : a), null);
  const bestPhase = solid.reduce<(typeof solid)[number] | null>((a, b) => (!a || b.accuracy > a.accuracy ? b : a), null);
  const weakestPhase = lowest && bestPhase && bestPhase.accuracy - lowest.accuracy >= 5 && lowest.accuracy < 90 ? lowest.phase : null;

  const strengths: string[] = [];
  if (brilliant) strengths.push(`${brilliant} brilliant ${brilliant === 1 ? 'move' : 'moves'}`);
  if (great) strengths.push(`${great} great ${great === 1 ? 'move' : 'moves'}`);
  if (punished) strengths.push(`Punished ${punished} opponent ${punished === 1 ? 'error' : 'errors'} with the best reply`);

  if (bestPhase && bestPhase.accuracy >= 85 && bestPhase !== lowest) strengths.push(`Strong ${bestPhase.phase} (${bestPhase.accuracy.toFixed(0)}% accuracy)`);

  const bookEnd = book.inBook.lastIndexOf(true);
  const name = bookEnd >= 0 ? book.names[bookEnd + 1] : undefined;
  return {
    moves, errors, strengths, phases, weakestPhase,
    findings: [...findings.values()].sort((a, b) => b.cost - a.cost),
    opening: name || firstOpeningError ? { name, leftBookAt, firstError: firstOpeningError } : null,
  };
}
