# PGN Review

**Live site:** [YOUR SITE ADDRESS]

Unlimited chess game reviews in the browser. Paste a PGN and Stockfish analyses it on your own device, so there are no accounts, servers or usage limits.

## Put it online with Netlify

The settings are in `netlify.toml`. Create a public GitHub repository, then push this folder to it:

```sh
git remote add origin [YOUR REPOSITORY ADDRESS]
git push -u origin main
```

Then in Netlify choose **Add new site → Import an existing project** and pick the repository. Netlify reads the build settings from that file, and the footer links to your repository automatically, which also covers the GPL's source-code requirement.

## Run it

```sh
npm install
npm run dev      # development server
npm run build    # production site in dist/
npm test         # unit tests
```

`dist/` is a plain static site, so it can go on any static host (Netlify, Cloudflare Pages, GitHub Pages).

To run the browser check, start `npm run preview`, then:

```sh
node scripts/e2e.mjs <screenshot-folder> http://localhost:4173/ chromium
```

## Play as

The **Play as** toggle picks the side being reviewed. It turns the board so that side is at the bottom, and clicking a category (every one except Good) steps through only that side's moves. The counts always show both sides.

## Other features

- **Try your own moves:** drag or click a piece to branch off from any position, and Stockfish answers with an evaluation and a green arrow. Promotion always makes a queen.
- **Autoplay:** three speeds, and the space bar starts or pauses it.
- **Sound:** generated in the browser (`src/sound.ts`), with a mute button that's remembered.
- **Username:** saved on the device, and opens reviews from your side of the board.
- **Saved games:** finished reviews go in the browser's IndexedDB (`src/library.ts`), with no server. They stay on one device and browser, and clearing browser data deletes them, so there's a backup file to export and import. Labels are recalculated when a game opens, so they follow any rule changes.
- **Pawn coach:** an SVG sprite (`src/coach.ts`) that reacts to each move.
- **Explanations:** rule-based, not AI (`src/explain.ts`), so ordinary moves often have none.
- **Improve tab:** a report for the **Play as** side (`src/report.ts`), listing errors by tactic, costliest first, then the weakest and strongest phases. The phase suggestions are general advice based on a relative gap in one game. A tactic is only named when the engine's line shows all of it and wins material or mates (`src/tactics.ts`): the forking piece makes the capture, the uncovered piece makes the capture, the skewered front piece moves and the piece behind is taken, or a piece pinned to its king or queen is taken where it stands. Anything else stays unnamed.

## Move blasts

Arriving at a great, brilliant, mistake or blunder move plays a coloured blast on its square (`src/effects.ts`). Brilliant is the biggest, then blunder. Stepping backwards doesn't replay it, and devices set to reduce motion only get a short colour fade.

## How moves are labelled

Each position gets a Stockfish search with a fixed node budget. Scores become a chance of winning using Lichess's published curve, and a move is judged by how much of that chance it gives away (`src/classify.ts`).

| Label | Rule |
|---|---|
| Book | Follows known opening theory, and loses under 10% |
| Brilliant | Within 2% of best, not worse after the move, and gives up at least 2 points of material that weren't already at risk and that can be safely taken |
| Great | The best move, when the next-best option loses at least 15% and the move isn't routine (a recapture, even capture, escape or checkmate) |
| Best | The engine's top move |
| Star | A different move that loses under 2%, so nearly as good as the best |
| Good | Loses 2–5% |
| Inaccuracy | Loses 5–10% |
| Mistake | Loses 10–20% |
| Miss | Loses at least 5% after the opponent's error of at least 10%, handing that gift back without ending up more than 5% worse than before it |
| Blunder | Loses 20% or more |

These rules are this project's own and won't always match other sites.

## Opening data

`src/openings-data.json` comes from the [chess-openings](https://www.npmjs.com/package/chess-openings) package (WTFPL licence). `node scripts/build-openings.mjs` regenerates it.

## Licence

GPLv3, as it ships Stockfish.js. If you publish the site, make this source code available too.
