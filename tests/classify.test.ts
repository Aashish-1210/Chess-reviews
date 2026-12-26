import { describe, expect, it } from 'vitest';
import { parsePgn, expandLine, PgnError } from '../src/pgn';
import { formatScore, gamePhase, moveAccuracy, reviewMove, terminalAnalysis, winPercent, type MoveReview, type PositionAnalysis, type Score } from '../src/classify';
import { explainMove } from '../src/explain';
import { bookInfo } from '../src/openings';
import { detectTactic } from '../src/tactics';
import { buildReport } from '../src/report';

const pos = (...lines: [string, Score][]): PositionAnalysis => ({
  lines: lines.map(([move, score]) => ({ move, score, pv: [move] })), score: lines[0][1],
});
const after = (score: Score): PositionAnalysis => ({ lines: [{ move: 'a1a1', score, pv: [] }], score });

describe('win percent and accuracy', () => {
  it('is even at 0 and symmetric', () => {
    expect(winPercent({ cp: 0 })).toBe(50);
    expect(winPercent({ cp: 300 }) + winPercent({ cp: -300 })).toBeCloseTo(100);
  });
  it('treats mate as decisive', () => {
    expect(winPercent({ mate: 3 })).toBeGreaterThan(99.9);
    expect(winPercent({ mate: 0 })).toBeLessThan(0.1);
  });
  it('gives full accuracy for no loss', () => { expect(moveAccuracy(0)).toBeCloseTo(100, 0); });
});

describe('reviewMove thresholds', () => {
  const move = parsePgn('1. e4').moves[0];
  const other: [string, Score] = ['d2d4', { cp: 30 }];
  const cases: [number, string][] = [[30, 'star'], [10, 'star'], [-20, 'good'], [-50, 'inaccuracy'], [-120, 'mistake'], [-500, 'blunder']];
  it.each(cases)('scoring %i after a +0.30 best move is %s', (cp, label) => {
    // The opponent's score is the negative of the mover's.
    const r = reviewMove({ ...move, uci: 'g2g4' }, pos(other, ['e2e4', { cp: 25 }]), after({ cp: -cp }));
    expect(r.label).toBe(label);
  });
  it('marks the engine\'s top move as best with no loss', () => {
    const r = reviewMove(move, pos(['e2e4', { cp: 30 }], ['d2d4', { cp: 28 }]), after({ cp: 10 }));
    expect(r).toMatchObject({ label: 'best', loss: 0, isBest: true });
  });
  it('keeps best for the top move when another move is just as good', () => {
    const lines = pos(['e2e4', { cp: 30 }], ['d2d4', { cp: 30 }]);
    expect(reviewMove(move, lines, after({ cp: -30 })).label).toBe('best');
    expect(reviewMove({ ...move, uci: 'd2d4' }, lines, after({ cp: -30 }))).toMatchObject({ label: 'star', isBest: false, bestMove: 'e2e4' });
  });
  it('does not call a forced move great', () => {
    expect(reviewMove(move, pos(['e2e4', { cp: 0 }]), after({ cp: 0 })).label).toBe('best');
  });
});

