/**
 * Offscreen document: runs the policy/value network (ONNX, WebAssembly) for the
 * coach. (Not in the service worker: onnxruntime-web needs import(), which service
 * workers forbid.) The service worker forwards each request here:
 *   - CTT_COACH_EVAL:   one position -> logits of its legal moves and its value
 *   - CTT_COACH_SEARCH: a position -> MCTS over it for a time budget (see search.ts)
 * The model stays loaded while the document lives.
 */
import * as ort from 'onnxruntime-web/webgpu';
import { C, CHANNELS, encode, G, S } from '../coach/nn/encode';
import { Game } from '../coach/engine/game';
import { search, type Evaluation, type SearchResult } from '../coach/search';
import type { EvalRequest, EvalResponse, SearchRequest, SearchResponse } from '../coach/protocol';

type EncodedPosition = { cells: ArrayLike<number>; nCells: number; globals: ArrayLike<number> };

// threads need SharedArrayBuffer: the manifest makes extension pages cross-origin isolated
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = chrome.runtime.getURL('coach/');

const SCALE = Float32Array.from(CHANNELS.map((c) => c.scale));
let session: Promise<ort.InferenceSession> | null = null;
/** Which backend runs the network: the GPU (WebGPU) if the browser offers one, else the CPU. */
let backend = 'wasm';
/** Set when a GPU call hung: from then on (until Chrome or the extension restarts) the CPU runs the network. */
let gpuFailed = false;

async function hasGpu() {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

/**
 * Batch sizes the GPU sees. WebGPU prepares (compiles) the network once per input
 * shape, and that can take many seconds, much more on Linux (Vulkan) than on Windows
 * (Direct3D 12); a search sends batches of any size up to SEARCH_BATCH, so on the GPU
 * every batch is padded to one of these, all prepared once when the network loads.
 * On the CPU there is nothing to prepare and padding would only waste work.
 */
const GPU_BATCHES = [1, 32];
const SEARCH_BATCH = 32;
/** Time allowed to prepare the network on the GPU (first use of each batch size). */
const WARMUP_TIMEOUT_MS = 180000;

function feeds(planes: Float32Array, globals: Float32Array, n: number) {
  return {
    planes: new ort.Tensor('float32', planes, [n, C, S, S]),
    globals: new ort.Tensor('float32', globals, [n, G]),
  };
}

function getSession() {
  session ??= (async () => {
    backend = !gpuFailed && (await hasGpu()) ? 'webgpu' : 'wasm';
    const create = () =>
      ort.InferenceSession.create(chrome.runtime.getURL('coach/model.onnx'), {
        executionProviders: backend === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'],
        graphOptimizationLevel: 'all',
      });
    if (backend !== 'webgpu') return create();
    try {
      const s = await create();
      const t0 = performance.now();
      for (const n of GPU_BATCHES)
        await withTimeout(s.run(feeds(new Float32Array(n * C * S * S), new Float32Array(n * G), n)), WARMUP_TIMEOUT_MS);
      console.info(`[coach] red lista en la GPU en ${Math.round(performance.now() - t0)} ms`);
      return s;
    } catch (e) {
      console.warn('[coach] la GPU no pudo preparar la red, uso el procesador:', e);
      gpuFailed = true;
      backend = 'wasm';
      return create();
    }
  })().catch((e) => {
    session = null;
    throw e;
  });
  return session;
}

/**
 * One network call at a time. Every tab shares this document, and two calls on the
 * same WebGPU session at once can hang both (two tables asking together), so calls
 * from different searches wait their turn instead.
 */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(f: () => Promise<T>): Promise<T> {
  const r = queue.then(f, f);
  queue = r.catch(() => undefined);
  return r;
}

/**
 * A network call that takes this long has hung (WebGPU sometimes never answers,
 * e.g. after the GPU process crashed): it is abandoned so the calls queued behind it
 * go on, the session is dropped and the network moves to the CPU.
 */
const RUN_TIMEOUT_MS = 20000;
function guarded<T>(p: Promise<T>): Promise<T> {
  return withTimeout(p, RUN_TIMEOUT_MS, () => {
    console.warn(`[coach] la red (${backend}) no respondió en ${RUN_TIMEOUT_MS / 1000} s: paso al procesador`);
    if (backend === 'webgpu') gpuFailed = true;
    session = null;
  });
}

/** `p`, or a rejection (after calling `onTimeout`) if it takes longer than `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number, onTimeout?: () => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`la red (${backend}) no respondió en ${ms / 1000} s`));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Runs positions through the network in one batch. */
async function run(positions: EncodedPosition[]) {
  const s = await getSession();
  // on the GPU, pad to a prepared batch size (the extra rows are zeros, their outputs ignored)
  const n = backend === 'webgpu' ? (GPU_BATCHES.find((b) => b >= positions.length) ?? positions.length) : positions.length;
  const planes = new Float32Array(n * C * S * S);
  const globals = new Float32Array(n * G);
  positions.forEach((p, b) => {
    const base = b * C * S * S;
    for (let r = 0; r < p.nCells; r++) {
      const o = r * (2 + C);
      const cx = p.cells[o], cy = p.cells[o + 1];
      for (let c = 0; c < C; c++) {
        const v = p.cells[o + 2 + c];
        if (v) planes[base + c * S * S + cy * S + cx] = v / SCALE[c];
      }
    }
    globals.set(Array.from(p.globals), b * G);
  });
  const out = await exclusive(() =>
    guarded(s.run(feeds(planes, globals, n))),
  );
  return {
    logits: out.logits.data as Float32Array,
    policySize: (out.logits.data as Float32Array).length / n,
    values: Array.from(out.value.data as Float32Array),
    scoreDiffs: Array.from(out.score_diff.data as Float32Array, (d) => d * 50),
  };
}

async function evaluate(req: EvalRequest): Promise<EvalResponse> {
  const t0 = performance.now();
  const o = await run([req]);
  return {
    ok: true,
    logits: req.legal.map((i) => o.logits[i]),
    value: o.values[0],
    scoreDiff: o.scoreDiffs[0],
    ms: Math.round(performance.now() - t0),
  };
}

/** The network on engine positions: priors over the legal moves, value, margin. */
async function evaluateGames(games: Game[]): Promise<Evaluation[]> {
  const enc = games.map((g) => encode(g));
  const o = await run(enc);
  return enc.map((e, b) => {
    const l = Array.from(e.legal, (i) => o.logits[b * o.policySize + i]);
    const max = Math.max(...l);
    const ex = l.map((x) => Math.exp(x - max));
    const sum = ex.reduce((a, c) => a + c, 0);
    return { moves: e.legalMoves, priors: Float32Array.from(ex, (x) => x / sum), value: o.values[b], scoreDiff: o.scoreDiffs[b] };
  });
}

/**
 * On the CPU the network never lets go of the thread, so messages (a cancelled search)
 * would wait until the search ends: this lets them in. Not a timer, those are slowed
 * down in a hidden document.
 */
const breathe = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(0);
  });

