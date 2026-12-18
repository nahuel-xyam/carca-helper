/**
 * The move coach is alpha: only these BGA accounts see it (lower case). Everyone
 * else gets the tile tracker exactly as before, with no coach work at all.
 */
export const COACH_PLAYERS = new Set(['hellkkitte', '1nnamed', 'maxcachomba']);

export function coachAllowed(name: string | null | undefined): boolean {
  return !!name && COACH_PLAYERS.has(name.trim().toLowerCase());
}

/**
 * Auto-play (tests agreed with BGA): only these accounts may turn it on, and only
 * at tables where the user confirms every rival is a BGA test account.
 */
export const AUTOPLAY_PLAYERS = new Set(['1nnamed']);
/** Off for everyone until there is a stronger network; true brings the switch back. */
const AUTOPLAY_AVAILABLE: boolean = false;

export function autoplayAllowed(name: string | null | undefined): boolean {
  return AUTOPLAY_AVAILABLE && !!name && AUTOPLAY_PLAYERS.has(name.trim().toLowerCase());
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

/** The auto-play switch: off unless turned on. */
const AUTO_KEY = 'ctt_autoplay_enabled';
export function autoplayEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) === '1';
  } catch {
    return false;
  }
}
export function setAutoplayEnabled(on: boolean) {
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/** Per table: did the user confirm the rivals are BGA test accounts? null = not asked yet. */
const tableKey = (tableId: number) => `ctt_autoplay_table_${tableId}`;
export function tableConfirmed(tableId: number): boolean | null {
  try {
    const v = sessionStorage.getItem(tableKey(tableId));
    return v == null ? null : v === '1';
  } catch {
    return null;
  }
}
export function setTableConfirmed(tableId: number, ok: boolean | null) {
  try {
    if (ok == null) sessionStorage.removeItem(tableKey(tableId));
    else sessionStorage.setItem(tableKey(tableId), ok ? '1' : '0');
  } catch {
    /* ignore */
  }
}
