/**
 * Injected into the BGA PAGE CONTEXT (runs inside the game iframe).
 * Reads window.gameui directly and posts state updates to the content script
 * via window.postMessage.
 *
 * Strategy:
 *   1. Poll until window.gameui.gamedatas is ready.
 *   2. Fetch notificationHistory for the current table and replay through
 *      the local engine to compute partial scores.
 *   3. Send full state after every notif_playTile.
 */

import { readBgaView } from '../coach/bga-view';
import { autoplayAllowed, coachAllowed } from '../coach/access';

const SOURCE = 'CTT_';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export interface PlayerInfo {
  id: string;
  name: string;
  color: string;
  score: number;
  partialScore: number;
  isActive: boolean;
}

/** Read current game state from gamedatas and post UPDATE_STATE. */
function sendState(gameui: AnyObj): void {
  const gd: AnyObj = gameui['gamedatas'];
  if (!gd) return;

  // Placed tiles on the board (gamedatas.tiles includes the start tile)
  const tilesObj: AnyObj = gd['tiles'] ?? {};
  const placedTypes: string[] = Object.values(tilesObj).map((t: AnyObj) =>
    String(t['type'] ?? ''),
  );

  // Current player's hand (usually 0 or 1 tile in Carcassonne)
  const handArr: AnyObj[] = Array.isArray(gd['hand'])
    ? gd['hand']
    : Object.values(gd['hand'] ?? {});
  const handTypes: string[] = handArr.map((t: AnyObj) => String(t['type'] ?? ''));

  // BGA's deck_size is the authoritative draw-pile count (excludes both players'
  // hand tiles). Use it as N for probability calculations.
  const deckSize: number = parseInt(String(gd['deck_size'] ?? '0'), 10);

  // Player names + scores from gamedatas.players
  const myId = String(gameui['player_id'] ?? '');
  const activeId = String(gd['gamestate']?.['active_player'] ?? myId);
  const playersObj: AnyObj = gd['players'] ?? {};

  const players: PlayerInfo[] = Object.values(playersObj).map((p: AnyObj) => {
    const id = String(p['id'] ?? p['player_id'] ?? '');
    const committed = parseInt(String(p['score'] ?? '0'), 10) || 0;
    return {
      id,
      name: String(p['name'] ?? p['player_name'] ?? ''),
      color: '#' + String(p['color'] ?? '888888').replace(/^#/, ''),
      score: committed,
      partialScore: committed, // partial score disabled
      isActive: id === activeId,
    };
  });

  window.postMessage(
    { source: SOURCE, type: 'UPDATE_STATE', placedTypes, handTypes, deckSize, players },
    '*',
  );
}

// Marker used to detect if our hook is still in place
const HOOK_MARKER = '__ctt_hooked__';

function applyHook(gameui: AnyObj): void {
  // notif_playTile — fires for every tile placed by any player.
  // We only send a TILE_PLACED delta — we never call sendState() here
  // because gamedatas.tiles is a static snapshot and would reset our live counts.
  if (typeof gameui['notif_playTile'] === 'function' && !gameui['notif_playTile'][HOOK_MARKER]) {
    const orig = gameui['notif_playTile'].bind(gameui);
    const hooked = function (notif: AnyObj) {
      const result = orig(notif);
      const bgaType = String((notif['args'] ?? {})['type'] ?? '');
      if (bgaType) {
        window.postMessage({ source: SOURCE, type: 'TILE_PLACED', bgaType }, '*');
        setTimeout(() => { try { sendScores(gameui); } catch { /* ignore */ } }, 600);
      }
      return result;
    };
    (hooked as AnyObj)[HOOK_MARKER] = true;
    gameui['notif_playTile'] = hooked;
  }
}

function hookNotifications(gameui: AnyObj): void {
  // BGA resets notif_* instance methods during its own init cycle.
  // We re-apply our hook every 200ms; the HOOK_MARKER prevents double-wrapping.
  applyHook(gameui);
  setInterval(() => { try { applyHook(gameui); } catch { /* ignore */ } }, 200);
}

function tryInit(attempt = 0): void {
  try {
    const gameui: AnyObj | undefined = (window as AnyObj)['gameui'];
    if (!gameui || !gameui['gamedatas']) {
      if (attempt < 60) setTimeout(() => tryInit(attempt + 1), 500);
      return;
    }
    sendState(gameui);
    hookNotifications(gameui);
  } catch {
    if (attempt < 60) setTimeout(() => tryInit(attempt + 1), 500);
  }
}

/** Send only player scores (not tile counts) — used for manual rescan. */
function sendScores(gameui: AnyObj): void {
  const gd: AnyObj = gameui['gamedatas'];
  if (!gd) return;
  const myId = String(gameui['player_id'] ?? '');
  const activeId = String(gd['gamestate']?.['active_player'] ?? myId);
  const playersObj: AnyObj = gd['players'] ?? {};
  const deckSize: number = parseInt(String(gd['deck_size'] ?? '0'), 10);
  const players = Object.values(playersObj).map((p: AnyObj) => {
    const id = String(p['id'] ?? p['player_id'] ?? '');
    const committed = parseInt(String(p['score'] ?? '0'), 10) || 0;
    return { id, name: String(p['name'] ?? ''), color: '#' + String(p['color'] ?? '888888').replace(/^#/, ''), score: committed, partialScore: committed, isActive: id === activeId };
  });
  window.postMessage({ source: SOURCE, type: 'SCORE_UPDATE', players, deckSize }, '*');
}

// Listen for rescan requests from the panel (content script posts CTT_ RESCAN)
window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.data?.source === SOURCE && ev.data?.type === 'RESCAN') {
    const gameui = (window as AnyObj)['gameui'];
    if (gameui) { try { sendScores(gameui); } catch { /* ignore */ } }
  }
});

