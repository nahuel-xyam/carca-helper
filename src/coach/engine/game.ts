import type { ActionResult, Dir, PlacedTile } from './types';
import { Board, DIR_OFFSET, Pos } from './board';
import { rotatedSegments } from './geometry';
import { Deck, Rng, TileStat } from './deck';
import { FeatureGraph } from './features';
import { Meeples } from './meeples';
import { TILE_BY_ID, START_TILE_ID } from './tiles';
import { cityPoints, roadPoints, cloisterPoints, awardMajority, scoreEndgame } from './scoring';
import type { AiMove } from '../ai/move';

export type Phase = 'draw' | 'place' | 'meeple' | 'confirm';

export interface MeepleOption {
  i: number;
  kind: string; // 'city' | 'road' | 'field' | 'cloister'
}

/** Plain, transferable serialization of a full game state (for the AI worker). */
export interface GameSnapshot {
  players: number[];
  current: number;
  phase: Phase;
  tiles: PlacedTile[];
  meeples: { x: number; y: number; i: number; player: number }[];
  supply: [number, number][];
  deck: [string, number][];
  scores: [number, number][];
  currentTile: { defId: string; rot: Dir } | null;
  lastPlaced: Pos | null;
  tentative: PlacedTile | null;
  pendingMeeple: { x: number; y: number; i: number; player: number } | null;
  discarded: string[];
}

const SOLO = 0;

/**
 * Orchestrates a game: deck → draw → place tile → optional meeple → score
 * completed features → next player → repeat. Supports 1+ players that take
 * turns in order. The only surface the UI talks to.
 */
export class Game {
  board!: Board;
  deck!: Deck;
  meeples!: Meeples;
  graph!: FeatureGraph;
  currentTile: { defId: string; rot: Dir } | null = null;
  lastPlaced: Pos | null = null;
  phase: Phase = 'draw';
  players: number[] = [SOLO];
  private current = 0; // index into `players`
  private tentative: PlacedTile | null = null; // placed-but-adjustable tile this turn
  private pendingMeeple: { x: number; y: number; i: number; player: number } | null = null; // meeple awaiting confirmation
  discarded: string[] = []; // tiles discarded this game (no legal placement)
  lastDiscards: string[] = []; // tiles discarded during the most recent draw (for notifications)
  lastScoreEvents: { player: number; points: number; kind: string }[] = []; // scoring from the most recent turn
  private scores = new Map<number, number>();

  constructor(private rngFactory: () => Rng = () => Math.random) {
    this.newGame();
  }

  /**
   * Deep, independent copy of the whole game state (for AI search).
   * Pass `rng` to control the copy's future draws — MCTS passes a distinct rng per
   * rollout so each clone samples a different hidden-deck order (determinization).
   */
  clone(rng?: Rng): Game {
    const g = new Game(this.rngFactory);
    g.players = [...this.players];
    g.current = this.current;
    g.board = this.board.clone();
    g.deck = this.deck.clone(rng ?? this.rngFactory());
    g.meeples = this.meeples.clone();
    g.graph = this.graph.clone(g.board);
    g.currentTile = this.currentTile ? { ...this.currentTile } : null;
    g.lastPlaced = this.lastPlaced ? { ...this.lastPlaced } : null;
    g.phase = this.phase;
    g.tentative = this.tentative ? { ...this.tentative } : null;
    g.pendingMeeple = this.pendingMeeple ? { ...this.pendingMeeple } : null;
    g.discarded = [...this.discarded];
    g.lastDiscards = [...this.lastDiscards];
    g.lastScoreEvents = this.lastScoreEvents.map((e) => ({ ...e }));
    g.scores = new Map(this.scores);
    return g;
  }

