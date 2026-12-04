/**
 * Draws the coach's suggestions on BGA's board. Everything goes inside
 * #map_scrollable_oversurface, the layer BGA pans and zooms, so the boxes follow
 * the board. Each suggestion is a small box in its cell, holding the rank, a mini
 * preview of the tile in the suggested rotation and, if any, the meeple. A cell
 * can hold several boxes (same cell, other rotation or meeple). Hovering a box
 * shows the full-size tile ghosted in place.
 */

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
}

export interface OverlayInfo {
  tileSize: number;
  artStyle: string; // background-position of the hand tile art
  spots: Record<string, { xpos: number; ypos: number }> | null;
  color: string; // our meeple colour, 'rrggbb'
}

const ROOT_ID = 'ctt-coach';
const STYLE_ID = 'ctt-coach-style';
const SLOTS: [number, number][] = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]];
const KIND_ES: Record<string, string> = { city: 'ciudad', road: 'camino', field: 'campo', cloister: 'monasterio' };

const CSS = `
#${ROOT_ID} { position:absolute; left:0; top:0; width:0; height:0; z-index:50; pointer-events:none; }
#${ROOT_ID} .ctt-box { position:absolute; box-sizing:border-box; border:2px solid #ffd400; border-radius:6px;
  background:rgba(20,20,20,.55); pointer-events:auto; cursor:help; overflow:visible; box-shadow:0 1px 4px rgba(0,0,0,.6); }
#${ROOT_ID} .ctt-box.r1 { border-color:#2ecc40; border-width:3px; }
#${ROOT_ID} .ctt-mini { position:absolute; left:0; top:0; transform-origin:0 0; }
#${ROOT_ID} .ctt-art { position:absolute; inset:0; }
#${ROOT_ID} .ctt-rank { position:absolute; left:-7px; top:-7px; min-width:18px; height:18px; border-radius:9px; padding:0 3px;
  background:#ffd400; color:#111; font:bold 13px/18px Arial,sans-serif; text-align:center; box-shadow:0 1px 3px rgba(0,0,0,.6); }
#${ROOT_ID} .r1 .ctt-rank { background:#2ecc40; color:#fff; }
#${ROOT_ID} .ctt-pct { position:absolute; right:1px; bottom:0; font:bold 10px/12px Arial,sans-serif; color:#fff;
  text-shadow:0 0 3px #000, 0 0 2px #000; }
#${ROOT_ID} .ctt-meeple { position:absolute; width:22%; height:22%; margin:-11% 0 0 -11%; border-radius:50%;
  border:2px solid #fff; box-shadow:0 0 4px #000; }
#${ROOT_ID} .ctt-ghost { position:absolute; opacity:.8; pointer-events:none; outline:3px dashed #ffd400; display:none; }
#${ROOT_ID} .ctt-box:hover { z-index:5; }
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

export function clearOverlay() {
  document.getElementById(ROOT_ID)?.remove();
}

export function renderOverlay(suggestions: Suggestion[], info: OverlayInfo): boolean {
  const surface = document.getElementById('map_scrollable_oversurface');
  if (!surface) return false;
  ensureStyle();
  clearOverlay();
  const root = document.createElement('div');
  root.id = ROOT_ID;
  const T = info.tileSize;
  const box = Math.round(T * 0.46);
  const used = new Map<string, number>();

  for (const s of suggestions) {
    const key = `${s.x},${s.y}`;
    const slot = SLOTS[Math.min(used.get(key) ?? 0, SLOTS.length - 1)];
    used.set(key, (used.get(key) ?? 0) + 1);

    const ghost = document.createElement('div');
    ghost.className = 'ctt-ghost';
    Object.assign(ghost.style, { left: `${s.x * T}px`, top: `${s.y * T}px`, width: `${T}px`, height: `${T}px` });
    ghost.appendChild(art(info, s));

    const b = document.createElement('div');
    b.className = `ctt-box r${s.rank}`;
    const pad = (T - 2 * box) / 3;
    Object.assign(b.style, {
      left: `${s.x * T + pad + slot[0] * (box + pad)}px`,
      top: `${s.y * T + pad + slot[1] * (box + pad)}px`,
      width: `${box}px`,
      height: `${box}px`,
    });
    const mini = document.createElement('div');
    mini.className = 'ctt-mini';
    Object.assign(mini.style, { width: `${T}px`, height: `${T}px`, transform: `scale(${(box - 4) / T})` });
    mini.appendChild(art(info, s));
    b.appendChild(mini);
    const rank = document.createElement('div');
    rank.className = 'ctt-rank';
    rank.textContent = String(s.rank);
    b.appendChild(rank);
    const pct = document.createElement('div');
    pct.className = 'ctt-pct';
    const meeple = s.meepleKind ? `con meeple en ${KIND_ES[s.meepleKind] ?? s.meepleKind}` : 'sin meeple';
    if (s.win != null) {
      pct.textContent = `${Math.round(s.win * 100)}%`;
      const m = s.margin != null ? Math.round(s.margin) : null;
      b.title =
        `Sugerencia ${s.rank}: ${meeple}\n` +
        `Probabilidad estimada de ganar el partido: ${Math.round(s.win * 100)}%` +
        (m != null ? `\nDiferencia final esperada: ${m > 0 ? '+' : ''}${m} puntos` : '') +
        `\n(los jugadores fuertes la eligen el ${Math.round(s.prob * 100)}% de las veces)`;
    } else {
      pct.textContent = '…';
      b.title = `Sugerencia ${s.rank}: ${meeple} (calculando probabilidad de ganar…)`;
    }
    b.appendChild(pct);
    b.addEventListener('mouseenter', () => (ghost.style.display = 'block'));
    b.addEventListener('mouseleave', () => (ghost.style.display = 'none'));

    root.appendChild(ghost);
    root.appendChild(b);
  }
  surface.appendChild(root);
  return true;
}
