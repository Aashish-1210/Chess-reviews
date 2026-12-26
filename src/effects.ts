import type { Label } from './classify';

/** `reach` is how far the blast spreads, measured in squares. */
const BLASTS: Partial<Record<Label, { reach: number; sparks: number; ms: number; rings: number }>> = {
  great: { reach: 1.7, sparks: 12, ms: 700, rings: 1 },
  mistake: { reach: 1.7, sparks: 12, ms: 700, rings: 1 },
  blunder: { reach: 3, sparks: 22, ms: 950, rings: 2 },
  brilliant: { reach: 4.2, sparks: 32, ms: 1150, rings: 2 },
};

/** Lets the moving piece land first. Slightly shorter than the board's 180ms move animation. */
const DELAY_MS = 120;

function part(className: string) {
  const el = document.createElement('div');
  el.className = className;
  return el;
}

/** Plays a label's blast centred on a board square. `x` and `y` count squares from the top left as displayed. */
export function playBlast(layer: HTMLElement, label: Label, x: number, y: number) {
  const blast = BLASTS[label];
  if (!blast) return;
  const square = layer.clientWidth / 8;
  const root = part(`fx-burst fx-${label}`);
  root.dataset.fx = label;
  root.style.left = `${x * 12.5}%`;
  root.style.top = `${y * 12.5}%`;
  root.style.setProperty('--sq', `${square}px`);
  root.style.setProperty('--reach', `${blast.reach * square}px`);
  root.style.setProperty('--ms', `${blast.ms}ms`);
  root.style.setProperty('--delay', `${DELAY_MS}ms`);

  root.append(part('fx-flash'), part('fx-glow'));
  for (let i = 0; i < blast.rings; i++) {
    const ring = part('fx-ring');
    ring.style.setProperty('--lag', `${i * 110}ms`);
    root.append(ring);
  }
  for (let i = 0; i < blast.sparks; i++) {
    const spark = part('fx-spark');
    // Even spacing with some jitter, so each blast looks a little different.
    const angle = (360 * i) / blast.sparks + (Math.random() - 0.5) * (300 / blast.sparks);
    const distance = blast.reach * square * (0.55 + Math.random() * 0.5);
    spark.style.setProperty('--angle', `${angle}deg`);
    spark.style.setProperty('--distance', `${distance}px`);
    spark.style.setProperty('--size', `${square * (0.07 + Math.random() * 0.08)}px`);
    root.append(spark);
  }
  layer.append(root);
  // A timer rather than animationend, which never fires if the animation is skipped.
  setTimeout(() => root.remove(), blast.ms + DELAY_MS + 250);
}
