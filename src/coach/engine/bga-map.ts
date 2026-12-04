/**
 * Mapping layer: BGA (2nd-edition) Carcassonne log representation -> our A..X engine.
 *
 * Derived (and proven, see tests) from three finished BGA games:
 *  - BGA numeric tile `type` -> engine tile letter (TILE_MAP), a bijection over A..X.
 *  - per-tile rotation offset K0 such that  engineRot = (ori + K0[letter]) % 4
 *    reproduces the exact world orientation BGA placed the tile in. Verified by
 *    replaying every placement of all games with ZERO edge mismatches against the
 *    pre-placed start tile (engine D at rot 0 = [city,road,field,road]).
 *  - meeple `pos` -> engine segment index, via a per-tile ordered feature list
 *    (FEATURE_ORDER). With this, replaying both sample games reproduces BGA's
 *    scores EXACTLY at every turn AND at the end (incomplete features + farms).
 *
 * BGA omits the start tile from the log (it is pre-placed at 0,0); our engine
 * places it via newGame, so the converter only emits the drawn turns.
 */
import { TILE_BY_ID } from './tiles';
import { FEATURE_ORDER } from './feature-order';
import type { ReplayMove } from './replay';
import type { BgaTurn } from './bga-log';

/** BGA numeric tile type -> engine tile letter. */
export const TILE_MAP: Record<string, string> = {
  '1': 'T', '2': 'S', '3': 'N', '4': 'M', '5': 'P', '6': 'O', '7': 'G', '8': 'F',
  '9': 'I', '10': 'H', '11': 'E', '12': 'K', '13': 'J', '14': 'L', '15': 'D',
  '16': 'U', '17': 'V', '18': 'W', '19': 'X', '20': 'B', '21': 'A', '22': 'C',
  '23': 'R', '24': 'Q',
};

/** Rotation offset per engine letter:  engineRot = (bgaOri + K0[letter]) % 4. */
export const K0: Record<string, number> = {
  A: 3, B: 0, C: 0, D: 3, E: 3, F: 1, G: 1, H: 0, I: 2, J: 3, K: 3, L: 3,
  M: 3, N: 3, O: 3, P: 3, Q: 3, R: 3, S: 3, T: 3, U: 1, V: 3, W: 3, X: 0,
};

/** BGA meeple `target` -> engine segment kind. */
function targetKind(target: string): string {
  if (target === 'abbey') return 'cloister';
  return target; // 'city' | 'road' | 'field'
}

/**
 * BGA's meeple `pos` is a 1-based index into a tile's ordered feature list. The
 * ordering, recovered from the sample games, is: cloister, then roads, then cities,
 * then fields. Within roads/cities the side sub-order is tile-specific (taken from
 * `realizationAchieved.partisans` ground truth); fields follow in segment-index order.
 *
 * FEATURE_ORDER[letter] lists engine segment indices in that pos order, so the
 * segment for a meeple is simply FEATURE_ORDER[letter][pos - 1]. Single-feature
 * kinds fall out of this for free; the only hand-set bits are the multi-road/-city
 * sub-orders on H, I, L, W, X.
 */
export { FEATURE_ORDER };

/**
 * Resolve a meeple's engine segment index from BGA's (target, pos).
 *
 * `pos` indexes the tile's ordered feature list (see FEATURE_ORDER); `target` is
 * used only as a sanity check / fallback so a malformed pos still lands on a segment
 * of the right kind.
 */
export function meepleSegment(letter: string, target: string, pos: number): number {
  const def = TILE_BY_ID[letter];
  const seg = FEATURE_ORDER[letter]?.[pos];
  // unknown pos or kind mismatch: -1, so a strict replay rejects the game instead of
  // silently putting the meeple on the wrong feature (run `npm run calibrate`)
  if (!def || seg == null || def.segments[seg]?.kind !== targetKind(target)) return -1;
  return seg;
}

/** Convert one parsed BGA turn into an engine ReplayMove. */
export function turnToMove(turn: BgaTurn): ReplayMove {
  const letter = TILE_MAP[turn.type];
  const rot = (((turn.ori + (K0[letter] ?? 0)) % 4) + 4) % 4;
  const move: ReplayMove = { defId: letter, x: turn.x, y: turn.y, rot: rot as ReplayMove['rot'], player: turn.player };
  if (turn.meeple) {
    const seg = meepleSegment(letter, turn.meeple.feature, turn.meeple.pos);
    move.meeple = seg; // -1 = unmapped: the engine rejects it
    move.meepleKind = targetKind(turn.meeple.feature);
  }
  return move;
}

/** Convert a full parsed BGA log (ordered turns) into engine ReplayMoves. */
export function turnsToMoves(turns: BgaTurn[]): ReplayMove[] {
  return turns.map(turnToMove);
}
