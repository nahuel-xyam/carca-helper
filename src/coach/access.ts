/**
 * The move coach is alpha: only these BGA accounts see it (lower case). Everyone
 * else gets the tile tracker exactly as before, with no coach work at all.
 */
export const COACH_PLAYERS = new Set(['hellkkitte', '1nnamed', 'maxcachomba']);

export function coachAllowed(name: string | null | undefined): boolean {
  return !!name && COACH_PLAYERS.has(name.trim().toLowerCase());
}

/** The user's on/off switch for the suggestions (panel toggle), kept per browser. */
const KEY = 'ctt_coach_enabled';
export function coachEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}
export function setCoachEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}
