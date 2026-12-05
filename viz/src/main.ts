import './style.css';
import { Chart } from './chart.ts';
import { Cutoff } from './cutoff.ts';
import { $, esc, readColours } from './dom.ts';
import { Model, THEMES, type Settings, type SortMode, type Theme } from './model.ts';
import { Panel } from './panel.ts';
import { setupSearch } from './search.ts';
import type { OpData } from './types.ts';

const STORE = 'logpose:v1';

function loadSettings(): { settings: Settings; firstVisit: boolean } {
  let saved: Partial<Settings> = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) ?? '{}') as Partial<Settings>; } catch { /* corrupt: start fresh */ }
  // Older saves used 'light'/'dark'; anything unknown starts on the Straw Hat theme.
  const theme: Theme = THEMES.includes(saved.theme as Theme) ? (saved.theme as Theme) : 'strawhat';
  return {
    firstVisit: saved.cutoff === undefined,
    settings: {
      cutoff: Number(saved.cutoff) || 1,
      minEps: Number(saved.minEps) || 5,
      sort: saved.sort ?? 'debut',
      inPerson: !!saved.inPerson,
      theme,
    },
  };
}

async function loadData(): Promise<OpData> {
  const res = await fetch(`${import.meta.env.BASE_URL}data.json`);
  if (!res.ok) throw new Error(`data.json: HTTP ${res.status}`);
  return (await res.json()) as OpData;
}

function showLoadError(err: unknown): void {
  const stage = $('.stage');
  stage.innerHTML = `<div class="load-error"><h2>No data to show</h2>
    <p>Generate it with <code>npm run data</code> (runs <code>uv run python -m viz.prepare</code>), then reload.</p>
    <p class="muted">${esc(err instanceof Error ? err.message : String(err))}</p></div>`;
}

async function start(): Promise<void> {
  const { settings, firstVisit } = loadSettings();
  document.documentElement.dataset.theme = settings.theme;

  let data: OpData;
  try { data = await loadData(); } catch (err) { showLoadError(err); return; }

  const model = new Model(data, settings);
  const persist = () => localStorage.setItem(STORE, JSON.stringify(settings));

  // Late-bound so the chart and the panel can call each other's actions.
  let chart: Chart;
  let panel: Panel;

  const focus = (ci: number, { fly = true } = {}) => {
    if (!model.setFocus(ci)) return;
    panel.episode = 0;
    if (ci >= 0 && fly) chart.flyToCharacter(ci);
    panel.selectTab('detail');
    panel.render();
    chart.render();
  };
  const showEpisode = (n: number) => { panel.episode = n; panel.selectTab('detail'); panel.render(); };

  chart = new Chart($<HTMLCanvasElement>('#chart'), $('#tip'), model, { focus, showEpisode });
  panel = new Panel($('#panel'), model, {
    focus: (ci) => focus(ci),
    clearFocus: () => focus(-1),
    showEpisode,
    closeEpisode: () => { panel.episode = 0; panel.render(); },
    flyToEpisodes: (s, e) => chart.flyToEpisodes(s, e),
    peekEpisode: (n) => { chart.flyToEpisodes(Math.max(1, n - 12), Math.min(model.cutoff, n + 12)); chart.hoverEp = n; chart.render(); },
  });

  /** After anything that changes the rows. */
  const refresh = () => { panel.render(); chart.relayout(); };

  const cutoff = new Cutoff(model, readColours(), (n) => {
    model.setCutoff(n);
    persist();
    cutoff.sync();
    refresh();
  });

  setupSearch($<HTMLInputElement>('#q'), $<HTMLUListElement>('#suggest'), model, (ci) => focus(ci));

  // ---- toolbar ----
  const minEps = $<HTMLSelectElement>('#minEps'), sort = $<HTMLSelectElement>('#sort'), inPerson = $<HTMLInputElement>('#inPerson');
  minEps.value = String(settings.minEps);
  sort.value = settings.sort;
  inPerson.checked = settings.inPerson;
  minEps.addEventListener('change', () => { model.setMinEps(Number(minEps.value)); persist(); refresh(); });
  sort.addEventListener('change', () => { model.setSort(sort.value as SortMode); persist(); refresh(); });
  inPerson.addEventListener('change', () => { model.setMode(inPerson.checked); persist(); refresh(); });

  const themeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]')];
  const applyTheme = (t: Theme) => {
    settings.theme = t;
    document.documentElement.dataset.theme = t;
    themeButtons.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeChoice === t)));
    const c = readColours();
    chart.setTheme();
    cutoff.setColours(c);
  };
  themeButtons.forEach((b) => b.addEventListener('click', () => { applyTheme(b.dataset.themeChoice as Theme); persist(); }));
  applyTheme(settings.theme);
  $('#helpBtn').addEventListener('click', () => $<HTMLDialogElement>('#help').showModal());
  document.querySelectorAll<HTMLButtonElement>('.zoom button').forEach((b) => b.addEventListener('click', () => {
    const z = b.dataset.zoom;
    if (z === 'fit') chart.fitAll(); else chart.zoomCentre(z === 'in' ? 1.8 : 1 / 1.8);
  }));

  // ---- keyboard ----
  document.addEventListener('keydown', (e) => {
    const tag = (e.target as Element).tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.querySelector('dialog[open]')) return;
    const keys: Record<string, () => void> = {
      '/': () => { const q = $<HTMLInputElement>('#q'); q.focus(); q.select(); },
      '+': () => chart.zoomCentre(1.5, false), '=': () => chart.zoomCentre(1.5, false),
      '-': () => chart.zoomCentre(1 / 1.5, false), '0': () => chart.fitAll(),
      ArrowLeft: () => chart.panBy(-0.15, 0), ArrowRight: () => chart.panBy(0.15, 0),
      ArrowUp: () => chart.panBy(0, -0.15), ArrowDown: () => chart.panBy(0, 0.15),
      Escape: () => focus(-1),
    };
    const action = keys[e.key];
    if (action) { e.preventDefault(); action(); }
  });

  // ---- attribution (required by CC BY-SA) ----
  $('#attrib').innerHTML = 'Character lists: <a href="https://onepiece.fandom.com" target="_blank" rel="noopener">One Piece Wiki</a> ' +
    '(<a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener">CC BY-SA 3.0</a>) · ' +
    'Air dates &amp; voice cast: <a href="https://www.tvmaze.com/shows/1505" target="_blank" rel="noopener">TVmaze</a> ' +
    '(<a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>) · ' +
    `data built ${esc(data.meta.generated_at.slice(0, 10))} · fan-made, unofficial`;

  panel.render();

  if (firstVisit) {
    const dlg = $<HTMLDialogElement>('#welcome'), num = $<HTMLInputElement>('#welcomeNum');
    num.max = String(model.E);
    dlg.querySelectorAll<HTMLButtonElement>('[data-ep]').forEach((b) => b.addEventListener('click', () => {
      num.value = b.dataset.ep === 'max' ? String(model.E) : b.dataset.ep!;
    }));
    dlg.addEventListener('close', () => {
      model.setCutoff(Number(num.value) || 1);
      persist();
      cutoff.sync();
      refresh();
    }, { once: true });
    dlg.showModal();
  }
}

void start();
