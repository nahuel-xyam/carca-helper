/**
 * The concrete facts of a move, for the card that opens when a suggestion is clicked:
 * what it scores now, how it changes each player's score if the game ended now, what
 * it closes, which features it joins with the rival's, which features it leaves with
 * a hole no remaining tile can fill, and the meeples. Everything comes from the rules
 * and the tile count (not the network), so these are facts, not guesses.
 */
import type { Game } from './engine/game';
import type { AiMove } from './ai/move';
import type { Component } from './engine/features';
import { DIR_OFFSET } from './engine/board';
import { TILE_BY_ID } from './engine/tiles';
import { rotatedEdges, rotatedSegments } from './engine/geometry';
import { fieldPoints } from './engine/scoring';
import type { Dir } from './engine/types';

export interface Fact {
  tone: 'good' | 'bad' | 'info';
  text: string;
}

export interface MoveCard {
  /** points scored this turn, by us and by the rival */
  now: { me: number; rival: number };
  /** score if the game ended right after the move, and its change against before the move */
  end: { me: number; rival: number; meDelta: number; rivalDelta: number };
  facts: Fact[];
}

/** with fewer tiles left than this, holes are not reported */
const LATE = 4;
const KIND: Record<string, string> = { city: 'ciudad', road: 'camino', field: 'campo', cloister: 'monasterio', monastery: 'monasterio' };
const AROUND = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ dx, dy }))).filter((o) => o.dx || o.dy);
const the = (what: string) => `${what === 'ciudad' ? 'la' : 'el'} ${what}`;
const fem = (what: string) => what === 'ciudad';
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** How many of the remaining tiles (copies) fit the empty cell in some rotation. */
function fitting(g: Game, x: number, y: number, deck: Record<string, number>): number {
  const need: (string | null)[] = [0, 1, 2, 3].map((d) => {
    const o = DIR_OFFSET[d];
    const nb = g.board.at(x + o.x, y + o.y);
    return nb ? rotatedEdges(TILE_BY_ID[nb.defId], nb.rot)[(d + 2) % 4] : null;
  });
  let n = 0;
  for (const [id, c] of Object.entries(deck)) {
    if (c <= 0) continue;
    for (let rot = 0; rot < 4; rot++) {
      const e = rotatedEdges(TILE_BY_ID[id], rot as Dir);
      if (need.every((k, d) => k == null || k === e[d])) {
        n += c;
        break;
      }
    }
  }
  return n;
}

interface Blocked {
  key: string; // a segment of the feature (or the cloister cell), to find it again
  label: string; // 'ciudad' | 'camino' | 'monasterio'
  owners: Map<number, number>;
  size: number;
}

/**
 * Claimed cities, roads and cloisters that can never be completed: an open side faces
 * (or, for a cloister, a neighbouring cell is) an empty cell no remaining tile fits.
 */
function blockedFeatures(g: Game): Blocked[] {
  const deck = g.deck.remaining();
  const dead = new Map<string, boolean>();
  const isDead = (x: number, y: number) => {
    const k = `${x},${y}`;
    if (!dead.has(k)) dead.set(k, fitting(g, x, y, deck) === 0);
    return dead.get(k)!;
  };
  const out: Blocked[] = [];
  const seen = new Set<string>();
  for (const t of g.board.all()) {
    const segs = rotatedSegments(TILE_BY_ID[t.defId], t.rot);
    segs.forEach((s, i) => {
      if (s.kind !== 'city' && s.kind !== 'road') return;
      const comp = g.graph.componentOf(t.x, t.y, i);
      if (!comp || comp.complete || seen.has(comp.id)) return;
      const blocked = s.edges.some((d) => {
        const o = DIR_OFFSET[d];
        return !g.board.at(t.x + o.x, t.y + o.y) && isDead(t.x + o.x, t.y + o.y);
      });
      if (!blocked) return;
      seen.add(comp.id);
      const owners = g.meeples.meeplesOnComponent(comp);
      if (owners.size) out.push({ key: `${t.x},${t.y}#${i}`, label: KIND[comp.kind], owners, size: comp.tiles.size });
    });
  }
  for (const cl of g.graph.cloisters) {
    if (cl.complete) continue;
    const owner = g.meeples.on(cl.x, cl.y, cl.i);
    if (owner === undefined) continue;
    if (AROUND.some((o) => !g.board.at(cl.x + o.dx, cl.y + o.dy) && isDead(cl.x + o.dx, cl.y + o.dy)))
      out.push({ key: `cl:${cl.x},${cl.y}`, label: 'monasterio', owners: new Map([[owner, 1]]), size: cl.present + 1 });
  }
  return out;
}

/** The feature a segment key ("x,y#i") belongs to in `g`. */
function compAt(g: Game, key: string): Component | undefined {
  const [xy, i] = key.split('#');
  const [x, y] = xy.split(',').map(Number);
  return g.graph.componentOf(x, y, Number(i));
}

