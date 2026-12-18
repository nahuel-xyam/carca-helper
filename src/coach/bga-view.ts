/**
 * Reads the live Carcassonne table from BGA's page (runs in the PAGE context, where
 * window.gameui exists). gamedatas is only a snapshot from page load, so the board
 * is read from the DOM, which BGA keeps up to date:
 *   - tiles:   #tile_<id> inside the scroll map, positioned at (x*size, y*size);
 *              type from gamedatas.tile_data[id], orientation from the art rotation
 *   - meeples: #part_<tileId>_<pos>, player from the partisan_<color> class
 *   - scores:  gameui.scoreCtrl (live counters)
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

export interface BgaTile {
  id: number;
  x: number;
  y: number;
  type: string; // BGA numeric type
  ori: number; // 1..4 (same as the logs)
}

export interface BgaView {
  supported: boolean; // 2 players, base game only
  reason?: string;
  me: number; // our BGA player id
  tableId: number;
  names: Record<string, string>; // player id -> BGA name
  spectator: boolean;
  order: number[]; // BGA player ids in seat order
  colors: Record<string, number>; // 'rrggbb' -> player id
  scores: Record<string, number>; // player id -> score
  active: number; // player id whose turn it is
  stateName: string;
  myTurn: boolean;
  realTurn: boolean; // our turn for real (myTurn may be forced by the debug tile)
  tileSize: number; // px per board cell (before zoom)
  tiles: BgaTile[];
  parts: { tile: number; pos: number; player: number }[];
  handType: string | null; // tile in our hand (BGA type), when it is our turn
  handImage: number | null; // its art index (for drawing it)
  handArtStyle: string | null; // background-position of the art, copied for previews
  /** meeple spots of the hand tile's art, by BGA pos: px in the unrotated tile */
  handSpots: Record<string, { xpos: number; ypos: number }> | null;
  lastTile: number | null;
}

const ROT_DEG = /rotate\((-?\d+(?:\.\d+)?)deg\)/;

function oriOf(gu: AnyObj, id: number): number {
  let deg: number | undefined = gu.rotateToPosition?.[`tile_art_${id}`];
  if (deg == null) {
    const m = document.getElementById(`tile_art_${id}`)?.getAttribute('style')?.match(ROT_DEG);
    deg = m ? Number(m[1]) : 0;
  }
  return ((((Math.round(deg / 90) % 4) + 4) % 4) + 1);
}

/** BGA's art sheet: 16 columns x 10 rows; background-position gives the image index. */
function imageIndexOf(el: HTMLElement | null): number | null {
  const m = el?.getAttribute('style')?.match(/background-position:\s*(-?[\d.]+)%\s+(-?[\d.]+)%/);
  if (!m) return null;
  const col = Math.round((Number(m[1]) / 100) * 15);
  const row = Math.round((Number(m[2]) / 100) * 9);
  return row * 16 + col;
}

