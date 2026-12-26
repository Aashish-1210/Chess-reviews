import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import { Chess } from 'chess.js';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import './style.css';
import { parsePgn, expandLine, PgnError, type Game, type LineMove } from './pgn';
import { LABELS, PHASES, formatScore, gamePhase, reviewMove, terminalAnalysis, whiteWinPercent, type Label, type MoveReview, type Phase, type PositionAnalysis } from './classify';
import { EnginePool, LiveEngine, type Job } from './engine';
import { playBlast } from './effects';
import { explainMove } from './explain';
import { bookInfo, loadOpenings, type BookInfo } from './openings';
import { getPref, setPref } from './prefs';
import { buildReport, phaseTip, type Moment, type Report } from './report';
import { deleteGame, exportText, findGame, gameKey, importText, listGames, saveGame, type SavedGame } from './library';
import { PAWN_SVG, moodForLabel, type Mood } from './coach';
import { isMuted, playLabelSound, playMoveSound, setMuted } from './sound';

const BADGE: Record<Label, { icon: string; name: string; phrase: string }> = {
  book: { icon: '≡', name: 'Book', phrase: 'is a book move' },
  brilliant: { icon: '!!', name: 'Brilliant', phrase: 'is brilliant' },
  great: { icon: '!', name: 'Great', phrase: 'is a great move' },
  best: { icon: '♛', name: 'Best', phrase: 'is the best move' },
  star: { icon: '★', name: 'Star', phrase: 'is a star move' },
  good: { icon: '✓', name: 'Good', phrase: 'is a good move' },
  inaccuracy: { icon: '?!', name: 'Inaccuracy', phrase: 'is an inaccuracy' },
  mistake: { icon: '?', name: 'Mistake', phrase: 'is a mistake' },
  miss: { icon: '✕', name: 'Miss', phrase: 'is a missed chance' },
  blunder: { icon: '??', name: 'Blunder', phrase: 'is a blunder' },
};

/** Labels marked with a dot on the evaluation graph. */
const GRAPH_LABELS: Label[] = ['brilliant', 'great', 'mistake', 'miss', 'blunder'];
/** Too common to be worth stepping through one at a time. */
const NOT_STEPPABLE: Label[] = ['good'];
const PHASE_NAMES: Record<Phase, string> = { opening: 'Opening', middlegame: 'Middlegame', endgame: 'Endgame' };
/** How hard the engine looks at a position you've reached yourself. */
const EXPLORE_NODES = 400000;

const SAMPLE_PGN = `[Event "Casual game"]
[Site "Paris"]
[Date "1858.??.??"]
[White "Paul Morphy"]
[Black "Duke Karl and Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7
8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7
14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0`;

/** Small DOM helper. Text always goes through textContent, so PGN contents can't inject markup. */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: { class?: string; text?: string; title?: string; onclick?: () => void; disabled?: boolean; attrs?: Record<string, string> } = {},
  ...kids: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text != null) el.textContent = props.text;
  if (props.title) el.title = props.title;
  if (props.onclick) el.addEventListener('click', props.onclick);
  if (props.disabled && 'disabled' in el) (el as HTMLButtonElement).disabled = true;
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  for (const kid of kids) if (kid != null) el.append(kid);
  return el;
}

function badge(label: Label, extra = '') {
  return h('span', { class: `badge badge-${label} ${extra}`, text: BADGE[label].icon, title: BADGE[label].name, attrs: { 'data-label': label } });
}

type Side = 'white' | 'black';
type SquarePair = { from: string; to: string };

interface LineView { basePly: number; moves: LineMove[]; idx: number; isAlternative: boolean }

/** Moves you're trying out yourself, starting from wherever the board was. */
interface ExploreView {
  baseFen: string;
  baseLast?: SquarePair;
  moves: LineMove[];
  idx: number;
  analyses: Map<string, PositionAnalysis>;
}

interface State {
  game: Game;
  /** The text the game came from, which is what gets saved. */
  pgn: string;
  nodes: number;
  book: BookInfo;
  analyses: (PositionAnalysis | undefined)[];
  reviews: (MoveReview | undefined)[];
  done: number;
  total: number;
  ply: number;
  line: LineView | null;
  explore: ExploreView | null;
  /** The side being reviewed. It sets the board's orientation and which moves the categories step through. */
  playAs: Side;
  autoplay: boolean;
  tab: 'review' | 'improve';
  /** Reports already worked out for a finished analysis, by side. */
  reports: Partial<Record<Side, Report>>;
  /** The moment last opened from the Improve tab. */
  moment: Moment | null;
  error: string | null;
  /** Whether this game is stored on the device, once analysis has finished. */
  saved: 'yes' | 'failed' | null;
  pool: EnginePool;
  live: LiveEngine | null;
}

const app = document.getElementById('app')!;
let state: State | null = null;
let ground: Api | null = null;
let resizeObserver: ResizeObserver | null = null;
let autoplayTimer: ReturnType<typeof setTimeout> | undefined;
let autoplayDelay = Number(getPref('autoplayDelay')) || 1000;

// ---------- Home screen ----------

