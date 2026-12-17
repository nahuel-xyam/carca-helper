/**
 * Draws the coach's suggestions. Two parts:
 *  - on BGA's board (inside #map_scrollable_oversurface, the layer BGA pans and
 *    zooms): a green outline on each suggested cell with the ranks of the
 *    suggestions that go there ("1 5"). Transparent and click-through, so placing
 *    the tile and BGA's own tooltips work as usual.
 *  - a floating list on the left: one row per suggestion with the tile in the
 *    suggested rotation and the meeple, the chance of winning and the details.
 *    Hovering a row shows the tile ghosted in its cell; clicking (or tapping) it
 *    keeps it shown and opens the move's card of concrete facts (facts.ts).
 * The list can be dragged by its header; its place is remembered. A square button at
 * the top left (like the tile tracker's, which sits at the bottom left) hides and
 * shows it, for small screens; that choice is remembered too. The board outlines stay.
 */

import type { MoveCard } from './facts';

export interface Suggestion {
  rank: number; // 1..5
  x: number;
  y: number;
  ori: number; // BGA 1..4
  meeplePos: number | null; // BGA pos on the tile
  meepleKind: string | null;
  prob: number; // 0..1 share of the network's preference
  win?: number; // 0..1 estimated chance of winning after this move (lookahead)
  margin?: number; // expected final score difference for us (points)
  card?: MoveCard; // the move's concrete facts, shown when the row is clicked
}

export interface OverlayInfo {
  tileSize: number;
  artStyle: string; // background-position of the hand tile art
  spots: Record<string, { xpos: number; ypos: number }> | null;
  color: string; // our meeple colour, 'rrggbb'
  /** meeples as read from the board, shown so a misread board is easy to spot */
  meeples?: { free: number; placed: number; rivalFree: number };
}

const ROOT_ID = 'ctt-coach';
const LIST_ID = 'ctt-coach-list';
const STYLE_ID = 'ctt-coach-style';
const FAB_ID = 'ctt-coach-fab';
const POS_KEY = 'ctt_coach_list_pos';
const MIN_KEY = 'ctt_coach_list_min';
/** narrow screens (phones): a narrower list with smaller tiles */
const NARROW = 499;
const narrow = () => innerWidth <= NARROW;
const miniSize = () => (narrow() ? 30 : 44); // tile preview size in the list, px
/** below this share of the network's intuition, a search pick is flagged as unusual */
const RARE = 0.02;
/** the suggestion whose card is open, kept across rebuilds of the list (same decision) */
let openKey: string | null = null;
const moveId = (s: Suggestion) => `${s.x},${s.y},${s.ori},${s.meeplePos}`;
const KIND_ES: Record<string, string> = { city: 'ciudad', road: 'camino', field: 'campo', cloister: 'monasterio' };