describe('great and brilliant', () => {
  it('marks a quiet only-good move as great', () => {
    const m = parsePgn('1. e4').moves[0];
    const r = reviewMove(m, pos(['e2e4', { cp: 50 }], ['d2d4', { cp: -300 }]), after({ cp: -50 }));
    expect(r.label).toBe('great');
  });
  it('does not mark a routine recapture as great', () => {
    const g = parsePgn('1. e4 d5 2. exd5 Qxd5');
    const r = reviewMove(g.moves[3], pos(['d8d5', { cp: 0 }], ['g8f6', { cp: -300 }]), after({ cp: 0 }), g.moves[2]);
    expect(r.label).toBe('best');
  });
  it('does not mark delivering checkmate as great', () => {
    const g = parsePgn('1. f3 e5 2. g4 Qh4#');
    const r = reviewMove(g.moves[3], pos(['d8h4', { mate: 1 }], ['g8f6', { cp: 200 }]), { lines: [], score: { mate: 0 } }, g.moves[2]);
    expect(r.label).toBe('best');
  });
  it('marks a sound queen sacrifice as brilliant (Morphy, 16. Qb8+)', () => {
    const g = parsePgn('1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+');
    const m = g.moves.at(-1)!;
    const r = reviewMove(m, pos(['b3b8', { mate: 2 }], ['b3b5', { cp: 600 }]), after({ mate: -1 }), g.moves.at(-2));
    expect(r.label).toBe('brilliant');
  });
  it('does not call a piece safe behind a pin a sacrifice', () => {
    // In this game 18...cxd4 would lose the queen on e7, as the c5 pawn is pinned by the queen on a3.
    const g = parsePgn('1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 8. cxd5 Nxd5 9. Bxe7 Qxe7 10. Nxd5 exd5 11. Rc1 Be6 12. Qa4 c5 13. Qa3 Rc8 14. Bb5 a6 15. dxc5 bxc5 16. O-O Ra7 17. Be2 Nd7 18. Nd4');
    const m = g.moves.at(-1)!;
    const r = reviewMove(m, pos(['f3d4', { cp: 30 }], ['b2b3', { cp: 10 }]), after({ cp: -30 }), g.moves.at(-2));
    expect(r.label).toBe('best');
  });
  it('does not call hanging a piece brilliant when it loses', () => {
    const g = parsePgn('1. e4 e5 2. Qh5 Nc6 3. Qxe5+');
    const r = reviewMove(g.moves[4], pos(['f1c4', { cp: 0 }], ['h5e5', { cp: -700 }]), after({ cp: 700 }), g.moves[3]);
    expect(r.label).toBe('blunder');
  });
  it('does not call a fair queen trade a sacrifice', () => {
    const g = parsePgn('1. d4 d5 2. c4 dxc4 3. e3 Qd7 4. Qa4 Qxa4');
    const m = g.moves.at(-1)!;
    const r = reviewMove(m, pos(['d7a4', { cp: 0 }], ['b7b5', { cp: -10 }]), after({ cp: 0 }), g.moves.at(-2));
    expect(r.label).toBe('best');
  });
});

