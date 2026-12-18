/// <reference types="chrome"/>
import css from './panel.css';
import type { DeckStats } from '../engine/deck';

let gridEl: HTMLElement | null = null;
let totalEl: HTMLElement | null = null;
let panelEl: HTMLElement | null = null;
let combinedEl: HTMLElement | null = null;
let coachRowEl: HTMLElement | null = null;
let coachToggle: { on: boolean; onChange: (on: boolean) => void } | null = null;
let coachStatus = '';
let autoToggle: { on: boolean; onChange: (on: boolean) => void } | null = null;
let autoStatus = '';
let isOpen = false;

const selectedIds = new Set<string>();
let getCombinedProbFn: ((a: string, b: string) => number) | null = null;
let onRescanFn: (() => void) | null = null;

/** Trigger a full state rescan (posts CTT_RESCAN to page context). */
export function setRescanHandler(fn: () => void): void {
  onRescanFn = fn;
}

function triggerRescan(): void {
  onRescanFn?.();
}

function refreshSelectionClasses(): void {
  gridEl?.querySelectorAll<HTMLElement>('.ctt-cell').forEach((el) => {
    el.classList.toggle('ctt-cell--selected', selectedIds.has(el.dataset['tileId'] ?? ''));
  });
}

function updateCombined(): void {
  if (!combinedEl || !getCombinedProbFn) return;
  if (selectedIds.size === 2) {
    const [a, b] = [...selectedIds];
    const pct = getCombinedProbFn(a, b);
    combinedEl.innerHTML =
      `<span class="ctt-combined-dot"></span>` +
      `Combined chance to draw both: <strong>${pct}%</strong>`;
  } else {
    combinedEl.innerHTML =
      '<span class="ctt-combined-dot ctt-combined-dot--hint"></span>' +
      '<span class="ctt-combined-hint">Tap 2 tiles to see combined draw chance</span>';
  }
}

function tileUrl(id: string): string {
  return chrome.runtime.getURL(`tiles/${id}.png`);
}

/** Inject panel styles and build the DOM structure. Call once on page load. */
export function createPanel(getCombinedProb: (a: string, b: string) => number): void {
  getCombinedProbFn = getCombinedProb;
  if (document.getElementById('ctt-styles')) return; // already mounted

  const style = document.createElement('style');
  style.id = 'ctt-styles';
  style.textContent = css as string;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'ctt-root';
  root.id = 'ctt-root';

  // ── Panel card (hidden by default) ──
  panelEl = document.createElement('div');
  panelEl.className = 'ctt-panel ctt-hidden';

  const header = document.createElement('div');
  header.className = 'ctt-header';

  const headerTop = document.createElement('div');
  headerTop.className = 'ctt-header-top';

  const title = document.createElement('span');
  title.className = 'ctt-header-title';
  title.textContent = 'Tiles Remaining';

  totalEl = document.createElement('span');
  totalEl.className = 'ctt-total';
  totalEl.textContent = '72 / 72';

  const refreshBtn = document.createElement('button');
  refreshBtn.className = 'ctt-refresh-btn';
  refreshBtn.title = 'Click to update remaining tiles';
  refreshBtn.textContent = '↻';
  refreshBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    refreshBtn.classList.add('ctt-refresh-btn--spinning');
    triggerRescan();
    setTimeout(() => refreshBtn.classList.remove('ctt-refresh-btn--spinning'), 800);
  });

  const titleRow = document.createElement('span');
  titleRow.style.cssText = 'display:flex;align-items:center;gap:4px;';
  titleRow.appendChild(title);
  titleRow.appendChild(refreshBtn);

  headerTop.appendChild(titleRow);
  headerTop.appendChild(totalEl);
  header.appendChild(headerTop);

  // Move suggestions switch (alpha: only shown to the allowed accounts)
  coachRowEl = document.createElement('div');
  coachRowEl.className = 'ctt-coach-row ctt-hidden';
  header.appendChild(coachRowEl);
  renderCoachRow();

  // Scores row (populated by renderTiles)
  const scoresRow = document.createElement('div');
  scoresRow.className = 'ctt-scores';
  scoresRow.id = 'ctt-scores';
  header.appendChild(scoresRow);



  // Combined probability row — shows hint by default, result when 2 tiles selected
  combinedEl = document.createElement('div');
  combinedEl.className = 'ctt-combined';
  combinedEl.innerHTML =
    '<span class="ctt-combined-dot ctt-combined-dot--hint"></span>' +
    '<span class="ctt-combined-hint">Tap 2 tiles to see combined draw chance</span>';
  header.appendChild(combinedEl);

  panelEl.appendChild(header);

  gridEl = document.createElement('div');
  gridEl.className = 'ctt-grid';
  panelEl.appendChild(gridEl);
  root.appendChild(panelEl);

  // ── Toggle button ──
  const toggle = document.createElement('button');
  toggle.className = 'ctt-toggle';
  toggle.title = 'Carcassonne Tile Tracker — click to open/close';
  toggle.textContent = '🏰';
  toggle.addEventListener('click', () => {
    isOpen = !isOpen;
    panelEl!.classList.toggle('ctt-hidden', !isOpen);
    if (isOpen) triggerRescan();
  });
  root.appendChild(toggle);

  document.body.appendChild(root);
}

