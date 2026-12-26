import type { EngineLine, PositionAnalysis, Score } from './classify';

export interface Job { index: number; startFen: string; moves: string[]; nodes: number }

const ENGINE_URL = `${import.meta.env.BASE_URL}engine/stockfish-19-lite-single.js`;

/** One Stockfish worker, driven over the UCI text protocol. */
export class Engine {
  private worker: Worker;
  private waiting: { token: string; resolve: () => void } | null = null;
  private lines = new Map<number, EngineLine>();
  private bestmove: string | null = null;

  constructor(onError: (m: string) => void) {
    this.worker = new Worker(ENGINE_URL);
    this.worker.onerror = (e) => onError(e.message || 'The chess engine failed to load.');
    this.worker.onmessage = (e) => this.onLine(String(e.data));
  }

  private onLine(line: string) {
    if (line.startsWith('info ')) this.parseInfo(line);
    else if (line.startsWith('bestmove')) this.bestmove = line.split(' ')[1];
    if (this.waiting && line.startsWith(this.waiting.token)) {
      const { resolve } = this.waiting;
      this.waiting = null;
      resolve();
    }
  }

  private parseInfo(line: string) {
    const t = line.split(' ');
    const pvAt = t.indexOf('pv');
    const scoreAt = t.indexOf('score');
    // Bound scores come from an interrupted search, so they aren't reliable.
    if (pvAt < 0 || scoreAt < 0 || t.includes('upperbound') || t.includes('lowerbound')) return;
    const value = Number(t[scoreAt + 2]);
    const score: Score = t[scoreAt + 1] === 'mate' ? { mate: value } : { cp: value };
    const mpv = t.includes('multipv') ? Number(t[t.indexOf('multipv') + 1]) : 1;
    const pv = t.slice(pvAt + 1);
    this.lines.set(mpv, { move: pv[0], score, pv });
  }

  private until(token: string, command: string) {
    return new Promise<void>((resolve) => {
      this.waiting = { token, resolve };
      this.worker.postMessage(command);
    });
  }

  async init() {
    await this.until('uciok', 'uci');
    this.worker.postMessage('setoption name Hash value 32');
    this.worker.postMessage('setoption name MultiPV value 2');
    await this.until('readyok', 'isready');
  }

  async analyse(job: Job): Promise<PositionAnalysis> {
    this.lines.clear();
    this.bestmove = null;
    this.worker.postMessage('ucinewgame');
    await this.until('readyok', 'isready');
    // Sending the full move list lets the engine see threefold repetitions.
    const moves = job.moves.length ? ` moves ${job.moves.join(' ')}` : '';
    this.worker.postMessage(`position fen ${job.startFen}${moves}`);
    await this.until('bestmove', `go nodes ${job.nodes}`);
    const lines = [...this.lines.keys()].sort((a, b) => a - b).map((k) => this.lines.get(k)!);
    // The search can stop part-way through an update, so the reported move decides which line is first.
    const at = lines.findIndex((l) => l.move === this.bestmove);
    if (at > 0) lines.unshift(...lines.splice(at, 1));
    if (!lines.length) throw new Error(`The engine returned no move for position ${job.index}.`);
    return { lines, score: lines[0].score };
  }

  /** Ends the current search early. It still reports a result. */
  stopSearch() { this.worker.postMessage('stop'); }

  stop() { this.worker.terminate(); }
}

/** Runs jobs across several single-threaded engines, each working on a different position. */
export class EnginePool {
  private engines: Engine[] = [];
  private stopped = false;

  constructor(private onError: (m: string) => void) {}

  async run(jobs: Job[], onResult: (index: number, a: PositionAnalysis) => void) {
    const cores = navigator.hardwareConcurrency || 2;
    const size = Math.max(1, Math.min(4, cores - 1, jobs.length));
    this.engines = Array.from({ length: size }, () => new Engine(this.onError));
    const queue = [...jobs];
    await Promise.all(this.engines.map(async (engine) => {
      try {
        await engine.init();
        for (let job = queue.shift(); job && !this.stopped; job = queue.shift()) {
          const result = await engine.analyse(job);
          if (!this.stopped) onResult(job.index, result);
        }
      } catch (e) {
        if (!this.stopped) this.onError(e instanceof Error ? e.message : String(e));
      }
    }));
    this.stop();
  }

  stop() {
    this.stopped = true;
    this.engines.forEach((e) => e.stop());
  }
}

/** A single engine for one position at a time, where a newer request replaces any older one. */
export class LiveEngine {
  private engine: Engine;
  private ready: Promise<void>;
  private pending: { fen: string; done: (a: PositionAnalysis) => void } | null = null;
  private busy = false;

  constructor(private nodes: number, private onError: (m: string) => void) {
    this.engine = new Engine(onError);
    this.ready = this.engine.init();
  }

  request(fen: string, done: (a: PositionAnalysis) => void) {
    this.pending = { fen, done };
    if (this.busy) { this.engine.stopSearch(); return; }
    void this.work();
  }

  /** Drops any unfinished request, for when its result is no longer wanted. */
  cancel() {
    this.pending = null;
    if (this.busy) this.engine.stopSearch();
  }

  private async work() {
    this.busy = true;
    await this.ready;
    while (this.pending) {
      const { fen, done } = this.pending;
      this.pending = null;
      try {
        const result = await this.engine.analyse({ index: 0, startFen: fen, moves: [], nodes: this.nodes });
        if (!this.pending) done(result);
      } catch (e) {
        // A search stopped right at the start has no result, which is fine if a newer request replaced it.
        if (!this.pending) this.onError(e instanceof Error ? e.message : String(e));
      }
    }
    this.busy = false;
  }

  stop() { this.engine.stop(); }
}