export function readBgaView(): BgaView | null {
  const gu: AnyObj | undefined = (window as AnyObj).gameui;
  const gd: AnyObj | undefined = gu?.gamedatas;
  if (!gu || !gd || !gd.tile_data) return null;

  const order: number[] = (gd.playerorder ?? Object.keys(gd.players)).map(Number);
  const colors: Record<string, number> = {};
  const names: Record<string, string> = {};
  for (const p of Object.values(gd.players) as AnyObj[]) {
    colors[String(p.color).toLowerCase()] = Number(p.id);
    names[String(p.id)] = String(p.name ?? '');
  }
  const scores: Record<string, number> = {};
  for (const id of order) {
    const c = gu.scoreCtrl?.[id];
    scores[id] = Number(c?.current_value ?? c?.getValue?.() ?? gd.players[id]?.score ?? 0);
  }
  const state: AnyObj = gu.last_server_state ?? gd.gamestate ?? {};

  let reason: string | undefined;
  if (order.length !== 2) reason = 'solo partidas de 2 jugadores';
  else if (['exp1', 'exp2', 'exp3'].some((k) => gd[k] != null && String(gd[k]) !== '0')) reason = 'solo el juego base (sin expansiones)';
  else if (String(gd.strategic_option ?? '0') !== '0') reason = 'solo sin la variante estratégica';

  // tiles: every #tile_<n> on the map
  let tileSize = 89;
  const tiles: BgaTile[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('#map_scrollable_oversurface [id^="tile_"], #map_scrollable [id^="tile_"]'))) {
    const m = el.id.match(/^tile_(\d+)$/);
    if (!m) continue;
    const id = Number(m[1]);
    const info = gd.tile_data[id];
    if (!info) continue;
    if (el.offsetWidth > 0) tileSize = el.offsetWidth;
    const left = parseFloat(el.style.left || '0');
    const top = parseFloat(el.style.top || '0');
    tiles.push({ id, x: Math.round(left / tileSize), y: Math.round(top / tileSize), type: String(info.type), ori: oriOf(gu, id) });
  }

  const parts: BgaView['parts'] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[id^="part_"].partisanboard'))) {
    const m = el.id.match(/^part_(\d+)_(\d+)$/);
    const color = Array.from(el.classList).find((c) => /^partisan_[0-9a-f]{6}$/i.test(c))?.slice(9).toLowerCase();
    if (!m || !color || colors[color] == null) continue;
    parts.push({ tile: Number(m[1]), pos: Number(m[2]), player: colors[color] });
  }

  // the tile in our hand: BGA shows it as #tile_current with its art
  let handType: string | null = null;
  let handImage: number | null = null;
  const myTurn = !gu.isSpectator && typeof gu.isCurrentPlayerActive === 'function' && gu.isCurrentPlayerActive();
  // debug (developers only): suggest for whoever is active, with a fixed tile type
  const debugType = (() => { try { return localStorage.getItem('ctt_coach_debug_tile'); } catch { return null; } })();
  if (debugType && !myTurn) {
    handType = debugType;
    const info = (Object.values(gd.tile_data) as AnyObj[]).find((i) => String(i.type) === debugType && Number(i.expansion ?? 0) === 0);
    handImage = info ? Number(info.image) : null;
  }
  if (myTurn) {
    const img = imageIndexOf(document.getElementById('tile_art_current'));
    handImage = img;
    if (img != null) {
      const second = document.getElementById('tile_art_current')?.classList.contains('second_edition') ?? true;
      for (const info of Object.values(gd.tile_data) as AnyObj[]) {
        if (Number(info.expansion ?? 0) !== 0) continue;
        if (Number(second ? info.image : info.image_firstedition) === img) {
          handType = String(info.type);
          break;
        }
      }
    }
  }

  const handArtStyle = handImage == null ? null
    : `background-position: ${((handImage % 16) / 15) * 100}% ${(Math.floor(handImage / 16) / 9) * 100}%;`;
  const handSpots = handImage != null ? gd.spot_data?.second?.[handImage] ?? null : null;

  const lastEl = document.querySelector<HTMLElement>('.tile_border.last_tile, .last_tile');
  const lastM = lastEl?.id.match(/(\d+)$/);

  return {
    supported: !reason,
    reason,
    me: Number(gu.player_id),
    tableId: Number(gu.table_id ?? new URLSearchParams(location.search).get('table') ?? 0),
    names,
    spectator: !!gu.isSpectator,
    order,
    colors,
    scores,
    active: Number(state.active_player ?? 0),
    stateName: String(state.name ?? ''),
    myTurn: myTurn || !!debugType,
    realTurn: myTurn,
    tileSize,
    tiles,
    parts,
    handType,
    handImage,
    handArtStyle,
    handSpots,
    lastTile: lastM ? Number(lastM[1]) : gd.last != null ? Number(gd.last) : null,
  };
}