/** Shows the move-suggestions switch in the header (only called for allowed accounts). */
export function showCoachToggle(on: boolean, onChange: (on: boolean) => void): void {
  coachToggle = { on, onChange };
  renderCoachRow();
}

/** A short note under the switch (e.g. why suggestions are unavailable); '' hides it. */
export function setCoachStatus(text: string): void {
  if (text === coachStatus) return;
  coachStatus = text;
  renderCoachRow();
}

/** Shows the auto-play switch under the suggestions one (only for the auto-play accounts). */
export function showAutoplayToggle(on: boolean, onChange: (on: boolean) => void): void {
  autoToggle = { on, onChange };
  renderCoachRow();
}

/** Turns the auto-play switch off from code (e.g. the user didn't confirm the rivals). */
export function setAutoplayToggle(on: boolean): void {
  if (!autoToggle || autoToggle.on === on) return;
  autoToggle.on = on;
  renderCoachRow();
}

/** A short note under the auto-play switch; '' hides it. */
export function setAutoplayStatus(text: string): void {
  if (text === autoStatus) return;
  autoStatus = text;
  renderCoachRow();
}

function makeSwitch(t: { on: boolean; onChange: (on: boolean) => void }, label: string, tagText: string): HTMLElement {
  const el = document.createElement('label');
  el.className = 'ctt-coach-switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = t.on;
  input.addEventListener('change', (e) => {
    e.stopPropagation();
    t.on = input.checked;
    t.onChange(t.on);
    renderCoachRow();
  });
  const knob = document.createElement('span');
  knob.className = 'ctt-coach-knob';
  const text = document.createElement('span');
  text.textContent = label;
  const tag = document.createElement('span');
  tag.className = 'ctt-coach-tag';
  tag.textContent = tagText;
  el.append(input, knob, text, tag);
  return el;
}

function statusLine(text: string): HTMLElement {
  const st = document.createElement('div');
  st.className = 'ctt-coach-status';
  st.textContent = text;
  return st;
}

function renderCoachRow(): void {
  if (!coachRowEl || !coachToggle) return;
  coachRowEl.classList.remove('ctt-hidden');
  coachRowEl.textContent = '';
  coachRowEl.appendChild(makeSwitch(coachToggle, 'Sugerencias de jugadas', 'alpha'));
  if (coachToggle.on && coachStatus) coachRowEl.appendChild(statusLine(coachStatus));
  if (autoToggle && coachToggle.on) {
    const sw = makeSwitch(autoToggle, 'Auto-juego', 'test');
    sw.classList.add('ctt-auto-switch');
    coachRowEl.appendChild(sw);
    if (autoToggle.on && autoStatus) coachRowEl.appendChild(statusLine(autoStatus));
  }
}

