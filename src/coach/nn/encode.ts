/**
 * Position encoder for the policy/value network.
 *
 * The board is a fixed S x S window of tile cells centred on the played area.
 * Every cell carries C integer-valued channels (stored as uint8, normalised in
 * Python with CHANNEL_SCALE) describing the tile there from the MOVER's point of
 * view ("mine" = the player to move). Empty cells only use the legality channels.
 *
 * Policy: one logit per (rotation, meeple slot, cell): index = plane * S*S + cy*S + cx,
 * plane = rot * SLOTS + slot, slot 0 = no meeple, slot k = meeple on segment k-1.
 */
import type { Game } from '../engine/game';
import type { AiMove } from '../ai/move';
import { TILE_BY_ID, TILES } from '../engine/tiles';
import { rotatedEdges, rotatedSegments } from '../engine/geometry';
import type { Component } from '../engine/features';
import type { Dir } from '../engine/types';

export const S = 33; // window side, in tiles
export const HALF = (S - 1) / 2;
export const SLOTS = 10; // no-meeple + up to 9 segments (max in base set: 8)
export const POLICY_PLANES = 4 * SLOTS;
export const POLICY_SIZE = POLICY_PLANES * S * S;

const EDGE_KINDS = ['city', 'road', 'field'] as const;

/** Channel layout (index -> name), and the divisor that maps each to ~[0,1]. */
export const CHANNELS: { name: string; scale: number }[] = [];
const ch = (name: string, scale = 1) => CHANNELS.push({ name, scale }) - 1;
const C_OCC = ch('occupied');
const C_EDGE_KIND = [0, 1, 2, 3].map((d) => EDGE_KINDS.map((k) => ch(`edge${d}_${k}`)));
const C_EDGE_MINE = [0, 1, 2, 3].map((d) => ch(`edge${d}_mine`, 3));
const C_EDGE_OPP = [0, 1, 2, 3].map((d) => ch(`edge${d}_opp`, 3));
const C_EDGE_DONE = [0, 1, 2, 3].map((d) => ch(`edge${d}_complete`));
const C_EDGE_SIZE = [0, 1, 2, 3].map((d) => ch(`edge${d}_size`, 10));
const C_EDGE_OPEN = [0, 1, 2, 3].map((d) => ch(`edge${d}_open`, 4));
const C_EDGE_PENN = [0, 1, 2, 3].map((d) => ch(`edge${d}_pennants`, 3));
const C_NODE_MINE = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ch(`node${n}_mine`, 3));
const C_NODE_OPP = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ch(`node${n}_opp`, 3));
const C_NODE_CITIES = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ch(`node${n}_done_cities`, 5));
const C_CLOISTER = ch('cloister');
const C_CLOISTER_MINE = ch('cloister_mine');
const C_CLOISTER_OPP = ch('cloister_opp');
const C_CLOISTER_NB = ch('cloister_neighbours', 8);
const C_LEGAL = [0, 1, 2, 3].map((r) => ch(`legal_rot${r}`));
const C_LAST = ch('last_placed');
export const C = CHANNELS.length;

/** Global (non-spatial) features, already normalised floats. */
export const TILE_IDS = TILES.map((t) => t.id); // A..X order of the tile table
export const GLOBALS: string[] = [
  ...TILE_IDS.map((id) => `hand_${id}`),
  ...TILE_IDS.map((id) => `left_${id}`),
  'deck_left',
  'my_score',
  'opp_score',
  'my_meeples',
  'opp_meeples',
];
export const G = GLOBALS.length;

export interface Encoded {
  ox: number; // board x of window column 0 is ox - HALF
  oy: number;
  cells: Uint8Array; // n x (2 + C): cx, cy, channels...
  nCells: number;
  globals: Float32Array; // G
  legal: Uint32Array; // policy indices of the legal moves (in the window)
  legalMoves: AiMove[]; // aligned with `legal`
  dropped: number; // legal moves outside the window (lost)
}