  /** Serialize the full game state to a plain, structured-clone-able object (for the AI worker). */
  snapshot(): GameSnapshot {
    return {
      players: [...this.players],
      current: this.current,
      phase: this.phase,
      tiles: this.board.all().map((t) => ({ ...t })),
      meeples: this.meeples.all(),
      supply: this.players.map((p) => [p, this.meeples.supply(p)] as [number, number]),
      deck: Object.entries(this.deck.remaining()),
      scores: this.players.map((p) => [p, this.score(p)] as [number, number]),
      currentTile: this.currentTile ? { ...this.currentTile } : null,
      lastPlaced: this.lastPlaced ? { ...this.lastPlaced } : null,
      tentative: this.tentative ? { ...this.tentative } : null,
      pendingMeeple: this.pendingMeeple ? { ...this.pendingMeeple } : null,
      discarded: [...this.discarded],
    };
  }

  /** Reconstruct an independent Game from a snapshot. */
  static fromSnapshot(s: GameSnapshot, rngFactory: () => Rng = () => Math.random): Game {
    const g = new Game(rngFactory);
    g.players = [...s.players];
    g.current = s.current;
    g.board = new Board();
    g.board.restore(s.tiles);
    g.deck = new Deck(rngFactory());
    g.deck.setCounts(new Map(s.deck));
    g.meeples = new Meeples(s.players);
    g.meeples.restore(s.meeples, new Map(s.supply));
    g.graph = new FeatureGraph(g.board);
    g.currentTile = s.currentTile ? { ...s.currentTile } : null;
    g.lastPlaced = s.lastPlaced ? { ...s.lastPlaced } : null;
    g.phase = s.phase;
    g.tentative = s.tentative ? { ...s.tentative } : null;
    g.pendingMeeple = s.pendingMeeple ? { ...s.pendingMeeple } : null;
    g.discarded = [...s.discarded];
    g.scores = new Map(s.scores);
    return g;
  }

  /**
   * Start a fresh game. `startPlayer` (index into `players`) chooses who takes the
   * first turn; defaults to 0 so replays and tests stay deterministic. The UI passes
   * a random index for sandbox games.
   */
  newGame(numPlayers = 1, startPlayer = 0): void {
    this.players = Array.from({ length: Math.max(1, numPlayers) }, (_, i) => i);
    this.current = ((startPlayer % this.players.length) + this.players.length) % this.players.length;
    this.board = new Board();
    this.deck = new Deck(this.rngFactory());
    this.meeples = new Meeples(this.players);
    this.board.place({ defId: START_TILE_ID, rot: 0, x: 0, y: 0 });
    this.graph = new FeatureGraph(this.board);
    this.currentTile = null;
    this.lastPlaced = null;
    this.tentative = null;
    this.pendingMeeple = null;
    this.phase = 'draw';
    this.discarded = [];
    this.lastDiscards = [];
    this.lastScoreEvents = [];
    this.scores = new Map(this.players.map((p) => [p, 0]));
  }

  /** The player whose turn it currently is. */
  activePlayer(): number {
    return this.players[this.current];
  }

  // --- actions -------------------------------------------------------------

  draw(): ActionResult {
    if (this.phase !== 'draw') return { ok: false, reason: 'not in draw phase' };
    this.lastDiscards = [];
    let id = this.deck.draw();
    // Carcassonne rule: a tile with no legal placement is discarded; draw again.
    while (id && this.board.legalPlacements(id).length === 0) {
      this.discarded.push(id);
      this.lastDiscards.push(id);
      id = this.deck.draw();
    }
    if (!id) return { ok: false, reason: 'deck empty' };
    this.currentTile = { defId: id, rot: 0 };
    this.phase = 'place';
    return { ok: true };
  }

  /**
   * Faster draw for AI rollouts: on the common path (drawn tile is placeable) it
   * avoids re-scanning, falling back to the normal discard loop only when the first
   * drawn tile is unplaceable. Returns `false` if the deck is empty.
   */
  drawFast(): boolean {
    if (this.phase !== 'draw') return false;
    let id = this.deck.draw();
    // Fast path: assume drawn tile is placeable (true ~95% of the time mid-game).
    // If not, fall back to the full discard loop.
    if (!id) return false;
    if (this.board.legalPlacements(id).length === 0) {
      // Unplaceable: discard and try again properly
      this.discarded.push(id);
      id = this.deck.draw();
      while (id && this.board.legalPlacements(id).length === 0) {
        this.discarded.push(id);
        id = this.deck.draw();
      }
      if (!id) return false;
    }
    this.currentTile = { defId: id, rot: 0 };
    this.phase = 'place';
    return true;
  }