/** Searches under way: id -> cancelled? */
const searches = new Map<string, boolean>();

async function searchFrom(req: SearchRequest, to: unknown): Promise<SearchResponse> {
  let netMs = 0, calls = 0;
  const timed = async (games: Game[]) => {
    const t = performance.now();
    const out = await evaluateGames(games);
    netMs += performance.now() - t;
    calls++;
    if (backend === 'wasm') await breathe();
    return out;
  };
  const response = (r: SearchResult): SearchResponse => ({
    ok: true,
    moves: r.moves,
    simulations: r.simulations,
    ms: r.ms,
    detail: `red ${Math.round(netMs)} ms en ${calls} llamadas, ${backend}, hilos ${ort.env.wasm.numThreads}, aislado ${self.crossOriginIsolated}${gpuFailed ? ', la GPU se colgó antes' : ''}`,
  });
  searches.set(req.id, false);
  const r = await search(timed, Game.fromSnapshot(req.snapshot), {
    budgetMs: req.budgetMs,
    batch: backend === 'webgpu' ? SEARCH_BATCH : 16,
    cancelled: () => searches.get(req.id) === true,
    progressMs: req.progressMs,
    onProgress: (p) => void chrome.runtime.sendMessage({ type: 'CTT_COACH_PROGRESS', id: req.id, res: response(p), to }).catch(() => undefined),
  }).finally(() => searches.delete(req.id));
  return response(r);
}

// load the network (and prepare it on the GPU) as soon as the document opens, not on the first turn
void getSession().catch((e) => console.warn('[coach] no pude cargar la red:', e));

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'CTT_COACH_CANCEL' && searches.has(msg.id)) searches.set(msg.id, true); // straight from the tab
  if (msg?.type !== 'CTT_COACH_RUN') return false;
  const req = msg.req as EvalRequest | SearchRequest;
  (req.type === 'CTT_COACH_SEARCH' ? searchFrom(req, msg.to) : evaluate(req))
    .then(reply)
    .catch((e) => reply({ ok: false, error: String(e?.message ?? e) }));
  return true; // async reply
});
