/**
 * Coach controller (content script). Receives the live table read by the page
 * script, and when it is our turn with a tile in hand: rebuilds the position,
 * encodes it, asks the service worker for the network's evaluation and draws the
 * top 5 placements on the board.
 *
 * Three stages: first the policy (what strong players would play) gives the boxes at
 * once; then the offscreen document runs one tree search (MCTS, as in training),
 * playing the game forward with the tiles that may come, which reports what it has
 * halfway (PROGRESS_MS) and at the end (BUDGET_MS or the simulation cap). Its value
 * head knows the score, so the search ranks moves by our chance of winning the
 * game (behind: it looks for points; ahead: it plays safe); the boxes are re-ranked
 * and show that chance.
 */
import type { BgaView } from './bga-view';
import { buildGame, toOri } from './snapshot';
import { encode } from './nn/encode';
import { FEATURE_ORDER } from './engine/bga-map';
import { TILE_BY_ID } from './engine/tiles';
import { rotatedEdges, rotatedSegments } from './engine/geometry';
import type { AiMove } from './ai/move';
import type { RootMove } from './search';
import { clearOverlay, renderOverlay, type Suggestion } from './overlay';
import type { CancelRequest, EvalRequest, EvalResponse, SearchProgress, SearchRequest, SearchResponse } from './protocol';
import { autoplayEnabled, coachEnabled, setAutoplayEnabled, setCoachEnabled, setTableConfirmed, tableConfirmed } from './access';
import { setAutoplayStatus, setAutoplayToggle, setCoachStatus, showAutoplayToggle, showCoachToggle } from '../panel/panel';

const TOP = 5;
const PROGRESS_MS = 6500; // the search shows what it has so far
const BUDGET_MS = 13000; // search time per decision; with a good GPU the cap (3000, search.ts) comes first
let lastKey = '';
let busy = false;
let pending: BgaView | null = null;
let lastView: BgaView | null = null;
/** meeples as the coach read them from the board: ours free / on the board, the rival's free */
type MeepleInfo = { free: number; placed: number; rivalFree: number };
let shown: { key: string; suggestions: Suggestion[]; view: BgaView; meeples: MeepleInfo; thinking: boolean } | null = null;
/** The search under way, waiting for its halfway report. */
let progress: { id: string; show: (r: SearchResponse) => void } | null = null;

/** The decision being thought about is over: its search ends now and its answer is ignored. */
function abandon() {
  lastKey = '';
  shown = null;
  clearOverlay();
  if (progress) chrome.runtime.sendMessage({ type: 'CTT_COACH_CANCEL', id: progress.id } satisfies CancelRequest).catch(() => undefined);
  progress = null;
}

/** What identifies a decision: the board, the meeples, whose turn and the tile in hand. */
function decisionKey(v: BgaView) {
  return [v.active, v.handType, v.tiles.length, v.tiles.map((t) => t.id).join('.'), v.parts.map((p) => `${p.tile}_${p.pos}`).join('.')].join('|');
}

/** BGA pos for an engine segment of a tile (inverse of FEATURE_ORDER). */
function posOf(letter: string, seg: number): number | null {
  for (const [pos, s] of Object.entries(FEATURE_ORDER[letter] ?? {})) if (s === seg) return Number(pos);
  return null;
}

/**
 * Moves that leave the same board are one choice: a symmetric tile (e.g. the
 * cloister) in different rotations, with the meeple on the same feature.
 */
function outcomeKey(letter: string, m: AiMove): string {
  const def = TILE_BY_ID[letter];
  let meeple = '-';
  if (m.meeple != null) {
    const seg = rotatedSegments(def, m.rot)[m.meeple] as { kind: string; edges?: number[]; nodes?: number[] };
    meeple = `${seg.kind}:${[...(seg.edges ?? seg.nodes ?? [])].sort().join('')}`;
  }
  return `${m.x},${m.y}|${rotatedEdges(def, m.rot).join('')}|${meeple}`;
}