const CSS = `
#${ROOT_ID} { position:absolute; left:0; top:0; width:0; height:0; z-index:50; pointer-events:none; }
#${ROOT_ID} .ctt-cell { position:absolute; box-sizing:border-box; border:3px solid #2ecc40; border-radius:4px;
  background:transparent; pointer-events:none; box-shadow:0 0 0 1px rgba(0,0,0,.45), inset 0 0 0 1px rgba(0,0,0,.35); }
#${ROOT_ID} .ctt-cell.hot { border-color:#ffd400; border-width:4px; }
#${ROOT_ID} .ctt-ranks { position:absolute; left:3px; top:3px; display:flex; gap:3px; }
#${ROOT_ID} .ctt-rank, #${LIST_ID} .ctt-rank { min-width:18px; height:18px; border-radius:9px; padding:0 3px; box-sizing:border-box;
  background:#2ecc40; color:#fff; font:bold 12px/18px Arial,sans-serif; text-align:center; box-shadow:0 1px 3px rgba(0,0,0,.6); }
#${ROOT_ID} .ctt-ghost { position:absolute; opacity:.8; pointer-events:none; display:none; }
#${ROOT_ID} .ctt-meeple, #${LIST_ID} .ctt-meeple { position:absolute; width:22%; height:22%; margin:-11% 0 0 -11%; border-radius:50%;
  border:2px solid #fff; box-shadow:0 0 4px #000; box-sizing:border-box; }
#${ROOT_ID} .ctt-art, #${LIST_ID} .ctt-art { position:absolute; inset:0; }

#${FAB_ID} { position:fixed; left:16px; top:88px; z-index:2147483646; width:40px; height:40px; border-radius:8px; padding:0;
  background:#4a3728; color:#f5e6d0; border:2px solid #c8a97e; cursor:pointer; display:flex; align-items:center;
  justify-content:center; font-size:20px; box-shadow:0 2px 10px rgba(0,0,0,.45); transition:background .15s, transform .1s; }
#${FAB_ID}:hover { background:#6b4f3a; transform:scale(1.05); }
#${LIST_ID}.ctt-min { display:none; }
#${LIST_ID} { position:fixed; left:12px; top:136px; z-index:2147483646; width:210px; background:#1e1e24; color:#eee;
  border:1px solid #444; border-radius:8px; box-shadow:0 4px 18px rgba(0,0,0,.5); font:12px/1.3 system-ui,sans-serif;
  user-select:none; overflow:hidden; }
#${LIST_ID} .ctt-lhead { background:#4a3728; color:#f5e6d0; padding:4px 8px; font-weight:700; cursor:move; touch-action:none;
  display:flex; justify-content:space-between; }
#${LIST_ID} .ctt-lhead span:last-child { font-weight:400; opacity:.8; }
#${LIST_ID} .ctt-meeples { padding:3px 8px; color:#bbb; font-size:11px; border-top:1px solid #333; display:flex; align-items:center; gap:5px; }
#${LIST_ID} .ctt-dot { width:9px; height:9px; border-radius:50%; border:1px solid #fff; flex:none; }
#${LIST_ID} .ctt-row { display:flex; align-items:center; gap:7px; padding:4px 6px; cursor:pointer; border-top:1px solid #333; }
#${LIST_ID} .ctt-row:hover, #${LIST_ID} .ctt-row.hot { background:#34343d; }
#${LIST_ID} .ctt-tile { position:relative; flex:none; width:44px; height:44px; border-radius:3px; overflow:hidden; }
#${LIST_ID} .ctt-mini { position:absolute; left:0; top:0; transform-origin:0 0; }
#${LIST_ID} .ctt-info { flex:1; min-width:0; }
#${LIST_ID} .ctt-win { font-size:15px; font-weight:700; color:#7ee08a; }
#${LIST_ID} .ctt-bar { height:4px; background:#333; border-radius:2px; margin:2px 0; }
#${LIST_ID} .ctt-bar div { height:100%; background:#2ecc40; border-radius:2px; }
#${LIST_ID} .ctt-det { color:#aaa; font-size:11px; }
#${LIST_ID} .ctt-warn { color:#ffb020; font-size:11px; font-weight:600; }
#${LIST_ID} .ctt-card { display:none; padding:5px 8px 7px; background:#26262e; border-top:1px solid #333; font-size:11px; line-height:1.35; }
#${LIST_ID} .ctt-card.open { display:block; }
#${LIST_ID} .ctt-card .ctt-nums { color:#ddd; margin-bottom:3px; }
#${LIST_ID} .ctt-card .ctt-nums b { color:#fff; }
#${LIST_ID} .ctt-card .ctt-up { color:#7ee08a; }
#${LIST_ID} .ctt-card .ctt-down { color:#ff7a6b; }
#${LIST_ID} .ctt-card .ctt-fact { display:flex; gap:4px; margin-top:2px; }
#${LIST_ID} .ctt-card .ctt-fact span:first-child { flex:none; width:12px; text-align:center; font-weight:700; }
#${LIST_ID} .ctt-card .good span:first-child { color:#7ee08a; }
#${LIST_ID} .ctt-card .bad span:first-child { color:#ff7a6b; }
#${LIST_ID} .ctt-card .info span:first-child { color:#8fb8ff; }
#${LIST_ID} .ctt-card .ctt-none { color:#999; font-style:italic; margin-top:2px; }
#${ROOT_ID} .ctt-rank.warn, #${LIST_ID} .ctt-rank.warn { background:#ffb020; color:#111; }
@media (max-width: ${NARROW}px) {
  #${LIST_ID} { width:160px; font-size:11px; }
  #${LIST_ID} .ctt-lhead { padding:3px 6px; }
  #${LIST_ID} .ctt-meeples { font-size:10px; padding:2px 6px; }
  #${LIST_ID} .ctt-row { gap:5px; padding:3px 4px; }
  #${LIST_ID} .ctt-tile { width:30px; height:30px; }
  #${LIST_ID} .ctt-win { font-size:13px; }
  #${LIST_ID} .ctt-det, #${LIST_ID} .ctt-warn, #${LIST_ID} .ctt-card { font-size:10px; }
  #${FAB_ID} { width:36px; height:36px; font-size:18px; }
}
`;

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = CSS;
  (document.head ?? document.documentElement).appendChild(st);
}

