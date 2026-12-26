/** Small wrapper over localStorage, which can throw when storage is blocked (some private modes). */
export function getPref(key: string): string | null {
  try { return localStorage.getItem(`pgn-review.${key}`); } catch { return null; }
}
export function setPref(key: string, value: string) {
  try { localStorage.setItem(`pgn-review.${key}`, value); } catch { /* It just won't be remembered. */ }
}