describe('parsePgn', () => {
  it('reads chess.com style clocks, comments, variations and NAGs', () => {
    const g = parsePgn(`[Event "Live Chess"]\n[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 {[%clk 0:09:58]} e5 $1 (1... c5 2. Nf3) 2. Nf3 {nice} Nc6 *`);
    expect(g.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(g.headers.White).toBe('A');
    expect(g.fens).toHaveLength(5);
  });
  it('records promotion in UCI', () => {
    const g = parsePgn('[SetUp "1"]\n[FEN "8/4P1k1/8/8/8/8/6K1/8 w - - 0 1"]\n\n1. e8=Q *');
    expect(g.moves[0].uci).toBe('e7e8q');
  });
  it('supports games starting with black to move', () => {
    const g = parsePgn('[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1"]\n\n1... Kd7 2. e4 *');
    expect(g.moves[0].color).toBe('b');
  });
  it('writes castling as king moves', () => {
    const g = parsePgn('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O *');
    expect(g.moves.at(-1)!.uci).toBe('e1g1');
  });
  it.each([['', /Paste/], ['not a game', /./], ['1. e4 e5 2. Ke3 Ke3', /./], ['[White "x"]', /No moves/]])('rejects %j', (text, msg) => {
    expect(() => parsePgn(text)).toThrow(PgnError);
    expect(() => parsePgn(text)).toThrow(msg);
  });
  it('rejects several games at once', () => {
    expect(() => parsePgn('[Event "a"]\n\n1. e4 *\n\n[Event "b"]\n\n1. d4 *')).toThrow(/2 games/);
  });
  it('rejects variants', () => {
    expect(() => parsePgn('[Variant "Chess960"]\n\n1. e4 *')).toThrow(/standard/);
  });
});

describe('helpers', () => {
  it('expands engine lines and stops at an illegal move', () => {
    const start = parsePgn('1. e4').fens[0];
    expect(expandLine(start, ['e2e4', 'e7e5', 'e2e4', 'g1f3']).map((m) => m.san)).toEqual(['e4', 'e5']);
  });
  it('spots finished positions', () => {
    const g = parsePgn('1. f3 e5 2. g4 Qh4#');
    expect(terminalAnalysis(g.fens[4])?.score).toEqual({ mate: 0 });
    expect(terminalAnalysis(g.fens[3])).toBeNull();
    expect(terminalAnalysis('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')?.score).toEqual({ cp: 0 });
  });
});

describe('miss', () => {
  // Black blunders with 2...Qh4?, then White either takes the gift or not.
  const g = parsePgn('1. e4 e5 2. Nf3 Qh4 3. d3');
  const [, , , blackMove, whiteMove] = g.moves;
  const prevBefore = pos(['b8c6', { cp: -20 }], ['d7d6', { cp: -25 }]);
  const before = pos(['f3h4', { cp: 900 }], ['b1c3', { cp: 200 }]);
  it('is given when the previous error goes unpunished', () => {
    const r = reviewMove(whiteMove, before, after({ cp: -30 }), blackMove, { prevBefore });
    expect(r.label).toBe('miss');
  });
  it('is not given without an opponent error', () => {
    const quiet = pos(['b8c6', { cp: -890 }], ['d7d6', { cp: -895 }]);
    expect(reviewMove(whiteMove, before, after({ cp: -30 }), blackMove, { prevBefore: quiet }).label).toBe('blunder');
  });
  it('stays a blunder when the move also leaves things worse than before the error', () => {
    expect(reviewMove(whiteMove, before, after({ cp: 600 }), blackMove, { prevBefore }).label).toBe('blunder');
  });
  it('is not given for taking the gift', () => {
    const take = { ...whiteMove, uci: 'f3h4' };
    expect(reviewMove(take, before, after({ cp: -900 }), blackMove, { prevBefore }).label).not.toBe('miss');
  });
});

describe('book', () => {
  const g = parsePgn('1. e4 e5 2. Nf3 Nc6');
  const lines = pos(['d2d4', { cp: 30 }], ['e2e4', { cp: 28 }]);
  it('replaces small differences', () => {
    expect(reviewMove(g.moves[0], lines, after({ cp: -28 }), undefined, { inBook: true }).label).toBe('book');
  });
  it('still reports real errors', () => {
    const top = pos(['d2d4', { cp: 30 }], ['c2c4', { cp: 28 }]);
    expect(reviewMove(g.moves[0], top, after({ cp: 300 }), undefined, { inBook: true }).label).toBe('blunder');
  });
  const long = parsePgn('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6');
  const key = (ply: number) => long.fens[ply].split(' ').slice(0, 3).join(' ');
  it('keeps going across a short gap in the data', () => {
    const info = bookInfo(long, { [key(1)]: 'First', [key(3)]: 'Second' });
    expect(info.inBook).toEqual([true, true, true, false, false, false, false, false]);
    expect(info.names).toEqual([undefined, 'First', 'First', 'Second', 'Second', 'Second', 'Second', 'Second', 'Second']);
  });
  it('stops for good after a long gap, though the name can still update', () => {
    const info = bookInfo(long, { [key(1)]: 'First', [key(6)]: 'Transposed' });
    expect(info.inBook).toEqual([true, false, false, false, false, false, false, false]);
    expect(info.names[6]).toBe('Transposed');
  });
});

describe('formatScore', () => {
  const fen = parsePgn('1. e4').fens[0];
  it('shows zero without a sign', () => { expect(formatScore(fen, after({ cp: -3 }))).toBe('0.0'); });
  it('shows scores from White\'s view', () => {
    expect(formatScore(fen, after({ cp: 120 }))).toBe('+1.2');
    expect(formatScore(parsePgn('1. e4').fens[1], after({ cp: 120 }))).toBe('-1.2');
  });
});

describe('gamePhase', () => {
  it('starts in the opening', () => { expect(gamePhase(parsePgn('1. e4').fens[0])).toBe('opening'); });
  it('becomes the middlegame after move 10', () => { expect(gamePhase('r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2N1PN2/PP2BPPP/R1BQ1RK1 w - - 0 11')).toBe('middlegame'); });
  it('is the endgame with few pieces, at any move', () => {
    expect(gamePhase('8/5pk1/6p1/8/8/6P1/r4PK1/3R4 w - - 0 5')).toBe('endgame');
    expect(gamePhase('4k3/8/8/8/8/8/8/4K2R w K - 0 60')).toBe('endgame');
  });
});

describe('explainMove', () => {
  const review = (r: Partial<MoveReview>): MoveReview => ({ label: 'blunder', loss: 30, accuracy: 10, bestMove: 'a1a1', isBest: false, ...r });
  const withReply = (reply: string, score: Score): PositionAnalysis => ({ lines: [{ move: reply, score, pv: [reply] }], score });

  it('names a checkmate', () => {
    const g = parsePgn('1. f3 e5 2. g4 Qh4#');
    expect(explainMove(g.moves[3], pos(['d8h4', { mate: 1 }]), { lines: [], terminal: true, score: { mate: 0 } }, review({ label: 'best' }))).toBe('Checkmate.');
  });
  it('warns when a move allows mate', () => {
    const g = parsePgn('1. f3 e5 2. g4');
    expect(explainMove(g.moves[2], pos(['b1c3', { cp: -20 }]), withReply('d8h4', { mate: 1 }), review({}))).toBe('This allows mate in 1.');
  });
  it('says when a mate was missed', () => {
    const g = parsePgn('1. f3 e5 2. g4 d6');
    expect(explainMove(g.moves[3], pos(['d8h4', { mate: 1 }]), withReply('b1c3', { cp: -300 }), review({}))).toBe('This misses mate in 1, starting with Qh4#.');
  });
  it('names material left to be taken', () => {
    const g = parsePgn('1. e4 d5 2. Qg4');
    // Bc8 takes the undefended queen on g4.
    expect(explainMove(g.moves[2], pos(['e4d5', { cp: 50 }]), withReply('c8g4', { cp: 800 }), review({}))).toBe('Bxg4 wins the queen on g4.');
  });
  it('does not call an even trade lost material', () => {
    const g = parsePgn('1. e4 d5 2. exd5');
    const text = explainMove(g.moves[2], pos(['b1c3', { cp: 400 }]), withReply('d8d5', { cp: 0 }), review({}));
    expect(text).not.toMatch(/wins the/);
  });
  it('names a capture that was missed', () => {
    // After 2. Qg4 the queen hangs, and Black plays 2...a6 instead of taking it.
    const g = parsePgn('1. e4 d5 2. Qg4 a6');
    const text = explainMove(g.moves[3], pos(['c8g4', { cp: 800 }]), withReply('g4d7', { cp: -10 }), review({}));
    expect(text).toBe('This misses Bxg4, which wins the queen.');
  });
  it('does not say a recapture wins a piece', () => {
    const g = parsePgn('1. e4 d5 2. exd5 Qxd5');
    const r = review({ label: 'best', isBest: true });
    expect(explainMove(g.moves[3], pos(['d8d5', { cp: 0 }], ['g8f6', { cp: -5 }]), withReply('b1c3', { cp: 0 }), r, g.moves[2])).toBeNull();
  });
  it('says when a free capture wins a piece', () => {
    const g = parsePgn('1. e4 d5 2. Qg4 Bxg4');
    const r = review({ label: 'best', isBest: true });
    expect(explainMove(g.moves[3], pos(['c8g4', { cp: 800 }], ['g8f6', { cp: 100 }]), withReply('h2h3', { cp: -800 }), r, g.moves[2])).toBe('Wins the queen.');
  });
  const morphy = parsePgn('1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+');
  const sacrifice = morphy.moves.at(-1)!;
  const brilliant = review({ label: 'brilliant', isBest: true, sacrificed: 'q' });
  it('describes a sacrifice that really mates', () => {
    const top = { move: 'b3b8', score: { mate: 2 }, pv: ['b3b8', 'd7b8', 'd1d8'] };
    expect(explainMove(sacrifice, { lines: [top], score: top.score }, withReply('d7b8', { mate: -1 }), brilliant)).toBe('Sacrifices the queen to force mate in 2.');
  });
  it('does not claim a mate the line does not reach', () => {
    const top = { move: 'b3b8', score: { mate: 2 }, pv: ['b3b8'] };
    expect(explainMove(sacrifice, { lines: [top], score: top.score }, withReply('d7b8', { mate: -1 }), brilliant)).toBe('A sound sacrifice of the queen.');
  });
  it('does not claim mate is allowed unless the line reaches it', () => {
    const g = parsePgn('1. f3 e5 2. g4');
    expect(explainMove(g.moves[2], pos(['b1c3', { cp: -20 }]), withReply('b8c6', { mate: 3 }), review({}))).not.toMatch(/mate/);
  });
  it('stays quiet about ordinary good moves', () => {
    const g = parsePgn('1. e4');
    expect(explainMove(g.moves[0], pos(['e2e4', { cp: 30 }], ['d2d4', { cp: 28 }]), withReply('e7e5', { cp: -30 }), review({ label: 'best', isBest: true }))).toBeNull();
    expect(explainMove(g.moves[0], pos(['e2e4', { cp: 30 }]), withReply('e7e5', { cp: -30 }), review({ label: 'book' }))).toBeNull();
  });
});

describe('detectTactic', () => {
  const line = (pv: string[], score: Score = { cp: 500 }) => ({ move: pv[0], score, pv });
  it('finds a fork', () => {
    expect(detectTactic('r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1', line(['d5c7', 'e8d7', 'c7a8']))).toEqual({ kind: 'fork', san: 'Nc7+' });
  });
  it('finds a pin', () => {
    const t = detectTactic('4k3/p7/2n5/8/3P4/8/8/4KB2 w - - 0 1', line(['f1b5', 'e8d7', 'd4d5', 'a7a6', 'd5c6', 'd7c6']));
    expect(t).toEqual({ kind: 'pin', san: 'Bb5' });
  });
  it('finds a skewer', () => {
    expect(detectTactic('q3k3/8/8/8/8/8/8/4K2R w K - 0 1', line(['h1h8', 'e8d7', 'h8a8']))).toEqual({ kind: 'skewer', san: 'Rh8+' });
  });
  it('finds a discovered attack', () => {
    expect(detectTactic('8/4q3/8/7k/8/8/4N3/4R1K1 w - - 0 1', line(['e2g3', 'h5g5', 'e1e7']))).toEqual({ kind: 'discovered', san: 'Ng3+' });
  });
  it('finds a back-rank mate', () => {
    expect(detectTactic('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1', line(['a1a8'], { mate: 1 }))).toEqual({ kind: 'backRank', san: 'Ra8#' });
  });
  it('separates other mates from back-rank ones', () => {
    const g = parsePgn('1. f3 e5 2. g4');
    expect(detectTactic(g.fens[3], line(['d8h4'], { mate: 1 }))).toEqual({ kind: 'mate', san: 'Qh4#' });
  });
  it('finds free material', () => {
    expect(detectTactic('4k3/8/8/3q4/8/1B6/8/4K3 w - - 0 1', line(['b3d5']))).toEqual({ kind: 'hanging', san: 'Bxd5' });
  });
  it('does not call a fair trade free material', () => {
    expect(detectTactic('4k3/2p5/3p4/8/8/8/8/3RK3 w - - 0 1', line(['d1d6', 'c7d6']))).toBeNull();
  });
  it('ignores a pattern when the line wins no material', () => {
    expect(detectTactic('r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1', line(['d5e3', 'a8a1', 'e1e2']))).toBeNull();
  });
  it('does not name a pattern when the material is won some other way', () => {
    // Rh8+ lines up the king and queen, but the line wins the loose knight on a5 with a different move.
    expect(detectTactic('q3k3/8/8/n7/8/8/8/R3K2R w K - 0 1', line(['h1h8', 'e8d7', 'a1a5', 'a8h8']))?.kind).not.toBe('skewer');
  });
  it('does not call it a fork when a different piece makes the capture', () => {
    expect(detectTactic('r3k3/8/8/3N4/8/8/8/R3K3 w - - 0 1', line(['d5c7', 'e8d7', 'a1a8']))).toBeNull();
  });
  it('finds a pin to the queen', () => {
    expect(detectTactic('3qk3/8/3n4/8/2P5/8/8/R3K3 w - - 0 1', line(['a1d1', 'e8f7', 'c4c5', 'f7e7', 'c5d6', 'e7f7']))).toEqual({ kind: 'pin', san: 'Rd1' });
  });
  it('does not call it a skewer unless the front piece moves away', () => {
    // The king steps aside here, then a different piece takes the queen.
    expect(detectTactic('q3k3/8/8/8/8/8/8/R3K2R w K - 0 1', line(['h1h8', 'e8d7', 'a1a8']))).toBeNull();
  });
  it('does not call it a discovered attack unless the uncovered piece captures', () => {
    expect(detectTactic('8/4q3/8/7k/5B2/8/4N3/4R1K1 w - - 0 1', line(['e2g3', 'h5g5', 'f4g5']))?.kind).not.toBe('discovered');
  });
  it('does not claim a mate that the line does not reach', () => {
    expect(detectTactic('6k1/5ppp/8/8/8/8/8/R3K3 w - - 0 1', line(['a1a2'], { mate: 3 }))).toBeNull();
  });
  it('does not call two pieces on a line a pin when nothing is won', () => {
    expect(detectTactic('4k3/8/2n5/8/8/8/8/4KB2 w - - 0 1', line(['f1b5', 'e8d7', 'e1e2']))).toBeNull();
  });
});

describe('buildReport', () => {
  const review = (r: Partial<MoveReview>): MoveReview => ({ label: 'best', loss: 0, accuracy: 100, bestMove: 'a1a1', isBest: true, ...r });
  // White leaves the queen on g4 to be taken, and Black doesn't take it.
  const g = parsePgn('1. e4 d5 2. Qg4 a6 3. Nc3 *');
  const analysis = (pv: string[], score: Score): PositionAnalysis => ({ lines: [{ move: pv[0], score, pv }], score });
  const analyses = [
    analysis(['e2e4'], { cp: 30 }), analysis(['d7d5'], { cp: -30 }), analysis(['e4d5'], { cp: 50 }),
    analysis(['c8g4'], { cp: 900 }), analysis(['g4d7'], { cp: 800 }), analysis(['g8f6'], { cp: -600 }),
  ];
  const book = { names: ['', 'King\'s Pawn Game', 'Scandinavian Defense', 'Scandinavian Defense', 'Scandinavian Defense', 'Scandinavian Defense'], inBook: [true, true, false, false, false] };
  const reviews = [
    review({}), review({}),
    review({ label: 'blunder', loss: 40, accuracy: 20, isBest: false }),
    review({ label: 'miss', loss: 30, accuracy: 30, isBest: false }),
    review({}),
  ];
  it('names the allowed tactic for one side', () => {
    const r = buildReport(g, reviews, analyses, book, 'w');
    expect(r.errors).toBe(1);
    expect(r.findings[0]).toMatchObject({ id: 'allowed-hanging', moments: [{ ply: 3, label: '2. Qg4', show: 'allowed' }] });
  });
  it('reports the other side separately, as a missed chance', () => {
    const r = buildReport(g, reviews, analyses, book, 'b');
    expect(r.errors).toBe(1);
    expect(r.findings[0]).toMatchObject({ id: 'missed-hanging', moments: [{ ply: 4, label: '2... a6', show: 'missed' }] });
  });
  it('puts the costliest finding first', () => {
    const many = buildReport(g, [review({ label: 'inaccuracy', loss: 6, isBest: false }), review({}), ...reviews.slice(2)], analyses, book, 'w');
    expect(many.findings[0].cost).toBeGreaterThan(many.findings[1].cost);
  });
  it('names the opening', () => {
    expect(buildReport(g, reviews, analyses, book, 'w').opening?.name).toBe('Scandinavian Defense');
  });
  it('has no weakest phase when a game is too short to tell', () => {
    expect(buildReport(g, reviews, analyses, book, 'w').weakestPhase).toBeNull();
  });
  it('names the weakest and strongest phases when the gap is clear', () => {
    const long = parsePgn('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 10. Qb3 Nce7 11. O-O O-O 12. Rfe1 c6 13. a4 Qb6 14. Qa3 Re8');
    const scores = long.fens.map((): PositionAnalysis => analysis(['a1a1'], { cp: 0 }));
    const mixed = long.moves.map((m, i) => review(i < 20 ? { accuracy: 60 } : { accuracy: 99 }));
    const r = buildReport(long, mixed, scores, { names: [], inBook: [] }, 'w');
    expect(r.weakestPhase).toBe('opening');
    expect(r.strengths.join()).toMatch(/Strong middlegame/);
  });
  it('has nothing to fix in a clean game', () => {
    const r = buildReport(g, g.moves.map(() => review({})), analyses, book, 'w');
    expect(r.errors).toBe(0);
    expect(r.findings).toEqual([]);
  });
});