/** Re-render the tile grid with the latest stats. */
export function renderTiles({ tiles: stats, opponentDrawsNext, players }: DeckStats): void {
  if (!gridEl || !totalEl) return;

  const totalInDeck = stats.reduce((s, t) => s + t.inDeck, 0);
  const totalAll = stats.reduce((s, t) => s + t.total, 0);
  totalEl.textContent = `${totalInDeck} / ${totalAll} in deck`;

  renderScores(players);



  // Rebuild grid
  gridEl.innerHTML = '';
  for (const stat of stats) {
    const depleted = stat.inDeck === 0 && stat.inHand === 0;
    let cls = 'ctt-cell';
    if (depleted) cls += ' ctt-cell--depleted';

    const cell = document.createElement('div');
    cell.className = cls;
    cell.title = `Tile ${stat.id}: ${stat.inDeck + stat.inHand} remaining / ${stat.total} total`;

    // Click to select/deselect for combined probability
    cell.dataset['tileId'] = stat.id;
    if (selectedIds.has(stat.id)) cls += ' ctt-cell--selected';
    cell.addEventListener('click', () => {
      if (selectedIds.has(stat.id)) {
        selectedIds.delete(stat.id);
      } else if (selectedIds.size < 2) {
        selectedIds.add(stat.id);
      } else {
        // Replace the oldest selection with the new one
        selectedIds.delete([...selectedIds][0]);
        selectedIds.add(stat.id);
      }
      refreshSelectionClasses();
      updateCombined();
    });

    const img = document.createElement('img');
    img.className = 'ctt-img';
    img.src = tileUrl(stat.id);
    img.alt = `Tile ${stat.id}`;
    cell.appendChild(img);

    const label = document.createElement('div');
    label.className = 'ctt-label';
    label.textContent = `${stat.inDeck + stat.inHand}/${stat.total}`;
    cell.appendChild(label);

    const probs = document.createElement('div');
    probs.className = 'ctt-probs';

    const makeProb = (cls2: string, val: number) => {
      const row = document.createElement('div');
      row.className = `ctt-prob ${cls2}`;
      const dot = document.createElement('span');
      dot.className = 'ctt-prob-dot';
      const valEl = document.createElement('span');
      valEl.className = 'ctt-prob-val';
      valEl.textContent = stat.inDeck > 0 ? `${val}%` : '—';
      row.appendChild(dot);
      row.appendChild(valEl);
      return row;
    };

    probs.appendChild(makeProb('ctt-prob--next', stat.nextPct));
    probs.appendChild(makeProb('ctt-prob--rest', stat.restPct));
    cell.appendChild(probs);

    gridEl.appendChild(cell);
  }
}

/** The players last drawn; BGA's live score counters and each one's score if the game
 *  ended now (BGA id -> points), read from the board. */
let lastPlayers: DeckStats['players'] = [];
let live: Record<string, number> | null = null;
let ifEndedNow: Record<string, number> | null = null;

/** Scores row: BGA's points, and in brackets what each would have if the game ended now. */
function renderScores(players: DeckStats['players']): void {
  lastPlayers = players;
  const scoresRow = document.getElementById('ctt-scores');
  if (!scoresRow || players.length === 0) return;
  scoresRow.innerHTML = players
    .map((p) => {
      const dot = `<span class="ctt-score-dot" style="background:#${p.color.replace(/^#/,'')}"></span>`;
      const active = p.isActive ? ' ctt-score--active' : '';
      const score = live?.[p.id] ?? p.score;
      const end = ifEndedNow?.[p.id];
      const partial = end != null ? `<span class="ctt-score-partial" title="Si la partida terminara ahora: ciudades, caminos y monasterios incompletos y campos">(${end})</span>` : '';
      return `<span class="ctt-score-player${active}">${dot}<span class="ctt-score-name">${p.name}</span><span class="ctt-score-val">${score}${partial}</span></span>`;
    })
    .join('<span class="ctt-score-sep">vs</span>');
}

/** New live scores and "if the game ended now" scores (null: unknown, hidden). */
export function setScoresIfEndedNow(liveScores: Record<string, number>, endNow: Record<string, number> | null): void {
  if (JSON.stringify([liveScores, endNow]) === JSON.stringify([live, ifEndedNow])) return;
  live = liveScores;
  ifEndedNow = endNow;
  renderScores(lastPlayers);
}
