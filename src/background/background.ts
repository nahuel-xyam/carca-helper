/**
 * Service worker: relays the coach's evaluation requests from the content script
 * to the offscreen document that runs the network, creating it on first use.
 */


const OFFSCREEN = 'offscreen.html';
let creating: Promise<void> | null = null;

async function ensureOffscreen() {
  const url = chrome.runtime.getURL(OFFSCREEN);
  const existing = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT], documentUrls: [url] });
  if (existing.length) return;
  creating ??= chrome.offscreen
    .createDocument({ url: OFFSCREEN, reasons: [chrome.offscreen.Reason.WORKERS], justification: 'Run the move-suggestion neural network (WebAssembly).' })
    .finally(() => (creating = null));
  await creating;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'CTT_COACH_EVAL' && msg?.type !== 'CTT_COACH_SEARCH') return false;
  ensureOffscreen()
    .then(() => chrome.runtime.sendMessage({ type: 'CTT_COACH_RUN', req: msg }))
    .then((res) => reply(res ?? { ok: false, error: 'sin respuesta del motor' }))
    .catch((e) => reply({ ok: false, error: String(e?.message ?? e) }));
  return true;
});
