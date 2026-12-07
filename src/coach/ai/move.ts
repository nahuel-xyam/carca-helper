/** One full AI turn: where/how to place the drawn tile, and an optional meeple. */
export interface AiMove {
  x: number;
  y: number;
  rot: 0 | 1 | 2 | 3;
  meeple?: number; // segment index; omit for "no meeple"
}

/** Stable string key for a move (for de-duping / map keys in search). */
export function moveKey(m: AiMove): string {
  return `${m.x},${m.y},${m.rot},${m.meeple ?? -1}`;
}