tryInit();

// The live table, posted whenever it changes (cheap DOM read, every 700 ms): for the
// tracker's "if the game ended now" scores (everyone) and for the coach
let lastView = '';
setInterval(() => {
  try {
    const gu = (window as AnyObj)['gameui'];
    if (!gu) return;
    const view = readBgaView();
    if (!view) return;
    const json = JSON.stringify(view);
    if (json === lastView) return;
    lastView = json;
    window.postMessage({ source: SOURCE, type: 'BOARD_VIEW', view }, '*');
    // alpha: only the allowed accounts get the coach
    const name = gu.gamedatas?.players?.[gu.player_id]?.name;
    if (coachAllowed(name)) window.postMessage({ source: SOURCE, type: 'COACH_VIEW', view, autoplay: autoplayAllowed(name) }, '*');
  } catch { /* ignore */ }
}, 700);

// ── Auto-play (only accounts in AUTOPLAY_PLAYERS, at tables the user confirmed) ──
// The coach (content script) sends the move its full search chose; it is sent to
// BGA with the same actions as clicking the tile, confirming, and picking a meeple.
interface AutoMove { x: number; y: number; ori: number; meeplePos: number | null; handType: string }
let autoBusy = false;

function autoReport(ok: boolean, text: string) {
  window.postMessage({ source: SOURCE, type: 'AUTOPLAY_RESULT', ok, text }, '*');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function autoplay(m: AutoMove): Promise<void> {
  const gu: AnyObj | undefined = (window as AnyObj)['gameui'];
  if (!gu || !autoplayAllowed(gu.gamedatas?.players?.[gu.player_id]?.name)) return;
  const state = (): AnyObj => gu.last_server_state ?? gu.gamedatas?.gamestate ?? {};
  const mine = () => !gu.isSpectator && gu.isCurrentPlayerActive?.() === true;
  if (!mine() || state().name !== 'playTile') return autoReport(false, 'no es tu turno de poner ficha');
  const hand: AnyObj[] = Object.values(gu.gamedatas?.hand ?? {}).filter(Boolean) as AnyObj[];
  const tile = gu.gamedatas.hand?.[gu.current_tile_no] ?? hand[0];
  if (!tile || String(tile.type) !== m.handType) return autoReport(false, 'la ficha en mano no es la que analizó el coach');
  const tileId = String(tile.id);

  try {
    await gu.bga.actions.performAction('actPlayTile', { id: tileId, x: m.x, y: m.y, ori: m.ori });
  } catch (e) {
    return autoReport(false, `BGA rechazó la ficha: ${String(e)}`);
  }

  // then the meeple step (BGA skips it when there is nowhere to put one)
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    const st = state();
    if (st.name === 'canPlayPartisan' && mine()) {
      const spots: AnyObj[] = Object.values(st.args?.spots ?? {});
      const ok = m.meeplePos != null && spots.some((s) => String(s.tile) === tileId && Number(s.pos) === m.meeplePos);
      try {
        if (m.meeplePos == null) await gu.bga.actions.performAction('actNoPartisan');
        else if (ok) await gu.bga.actions.performAction('actPlayPartisan', { tile: tileId, pos: m.meeplePos, type: 'normal' });
        else return autoReport(false, 'el meeple elegido no está permitido: ponelo vos');
      } catch (e) {
        return autoReport(false, `BGA rechazó el meeple: ${String(e)}`);
      }
      return autoReport(true, '');
    }
    if (st.name !== 'playTile' && st.name !== 'canPlayPartisan') return autoReport(true, '');
    if (!mine()) return autoReport(true, '');
  }
  autoReport(false, 'BGA no pasó al paso del meeple');
}

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window || ev.data?.source !== SOURCE || ev.data?.type !== 'AUTOPLAY_MOVE') return;
  if (autoBusy) return;
  autoBusy = true;
  void autoplay(ev.data.move as AutoMove).finally(() => (autoBusy = false));
});
