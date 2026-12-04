import { TILES, START_TILE_ID } from './tiles';

export type Rng = () => number; // returns [0, 1)

export interface TileStat {
  defId: string;
  count: number; // remaining in deck
  prob: number; // probability the next draw is this type
  probAny: number; // probability YOU draw >=1 copy in a 2p game (you draw next, alternating)
}

/**
 * The draw pile: the full base-game multiset minus the pre-placed start tile.
 * `draw()` removes one tile uniformly at random from what remains.
 */
export class Deck {
  private counts = new Map<string, number>();

  constructor(private rng: Rng = Math.random) {
    for (const t of TILES) this.counts.set(t.id, t.count);
    this.counts.set(START_TILE_ID, (this.counts.get(START_TILE_ID) ?? 0) - 1);
  }

  get total(): number {
    let s = 0;
    for (const c of this.counts.values()) s += c;
    return s;
  }

  remaining(): Record<string, number> {
    return Object.fromEntries(this.counts);
  }

  /**
   * 2-player joint probability: chance YOU draw at least one tile whose type is in
   * `groupA` AND at least one whose type is in `groupB` over the rest of the game
   * (you draw next, alternating with one opponent, so you get ceil(total/2) tiles).
   * Uses inclusion-exclusion: P(A&B) = 1 - P(no A) - P(no B) + P(no A∪B).
   */
  combinedProbability(
    groupA: string[],
    groupB: string[],
    opponentDrawsNext = false,
  ): { pBoth: number; pA: number; pB: number } {
    const total = this.total;
    if (total === 0) return { pBoth: 0, pA: 0, pB: 0 };
    // whoever draws next gets the larger half; `m` = how many the OPPONENT draws
    const m = opponentDrawsNext ? Math.ceil(total / 2) : Math.floor(total / 2);
    const count = (ids: string[]) => ids.reduce((s, id) => s + (this.counts.get(id) ?? 0), 0);
    // P(your draws contain none of `k` specific tiles) = prod_{i<k} (m-i)/(total-i)
    const pNone = (k: number) => {
      if (k > m) return 0;
      let p = 1;
      for (let i = 0; i < k; i++) p *= (m - i) / (total - i);
      return p;
    };
    const a = count(groupA);
    const b = count(groupB);
    const u = count([...new Set([...groupA, ...groupB])]);
    const pNoA = pNone(a);
    const pNoB = pNone(b);
    const pBoth = Math.max(0, Math.min(1, 1 - pNoA - pNoB + pNone(u)));
    return { pBoth, pA: 1 - pNoA, pB: 1 - pNoB };
  }

  /** Independent deep copy; pass the rng the copy should draw with. */
  clone(rng: Rng = this.rng): Deck {
    const d = new Deck(rng);
    d.counts = new Map(this.counts);
    return d;
  }

  /** Replace the remaining-tile counts (for snapshot reconstruction). */
  setCounts(c: Map<string, number>): void {
    this.counts = new Map(c);
  }

  /** Remove one specific tile type from the deck (for free-pick). Returns false if none left. */
  take(defId: string): boolean {
    const c = this.counts.get(defId) ?? 0;
    if (c <= 0) return false;
    this.counts.set(defId, c - 1);
    return true;
  }

  /** Draw one tile uniformly from the remaining multiset; returns its defId, or null if empty. */
  draw(): string | null {
    const total = this.total;
    if (total === 0) return null;
    let idx = Math.floor(this.rng() * total);
    if (idx >= total) idx = total - 1; // guard against rng() === 1
    for (const t of TILES) {
      const c = this.counts.get(t.id)!;
      if (c <= 0) continue;
      if (idx < c) {
        this.counts.set(t.id, c - 1);
        return t.id;
      }
      idx -= c;
    }
    return null; // unreachable
  }

  /**
   * Per-type stats for all 24 types:
   *  - `prob`: chance the very next draw is this type (count / total).
   *  - `probAny`: chance YOU draw at least one copy over the rest of a 2-player
   *    game, drawing next and alternating with one opponent. The opponent gets
   *    `m = floor(total/2)` of the remaining tiles; you get the rest.
   *    P(you get >=1) = 1 - C(m,count)/C(total,count)
   *                   = 1 - prod_{i=0}^{count-1} (m-i)/(total-i).
   */
  stats(): TileStat[] {
    const total = this.total;
    const m = Math.floor(total / 2); // tiles the opponent draws
    return TILES.map((t) => {
      const count = this.counts.get(t.id) ?? 0;
      const prob = total > 0 ? count / total : 0;
      let probAny = 0;
      if (count > 0 && total > 0) {
        if (count > m) {
          probAny = 1; // opponent can't hold them all -> you must get one
        } else {
          let none = 1;
          for (let i = 0; i < count; i++) none *= (m - i) / (total - i);
          probAny = 1 - none;
        }
      }
      return { defId: t.id, count, prob, probAny };
    });
  }
}