/**
 * Asks the engine. Never waits forever: an answer that doesn't come within
 * `timeoutMs` counts as a failure, so the coach retries instead of staying busy.
 */
function ask<Q extends EvalRequest | SearchRequest, R = Q extends EvalRequest ? EvalResponse : SearchResponse>(req: Q, timeoutMs: number): Promise<R> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: 'el motor no respondió a tiempo' } as R), timeoutMs);
    const done = (r: R) => {
      clearTimeout(timer);
      resolve(r);
    };
    try {
      chrome.runtime.sendMessage(req, (res?: R) => {
        if (chrome.runtime.lastError || !res) done({ ok: false, error: chrome.runtime.lastError?.message ?? 'sin respuesta' } as R);
        else done(res as R);
      });
    } catch (e) {
      done({ ok: false, error: String(e) } as R);
    }
  });
}

const RETRY_MS = 5000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** After a failure: forget the decision and try it again in a few seconds. */
function retryLater() {
  lastKey = '';
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    if (lastView) void onView(lastView);
  }, RETRY_MS);
}

/** The search's moves, best first: equivalent moves pooled, at most TOP. */
function rankSearch(letter: string, moves: RootMove[]) {
  const pooled = new Map<string, { m: AiMove; n: number; w: number; d: number; p: number; best: number }>();
  for (const r of moves) {
    const k = outcomeKey(letter, r.move);
    const t = pooled.get(k) ?? { m: r.move, n: 0, w: 0, d: 0, p: 0, best: -1 };
    t.n += r.visits;
    t.w += r.q * r.visits;
    t.d += r.diff * r.visits;
    t.p += r.prior;
    if (r.visits > t.best) {
      t.best = r.visits;
      t.m = r.move;
    }
    pooled.set(k, t);
  }
  // rank by a pessimistic estimate of the chance of winning: a move tried a few
  // times can look good by luck, so its mean is lowered by its uncertainty
  const lcb = (t: { n: number; w: number }) => t.w / t.n - 1 / Math.sqrt(t.n);
  return [...pooled.values()]
    .filter((t) => t.n > 0)
    .sort((a, b) => lcb(b) - lcb(a) || b.n - a.n)
    .slice(0, TOP);
}

