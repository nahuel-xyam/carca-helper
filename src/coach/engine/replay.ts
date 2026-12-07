import { Game } from './game';
import { TILE_BY_ID } from './tiles';
import type { Dir } from './types';

/**
 * One recorded turn of a game: the tile that was drawn, where/how it was placed,
 * and the meeple placed (if any). A BGA-log parser will produce a ReplayMove[];
 * the Replay driver below reconstructs the game state by replaying them through
 * the real engine, so the rewatch UI can show the tracker/odds at every turn.
 */
export interface ReplayMove {
  defId: string; // tile drawn this turn
  x: number;
  y: number;
  rot: Dir; // placement rotation (0..3)
  meeple?: number; // segment index a meeple was placed on; omit for "no meeple"
  meepleKind?: string; // feature kind of the meeple ('city'|'road'|'field'|'cloister'); enables
  // legality-based fallback when several segments share that kind (e.g. tile H's two cities)
  player?: number; // informational (who took the turn)
}

/** Drives a recorded game move-by-move through the engine. */
export class Replay {
  readonly game: Game;
  private idx = 0;

  constructor(private moves: ReplayMove[], private numPlayers = 2) {
    this.game = new Game();
    this.game.newGame(numPlayers);
  }

  get index(): number {
    return this.idx;
  }
  get length(): number {
    return this.moves.length;
  }
  get atEnd(): boolean {
    return this.idx >= this.moves.length;
  }

  reset(): void {
    this.game.newGame(this.numPlayers);
    this.idx = 0;
  }

  stepForward(): boolean {
    if (this.atEnd) return false;
    this.applyMove(this.moves[this.idx]);
    this.idx += 1;
    return true;
  }

  stepBackward(): boolean {
    if (this.idx === 0) return false;
    this.stepTo(this.idx - 1);
    return true;
  }

  /** Jump to having applied exactly `n` moves (rebuilds from the start — cheap). */
  stepTo(n: number): void {
    const target = Math.max(0, Math.min(this.moves.length, n));
    this.reset();
    for (let i = 0; i < target; i++) this.stepForward();
  }

  private applyMove(m: ReplayMove): void {
    if (!this.game.drawSpecific(m.defId).ok) return; // tile unavailable/unplaceable
    let guard = 0;
    while (this.game.currentTile && this.game.currentTile.rot !== m.rot && guard++ < 4) this.game.rotate();
    if (!this.game.placeTile(m.x, m.y).ok) return;
    if (m.meeple != null) this.placeMeepleResilient(m);
    else this.game.skipMeeple();
    this.game.confirmTurn();
  }

  /**
   * Place the recorded meeple, falling back to other segments of the same feature
   * kind if the mapped one is already claimed. BGA only logs legal placements, so
   * when a tile has several features of one kind (e.g. H's two cities) the claimable
   * one is the intended target even if our pos-ordering guessed the other.
   */
  private placeMeepleResilient(m: ReplayMove): void {
    if (this.game.placeMeeple(m.meeple!).ok) return;
    const def = m.meepleKind ? TILE_BY_ID[m.defId] : undefined;
    if (def) {
      for (let i = 0; i < def.segments.length; i++) {
        if (i === m.meeple) continue;
        if (def.segments[i].kind !== m.meepleKind) continue;
        if (this.game.placeMeeple(i).ok) return;
      }
    }
    this.game.skipMeeple(); // couldn't place; finalize the turn anyway so replay continues
  }
}