function showHome(error = '', pgn = '') {
  stopAutoplay();
  state?.pool.stop();
  state?.live?.stop();
  state = null;
  ground?.destroy();
  ground = null;
  resizeObserver?.disconnect();

  const input = h('textarea', { class: 'pgn-input', attrs: { placeholder: '[White "You"]\n[Black "Opponent"]\n\n1. e4 e5 2. Nf3 Nc6 ...', 'aria-label': 'PGN', spellcheck: 'false' } });
  input.value = pgn;
  const username = h('input', { class: 'username', attrs: { id: 'username', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Optional', 'aria-label': 'Your username' } });
  username.value = getPref('username') ?? '';
  const depth = h('select', { attrs: { 'aria-label': 'Analysis strength', id: 'strength' } },
    h('option', { text: 'Fast', attrs: { value: '100000' } }),
    h('option', { text: 'Standard', attrs: { value: '300000', selected: '' } }),
    h('option', { text: 'Deep (slower)', attrs: { value: '1000000' } }));
  let starting = false;
  const start = async () => {
    if (starting) return;
    starting = true;
    setPref('username', username.value.trim());
    try {
      await openGame(input.value, Number(depth.value));
    } catch (e) {
      if (e instanceof PgnError) showHome(e.message, input.value); else throw e;
    }
  };
  app.replaceChildren(h('main', { class: 'home' },
    h('h1', { text: 'PGN Review' }),
    h('p', { class: 'lead', text: 'Unlimited chess game reviews. Paste a PGN and Stockfish analyses it right here on your device.' }),
    input,
    error ? h('p', { class: 'error', text: error, attrs: { role: 'alert' } }) : null,
    h('div', { class: 'home-actions' },
      h('button', { class: 'primary', text: 'Review game', onclick: () => void start(), attrs: { id: 'analyse' } }),
      h('label', { class: 'field' }, 'Your username ', username),
      h('label', { class: 'field' }, 'Strength ', depth),
      h('button', { class: 'ghost', text: 'Use a sample game', onclick: () => { input.value = SAMPLE_PGN; }, attrs: { id: 'sample' } })),
    h('p', { class: 'muted', text: 'Enter your username once and the review opens from your side of the board. It stays on this device.' }),
    savedGamesSection(),
    footer()));
  input.focus();
}

/** Opens a game, reusing a saved analysis when it's at least as strong as the one asked for. */
async function openGame(pgn: string, nodes: number) {
  const game = parsePgn(pgn);
  // Without the opening data, the review still works, just with no book moves.
  const book = await loadOpenings().catch(() => ({}));
  const saved = await findGame(gameKey(game)).catch(() => undefined);
  const reusable = saved && saved.nodes >= nodes && saved.analyses.length === game.fens.length ? saved : undefined;
  startReview(game, bookInfo(game, book), pgn, reusable?.nodes ?? nodes, reusable?.analyses);
}

function savedGamesSection() {
  const section = h('section', { class: 'saved', attrs: { id: 'saved-games' } });
  const refresh = (note = '') => {
    listGames().then((games) => renderSavedGames(section, games, refresh, note))
      .catch(() => section.replaceChildren(h('p', { class: 'muted', text: "Saved games aren't available in this browser mode." })));
  };
  refresh();
  return section;
}

function renderSavedGames(section: HTMLElement, games: SavedGame[], refresh: (note?: string) => void, note: string) {
  const file = h('input', { attrs: { type: 'file', accept: '.json,application/json', hidden: '', id: 'import-file', 'aria-label': 'Backup file to import' } });
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    try {
      const { added, skipped } = await importText(await chosen.text());
      refresh(`Imported ${added} ${added === 1 ? 'game' : 'games'}${skipped ? `, skipped ${skipped} that didn't check out` : ''}.`);
    } catch (e) {
      refresh(e instanceof Error ? e.message : 'That file could not be imported.');
    }
  });
  const exportAll = () => {
    const url = URL.createObjectURL(new Blob([exportText(games)], { type: 'application/json' }));
    const link = h('a', { attrs: { href: url, download: `pgn-review-games-${new Date().toISOString().slice(0, 10)}.json` } });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const row = (g: SavedGame) => {
    const remove = h('button', { class: 'ghost small', text: 'Delete', attrs: { 'data-delete': g.key } });
    // A second click confirms, as a deleted game has to be analysed all over again.
    let armed = false;
    remove.addEventListener('click', () => {
      if (armed) { void deleteGame(g.key).then(() => refresh()); return; }
      armed = true;
      remove.textContent = 'Really delete?';
    });
    return h('div', { class: 'saved-row', attrs: { 'data-saved-game': g.white } },
      h('button', { class: 'saved-open', title: 'Open this review', onclick: () => void openGame(g.pgn, g.nodes) },
        h('strong', { text: `${g.white} vs ${g.black}` }),
        h('span', { class: 'muted', text: `${g.result ? `${g.result} · ` : ''}${Math.ceil(g.moves / 2)} moves · ${new Date(g.savedAt).toLocaleDateString()}` })),
      remove);
  };
  section.replaceChildren(
    h('div', { class: 'saved-head' },
      h('h2', { text: 'Saved games' }),
      h('div', { class: 'saved-actions' },
        h('button', { class: 'ghost small', text: 'Export backup', disabled: !games.length, onclick: exportAll, attrs: { id: 'export' } }),
        h('button', { class: 'ghost small', text: 'Import backup', onclick: () => file.click(), attrs: { id: 'import' } }),
        file)),
    note ? h('p', { class: 'muted', text: note, attrs: { id: 'saved-note' } }) : '',
    games.length
      ? h('div', { class: 'saved-list' }, ...games.map(row))
      : h('p', { class: 'muted', text: 'Reviews are saved here automatically when they finish. They stay on this device and browser, so use Export backup to keep a copy.' }));
}

const footer = () => h('footer', {},
  'Powered by ', h('a', { text: 'Stockfish', attrs: { href: 'https://stockfishchess.org', target: '_blank', rel: 'noopener' } }),
  '. Free software under the GPLv3',
  __SOURCE_URL__ ? h('span', {}, ' (', h('a', { text: 'source code', attrs: { href: __SOURCE_URL__, target: '_blank', rel: 'noopener', id: 'source-link' } }), ')') : '',
  '. Move labels and accuracy use this app\'s own formula.');

/** The side matching the saved username, or White when it matches neither player. */
function sideForUsername(game: Game): Side {
  const name = (getPref('username') ?? '').trim().toLowerCase();
  if (name && game.headers.Black?.trim().toLowerCase() === name) return 'black';
  return 'white';
}

// ---------- Review ----------

function startReview(game: Game, book: BookInfo, pgn: string, nodes: number, savedAnalyses?: PositionAnalysis[]) {
  const n = game.moves.length;
  const analyses: (PositionAnalysis | undefined)[] = new Array(n + 1).fill(undefined);
  const pool = new EnginePool(showEngineError);
  state = { game, book, pgn, nodes, analyses, reviews: new Array(n).fill(undefined), done: 0, total: n + 1, ply: 0, line: null, explore: null, playAs: sideForUsername(game), autoplay: false, tab: 'review', reports: {}, moment: null, error: null, saved: null, pool, live: null };
  buildReviewScreen();

  if (savedAnalyses) {
    const s = state;
    savedAnalyses.forEach((a, i) => { s.analyses[i] = a; });
    s.done = s.total;
    s.saved = 'yes';
    s.reviews.forEach((_, m) => updateReview(s, m));
    render();
    return;
  }
  render();
  const jobs: Job[] = [];
  game.fens.forEach((fen, i) => {
    const terminal = terminalAnalysis(fen);
    if (terminal) record(i, terminal);
    else jobs.push({ index: i, startFen: game.startFen, moves: game.moves.slice(0, i).map((m) => m.uci), nodes });
  });
  void pool.run(jobs, record);
}

function showEngineError(message: string) {
  if (!state) return;
  state.error = message;
  renderPanel();
}

function updateReview(s: State, m: number) {
  const before = s.analyses[m], after = s.analyses[m + 1];
  if (m >= 0 && m < s.game.moves.length && before && after)
    s.reviews[m] = reviewMove(s.game.moves[m], before, after, s.game.moves[m - 1], { prevBefore: s.analyses[m - 1], inBook: s.book.inBook[m] });
}

function record(i: number, a: PositionAnalysis) {
  const s = state;
  if (!s) return;
  s.analyses[i] = a;
  s.done++;
  // A move's review also depends on the position before the opponent's last move, hence i + 1.
  for (const m of [i - 1, i, i + 1]) updateReview(s, m);
  if (s.done === s.total && !s.error) {
    saveGame(s.game, s.pgn, s.nodes, s.analyses as PositionAnalysis[])
      .then(() => { s.saved = 'yes'; })
      .catch(() => { s.saved = 'failed'; })
      .finally(() => { if (state === s) renderWhenSafe(); });
  }
  renderWhenSafe();
}

// Rebuilding the screen mid-press would swallow the click or drop a dragged piece, so wait for the press to finish.
function renderWhenSafe() {
  if (pointerDown) renderPending = true;
  else render();
}

let pointerDown = false;
let renderPending = false;
document.addEventListener('pointerdown', () => { pointerDown = true; });
const releasePointer = () => {
  pointerDown = false;
  // Runs after the click event that follows this release.
  setTimeout(() => {
    if (renderPending && !pointerDown) { renderPending = false; render(); }
  }, 0);
};
document.addEventListener('pointerup', releasePointer);
document.addEventListener('pointercancel', releasePointer);

function buildReviewScreen() {
  const s = state!;
  const speed = h('select', { class: 'speed', title: 'Autoplay speed', attrs: { id: 'speed', 'aria-label': 'Autoplay speed' } },
    ...[[2000, 'Slow'], [1000, 'Normal'], [500, 'Fast']].map(([ms, name]) => {
      const option = h('option', { text: String(name), attrs: { value: String(ms) } });
      option.selected = ms === autoplayDelay;
      return option;
    }));
  speed.addEventListener('change', () => {
    autoplayDelay = Number(speed.value);
    setPref('autoplayDelay', speed.value);
    speed.blur(); // So the arrow keys go back to moving through the game.
  });
  app.replaceChildren(h('div', { class: 'review' },
    h('section', { class: 'board-side' },
      h('div', { class: 'player', attrs: { id: 'player-top' } }),
      h('div', { class: 'board-row' },
        h('div', { class: 'evalbar', attrs: { id: 'evalbar' } }, h('div', { class: 'evalfill' }), h('span', { class: 'evaltext' })),
        h('div', { class: 'board-wrap' }, h('div', { class: 'board', attrs: { id: 'board' } }), h('div', { class: 'fx', attrs: { id: 'fx' } }), h('div', { class: 'overlay', attrs: { id: 'overlay' } }))),
      h('div', { class: 'player', attrs: { id: 'player-bottom' } }),
      h('div', { class: 'controls' },
        h('button', { text: '⏮', title: 'First move', onclick: () => userGo('first'), attrs: { id: 'first', 'aria-label': 'First move' } }),
        h('button', { text: '◀', title: 'Previous (left arrow)', onclick: () => userGo('prev'), attrs: { id: 'prev', 'aria-label': 'Previous move' } }),
        h('button', { text: '▶', title: 'Next (right arrow)', onclick: () => userGo('next'), attrs: { id: 'next', 'aria-label': 'Next move' } }),
        h('button', { text: '⏭', title: 'Last move', onclick: () => userGo('last'), attrs: { id: 'last', 'aria-label': 'Last move' } }),
        h('button', { class: 'autoplay-btn', text: 'Autoplay', title: 'Play through the moves (space bar)', onclick: toggleAutoplay, attrs: { id: 'autoplay' } }),
        speed,
        h('button', { class: 'best-btn', text: 'Best move', title: 'Show the best next move from this position', onclick: toggleBest, attrs: { id: 'best' } }),
        h('button', { title: 'Sound on or off', onclick: toggleSound, attrs: { id: 'sound' } }))),
    h('aside', { class: 'panel', attrs: { id: 'panel' } },
      h('div', { class: 'panel-head', attrs: { id: 'panel-head' } }),
      h('div', { class: 'coach', attrs: { id: 'coach', 'data-mood': 'idle' } },
        h('div', { class: 'pawn', attrs: { id: 'pawn', role: 'img', 'aria-label': 'Pawn coach' } }),
        h('div', { class: 'coach-bubble', attrs: { id: 'coach-bubble', 'aria-live': 'polite' } })),
      h('div', { class: 'panel-body', attrs: { id: 'panel-body' } }))));
  document.getElementById('pawn')!.innerHTML = PAWN_SVG;
  coachKey = '';

  const boardEl = document.getElementById('board')!;
  ground = Chessground(boardEl, {
    fen: s.game.startFen, coordinates: true,
    animation: { enabled: true, duration: 180 },
    drawable: { enabled: false, visible: true },
    highlight: { lastMove: true, check: true },
    premovable: { enabled: false },
    movable: { free: false, showDests: true, events: { after: onBoardMove } },
  });
  resizeObserver = new ResizeObserver(() => requestAnimationFrame(() => ground?.redrawAll()));
  resizeObserver.observe(boardEl);
}

/** A square's column and row as displayed, counted from the top left. */
function displaySquare(square: string, playAs: Side) {
  const file = square.charCodeAt(0) - 97, rank = Number(square[1]) - 1;
  return playAs === 'white' ? { x: file, y: 7 - rank } : { x: 7 - file, y: rank };
}

const clearBlasts = () => document.getElementById('fx')?.replaceChildren();

/** Plays the sound and blast for the game move just arrived at. */
function announceCurrentMove() {
  const s = state!;
  const move = s.game.moves[s.ply - 1];
  if (!move) return;
  playMoveSound(move.san);
  const review = s.reviews[s.ply - 1];
  if (!review) return;
  playLabelSound(review.label);
  const { x, y } = displaySquare(move.to, s.playAs);
  playBlast(document.getElementById('fx')!, review.label, x, y);
}

function setPlayAs(side: Side) {
  clearBlasts();
  state!.playAs = side;
  render();
  document.querySelector<HTMLElement>(`[data-play-as="${side}"]`)?.focus();
}

function toggleSound() {
  setMuted(!isMuted());
  render();
}

type Direction = 'first' | 'prev' | 'next' | 'last';

/** Moves along whichever sequence is on the board: your own moves, an engine line, or the game. */
function go(where: Direction) {
  const s = state;
  if (!s) return;
  clearBlasts();
  const target = (current: number, last: number) =>
    where === 'first' ? 0 : where === 'last' ? last : Math.max(0, Math.min(last, current + (where === 'next' ? 1 : -1)));
  const side = s.explore ?? s.line;
  if (side) {
    const from = side.idx;
    side.idx = target(from, side.moves.length);
    // Going forward "plays" a move. Stepping back only undoes it, so it stays silent.
    if (side.idx > from) playMoveSound(side.moves[side.idx - 1].san);
    if (s.explore) requestExploreAnalysis();
    render();
    return;
  }
  const from = s.ply;
  s.ply = target(from, s.game.moves.length);
  render();
  if (s.ply > from) announceCurrentMove();
}

function userGo(where: Direction) {
  stopAutoplay();
  go(where);
}

function openLine(basePly: number, isAlternative: boolean) {
  const s = state!;
  const a = s.analyses[basePly];
  if (!a?.lines.length) return;
  clearBlasts();
  stopAutoplay();
  s.line = { basePly, moves: expandLine(s.game.fens[basePly], a.lines[0].pv), idx: 0, isAlternative };
  render();
}

function backToGame() {
  const s = state!;
  clearBlasts();
  stopAutoplay();
  s.line = null;
  s.explore = null;
  s.live?.cancel();
  render();
}

function toggleBest() {
  const s = state!;
  if (s.line || s.explore) backToGame(); else openLine(s.ply, false);
}

function jump(ply: number) {
  const s = state!;
  clearBlasts();
  stopAutoplay();
  s.ply = ply;
  s.line = null;
  s.explore = null;
  s.live?.cancel();
  render();
  announceCurrentMove();
}

/** Goes to the selected side's next move with this label, wrapping round to the first. */
function nextOfLabel(label: Label) {
  const s = state!;
  const color = s.playAs[0];
  const plies = s.reviews.flatMap((r, i) => (r?.label === label && s.game.moves[i].color === color ? [i + 1] : []));
  if (!plies.length) return;
  jump(plies.find((p) => p > s.ply) ?? plies[0]);
  // Rendering replaced the button, so keep focus on it for keyboard users.
  document.querySelector<HTMLElement>(`[data-category="${label}"]`)?.focus();
}

// ---------- Autoplay ----------

function atEnd(s: State) {
  const side = s.explore ?? s.line;
  return side ? side.idx >= side.moves.length : s.ply >= s.game.moves.length;
}

function stopAutoplay() {
  clearTimeout(autoplayTimer);
  if (state?.autoplay) {
    state.autoplay = false;
    renderControls();
  }
}

function autoplayStep() {
  const s = state;
  if (!s?.autoplay) return;
  go('next');
  if (atEnd(s)) stopAutoplay();
  else autoplayTimer = setTimeout(autoplayStep, autoplayDelay);
}

function toggleAutoplay() {
  const s = state!;
  if (s.autoplay) { stopAutoplay(); return; }
  // Pressing play at the end starts again from the beginning.
  if (atEnd(s)) go('first');
  s.autoplay = true;
  autoplayStep();
  renderControls();
}

// ---------- Trying your own moves ----------

function legalDests(fen: string) {
  const dests = new Map<Key, Key[]>();
  for (const m of new Chess(fen).moves({ verbose: true })) {
    const list = dests.get(m.from as Key);
    if (list) list.push(m.to as Key); else dests.set(m.from as Key, [m.to as Key]);
  }
  return dests;
}

function onBoardMove(orig: Key, dest: Key) {
  const s = state;
  if (!s) return;
  stopAutoplay();
  clearBlasts();
  const current = currentView(s);
  const piece = new Chess(current.fen).get(orig as Parameters<Chess['get']>[0]);
  // Promotion always makes a queen, which keeps trying out moves quick.
  const promotes = piece?.type === 'p' && (dest[1] === '1' || dest[1] === '8');
  const uci = orig + dest + (promotes ? 'q' : '');

  // Playing the move the game continued with just carries on through the game.
  if (!s.line && !s.explore && s.game.moves[s.ply]?.uci === uci) { go('next'); return; }

  const move = expandLine(current.fen, [uci])[0];
  if (!move) { render(); return; }
  if (!s.explore) {
    s.explore = { baseFen: current.fen, baseLast: current.last, moves: [], idx: 0, analyses: new Map() };
    s.line = null;
  }
  s.explore.moves = s.explore.moves.slice(0, s.explore.idx);
  s.explore.moves.push(move);
  s.explore.idx++;
  playMoveSound(move.san);
  requestExploreAnalysis();
  render();
}

function exploreFen(explore: ExploreView) {
  return explore.moves[explore.idx - 1]?.fen ?? explore.baseFen;
}

function requestExploreAnalysis() {
  const s = state!;
  const explore = s.explore;
  if (!explore) return;
  const fen = exploreFen(explore);
  if (explore.analyses.has(fen)) { s.live?.cancel(); return; }
  const terminal = terminalAnalysis(fen);
  if (terminal) { explore.analyses.set(fen, terminal); s.live?.cancel(); return; }
  s.live ??= new LiveEngine(EXPLORE_NODES, showEngineError);
  s.live.request(fen, (a) => {
    explore.analyses.set(fen, a);
    if (state === s && s.explore === explore) renderWhenSafe();
  });
}

// ---------- Rendering ----------

function render() {
  if (!state) return;
  renderBoard();
  renderControls();
  renderPanel();
}

interface View {
  fen: string;
  last?: SquarePair;
  arrow?: SquarePair;
  /** The position and analysis behind the evaluation bar. */
  evalFen: string;
  evalAnalysis?: PositionAnalysis;
  /** Move whose label shows on the board, if any. */
  labelledPly?: number;
}

function currentView(s: State): View {
  const { game, line, explore } = s;
  if (explore) {
    const played = explore.moves[explore.idx - 1];
    const fen = played?.fen ?? explore.baseFen;
    const a = explore.analyses.get(fen);
    const next = a?.lines[0]?.move;
    return { fen, last: played ?? explore.baseLast, arrow: next ? { from: next.slice(0, 2), to: next.slice(2, 4) } : undefined, evalFen: fen, evalAnalysis: a };
  }
  if (line) {
    const played = line.idx > 0 ? line.moves[line.idx - 1] : undefined;
    return {
      fen: played ? played.fen : game.fens[line.basePly],
      last: played ?? game.moves[line.basePly - 1],
      arrow: line.moves[line.idx],
      evalFen: game.fens[line.basePly],
      evalAnalysis: s.analyses[line.basePly],
      labelledPly: line.idx === 0 ? line.basePly : undefined,
    };
  }
  return { fen: game.fens[s.ply], last: game.moves[s.ply - 1], evalFen: game.fens[s.ply], evalAnalysis: s.analyses[s.ply], labelledPly: s.ply };
}

function renderBoard() {
  const s = state!;
  const { game } = s;
  const v = currentView(s);
  const turn = v.fen.split(' ')[1] === 'w' ? 'white' : 'black';
  ground!.set({
    fen: v.fen, orientation: s.playAs, turnColor: turn, check: new Chess(v.fen).isCheck(),
    lastMove: v.last ? [v.last.from as Key, v.last.to as Key] : undefined,
    movable: { color: turn, dests: legalDests(v.fen) },
  });
  ground!.setAutoShapes(v.arrow ? [{ orig: v.arrow.from as Key, dest: v.arrow.to as Key, brush: 'green' }] : []);

  // The label badge sits on the destination square of the move shown.
  const overlay = document.getElementById('overlay')!;
  overlay.replaceChildren();
  const review = v.labelledPly ? s.reviews[v.labelledPly - 1] : undefined;
  if (review && v.labelledPly) {
    const { x, y } = displaySquare(game.moves[v.labelledPly - 1].to, s.playAs);
    const b = badge(review.label, 'on-board');
    b.style.left = `${(x + 1) * 12.5}%`;
    b.style.top = `${y * 12.5}%`;
    overlay.append(b);
  }

  const bar = document.getElementById('evalbar')!;
  const fill = bar.querySelector<HTMLElement>('.evalfill')!;
  const text = bar.querySelector<HTMLElement>('.evaltext')!;
  bar.classList.toggle('flipped', s.playAs === 'black');
  if (v.evalAnalysis) {
    fill.style.height = `${whiteWinPercent(v.evalFen, v.evalAnalysis)}%`;
    text.textContent = formatScore(v.evalFen, v.evalAnalysis);
  } else {
    fill.style.height = '50%';
    text.textContent = '…';
  }

  const names = { white: game.headers.White && game.headers.White !== '?' ? game.headers.White : 'White', black: game.headers.Black && game.headers.Black !== '?' ? game.headers.Black : 'Black' };
  const elo = { white: game.headers.WhiteElo, black: game.headers.BlackElo };
  const setPlayer = (id: string, c: Side) => {
    document.getElementById(id)!.replaceChildren(h('span', { class: `dot dot-${c}` }), h('strong', { text: names[c] }), elo[c] && elo[c] !== '?' ? h('span', { class: 'elo', text: `(${elo[c]})` }) : '');
  };
  setPlayer('player-top', s.playAs === 'white' ? 'black' : 'white');
  setPlayer('player-bottom', s.playAs);
}

/** Updates the buttons below the board. */
function renderControls() {
  const s = state;
  if (!s) return;
  const side = s.explore ?? s.line;
  const pos = side ? side.idx : s.ply;
  const end = side ? side.moves.length : s.game.moves.length;
  for (const [id, off] of [['first', pos === 0], ['prev', pos === 0], ['next', pos === end], ['last', pos === end]] as const)
    (document.getElementById(id) as HTMLButtonElement).disabled = off;

  const best = document.getElementById('best') as HTMLButtonElement;
  const analysis = s.analyses[s.ply];
  best.classList.toggle('active', !!side);
  best.textContent = side ? 'Back to game' : 'Best move';
  best.disabled = !side && !analysis?.lines.length;
  best.title = side ? 'Return to the game' : analysis?.terminal ? 'The game is over here' : analysis ? 'Show the best next move from this position' : 'Still analysing this position';

  const auto = document.getElementById('autoplay')!;
  auto.textContent = s.autoplay ? 'Pause' : 'Autoplay';
  auto.classList.toggle('active', s.autoplay);
  auto.setAttribute('aria-pressed', String(s.autoplay));

  const sound = document.getElementById('sound')!;
  sound.textContent = isMuted() ? '🔇' : '🔊';
  sound.setAttribute('aria-label', isMuted() ? 'Turn sound on' : 'Turn sound off');
}

function renderPanel() {
  const s = state;
  if (!s) return;
  const body = document.getElementById('panel-body')!;
  const prevList = body.querySelector('.moves');
  const scroll = prevList?.scrollTop ?? 0;
  const analysing = s.done < s.total;
  const basePly = s.line ? s.line.basePly : s.ply;
  const opening = s.book.names[basePly];
  document.getElementById('panel-head')!.replaceChildren(
    playAsToggle(s),
    h('button', { class: 'ghost small', text: 'New game', onclick: () => showHome(), attrs: { id: 'new' } }));
  renderCoach(s);
  body.replaceChildren(
    opening ? h('p', { class: 'opening', text: opening, title: 'Opening', attrs: { id: 'opening' } }) : '',
    s.error ? h('p', { class: 'error', text: `Analysis stopped: ${s.error}`, attrs: { role: 'alert' } }) : '',
    analysing && !s.error ? h('div', { class: 'progress', attrs: { id: 'progress' } },
      h('div', { class: 'progress-fill', attrs: { style: `width:${(s.done / s.total) * 100}%` } }),
      h('span', { text: `Analysing position ${s.done} of ${s.total}` })) : '',
    tabs(s),
    ...(s.tab === 'improve' ? [improveTab(s)] : [moveList(s), graph(s), summary(s)]));
  const list = body.querySelector<HTMLElement>('.moves');
  if (!list) return;
  list.scrollTop = scroll;
  const current = list.querySelector<HTMLElement>('.current');
  if (current) {
    const t = current.offsetTop, b = t + current.offsetHeight; // The list is the offset parent.
    if (t < list.scrollTop) list.scrollTop = t;
    else if (b > list.scrollTop + list.clientHeight) list.scrollTop = b - list.clientHeight;
  }
}

// ---------- Pawn coach ----------

/** What the coach is currently saying. The sprite and bubble only change when this does, so analysis updates don't keep restarting its animations. */
let coachKey = '';

function coachSituation(s: State): { key: string; mood: Mood; card: () => HTMLElement } {
  const finished = s.done >= s.total;
  if (s.explore) {
    const { explore } = s;
    const a = explore.analyses.get(exploreFen(explore));
    return { key: `explore:${explore.idx}:${explore.moves.map((m) => m.uci).join()}:${!!a}`, mood: a ? 'curious' : 'thinking', card: () => exploreCard(s, explore) };
  }
  if (s.line) {
    const { line } = s;
    return { key: `line:${line.basePly}:${line.isAlternative}:${line.idx}`, mood: 'curious', card: () => lineCard(s, line) };
  }
  if (s.tab === 'improve') {
    const report = finished ? s.reports[s.playAs] ??= buildReport(s.game, s.reviews, s.analyses, s.book, s.playAs[0] as 'w' | 'b') : null;
    return { key: `improve:${s.playAs}:${finished}`, mood: !report ? 'thinking' : report.errors ? 'worried' : 'cheer', card: () => improveCard(s, report) };
  }
  if (s.ply === 0) {
    return { key: `start:${finished}:${s.saved}`, mood: finished ? 'cheer' : 'thinking', card: () => startCard(s) };
  }
  const review = s.reviews[s.ply - 1];
  return { key: `move:${s.ply}:${review?.label}`, mood: review ? moodForLabel(review.label) : 'thinking', card: () => moveCard(s) };
}

function renderCoach(s: State) {
  const { key, mood, card } = coachSituation(s);
  if (key === coachKey) return;
  coachKey = key;
  const coach = document.getElementById('coach')!;
  coach.dataset.mood = mood;
  document.getElementById('coach-bubble')!.replaceChildren(card());
  // Restarts the one-off reaction, such as a jump for a brilliant move.
  coach.classList.remove('react');
  void coach.offsetWidth;
  coach.classList.add('react');
}

function startCard(s: State) {
  const card = h('div', { class: 'card', attrs: { id: 'start-card' } });
  if (s.done < s.total) {
    card.append(h('p', { class: 'card-title', text: 'Let me look through this game…' }), h('p', { class: 'muted', text: 'You can step through the moves while I work.' }));
    return card;
  }
  const accuracy = (color: 'w' | 'b') => {
    const list = s.reviews.flatMap((r, i) => (r && s.game.moves[i].color === color ? [r.accuracy] : []));
    return list.length ? (list.reduce((a, b) => a + b, 0) / list.length).toFixed(1) : '–';
  };
  card.append(
    h('p', { class: 'card-title', text: 'Your review is ready!' }),
    h('p', { text: `Accuracy: White ${accuracy('w')}, Black ${accuracy('b')}.` }),
    h('p', { class: 'muted', text: `Press ▶ to go through the moves, or drag a piece to try your own.${s.saved === 'failed' ? " I couldn't save this game on this device." : ''}` }));
  return card;
}

function improveCard(s: State, report: Report | null) {
  const card = h('div', { class: 'card', attrs: { id: 'improve-card' } });
  if (!report) {
    card.append(h('p', { class: 'card-title', text: "I'm still going through the game." }));
    return card;
  }
  const who = s.playAs === 'white' ? 'White' : 'Black';
  const top = report.findings[0];
  card.append(h('p', { class: 'card-title', text: top ? `${who}'s biggest cost: ${top.title.toLowerCase()}.` : `${who} made no errors. Nice game!` }));
  if (report.weakestPhase) card.append(h('p', { text: `The ${report.weakestPhase} was the weakest part.` }));
  return card;
}

function tabs(s: State) {
  const tab = (id: State['tab'], text: string) => h('button', {
    class: `tab ${s.tab === id ? 'selected' : ''}`, text,
    onclick: () => { s.tab = id; render(); },
    attrs: { 'data-tab': id, 'aria-pressed': String(s.tab === id) },
  });
  return h('div', { class: 'tabs' }, tab('review', 'Review'), tab('improve', 'Improve'));
}

/** Shows a moment from the report on the board: the opponent's punishing line, or what should have been played. */
function showMoment(moment: Moment) {
  const s = state!;
  s.ply = moment.ply;
  s.explore = null;
  s.moment = moment;
  if (moment.show === 'allowed' && s.analyses[moment.ply]?.lines.length) openLine(moment.ply, false);
  else openLine(moment.ply - 1, true);
}

function improveTab(s: State) {
  const root = h('div', { class: 'improve', attrs: { id: 'improve' } });
  if (s.done < s.total) {
    root.append(h('p', { class: 'muted', text: s.error ? 'This needs a finished analysis.' : 'Your report will appear here when the analysis finishes.' }));
    return root;
  }
  const report = s.reports[s.playAs] ??= buildReport(s.game, s.reviews, s.analyses, s.book, s.playAs[0] as 'w' | 'b');
  const who = s.playAs === 'white' ? 'White' : 'Black';
  root.append(h('p', { class: 'improve-intro', text: report.errors
    ? `${who} made ${report.errors} ${report.errors === 1 ? 'error' : 'errors'} in ${report.moves} moves. Costliest first.`
    : `${who} made no errors in ${report.moves} moves.` }));

  const section = (title: string) => h('h3', { class: 'improve-heading', text: title });
  const showingMoment = (m: Moment) => !!s.line && s.moment?.ply === m.ply && s.moment.show === m.show;
  const momentButton = (m: Moment) => h('button', {
    class: `chip ${showingMoment(m) ? 'current' : ''}`, text: m.label,
    title: m.show === 'allowed' ? "See the opponent's reply" : 'See what could have been played',
    onclick: () => showMoment(m), attrs: { 'data-moment': String(m.ply) },
  });

  if (report.findings.length) {
    root.append(section('What to work on'));
    report.findings.slice(0, 5).forEach((f, i) => root.append(h('div', { class: 'finding', attrs: { 'data-finding': f.id } },
      h('p', { class: 'finding-title' }, `${i + 1}. ${f.title} `, h('span', { class: 'finding-count', text: `(${f.moments.length})` })),
      h('p', { class: 'finding-tip', text: f.tip }),
      h('div', { class: 'line' }, ...f.moments.map(momentButton)))));
  }

  if (report.opening) {
    const o = report.opening;
    root.append(section('Opening'));
    if (o.name) root.append(h('p', { class: 'finding-tip', attrs: { id: 'report-opening' } }, 'You reached the ', h('strong', { text: o.name }), '.'));
    if (o.firstError) root.append(h('div', { class: 'line' }, h('span', { class: 'finding-tip', text: 'First error in the opening:' }), momentButton(o.firstError)));
    else root.append(h('p', { class: 'finding-tip', text: 'No errors in the opening.' }));
  }

  if (report.phases.length) {
    root.append(section('By phase'));
    root.append(h('div', { class: 'phase-bars' }, ...report.phases.map((p) => h('div', { class: 'phase-bar', attrs: { 'data-report-phase': p.phase } },
      h('span', { text: PHASE_NAMES[p.phase] }),
      h('span', { class: 'bar' }, h('span', { class: 'bar-fill', attrs: { style: `width:${p.accuracy}%` } })),
      h('span', { class: 'bar-value', text: p.accuracy.toFixed(0) })))));
    if (report.weakestPhase) root.append(h('p', { class: 'finding-tip', attrs: { id: 'weakest-phase' } }, h('strong', { text: `${PHASE_NAMES[report.weakestPhase]} was the weakest. ` }), phaseTip(report.weakestPhase)));
  }

  if (report.strengths.length) {
    root.append(section('What went well'));
    root.append(h('ul', { class: 'strengths' }, ...report.strengths.map((t) => h('li', { text: t }))));
  }
  root.append(h('p', { class: 'muted', text: 'Covers this game only. A tactic is named only when the engine line shows all of it, so some go unnamed.' }));
  return root;
}

function playAsToggle(s: State) {
  const option = (side: Side) => h('button', {
    class: `segment ${s.playAs === side ? 'selected' : ''}`,
    text: side === 'white' ? 'White' : 'Black',
    onclick: () => setPlayAs(side),
    attrs: { 'data-play-as': side, 'aria-pressed': String(s.playAs === side) },
  });
  return h('div', { class: 'play-as', attrs: { role: 'group', 'aria-label': 'Play as' } },
    h('span', { class: 'play-as-label', text: 'Play as:' }), option('white'), option('black'));
}

function moveCard(s: State) {
  const card = h('div', { class: 'card', attrs: { id: 'move-card' } });
  const move = s.game.moves[s.ply - 1];
  const review = s.reviews[s.ply - 1];
  const before = s.analyses[s.ply - 1], after = s.analyses[s.ply];
  if (!review || !before || !after) {
    card.append(h('p', { class: 'card-title', text: move.san }), h('p', { class: 'muted', text: 'Still analysing this move…' }));
    return card;
  }
  card.append(h('p', { class: 'card-title' }, badge(review.label), ` ${move.san} ${BADGE[review.label].phrase}`));
  const why = explainMove(move, before, after, review, s.game.moves[s.ply - 2]);
  if (why) card.append(h('p', { class: 'explanation', text: why, attrs: { id: 'explanation' } }));
  if (!review.isBest && review.label !== 'book') {
    const better = expandLine(s.game.fens[s.ply - 1], [review.bestMove])[0];
    card.append(h('p', {}, 'Best was ', h('strong', { text: better?.san ?? review.bestMove }), '. ',
      h('button', { class: 'link', text: 'Show this line', onclick: () => openLine(s.ply - 1, true), attrs: { id: 'show-better' } })));
  }
  return card;
}

/** Numbered, clickable moves for a line you can step through. */
function lineChips(moves: LineMove[], idx: number, setIdx: (i: number) => void) {
  const chips = h('div', { class: 'line' });
  chips.append(h('button', { class: `chip ${idx === 0 ? 'current' : ''}`, text: 'Start', onclick: () => setIdx(0) }));
  moves.forEach((m, i) => {
    if (m.color === 'w' || i === 0) chips.append(h('span', { class: 'num', text: `${m.moveNumber}${m.color === 'w' ? '.' : '...'}` }));
    chips.append(h('button', { class: `chip ${idx === i + 1 ? 'current' : ''}`, text: m.san, onclick: () => setIdx(i + 1), attrs: { 'data-line-ply': String(i + 1) } }));
  });
  return chips;
}

function lineCard(s: State, line: LineView) {
  const a = s.analyses[line.basePly]!;
  const first = line.moves[0];
  const title = line.isAlternative ? `Instead of ${s.game.moves[line.basePly].san}, best was ${first?.san}` : `Best move: ${first?.san}`;
  const status = line.idx < line.moves.length ? `Green arrow shows the next move: ${line.moves[line.idx].san}` : 'End of this line';
  return h('div', { class: 'card card-line', attrs: { id: 'line-card' } },
    h('p', { class: 'card-title' }, `${title} `, h('span', { class: 'eval-pill', text: formatScore(s.game.fens[line.basePly], a) })),
    lineChips(line.moves, line.idx, (i) => { stopAutoplay(); line.idx = i; render(); }),
    h('p', { class: 'muted', text: `${status}. Use ◀ ▶ to go one move at a time.` }));
}

function exploreCard(s: State, explore: ExploreView) {
  const fen = exploreFen(explore);
  const a = explore.analyses.get(fen);
  const status = !a ? 'Stockfish is thinking…'
    : a.terminal ? ('mate' in a.score ? 'Checkmate.' : 'Stalemate.')
    : `Stockfish's line: ${expandLine(fen, a.lines[0].pv.slice(0, 6)).map((m) => m.san).join(' ')}`;
  return h('div', { class: 'card card-explore', attrs: { id: 'explore-card' } },
    h('p', { class: 'card-title' }, 'Your moves ', a ? h('span', { class: 'eval-pill', text: formatScore(fen, a), attrs: { id: 'explore-eval' } }) : ''),
    lineChips(explore.moves, explore.idx, (i) => { stopAutoplay(); explore.idx = i; requestExploreAnalysis(); render(); }),
    h('p', { class: 'muted', text: status, attrs: { id: 'explore-status' } }));
}

function moveList(s: State) {
  const list = h('div', { class: 'moves', attrs: { id: 'moves' } });
  const cell = (i: number) => {
    const r = s.reviews[i];
    const active = !s.line && !s.explore && s.ply === i + 1;
    return h('button', { class: `move ${active ? 'current' : ''}`, onclick: () => jump(i + 1), attrs: { 'data-ply': String(i + 1) } }, r ? badge(r.label, 'mini') : h('span', { class: 'badge-space' }), s.game.moves[i].san);
  };
  const { moves } = s.game;
  let i = 0;
  let number = Number(moves[0].fenBefore.split(' ')[5]) || 1;
  while (i < moves.length) {
    list.append(h('span', { class: 'num', text: `${number}.` }));
    if (moves[i].color === 'w') { list.append(cell(i)); i++; } else list.append(h('span', { class: 'move-empty', text: '…' }));
    if (i < moves.length) { list.append(cell(i)); i++; } else list.append(h('span'));
    number++;
  }
  return list;
}

function graph(s: State) {
  const W = 300, H = 60, n = s.game.moves.length;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'graph');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Evaluation over the game. Click to jump to a move.');
  const X = (p: number) => (p / n) * W;
  const Y = (p: number, a: PositionAnalysis) => H - (whiteWinPercent(s.game.fens[p], a) / 100) * H;
  const pts: string[] = [];
  s.analyses.forEach((a, p) => { if (a) pts.push(`${X(p).toFixed(1)},${Y(p, a).toFixed(1)}`); });
  const add = (tag: string, attrs: Record<string, string>) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.append(e); return e; };
  add('rect', { width: String(W), height: String(H), fill: '#2b2e37' });
  // Only draw the filled curve once it's complete, as gaps would distort it.
  if (s.analyses.every(Boolean)) add('polygon', { points: `0,${H} ${pts.join(' ')} ${W},${H}`, fill: '#e8e6df' });
  add('line', { x1: '0', x2: String(W), y1: String(H / 2), y2: String(H / 2), stroke: '#7b7f8c', 'stroke-dasharray': '3 3' });
  const p = s.line ? s.line.basePly : s.ply;
  add('line', { x1: String(X(p)), x2: String(X(p)), y1: '0', y2: String(H), stroke: '#e2a33b', 'stroke-width': '2' });
  s.reviews.forEach((r, i) => {
    const a = s.analyses[i + 1];
    if (!r || !a || !GRAPH_LABELS.includes(r.label)) return;
    const dot = add('circle', { cx: X(i + 1).toFixed(1), cy: Y(i + 1, a).toFixed(1), r: '3.5', class: `gdot gdot-${r.label}`, 'data-dot-ply': String(i + 1) });
    const tip = document.createElementNS(NS, 'title');
    tip.textContent = `${s.game.moves[i].san}: ${BADGE[r.label].name}`;
    dot.append(tip);
  });
  svg.addEventListener('click', (e) => {
    const r = svg.getBoundingClientRect();
    jump(Math.max(0, Math.min(n, Math.round(((e.clientX - r.left) / r.width) * n))));
  });
  return svg;
}

function summary(s: State) {
  const sides = { w: { acc: [] as number[], counts: {} as Record<string, number> }, b: { acc: [] as number[], counts: {} as Record<string, number> } };
  const phases: Record<Phase, { w: number[]; b: number[] }> = { opening: { w: [], b: [] }, middlegame: { w: [], b: [] }, endgame: { w: [], b: [] } };
  s.reviews.forEach((r, i) => {
    if (!r) return;
    const move = s.game.moves[i];
    const side = sides[move.color];
    side.acc.push(r.accuracy);
    side.counts[r.label] = (side.counts[r.label] ?? 0) + 1;
    phases[gamePhase(move.fenBefore)][move.color].push(r.accuracy);
  });
  const acc = (a: number[]) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '–');
  const sideClass = (side: Side) => (s.playAs === side ? 'selected-side' : '');
  const table = h('table', { class: 'summary', attrs: { id: 'summary' } });
  table.append(h('thead', {}, h('tr', {}, h('th', { text: '' }), h('th', { text: 'White', class: sideClass('white') }), h('th', { text: 'Black', class: sideClass('black') }))));
  const body = h('tbody');
  body.append(h('tr', { class: 'acc' }, h('td', { text: 'Accuracy' }), h('td', { text: acc(sides.w.acc), class: sideClass('white'), attrs: { 'data-acc': 'w' } }), h('td', { text: acc(sides.b.acc), class: sideClass('black'), attrs: { 'data-acc': 'b' } })));
  for (const phase of PHASES) {
    body.append(h('tr', { class: 'phase', attrs: { 'data-phase': phase } }, h('td', { text: PHASE_NAMES[phase] }), h('td', { text: acc(phases[phase].w), class: sideClass('white') }), h('td', { text: acc(phases[phase].b), class: sideClass('black') })));
  }
  for (const l of LABELS) {
    const white = sides.w.counts[l] ?? 0, black = sides.b.counts[l] ?? 0;
    const mine = s.playAs === 'white' ? white : black;
    const name = NOT_STEPPABLE.includes(l)
      ? h('span', { class: 'category' }, badge(l, 'mini'), BADGE[l].name)
      : h('button', { class: 'category', disabled: mine === 0, title: `Go to ${s.playAs === 'white' ? 'White' : 'Black'}'s next ${BADGE[l].name.toLowerCase()} move`, onclick: () => nextOfLabel(l), attrs: { 'data-category': l } }, badge(l, 'mini'), BADGE[l].name);
    body.append(h('tr', {}, h('td', {}, name), h('td', { text: String(white), class: sideClass('white') }), h('td', { text: String(black), class: sideClass('black') })));
  }
  table.append(body);
  return table;
}

document.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (!state || target.matches('textarea, input, select')) return;
  const map: Record<string, Direction> = { ArrowLeft: 'prev', ArrowRight: 'next', Home: 'first', End: 'last' };
  if (map[e.key]) { e.preventDefault(); userGo(map[e.key]); }
  else if (e.key === 'Escape' && (state.line || state.explore)) backToGame();
  else if (e.key === ' ' && !target.matches('button')) { e.preventDefault(); toggleAutoplay(); }
});

showHome();