/** Facts of `move` for the player to move in `before` (a game with the tile in hand). */
export function explainMove(before: Game, move: AiMove): MoveCard {
  const me = before.activePlayer();
  const rival = before.players.find((p) => p !== me) ?? me;
  const after = before.clone();
  after.applyMove(move);
  const facts: Fact[] = [];

  // scoring this turn
  const now = { me: after.score(me) - before.score(me), rival: after.score(rival) - before.score(rival) };
  for (const ev of after.lastScoreEvents) {
    const what = KIND[ev.kind] ?? ev.kind;
    if (ev.player === me) facts.push({ tone: 'good', text: `Cerrás ${the(what)}: +${ev.points}` });
    else facts.push({ tone: 'bad', text: `Cerrás ${the(what)} del rival: +${ev.points} para el rival` });
  }

  // score if the game ended now
  const end = {
    me: after.finalScore(me),
    rival: after.finalScore(rival),
    meDelta: after.finalScore(me) - before.finalScore(me),
    rivalDelta: after.finalScore(rival) - before.finalScore(rival),
  };

  // features joined with the rival's: meeples that were apart and now share one
  const joined = new Set<string>();
  for (const comp of after.graph.list()) {
    const owners = after.meeples.meeplesOnComponent(comp);
    if (!owners.has(me) || !owners.has(rival) || joined.has(comp.id)) continue;
    const beforeComps = new Set<string>();
    for (const s of comp.segs) {
      if (after.meeples.on(s.x, s.y, s.i) === undefined) continue;
      const bc = before.graph.componentOf(s.x, s.y, s.i);
      if (bc) beforeComps.add(bc.id);
    }
    if (beforeComps.size < 2) continue; // they already shared it
    joined.add(comp.id);
    const a = owners.get(me)!, b = owners.get(rival)!;
    const what = KIND[comp.kind];
    const la = fem(what) ? 'la' : 'lo', join = `Unís tu ${what} con ${fem(what) ? 'la' : 'el'} del rival (${a} vs ${b})`;
    if (a > b) facts.push({ tone: 'good', text: `${join}: te ${la} quedás` });
    else if (a === b) facts.push({ tone: 'info', text: `${join}: ${la} comparten` });
    else facts.push({ tone: 'bad', text: `${join}: se ${la} queda el rival` });
  }

  // features left with a hole no remaining tile fits (new since before the move);
  // not in the last turns, when almost nothing can be completed anyway
  const was = new Set(
    blockedFeatures(before).map((b) => (b.key.startsWith('cl:') ? b.key : compAt(before, b.key)?.id ?? b.key)),
  );
  for (const b of before.deckTotal() >= LATE ? blockedFeatures(after) : []) {
    let id = b.key;
    if (!b.key.startsWith('cl:')) {
      // the same feature before the move: through any of its segments on an older tile
      const comp = compAt(after, b.key)!;
      const old = comp.segs.find((s) => !(s.x === move.x && s.y === move.y));
      const bc = old ? before.graph.componentOf(old.x, old.y, old.i) : undefined;
      if (!bc) continue; // a feature that starts on this tile
      id = bc.id;
    }
    if (was.has(id)) continue;
    const mine = (b.owners.get(me) ?? 0) >= (b.owners.get(rival) ?? 0) && b.owners.has(me);
    const theirs = b.owners.has(rival) && (b.owners.get(rival) ?? 0) >= (b.owners.get(me) ?? 0);
    if (theirs && !mine)
      facts.push({ tone: 'good', text: `Bloqueás ${the(b.label)} del rival: ya ninguna ficha que queda ${fem(b.label) ? 'la' : 'lo'} cierra` });
    else if (mine && !theirs)
      facts.push({ tone: 'bad', text: `Tu ${b.label} queda sin poder cerrarse: ninguna ficha que queda encaja en el hueco` });
  }

  // meeples
  const placed = move.meeple != null;
  const back = after.meepleSupply(me) - (before.meepleSupply(me) - (placed ? 1 : 0));
  if (back > 0) facts.push({ tone: 'good', text: `Recuperás ${plural(back, 'meeple', 'meeples')}` });
  if (placed) {
    const seg = rotatedSegments(TILE_BY_ID[before.currentTile!.defId], move.rot as Dir)[move.meeple!];
    if (seg.kind === 'field') {
      const comp = after.graph.componentOf(move.x, move.y, move.meeple!);
      if (comp) facts.push({ tone: 'info', text: `Granjero: el campo hoy vale ${fieldPoints(comp, after.graph)} (3 por ciudad cerrada que toca)` });
    } else if (seg.kind === 'cloister') {
      const cl = after.graph.cloisters.find((c) => c.x === move.x && c.y === move.y);
      if (cl && !cl.complete) facts.push({ tone: 'info', text: `Monasterio: faltan ${plural(8 - cl.present, 'ficha', 'fichas')} alrededor` });
    } else {
      const comp = after.graph.componentOf(move.x, move.y, move.meeple!);
      if (comp && !comp.complete)
        facts.push({ tone: 'info', text: `Tu ${KIND[comp.kind]} queda con ${plural(comp.openEdges, 'lado abierto', 'lados abiertos')}` });
    }
  }
  const left = after.meepleSupply(me);
  if (left === 0 && placed) facts.push({ tone: 'bad', text: 'Te quedás sin meeples' });
  else if (left === 1 && placed) facts.push({ tone: 'bad', text: 'Te queda 1 solo meeple' });

  return { now, end, facts };
}