async function think(view: BgaView) {
  const key = decisionKey(view);
  const built = buildGame(view, view.handType!);
  if ('error' in built) {
    console.warn('[coach]', built.error);
    lastKey = ''; // often a tile mid-animation: retry on the next read
    return;
  }
  const g = built.game;
  const mySeat = built.seats.indexOf(view.active);
  const supply = new Map(built.snapshot.supply);
  const meeples: MeepleInfo = {
    free: supply.get(mySeat) ?? 0,
    placed: built.snapshot.meeples.filter((m) => m.player === mySeat).length,
    rivalFree: supply.get(1 - mySeat) ?? 0,
  };
  console.info('[coach] meeples leídos:', built.snapshot.meeples, 'libres:', built.snapshot.supply);
  const e = encode(g);
  if (!e.legalMoves.length) return;
  const res = await ask(
    {
      type: 'CTT_COACH_EVAL',
      cells: Array.from(e.cells),
      nCells: e.nCells,
      globals: Array.from(e.globals),
      legal: Array.from(e.legal),
    },
    // another table's search may hold the engine: it runs one network call at a time
    BUDGET_MS + 30000,
  );
  if (!res.ok || !res.logits) {
    console.warn('[coach] evaluación falló:', res.error);
    setCoachStatus(`no disponible: ${res.error ?? 'error del motor'}`);
    if (lastKey === key) retryLater();
    return;
  }
  setCoachStatus('');
  if (lastKey !== key) return; // the table moved on meanwhile
  const max = Math.max(...res.logits);
  const p = res.logits.map((l) => Math.exp(l - max));
  const sum = p.reduce((a, b) => a + b, 0);
  const letter = g.currentTile!.defId;
  // merge equivalent moves (their shares add up), keep the likeliest representative
  const groups = new Map<string, { k: number; p: number }>();
  for (let k = 0; k < p.length; k++) {
    const key = outcomeKey(letter, e.legalMoves[k]);
    const gr = groups.get(key);
    if (!gr) groups.set(key, { k, p: p[k] });
    else {
      gr.p += p[k];
      if (p[k] > p[gr.k]) gr.k = k;
    }
  }
  const kind = (seg: number | null) => (seg == null ? null : TILE_BY_ID[letter].segments[seg]?.kind ?? null);
  const toSuggestion = (m: AiMove, r: number, prob: number, extra: Partial<Suggestion> = {}): Suggestion => ({
    rank: r + 1,
    x: m.x,
    y: m.y,
    ori: toOri(letter, m.rot),
    meeplePos: m.meeple == null ? null : posOf(letter, m.meeple),
    meepleKind: kind(m.meeple ?? null),
    prob,
    ...extra,
  });

  // stage 1: the policy alone, at once
  const policy = [...groups.values()].sort((a, b) => b.p - a.p).slice(0, TOP);
  shown = { key, suggestions: policy.map((c, r) => toSuggestion(e.legalMoves[c.k], r, c.p / sum)), view, meeples, thinking: true };
  draw();
  console.info(`[coach] política en ${res.ms} ms; valor ${res.value?.toFixed(2)}`);

  // stages 2 and 3: the tree search, halfway and finished; equivalent moves pool their visits
  const showSearch = (sr: SearchResponse, final: boolean) => {
    const ranked = rankSearch(letter, sr.moves!);
    if (!ranked.length) return;
    const suggestions = ranked.map((t, r) => toSuggestion(t.m, r, t.p, { win: (1 + t.w / t.n) / 2, margin: t.d / t.n }));
    shown = { key, suggestions, view, meeples, thinking: !final };
    draw();
    console.info(`[coach] búsqueda ${final ? 'final' : 'parcial'}: ${sr.simulations} simulaciones en ${sr.ms} ms (${sr.detail})`);
  };
  const id = `${Date.now()}-${Math.random()}`;
  progress = { id, show: (r) => lastKey === key && r.moves && showSearch(r, false) };
  const sr = await ask({ type: 'CTT_COACH_SEARCH', snapshot: built.snapshot, budgetMs: BUDGET_MS, progressMs: PROGRESS_MS, id }, 2 * BUDGET_MS + 30000);
  progress = null;
  if (!sr.ok || !sr.moves) {
    console.warn('[coach] búsqueda falló:', sr.error);
    if (lastKey === key) retryLater(); // the boxes stay meanwhile
    return;
  }
  if (lastKey !== key) return; // the table moved on meanwhile
  showSearch(sr, true);
  // auto-play: only now, with the full search done, play its best move
  if (shown?.key === key && !shown.thinking && shown.suggestions[0]?.win != null && autoplayOn(view) && view.realTurn && autoSentKey !== key) {
    autoSentKey = key;
    const s0 = shown.suggestions[0];
    setAutoplayStatus('jugando…');
    window.postMessage({ source: 'CTT_', type: 'AUTOPLAY_MOVE', move: { x: s0.x, y: s0.y, ori: s0.ori, meeplePos: s0.meeplePos, handType: view.handType } }, '*');
  }
}

/** Auto-play state: allowed for this account (sent by the page script), and the last decision played. */
let autoAllowed = false;
let autoShown = false;
let autoSentKey = '';

/** Auto-play is on for this table: switch on, account allowed, and the rivals confirmed as BGA test accounts. */
function autoplayOn(view: BgaView): boolean {
  return autoAllowed && coachEnabled() && autoplayEnabled() && view.tableId > 0 && tableConfirmed(view.tableId) === true;
}