  /** True if the just-placed (tentative) tile has more than one rotation that fits its cell. */
  canRotateInPlace(): boolean {
    if (this.phase !== 'meeple' || !this.tentative) return false;
    return this.fittingRotations(this.tentative.x, this.tentative.y).length > 1;
  }

  /** 2-player joint probability of drawing >=1 from group A and >=1 from group B this game. */
  combinedProbability(groupA: string[], groupB: string[], opponentDrawsNext = false): { pBoth: number; pA: number; pB: number } {
    return this.deck.combinedProbability(groupA, groupB, opponentDrawsNext);
  }

  /** Can a given tile type be played right now (in deck and has a legal placement)? */
  canPlay(defId: string): boolean {
    return (this.deck.remaining()[defId] ?? 0) > 0 && this.board.legalPlacements(defId).length > 0;
  }

  /** Free-pick: choose a specific remaining tile to play. Unplaceable picks are discarded. */
  drawSpecific(defId: string): ActionResult {
    if (this.phase !== 'draw') return { ok: false, reason: 'not in draw phase' };
    if ((this.deck.remaining()[defId] ?? 0) <= 0) return { ok: false, reason: 'no copies left' };
    this.lastDiscards = [];
    if (this.board.legalPlacements(defId).length === 0) {
      this.deck.take(defId);
      this.discarded.push(defId);
      this.lastDiscards = [defId];
      return { ok: false, reason: 'discarded — no legal placement' };
    }
    this.deck.take(defId);
    this.currentTile = { defId, rot: 0 };
    this.phase = 'place';
    return { ok: true };
  }

  /** Cells where the current tile fits in at least one rotation (the grey squares). */
  placeableCells(): Pos[] {
    if (!this.currentTile) return [];
    const id = this.currentTile.defId;
    const t = this.tentative;
    if (t) this.board.remove(t.x, t.y); // ignore the adjustable tile when computing spots
    const seen = new Set<string>();
    const cells: Pos[] = [];
    for (const p of this.board.legalPlacements(id)) {
      const k = `${p.x},${p.y}`;
      if (seen.has(k)) continue;
      if (t && p.x === t.x && p.y === t.y) continue; // skip its current cell
      seen.add(k);
      cells.push({ x: p.x, y: p.y });
    }
    if (t) this.board.place(t); // restore
    return cells;
  }

  /** Rotations (0..3) at which the current tile fits a cell, ignoring the adjustable tile. */
  private fittingRotations(x: number, y: number): Dir[] {
    const id = this.currentTile!.defId;
    const t = this.tentative;
    if (t) this.board.remove(t.x, t.y);
    const rots: Dir[] = [];
    for (let r = 0 as Dir; r < 4; r = (r + 1) as Dir) {
      if (this.board.canPlace({ defId: id, rot: r, x, y }).ok) rots.push(r);
    }
    if (t) this.board.place(t);
    return rots;
  }

  rotate(): void {
    if (!this.currentTile) return;
    if (this.phase === 'meeple' && this.tentative) {
      // rotate the placed tile in place, cycling only rotations that still fit here
      const t = this.tentative;
      const rots = this.fittingRotations(t.x, t.y);
      if (rots.length <= 1) return;
      const next = rots[(rots.indexOf(t.rot) + 1) % rots.length];
      this.board.remove(t.x, t.y);
      this.board.place({ defId: t.defId, rot: next, x: t.x, y: t.y });
      this.tentative = { defId: t.defId, rot: next, x: t.x, y: t.y };
      this.currentTile.rot = next;
      this.graph = new FeatureGraph(this.board);
    } else if (this.phase === 'place') {
      this.currentTile.rot = ((this.currentTile.rot + 1) % 4) as Dir;
    }
  }

