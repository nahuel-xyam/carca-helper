/**
 * PUCT Monte-Carlo tree search guided by the policy/value network (AlphaZero-style),
 * the same search the network trains with (carca-zero src/nn/mcts.ts), adapted for
 * the browser: leaves are evaluated in batches (virtual loss keeps the batch's paths
 * apart) and the search runs until a time budget is spent.
 *
 * Chance is handled by sampling: after a move the next tile is drawn at random from
 * the remaining deck, and each drawn tile gets its own child node. Values are in
 * [-1, 1] from the point of view of the player to move at each node.
 */
import type { Game } from './engine/game';
import type { AiMove } from './ai/move';

export interface Evaluation {
  moves: AiMove[]; // legal moves inside the network's window
  priors: Float32Array; // softmax over `moves`
  value: number; // expected result for the player to move
  scoreDiff: number; // expected final score difference for the player to move
}

export type BatchEvaluator = (games: Game[]) => Promise<Evaluation[]>;

export interface RootMove {
  move: AiMove;
  prior: number;
  visits: number;
  q: number; // mean value for the player to move at the root
  diff: number; // mean expected final margin for that player
}

export interface SearchResult {
  moves: RootMove[];
  simulations: number;
  value: number; // network's value of the root
  ms: number;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Node {
  readonly N: Float64Array;
  readonly W: Float64Array;
  readonly D: Float64Array; // summed expected margins (only reported at the root)
  readonly children: Map<string, Node>[];
  visits = 0;
  constructor(
    readonly player: number,
    readonly moves: AiMove[],
    readonly priors: Float32Array,
  ) {
    this.N = new Float64Array(moves.length);
    this.W = new Float64Array(moves.length);
    this.D = new Float64Array(moves.length);
    this.children = moves.map(() => new Map());
  }

  select(cPuct: number): number {
    const sqrt = Math.sqrt(this.visits + 1);
    let best = 0, bestScore = -Infinity;
    for (let a = 0; a < this.moves.length; a++) {
      const q = this.N[a] > 0 ? this.W[a] / this.N[a] : 0;
      const u = (cPuct * this.priors[a] * sqrt) / (1 + this.N[a]);
      if (q + u > bestScore) {
        bestScore = q + u;
        best = a;
      }
    }
    return best;
  }
}

/** Finished game from `player`'s view: result (+1/-1/0) and margin. */
function outcome(g: Game, player: number) {
  const opp = g.players.find((p) => p !== player) ?? player;
  const d = g.finalScore(player) - g.finalScore(opp);
  return { v: d > 0 ? 1 : d < 0 ? -1 : 0, diff: d };
}

type Step = { node: Node; a: number };

export interface SearchOptions {
  budgetMs: number;
  maxSimulations?: number;
  batch?: number;
  cPuct?: number;
  seed?: number;
  /** called once, `progressMs` into the search, with the result so far (the search goes on) */
  onProgress?: (r: SearchResult) => void;
  progressMs?: number;
  /** checked between batches: true ends the search early */
  cancelled?: () => boolean;
}

/** Searches from `root` (a game with a tile in hand). The game itself is not modified. */
export async function search(evaluate: BatchEvaluator, root: Game, opts: SearchOptions): Promise<SearchResult> {
  const t0 = performance.now();
  const cPuct = opts.cPuct ?? 1.5;
  const batch = opts.batch ?? 16;
  const maxSims = opts.maxSimulations ?? 3000;
  const rng = mulberry32(opts.seed ?? 1);

  const [ev] = await evaluate([root]);
  const rootNode = new Node(root.activePlayer(), ev.moves, Float32Array.from(ev.priors));

  const backup = (path: Step[], leafPlayer: number, v: number, diff: number) => {
    for (const { node, a } of path) {
      const own = node.player === leafPlayer;
      node.W[a] += 1 + (own ? v : -v); // +1 undoes the virtual loss
      node.D[a] += own ? diff : -diff;
    }
  };
  const undo = (path: Step[]) => {
    for (const { node, a } of path) {
      node.N[a] -= 1;
      node.W[a] += 1;
      node.visits -= 1;
    }
  };

  const result = (): SearchResult => ({
    moves: rootNode.moves.map((move, a) => ({
      move,
      prior: rootNode.priors[a],
      visits: rootNode.N[a],
      q: rootNode.N[a] ? rootNode.W[a] / rootNode.N[a] : ev.value,
      diff: rootNode.N[a] ? rootNode.D[a] / rootNode.N[a] : ev.scoreDiff,
    })),
    simulations: sims,
    value: ev.value,
    ms: Math.round(performance.now() - t0),
  });

  let reported = !opts.onProgress || opts.progressMs == null;
  let sims = 0;
  while (sims < maxSims && performance.now() - t0 < opts.budgetMs && !opts.cancelled?.()) {
    // collect up to `batch` leaves, each path held apart by a virtual loss
    const pending: { path: Step[]; g: Game; parent: Node; a: number; tile: string }[] = [];
    const claimed = new Set<Map<string, Node>>();
    for (let k = 0; k < batch && sims < maxSims; k++) {
      const g = root.clone(mulberry32(Math.floor(rng() * 2 ** 32)));
      const path: Step[] = [];
      let node = rootNode;
      let done = false;
      while (!done) {
        const a = node.select(cPuct);
        path.push({ node, a });
        node.N[a] += 1;
        node.W[a] -= 1; // virtual loss
        node.visits += 1;
        g.applyMove(node.moves[a]);
        if (!g.draw().ok) {
          // deck empty: the game is over, use the real result
          const o = outcome(g, node.player);
          backup(path, node.player, o.v, o.diff);
          sims++;
          done = true;
          break;
        }
        const tile = g.currentTile!.defId;
        const child = node.children[a].get(tile);
        if (child) {
          node = child;
          continue;
        }
        const slot = node.children[a];
        if (claimed.has(slot) && pending.some((p) => p.parent === node && p.a === a && p.tile === tile)) {
          undo(path); // the same leaf is already in this batch
        } else {
          claimed.add(slot);
          pending.push({ path, g, parent: node, a, tile });
        }
        done = true;
      }
    }
    if (!pending.length) continue;
    const evs = await evaluate(pending.map((p) => p.g));
    pending.forEach((p, i) => {
      const e = evs[i];
      const created = new Node(p.g.activePlayer(), e.moves, e.priors);
      p.parent.children[p.a].set(p.tile, created);
      backup(p.path, created.player, e.value, e.scoreDiff);
      sims++;
    });
    // between batches: no virtual loss is pending, the counts are the real ones
    if (!reported && performance.now() - t0 >= opts.progressMs!) {
      reported = true;
      opts.onProgress!(result());
    }
  }

  return result();
}
