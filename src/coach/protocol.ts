import type { GameSnapshot } from './engine/game';
import type { RootMove } from './search';

/** Messages between the content script (encodes the position) and the service worker (runs the network). */
export interface EvalRequest {
  type: 'CTT_COACH_EVAL';
  cells: number[]; // rows of (cx, cy, C channel bytes)
  nCells: number;
  globals: number[];
  legal: number[]; // policy indices of the legal moves
}

export interface EvalResponse {
  ok: boolean;
  error?: string;
  logits?: number[]; // one per legal move
  value?: number; // expected result for the player to move, -1..1
  scoreDiff?: number; // expected final score difference (points)
  ms?: number;
}

/** Search from a position (MCTS in the offscreen document) for a time budget. */
export interface SearchRequest {
  type: 'CTT_COACH_SEARCH';
  snapshot: GameSnapshot;
  budgetMs: number;
}

export interface SearchResponse {
  ok: boolean;
  error?: string;
  moves?: RootMove[];
  simulations?: number;
  ms?: number;
  detail?: string;
}