/** A tile art div (BGA's own classes, so its sprite sheet is used), rotated, with the meeple. */
function art(info: OverlayInfo, s: Suggestion): HTMLElement {
  const a = document.createElement('div');
  a.className = 'tile_art second_edition ctt-art';
  a.setAttribute('style', `${info.artStyle} transform: rotate(${(s.ori - 1) * 90}deg);`);
  if (s.meeplePos != null) {
    const spot = info.spots?.[String(s.meeplePos)];
    const m = document.createElement('div');
    m.className = 'ctt-meeple';
    m.style.background = `#${info.color}`;
    // spots are the partisan's top-left in an unrotated tile; aim at its centre
    const cx = spot ? ((spot.xpos + 10) / 89) * 100 : 50;
    const cy = spot ? ((spot.ypos + 10) / 89) * 100 : 50;
    m.style.left = `${cx}%`;
    m.style.top = `${cy}%`;
    a.appendChild(m);
  }
  return a;
}

/** The search ranks it high but strong players almost never play it: worth a second look. */
const rare = (s: Suggestion) => s.win != null && s.prob < RARE;

function details(s: Suggestion): string {
  const meeple = s.meepleKind ? `meeple en ${KIND_ES[s.meepleKind] ?? s.meepleKind}` : 'sin meeple';
  const parts = [meeple];
  if (s.margin != null) {
    const m = Math.round(s.margin);
    parts.push(`${m > 0 ? '+' : ''}${m} pts`);
  }
  parts.push(`top ${Math.round(s.prob * 100)}%`);
  return parts.join(' · ');
}

function tooltip(s: Suggestion): string {
  const meeple = s.meepleKind ? `con meeple en ${KIND_ES[s.meepleKind] ?? s.meepleKind}` : 'sin meeple';
  if (s.win == null) return `Sugerencia ${s.rank}: ${meeple} (calculando probabilidad de ganar…)`;
  const m = s.margin != null ? Math.round(s.margin) : null;
  return (
    `Sugerencia ${s.rank}: ${meeple}\n` +
    `Probabilidad estimada de ganar el partido: ${Math.round(s.win * 100)}%` +
    (m != null ? `\nDiferencia final esperada: ${m > 0 ? '+' : ''}${m} puntos` : '') +
    `\n(los jugadores fuertes la eligen el ${Math.round(s.prob * 100)}% de las veces)` +
    (rare(s)
      ? '\n⚠ La búsqueda la prefiere, pero los jugadores fuertes casi nunca la harían: puede ser un error de la red (suele pasar con granjeros). Mirala con cuidado.'
      : '')
  );
}

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0');
/** A change of score, green when it favours us (`theirs`: a change of the rival's score). */
const change = (n: number, theirs = false) => {
  const good = theirs ? n < 0 : n > 0, bad = theirs ? n > 0 : n < 0;
  return `<span class="${good ? 'ctt-up' : bad ? 'ctt-down' : ''}">${signed(n)}</span>`;
};