  /** Place (or relocate) the current tile at a cell, auto-picking a rotation that fits. */
  placeTile(x: number, y: number): ActionResult {
    if ((this.phase !== 'place' && this.phase !== 'meeple') || !this.currentTile) {
      return { ok: false, reason: 'no tile to place' };
    }
    const prev = this.tentative;
    if (prev) this.board.remove(prev.x, prev.y); // relocating: lift the current tile first
    this.tentative = null; // so fittingRotations doesn't try to manage the lifted tile
    const rots = this.fittingRotations(x, y);
    if (rots.length === 0) {
      if (prev) { this.board.place(prev); this.tentative = prev; } // restore on failure
      return { ok: false, reason: 'tile does not fit here' };
    }
    const rot = rots.includes(this.currentTile.rot) ? this.currentTile.rot : rots[0];
    this.board.place({ defId: this.currentTile.defId, rot, x, y });
    this.tentative = { defId: this.currentTile.defId, rot, x, y };
    this.currentTile.rot = rot;
    this.lastPlaced = { x, y };
    this.graph = new FeatureGraph(this.board);
    this.phase = 'meeple';
    return { ok: true };
  }

  placeMeeple(segIndex: number): ActionResult {
    if (this.phase !== 'meeple' || !this.lastPlaced) return { ok: false, reason: 'not in meeple phase' };
    const { x, y } = this.lastPlaced;
    const player = this.activePlayer();
    const r = this.meeples.canPlace(this.graph, x, y, segIndex, player);
    if (!r.ok) return r;
    this.meeples.place(x, y, segIndex, player);
    this.pendingMeeple = { x, y, i: segIndex, player };
    this.phase = 'confirm'; // await confirmation before finalizing the turn
    return { ok: true };
  }

  skipMeeple(): void {
    if (this.phase === 'meeple') {
      this.pendingMeeple = null;
      this.phase = 'confirm';
    }
  }

  /** Finalize the turn: score completed features, return meeples, advance to the next player. */
  confirmTurn(): void {
    if (this.phase === 'confirm') this.resolveTurn();
  }

  /** Undo this turn back to the moment the tile was drawn (tile in hand, nothing placed). */
  cancelTurn(): void {
    if (this.phase !== 'confirm') return;
    if (this.pendingMeeple) {
      this.meeples.returnSegment(this.pendingMeeple.x, this.pendingMeeple.y, this.pendingMeeple.i);
      this.pendingMeeple = null;
    }
    if (this.tentative) {
      this.board.remove(this.tentative.x, this.tentative.y);
      this.tentative = null;
    }
    this.graph = new FeatureGraph(this.board);
    this.lastPlaced = null;
    this.phase = 'place'; // tile is back in hand to be placed again
  }

  private resolveTurn(): void {
    const g = this.graph;
    this.lastScoreEvents = [];
    for (const comp of g.list()) {
      if ((comp.kind === 'city' || comp.kind === 'road') && comp.complete) {
        const counts = this.meeples.meeplesOnComponent(comp);
        if (counts.size === 0) continue;
        const pts = comp.kind === 'city' ? cityPoints(comp, true) : roadPoints(comp);
        const awards = awardMajority(counts, pts);
        this.addScores(awards);
        for (const [p, pp] of awards) this.lastScoreEvents.push({ player: p, points: pp, kind: comp.kind });
        this.meeples.returnComponent(comp);
      }
    }
    for (const cl of g.cloisters) {
      if (!cl.complete) continue;
      const owner = this.meeples.on(cl.x, cl.y, cl.i);
      if (owner !== undefined) {
        const pts = cloisterPoints(cl.present);
        this.addScore(owner, pts);
        this.lastScoreEvents.push({ player: owner, points: pts, kind: 'monastery' });
        this.meeples.returnSegment(cl.x, cl.y, cl.i);
      }
    }
    this.tentative = null; // committed permanently; no longer adjustable
    this.pendingMeeple = null;
    this.currentTile = null;
    this.lastPlaced = null;
    this.phase = 'draw';
    this.current = (this.current + 1) % this.players.length; // next player's turn
  }