export function policyIndex(m: AiMove, ox: number, oy: number): number {
  const cx = m.x - ox + HALF;
  const cy = m.y - oy + HALF;
  if (cx < 0 || cy < 0 || cx >= S || cy >= S) return -1;
  const slot = m.meeple == null ? 0 : m.meeple + 1;
  return (m.rot * SLOTS + slot) * S * S + cy * S + cx;
}

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/** Encodes the position of `game` (a tile in hand, phase "place") for its active player. */
export function encode(game: Game): Encoded {
  const me = game.activePlayer();
  const tiles = game.board.all();
  const legalMoves = game.legalMoves();

  // window centre: middle of the bounding box of tiles and candidate cells
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of [...tiles, ...legalMoves]) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const ox = Math.round((minX + maxX) / 2);
  const oy = Math.round((minY + maxY) / 2);

  const rows = new Map<string, Uint8Array>();
  const row = (x: number, y: number): Uint8Array | null => {
    const cx = x - ox + HALF, cy = y - oy + HALF;
    if (cx < 0 || cy < 0 || cx >= S || cy >= S) return null;
    const k = `${cx},${cy}`;
    let r = rows.get(k);
    if (!r) {
      r = new Uint8Array(2 + C);
      r[0] = cx; r[1] = cy;
      rows.set(k, r);
    }
    return r;
  };

  const graph = game.graph;
  const owners = (comp: Component | undefined) => {
    let mine = 0, opp = 0;
    if (comp) for (const [p, n] of game.meeples.meeplesOnComponent(comp)) p === me ? (mine += n) : (opp += n);
    return { mine, opp };
  };
  const doneCities = (comp: Component | undefined) => {
    let n = 0;
    if (comp) for (const cid of comp.borderCities) if (graph.components.get(cid)?.complete) n++;
    return n;
  };

  for (const t of tiles) {
    const r = row(t.x, t.y);
    if (!r) continue;
    const v = r.subarray(2);
    v[C_OCC] = 1;
    const def = TILE_BY_ID[t.defId];
    const edges = rotatedEdges(def, t.rot);
    const segs = rotatedSegments(def, t.rot);
    for (let d = 0 as Dir; d < 4; d = (d + 1) as Dir) {
      v[C_EDGE_KIND[d][EDGE_KINDS.indexOf(edges[d])]] = 1;
      const i = segs.findIndex((s) => (s.kind === 'city' || s.kind === 'road') && s.edges.includes(d));
      if (i < 0) continue;
      const comp = graph.componentOf(t.x, t.y, i);
      const o = owners(comp);
      v[C_EDGE_MINE[d]] = clamp255(o.mine);
      v[C_EDGE_OPP[d]] = clamp255(o.opp);
      v[C_EDGE_DONE[d]] = comp?.complete ? 1 : 0;
      v[C_EDGE_SIZE[d]] = clamp255(comp?.tiles.size ?? 0);
      v[C_EDGE_OPEN[d]] = clamp255(comp?.openEdges ?? 0);
      v[C_EDGE_PENN[d]] = clamp255(comp?.pennants ?? 0);
    }
    for (let n = 0; n < 8; n++) {
      const i = segs.findIndex((s) => s.kind === 'field' && s.nodes.includes(n));
      if (i < 0) continue;
      const comp = graph.componentOf(t.x, t.y, i);
      const o = owners(comp);
      v[C_NODE_MINE[n]] = clamp255(o.mine);
      v[C_NODE_OPP[n]] = clamp255(o.opp);
      v[C_NODE_CITIES[n]] = clamp255(doneCities(comp));
    }
    const ci = segs.findIndex((s) => s.kind === 'cloister');
    if (ci >= 0) {
      v[C_CLOISTER] = 1;
      const owner = game.meeples.on(t.x, t.y, ci);
      if (owner !== undefined) v[owner === me ? C_CLOISTER_MINE : C_CLOISTER_OPP] = 1;
      const info = graph.cloisters.find((c) => c.x === t.x && c.y === t.y);
      v[C_CLOISTER_NB] = clamp255(info?.present ?? 0);
    }
  }
  if (game.lastPlaced) {
    const r = row(game.lastPlaced.x, game.lastPlaced.y);
    if (r) r[2 + C_LAST] = 1;
  }

  const legal: number[] = [];
  const kept: AiMove[] = [];
  let dropped = 0;
  for (const m of legalMoves) {
    const idx = policyIndex(m, ox, oy);
    if (idx < 0) {
      dropped++;
      continue;
    }
    legal.push(idx);
    kept.push(m);
    const r = row(m.x, m.y)!;
    r[2 + C_LEGAL[m.rot]] = 1;
  }

  const globals = new Float32Array(G);
  const hand = game.currentTile?.defId;
  const left = game.deck.remaining();
  TILE_IDS.forEach((id, k) => {
    if (id === hand) globals[k] = 1;
    globals[TILE_IDS.length + k] = (left[id] ?? 0) / TILE_BY_ID[id].count;
  });
  const opp = game.players.find((p) => p !== me) ?? me;
  let o = 2 * TILE_IDS.length;
  globals[o++] = game.deck.total / 71;
  globals[o++] = game.score(me) / 100;
  globals[o++] = game.score(opp) / 100;
  globals[o++] = game.meepleSupply(me) / 7;
  globals[o++] = game.meepleSupply(opp) / 7;

  const cells = new Uint8Array(rows.size * (2 + C));
  let k = 0;
  for (const r of rows.values()) cells.set(r, (k++) * (2 + C));
  return { ox, oy, cells, nCells: rows.size, globals, legal: Uint32Array.from(legal), legalMoves: kept, dropped };
}
