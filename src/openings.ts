import type { Game } from './pgn';

export type OpeningBook = Record<string, string>;

export interface BookInfo {
  /** Opening name at each position. names[i] is the position after i moves. */
  names: (string | undefined)[];
  /** Whether each move is still following known opening theory. */
  inBook: boolean[];
}

/** Loaded only when needed, as this is the largest thing the app downloads apart from the engine. */
export async function loadOpenings(): Promise<OpeningBook> {
  return (await import('./openings-data.json')).default as OpeningBook;
}

const positionKey = (fen: string) => fen.split(' ').slice(0, 3).join(' ');

/** The data only names some positions in a line, so a short run of unnamed ones doesn't end the book. */
const MAX_GAP = 2;

export function bookInfo(game: Game, book: OpeningBook): BookInfo {
  const names: (string | undefined)[] = [];
  let current: string | undefined;
  let lastBookPly = 0;
  game.fens.forEach((fen, ply) => {
    const name = book[positionKey(fen)];
    // A later position can transpose back into a known opening, which updates the name but isn't book.
    current = name ?? current;
    names.push(current);
    if (name && ply - lastBookPly <= MAX_GAP + 1) lastBookPly = ply;
  });
  return { names, inBook: game.moves.map((_, i) => i + 1 <= lastBookPly) };
}
