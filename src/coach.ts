import type { Label } from './classify';

export type Mood = 'idle' | 'nod' | 'curious' | 'thinking' | 'cheer' | 'worried' | 'shock';

export function moodForLabel(label: Label): Mood {
  if (label === 'brilliant' || label === 'great') return 'cheer';
  if (label === 'blunder') return 'shock';
  if (label === 'mistake' || label === 'miss' || label === 'inaccuracy') return 'worried';
  return 'nod';
}

const INK = '#23252c';
const eye = (x: number, y: number, r = 2.5) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${INK}"/>`;
const mouth = (d: string) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="1.9" stroke-linecap="round"/>`;
const brows = (d: string) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="1.7" stroke-linecap="round"/>`;

/** The coach: an original pawn character, animated by the CSS in style.css. Fixed markup with nothing from the PGN in it. */
export const PAWN_SVG = `
<svg viewBox="0 0 64 80" aria-hidden="true">
  <g class="pawn-react"><g class="pawn-bob">
    <path d="M12 75 a20 6 0 0 1 40 0 v2 a2 2 0 0 1 -2 2 h-36 a2 2 0 0 1 -2 -2 z" fill="#e2a33b" stroke="${INK}" stroke-width="1.6"/>
    <path d="M24 41 c0 12 -4 20 -10 28 c5 4 31 4 36 0 c-6 -8 -10 -16 -10 -28 z" fill="#f4ecdb" stroke="${INK}" stroke-width="1.8"/>
    <rect x="19" y="37" width="26" height="6.5" rx="3.2" fill="#e2a33b" stroke="${INK}" stroke-width="1.6"/>
    <circle cx="32" cy="22" r="17" fill="#f4ecdb" stroke="${INK}" stroke-width="1.8"/>
    <ellipse cx="21.5" cy="28" rx="3" ry="2" fill="#eebfa6" opacity=".8"/><ellipse cx="42.5" cy="28" rx="3" ry="2" fill="#eebfa6" opacity=".8"/>
    <g class="face face-happy"><g class="pawn-eyes">${eye(26, 22)}${eye(38, 22)}</g>${mouth('M26.5 29 Q32 34 37.5 29')}</g>
    <g class="face face-curious"><g class="pawn-eyes">${eye(26, 22)}${eye(38, 22)}</g>${brows('M35 15.5 Q38 13.5 41 15.5')}${mouth('M28 30 Q33 32 36.5 29')}</g>
    <g class="face face-thinking"><g class="pawn-eyes">${eye(26, 21)}${eye(38, 21)}</g>${brows('M22.5 16 Q26 14.5 29 16 M35 15 Q38 13.5 41.5 15')}${mouth('M28 30.5 H36')}</g>
    <g class="face face-cheer">${mouth('M22.5 23 Q26 18.5 29.5 23 M34.5 23 Q38 18.5 41.5 23')}<path d="M24.5 27.5 H39.5 Q38.5 35.5 32 35.5 Q25.5 35.5 24.5 27.5 Z" fill="${INK}"/><path d="M28 32.5 Q32 30 36 32.5 Q34.5 35.2 32 35.2 Q29.5 35.2 28 32.5 Z" fill="#d8614f"/></g>
    <g class="face face-worried"><g class="pawn-eyes">${eye(26, 23)}${eye(38, 23)}</g>${brows('M22.5 18 Q26 15 29.5 16 M34.5 16 Q38 15 41.5 18')}${mouth('M27 32 Q32 28 37 32')}</g>
    <g class="face face-shock"><g class="pawn-eyes"><circle cx="26" cy="22" r="4.4" fill="#fff" stroke="${INK}" stroke-width="1.4"/><circle cx="38" cy="22" r="4.4" fill="#fff" stroke="${INK}" stroke-width="1.4"/>${eye(26, 22, 1.6)}${eye(38, 22, 1.6)}</g>${brows('M21.5 14.5 Q26 11.5 30 14 M34 14 Q38 11.5 42.5 14.5')}<ellipse cx="32" cy="31.5" rx="3.4" ry="4" fill="${INK}"/></g>
  </g></g>
  <g class="sparkles" fill="#19c3e6"><path d="M8 6 l1.6 4 4 1.6 -4 1.6 -1.6 4 -1.6 -4 -4 -1.6 4 -1.6 z"/><path d="M56 3 l1.3 3.2 3.2 1.3 -3.2 1.3 -1.3 3.2 -1.3 -3.2 -3.2 -1.3 3.2 -1.3 z" fill="#e2a33b"/><path d="M59 28 l1 2.5 2.5 1 -2.5 1 -1 2.5 -1 -2.5 -2.5 -1 2.5 -1 z"/></g>
</svg>`;