/** The facts card under a row (hidden until the row is clicked). */
function factsCard(c: MoveCard): HTMLElement {
  const el = document.createElement('div');
  el.className = 'ctt-card';
  const nums = document.createElement('div');
  nums.className = 'ctt-nums';
  const now = c.now.me || c.now.rival ? `Ahora: vos ${signed(c.now.me)} · rival ${signed(c.now.rival)}<br>` : '';
  nums.innerHTML =
    now +
    `Si termina ya: vos <b>${c.end.me}</b> (${change(c.end.meDelta)}) · rival <b>${c.end.rival}</b> (${change(c.end.rivalDelta, true)})`;
  el.appendChild(nums);
  const MARK = { good: '✓', bad: '✗', info: '•' } as const;
  for (const f of c.facts) {
    const row = document.createElement('div');
    row.className = `ctt-fact ${f.tone}`;
    const mark = document.createElement('span');
    mark.textContent = MARK[f.tone];
    const text = document.createElement('span');
    text.textContent = f.text;
    row.append(mark, text);
    el.appendChild(row);
  }
  if (!c.facts.length) {
    const none = document.createElement('div');
    none.className = 'ctt-none';
    none.textContent = 'Sin cierres, uniones ni bloqueos: es una jugada de posición.';
    el.appendChild(none);
  }
  return el;
}

function rank(n: number, warn = false): HTMLElement {
  const r = document.createElement('div');
  r.className = warn ? 'ctt-rank warn' : 'ctt-rank';
  r.textContent = String(n);
  return r;
}