/** Once per table, with auto-play on: ask whether every rival is a BGA test account. */
function confirmTable(view: BgaView) {
  if (!autoAllowed || !coachEnabled() || !autoplayEnabled() || view.spectator || !view.tableId) return;
  if (tableConfirmed(view.tableId) != null) return;
  const rivals = view.order.filter((id) => id !== view.me).map((id) => view.names[id] || String(id));
  const ok = window.confirm(
    `Auto-juego en la mesa ${view.tableId}\n\nRivales: ${rivals.join(', ')}\n\n` +
      '¿Todos son cuentas de prueba de BGA que saben que es auto-juego?\n\n' +
      'Aceptar: juega solo en esta mesa.  Cancelar: jugás vos.',
  );
  setTableConfirmed(view.tableId, ok);
  setAutoplayStatus(ok ? '' : 'apagado en esta mesa (rivales no confirmados)');
}

function draw() {
  if (!shown || !coachEnabled()) return;
  const v = shown.view;
  const color = Object.entries(v.colors).find(([, id]) => id === v.active)?.[0] ?? 'ffffff';
  renderOverlay(shown.suggestions, { tileSize: v.tileSize, artStyle: v.handArtStyle ?? '', spots: v.handSpots, color, meeples: shown.meeples, thinking: shown.thinking });
}

let toggleShown = false;

async function onView(view: BgaView) {
  if (!toggleShown) {
    // views only arrive for the allowed accounts (content/injected.ts)
    toggleShown = true;
    showCoachToggle(coachEnabled(), (on) => {
      setCoachEnabled(on);
      lastKey = '';
      shown = null;
      clearOverlay();
      if (on && lastView) void onView(lastView);
    });
  }
  if (autoAllowed && !autoShown) {
    autoShown = true;
    showAutoplayToggle(autoplayEnabled(), (on) => {
      setAutoplayEnabled(on);
      setAutoplayStatus('');
      // turning it on asks again for this table
      if (lastView?.tableId) setTableConfirmed(lastView.tableId, null);
      if (on && lastView) {
        confirmTable(lastView);
        if (tableConfirmed(lastView.tableId) !== true) {
          setAutoplayEnabled(false);
          setAutoplayToggle(false);
        }
        lastKey = '';
        void onView(lastView);
      }
    });
  }
  lastView = view;
  if (!coachEnabled()) return;
  confirmTable(view);
  if (!view.supported) setCoachStatus(view.reason ? `no disponible: ${view.reason}` : '');
  const ready = view.supported && view.myTurn && view.stateName === 'playTile' && !!view.handType;
  if (!ready) {
    pending = null;
    abandon();
    return;
  }
  const key = decisionKey(view);
  if (key === lastKey) {
    // BGA may redraw the board: put the boxes back if they were removed
    if (shown && !document.getElementById('ctt-coach')) draw();
    return;
  }
  // a table in a background tab waits: the engine (one for every tab) goes to the
  // table on screen, and this one thinks when its tab is shown (visibilitychange)
  if (document.hidden && !autoplayOn(view)) return;
  if (busy) {
    abandon();
    pending = view;
    return;
  }
  lastKey = key;
  busy = true;
  try {
    await think(view);
  } finally {
    busy = false;
    const next = pending;
    pending = null;
    if (next) void onView(next);
  }
}

export function initCoach() {
  chrome.runtime.onMessage.addListener((msg: SearchProgress) => {
    if (msg?.type === 'CTT_COACH_PROGRESS' && msg.res.ok && progress?.id === msg.id) progress.show(msg.res);
  });
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window || ev.data?.source !== 'CTT_' || ev.data?.type !== 'COACH_VIEW') return;
    autoAllowed = ev.data.autoplay === true;
    void onView(ev.data.view as BgaView);
  });
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window || ev.data?.source !== 'CTT_' || ev.data?.type !== 'AUTOPLAY_RESULT') return;
    setAutoplayStatus(ev.data.ok ? '' : String(ev.data.text ?? 'error'));
    if (!ev.data.ok) console.warn('[coach] auto-juego:', ev.data.text);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && lastView) void onView(lastView);
  });
}