  private addScore(player: number, pts: number): void {
    this.scores.set(player, (this.scores.get(player) ?? 0) + pts);
  }
  private addScores(awards: Map<number, number>): void {
    for (const [p, pts] of awards) this.addScore(p, pts);
  }

  // --- queries (for the UI) ------------------------------------------------

  isGameOver(): boolean {
    return this.phase === 'draw' && this.currentTile === null && this.deck.total === 0;
  }

  /** Running (live) score for the solo player. */
  score(player: number = SOLO): number {
    return this.scores.get(player) ?? 0;
  }

  /** Live score plus end-game scoring of incomplete features and farms. */
  finalScore(player: number = SOLO): number {
    const end = scoreEndgame(this.graph, this.meeples).get(player) ?? 0;
    return this.score(player) + end;
  }

  meepleSupply(player: number = SOLO): number {
    return this.meeples.supply(player);
  }

  deckTotal(): number {
    return this.deck.total;
  }

  placedTiles(): PlacedTile[] {
    return this.board.all();
  }

  legalPlacements(): PlacedTile[] {
    return this.currentTile ? this.board.legalPlacements(this.currentTile.defId) : [];
  }

  /**
   * Apply a full AI move (place the drawn tile at its rotation, optional meeple,
   * then finalize/score the turn and advance to the next player). Throws if the
   * tile cannot be placed at the move's cell.
   */
  applyMove(m: AiMove): void {
    if (!this.currentTile) throw new Error('applyMove: no tile in hand');
    this.currentTile.rot = m.rot as Dir;
    const r = this.placeTile(m.x, m.y);
    if (!r.ok) throw new Error(`applyMove: illegal placement (${r.reason})`);
    if (m.meeple != null) {
      const mr = this.placeMeeple(m.meeple);
      if (!mr.ok) throw new Error(`applyMove: illegal meeple (${mr.reason})`);
    } else {
      this.skipMeeple();
    }
    this.confirmTurn();
  }