/** Drag the list by its header (mouse and touch); the place is kept in localStorage. */
function draggable(list: HTMLElement, handle: HTMLElement) {
  try {
    const saved = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null');
    if (saved && typeof saved.x === 'number') {
      list.style.left = `${Math.min(Math.max(0, saved.x), innerWidth - 60)}px`;
      list.style.top = `${Math.min(Math.max(0, saved.y), innerHeight - 30)}px`;
    }
  } catch {
    /* ignore */
  }
  handle.addEventListener('pointerdown', (ev) => {
    const r = list.getBoundingClientRect();
    const dx = ev.clientX - r.left;
    const dy = ev.clientY - r.top;
    handle.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => {
      list.style.left = `${Math.min(Math.max(0, e.clientX - dx), innerWidth - 60)}px`;
      list.style.top = `${Math.min(Math.max(0, e.clientY - dy), innerHeight - 30)}px`;
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      localStorage.setItem(POS_KEY, JSON.stringify({ x: parseInt(list.style.left), y: parseInt(list.style.top) }));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

/** Removes the boxes, the list and its button (a new decision: no card stays open). */
export function clearOverlay() {
  openKey = null;
  removeOverlay();
}

function removeOverlay() {
  document.getElementById(ROOT_ID)?.remove();
  document.getElementById(LIST_ID)?.remove();
  document.getElementById(FAB_ID)?.remove();
}

/** The button that hides and shows the list (the choice is kept in localStorage). */
function minimizeButton(list: HTMLElement): HTMLElement {
  const fab = document.createElement('button');
  fab.id = FAB_ID;
  fab.textContent = '💡';
  const set = (min: boolean) => {
    list.classList.toggle('ctt-min', min);
    fab.title = min ? 'Mostrar las sugerencias' : 'Ocultar las sugerencias';
  };
  set(localStorage.getItem(MIN_KEY) === '1');
  fab.addEventListener('click', () => {
    const min = !list.classList.contains('ctt-min');
    localStorage.setItem(MIN_KEY, min ? '1' : '0');
    set(min);
  });
  return fab;
}

export function renderOverlay(suggestions: Suggestion[], info: OverlayInfo): boolean {
  const surface = document.getElementById('map_scrollable_oversurface');
  if (!surface) return false;
  ensureStyle();
  // keep the list's scroll/hover state simple: rebuild both parts
  removeOverlay();
  const root = document.createElement('div');
  root.id = ROOT_ID;
  const T = info.tileSize;

  // board: one outlined cell per position, with the ranks that go there
  const cells = new Map<string, { el: HTMLElement; ranks: HTMLElement }>();
  for (const s of suggestions) {
    const key = `${s.x},${s.y}`;
    let c = cells.get(key);
    if (!c) {
      const el = document.createElement('div');
      el.className = 'ctt-cell';
      Object.assign(el.style, { left: `${s.x * T}px`, top: `${s.y * T}px`, width: `${T}px`, height: `${T}px` });
      const ranks = document.createElement('div');
      ranks.className = 'ctt-ranks';
      el.appendChild(ranks);
      c = { el, ranks };
      cells.set(key, c);
    }
    c.ranks.appendChild(rank(s.rank, rare(s)));
  }

  // list
  const list = document.createElement('div');
  list.id = LIST_ID;
  const head = document.createElement('div');
  head.className = 'ctt-lhead';
  const searching = suggestions.some((s) => s.win == null);
  head.innerHTML = `<span>Sugerencias</span><span>${searching ? 'pensando…' : 'ganar %'}</span>`;
  list.appendChild(head);
  draggable(list, head);
  if (info.meeples) {
    const mi = document.createElement('div');
    mi.className = 'ctt-meeples';
    mi.title = 'Meeples según lo que la extensión lee del tablero. Si no coincide con BGA, avisá: está leyendo mal el tablero.';
    mi.innerHTML = `<span class="ctt-dot" style="background:#${info.color}"></span>`;
    mi.append(`tuyos: ${info.meeples.free} libres, ${info.meeples.placed} en el tablero · rival: ${info.meeples.rivalFree} libres`);
    list.appendChild(mi);
  }

  let pinned: HTMLElement | null = null;
  for (const s of suggestions) {
    const ghost = document.createElement('div');
    ghost.className = 'ctt-ghost';
    Object.assign(ghost.style, { left: `${s.x * T}px`, top: `${s.y * T}px`, width: `${T}px`, height: `${T}px` });
    ghost.appendChild(art(info, s));
    root.appendChild(ghost);
    const cell = cells.get(`${s.x},${s.y}`)!.el;

    const row = document.createElement('div');
    row.className = 'ctt-row';
    row.title = tooltip(s);
    row.appendChild(rank(s.rank, rare(s)));
    const tile = document.createElement('div');
    tile.className = 'ctt-tile';
    const mini = document.createElement('div');
    mini.className = 'ctt-mini';
    Object.assign(mini.style, { width: `${T}px`, height: `${T}px`, transform: `scale(${miniSize() / T})` });
    mini.appendChild(art(info, s));
    tile.appendChild(mini);
    row.appendChild(tile);
    const inf = document.createElement('div');
    inf.className = 'ctt-info';
    const win = s.win != null ? Math.round(s.win * 100) : null;
    inf.innerHTML =
      `<div class="ctt-win">${win != null ? `${win}%` : '…'}</div>` +
      `<div class="ctt-bar"><div style="width:${win ?? 0}%"></div></div>` +
      `<div class="ctt-det"></div>` +
      (rare(s) ? `<div class="ctt-warn">⚠ los fuertes casi nunca la harían</div>` : '');
    (inf.querySelector('.ctt-det') as HTMLElement).textContent = details(s);
    row.appendChild(inf);

    const show = (on: boolean) => {
      ghost.style.display = on ? 'block' : 'none';
      cell.classList.toggle('hot', on);
      row.classList.toggle('hot', on);
    };
    const cardEl = s.card ? factsCard(s.card) : null;
    row.addEventListener('mouseenter', () => pinned !== row && show(true));
    row.addEventListener('mouseleave', () => pinned !== row && show(false));
    // tap (phone) or click: keep the ghost shown and open the facts card until tapped again
    row.addEventListener('click', () => {
      if (pinned && pinned !== row) pinned.dispatchEvent(new Event('ctt-unpin'));
      pinned = pinned === row ? null : row;
      show(pinned === row);
      cardEl?.classList.toggle('open', pinned === row);
      openKey = pinned === row ? moveId(s) : null;
    });
    row.addEventListener('ctt-unpin', () => {
      show(false);
      cardEl?.classList.remove('open');
    });
    list.appendChild(row);
    if (cardEl) list.appendChild(cardEl);
    // the list is rebuilt when the search finishes: keep the open card open
    if (openKey === moveId(s) && cardEl) {
      pinned = row;
      show(true);
      cardEl.classList.add('open');
    }
  }
  for (const c of cells.values()) root.appendChild(c.el);

  surface.appendChild(root);
  document.body.appendChild(list);
  document.body.appendChild(minimizeButton(list));
  return true;
}
