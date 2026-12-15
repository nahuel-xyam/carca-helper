/**
 * Turns what we read from BGA's page (BgaView) into an engine Game with the tile in
 * hand, so the network can evaluate it. The board does not depend on the order the
 * tiles were played, so no move history is needed:
 *   - tiles:   BGA type/ori -> engine letter/rotation (TILE_MAP, K0)
 *   - meeples: BGA (tile, pos) -> engine segment (FEATURE_ORDER, calibrated on 206 games)
 *   - deck:    base-game counts minus what is on the board and in hand
 *   - scores:  BGA's live counters
 */
import { Game, type GameSnapshot } from './engine/game';
import { K0, TILE_MAP, FEATURE_ORDER } from './engine/bga-map';
import { TILES, TILE_BY_ID } from './engine/tiles';
import { rotatedEdges } from './engine/geometry';
import { MEEPLES_PER_PLAYER } from './engine/meeples';
import type { Dir, PlacedTile } from './engine/types';
import type { BgaView } from './bga-view';

export interface Built {
  game: Game;
  /** engine player index -> BGA player id */
  seats: number[];
  /** the same position, plain data (to send to the offscreen document) */
  snapshot: GameSnapshot;
}

export const toRot = (letter: string, ori: number) => ((((ori + (K0[letter] ?? 0)) % 4) + 4) % 4) as Dir;
/** Inverse of toRot: engine rotation -> BGA ori (1..4). */
export const toOri = (letter: string, rot: number) => ((((rot - (K0[letter] ?? 0)) % 4) + 4) % 4) || 4;

/** The position on BGA's board, with the tile in hand (`handType`) or, with null, just the board. */
export function buildGame(view: BgaView, handType: string | null): Built | { error: string } {
  const handLetter = handType == null ? null : TILE_MAP[handType];
  if (handType != null && !handLetter) return { error: `ficha en mano desconocida (${handType})` };

  const placed: PlacedTile[] = [];
  const byId = new Map<number, PlacedTile>();
  for (const t of view.tiles) {
    const letter = TILE_MAP[t.type];
    if (!letter) return { error: `ficha desconocida (${t.type})` };
    const p: PlacedTile = { defId: letter, rot: toRot(letter, t.ori), x: t.x, y: t.y };
    placed.push(p);
    byId.set(t.id, p);
  }

  // sanity check: every pair of neighbours must match edge for edge
  const at = new Map(placed.map((p) => [`${p.x},${p.y}`, p]));
  for (const p of placed) {
    const e = rotatedEdges(TILE_BY_ID[p.defId], p.rot);
    const east = at.get(`${p.x + 1},${p.y}`), south = at.get(`${p.x},${p.y + 1}`);
    const info = (q: PlacedTile) => { const t = view.tiles.find((t) => t.x === q.x && t.y === q.y); return `${q.defId}r${q.rot}(id ${t?.id} type ${t?.type} ori ${t?.ori})`; };
    if (east && rotatedEdges(TILE_BY_ID[east.defId], east.rot)[3] !== e[1]) return { error: `bordes no coinciden en ${p.x},${p.y}: ${info(p)} | este ${info(east)}` };
    if (south && rotatedEdges(TILE_BY_ID[south.defId], south.rot)[0] !== e[2]) return { error: `bordes no coinciden en ${p.x},${p.y}: ${info(p)} | sur ${info(south)}` };
  }

  const seats = view.order;
  const seatOf = new Map(seats.map((id, i) => [id, i]));
  const meeples: GameSnapshot['meeples'] = [];
  for (const part of view.parts) {
    const tile = byId.get(part.tile);
    const seat = seatOf.get(part.player);
    if (!tile || seat == null) continue;
    const seg = FEATURE_ORDER[tile.defId]?.[part.pos];
    if (seg == null) return { error: `meeple sin mapear (${tile.defId} pos ${part.pos})` };
    meeples.push({ x: tile.x, y: tile.y, i: seg, player: seat });
  }

  const deck = new Map(TILES.map((t) => [t.id, t.count]));
  for (const p of placed) deck.set(p.defId, (deck.get(p.defId) ?? 0) - 1);
  if (handLetter) deck.set(handLetter, (deck.get(handLetter) ?? 0) - 1);
  for (const [id, n] of deck) if (n < 0) return { error: `más fichas ${id} de las que existen` };

  const last = view.lastTile != null ? byId.get(view.lastTile) : undefined;
  const snap: GameSnapshot = {
    players: seats.map((_, i) => i),
    current: seatOf.get(view.active) ?? 0,
    phase: 'place',
    tiles: placed,
    meeples,
    supply: seats.map((_, i) => [i, MEEPLES_PER_PLAYER - meeples.filter((m) => m.player === i).length]),
    deck: [...deck.entries()],
    scores: seats.map((id, i) => [i, view.scores[id] ?? 0]),
    currentTile: handLetter ? { defId: handLetter, rot: 0 } : null,
    lastPlaced: last ? { x: last.x, y: last.y } : null,
    tentative: null,
    pendingMeeple: null,
    discarded: [],
  };
  return { game: Game.fromSnapshot(snap), seats, snapshot: snap };
}

/**
 * Each player's score if the game ended now: BGA's points so far plus what the
 * incomplete cities, roads and cloisters and the farms would score at the end (shared
 * features go to the player(s) with most meeples). BGA player id -> points; null when
 * the board can't be read (not a 2-player base game, or a tile mid-animation).
 */
export function scoresIfEndedNow(view: BgaView): Record<string, number> | null {
  if (!view.supported) return null;
  const built = buildGame(view, null);
  if ('error' in built) return null;
  const out: Record<string, number> = {};
  built.seats.forEach((id, seat) => (out[id] = built.game.finalScore(seat)));
  return out;
}