  /**
   * All legal AI moves for the currently-drawn tile: every legal (x,y,rotation)
   * placement, each as a "no meeple" move plus one move per rules-legal open segment.
   * Assumes phase "place" (a tile is in hand, nothing tentative).
   */
  legalMoves(): AiMove[] {
    if (!this.currentTile || this.phase !== 'place') return [];
    const defId = this.currentTile.defId;
    const player = this.activePlayer();
    const def = TILE_BY_ID[defId];
    const out: AiMove[] = [];
    const placements = this.board.legalPlacements(defId);
    if (this.meeples.supply(player) <= 0) {
      for (const p of placements) out.push({ x: p.x, y: p.y, rot: p.rot });
      return out;
    }
    // A meeple may go on a segment of the new tile unless the feature it ends up in
    // is claimed. The new tile carries no meeple, so that feature is claimed iff it
    // includes a claimed component of the current graph. The segment's feature is
    // the components it touches across its edges, plus those of any other segment
    // of the new tile joined to it through a shared component (e.g. a field that
    // wraps around a neighbour): no need to rebuild the graph per candidate.
    const claimed = new Set<string>();
    for (const m of this.meeples.all()) {
      const c = this.graph.componentOf(m.x, m.y, m.i);
      if (c) claimed.add(c.id);
    }
    const nbSegs = new Map<string, ReturnType<typeof rotatedSegments>>();
    const segsAt = (x: number, y: number) => {
      const k = `${x},${y}`;
      let segs = nbSegs.get(k);
      if (segs === undefined) {
        const t = this.board.at(x, y);
        segs = t ? rotatedSegments(TILE_BY_ID[t.defId], t.rot) : [];
        nbSegs.set(k, segs);
      }
      return segs;
    };
    const ownSegs = new Map<number, ReturnType<typeof rotatedSegments>>();
    for (const p of placements) {
      out.push({ x: p.x, y: p.y, rot: p.rot });
      let segs = ownSegs.get(p.rot);
      if (!segs) ownSegs.set(p.rot, (segs = rotatedSegments(def, p.rot)));
      // components each segment touches
      const touches = segs.map((s) => {
        const ids: string[] = [];
        const add = (dx: number, dy: number, pick: (q: ReturnType<typeof rotatedSegments>[number]) => boolean) => {
          const ns = segsAt(p.x + dx, p.y + dy);
          const j = ns.findIndex(pick);
          if (j < 0) return;
          const c = this.graph.componentOf(p.x + dx, p.y + dy, j);
          if (c) ids.push(c.id);
        };
        if (s.kind === 'city' || s.kind === 'road')
          for (const d of s.edges) {
            const off = DIR_OFFSET[d];
            const facing = ((d + 2) % 4) as Dir;
            add(off.x, off.y, (n) => n.kind === s.kind && n.edges.includes(facing));
          }
        else if (s.kind === 'field')
          for (const n of s.nodes) {
            const d = Math.floor(n / 2);
            const off = DIR_OFFSET[d];
            const paired = 2 * ((d + 2) % 4) + (1 - (n % 2));
            add(off.x, off.y, (q) => q.kind === 'field' && q.nodes.includes(paired));
          }
        return ids;
      });
      // group segments joined through a shared component; a group is claimed if
      // any component it touches is
      const group = segs.map((_s, i) => i);
      const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
      for (let i = 0; i < segs.length; i++)
        for (let j = i + 1; j < segs.length; j++)
          if (touches[i].some((id) => touches[j].includes(id))) group[root(i)] = root(j);
      const bad = new Set<number>();
      touches.forEach((ids, i) => {
        if (ids.some((id) => claimed.has(id))) bad.add(root(i));
      });
      segs.forEach((_s, i) => {
        if (!bad.has(root(i))) out.push({ x: p.x, y: p.y, rot: p.rot, meeple: i });
      });
    }
    return out;
  }

  /** The original (slow) legalMoves: rebuilds the graph per candidate. For tests. */
  legalMovesReference(): AiMove[] {
    if (!this.currentTile || this.phase !== 'place') return [];
    const defId = this.currentTile.defId;
    const player = this.activePlayer();
    const def = TILE_BY_ID[defId];
    const out: AiMove[] = [];
    for (const p of this.board.legalPlacements(defId)) {
      out.push({ x: p.x, y: p.y, rot: p.rot });
      this.board.place({ defId, rot: p.rot, x: p.x, y: p.y });
      const g = new FeatureGraph(this.board);
      def.segments.forEach((_s, i) => {
        if (this.meeples.canPlace(g, p.x, p.y, i, player).ok) {
          out.push({ x: p.x, y: p.y, rot: p.rot, meeple: i });
        }
      });
      this.board.remove(p.x, p.y);
    }
    return out;
  }

  /** Legal meeple spots on the just-placed tile. */
  meepleOptions(): MeepleOption[] {
    if (this.phase !== 'meeple' || !this.lastPlaced) return [];
    const { x, y } = this.lastPlaced;
    const tile = this.board.at(x, y);
    if (!tile) return [];
    const def = TILE_BY_ID[tile.defId];
    const out: MeepleOption[] = [];
    def.segments.forEach((s, i) => {
      if (this.meeples.canPlace(this.graph, x, y, i, this.activePlayer()).ok) out.push({ i, kind: s.kind });
    });
    return out;
  }

  meeplePlacements(): { x: number; y: number; i: number; player: number }[] {
    return this.meeples.all();
  }

  trackerStats(): TileStat[] {
    return this.deck.stats();
  }
}
