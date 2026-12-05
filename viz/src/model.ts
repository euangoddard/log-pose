/**
 * Everything the page shows is derived here from the data and the settings, with no DOM involved.
 *
 * Spoiler rule: nothing about an episode after `settings.cutoff` may reach the screen. That covers:
 * - episodes, titles and arc names;
 * - characters who debut later;
 * - names a character is only given later. Labels come from the display names used up to the cut-off,
 *   never the wiki page title.
 * - the identity of anyone so far seen only in silhouette or as a voice.
 * All text the UI renders about characters must come from `label`/`aliases` here.
 */
import type { Kind, OpData } from './types.ts';

export const PRESENT = 0;
export const OBSCURED = 4;
export const KIND_LABEL = ['in person', 'flashback', 'fantasy', 'picture / screen', 'silhouette / voice'] as const;
export const HIDDEN = '???';

export type SortMode = 'debut' | 'count' | 'name';
export const THEMES = ['strawhat', 'wanted', 'marine', 'night'] as const;
export type Theme = (typeof THEMES)[number];

export interface Settings {
  cutoff: number;
  minEps: number;
  sort: SortMode;
  inPerson: boolean;
  theme: Theme;
}

/** Contiguous rows whose characters debuted in the same arc (debut order only). */
export interface Group {
  arc: number;
  start: number;
  end: number;
}

export interface SearchHit {
  ci: number;
  score: number;
  /** The alias that matched, when it wasn't the label. */
  via: string;
  /** Appearances of any kind up to the cut-off. */
  appearances: number;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const fold = (s: string): string => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

export class Model {
  /** Number of episodes and characters. */
  readonly E: number;
  readonly NC: number;
  readonly stride: number;
  /** `kindAt[ci * stride + episode]` is kind + 1, or 0 when absent. */
  readonly kindAt: Uint8Array;
  /** Per character, flat `[episode, kind, ...]` ascending. */
  readonly apps: number[][];
  /** Per character, flat `[start, end, kind, ...]`: consecutive episodes of the same kind. */
  readonly runs: number[][];
  readonly arcOfEp: Int16Array;

  focus = -1;

  readonly count: Int32Array;
  readonly first: Int32Array;
  readonly last: Int32Array;
  /** First non-obscured appearance up to the cut-off, or 0 if still unrevealed. */
  readonly revealed: Int32Array;
  readonly label: string[];
  readonly aliases: string[][];
  rows: number[] = [];
  readonly rowOf: Int32Array;
  groups: Group[] = [];
  /** Top co-stars of the focus: character -> shared episodes. */
  costar = new Map<number, number>();

  readonly data: OpData;
  readonly settings: Settings;

  constructor(data: OpData, settings: Settings) {
    this.data = data;
    this.settings = settings;
    this.E = data.episodes.length;
    this.NC = data.characters.length;
    this.stride = this.E + 1;
    this.kindAt = new Uint8Array(this.NC * this.stride);
    this.apps = Array.from({ length: this.NC }, () => []);
    data.episodes.forEach((ep, i) => {
      const n = i + 1;
      for (const x of ep[3]) {
        const ci = x >> 3, k = x & 7;
        this.kindAt[ci * this.stride + n] = k + 1;
        this.apps[ci].push(n, k);
      }
    });
    this.runs = this.apps.map((a) => {
      const r: number[] = [];
      for (let i = 0; i < a.length; i += 2) {
        const e = a[i], k = a[i + 1], j = r.length - 3;
        if (j >= 0 && r[j + 1] === e - 1 && r[j + 2] === k) r[j + 1] = e;
        else r.push(e, e, k);
      }
      return r;
    });
    this.arcOfEp = new Int16Array(this.stride);
    data.arcs.forEach(([, s, e], i) => { for (let n = s; n <= e; n++) this.arcOfEp[n] = i; });

    this.count = new Int32Array(this.NC);
    this.first = new Int32Array(this.NC);
    this.last = new Int32Array(this.NC);
    this.revealed = new Int32Array(this.NC);
    this.label = new Array<string>(this.NC).fill(HIDDEN);
    this.aliases = Array.from({ length: this.NC }, () => []);
    this.rowOf = new Int32Array(this.NC).fill(-1);
    settings.cutoff = clamp(Math.round(settings.cutoff) || 1, 1, this.E);
    this.derive();
  }

  get cutoff(): number { return this.settings.cutoff; }

  /** Whether an appearance of this kind counts under the current mode. */
  counts(k: number): boolean { return !this.settings.inPerson || k === PRESENT; }

  arcName(i: number): string { return this.data.arcs[i][0]; }
  arcShort(i: number): string { return this.arcName(i).replace(/ Arc$/, ''); }
  episodeTitle(n: number): string { return this.data.episodes[n - 1][0]; }

  /** Recompute everything that depends on the cut-off or the mode. */
  derive(): void {
    const cut = this.cutoff;
    for (let ci = 0; ci < this.NC; ci++) {
      const a = this.apps[ci];
      let c = 0, f = 0, l = 0, rv = 0;
      for (let i = 0; i < a.length && a[i] <= cut; i += 2) {
        const k = a[i + 1];
        if (!rv && k !== OBSCURED) rv = a[i];
        if (this.counts(k)) { c++; if (!f) f = a[i]; l = a[i]; }
      }
      this.count[ci] = c; this.first[ci] = f; this.last[ci] = l; this.revealed[ci] = rv;
      if (!rv) { this.label[ci] = HIDDEN; this.aliases[ci] = []; continue; }
      const known = this.data.characters[ci][2].filter(([, fe]) => fe <= cut);
      if (!known.length) { this.label[ci] = HIDDEN; this.aliases[ci] = []; continue; }
      const best = known.reduce((b, n) => (n[2] > b[2] ? n : b), known[0]);
      this.label[ci] = best[0];
      this.aliases[ci] = known.map((n) => n[0]).filter((n) => n !== best[0]);
    }
    if (this.focus >= 0 && (!this.count[this.focus] || !this.revealed[this.focus])) this.focus = -1;
    this.layoutRows();
    this.computeCostars();
  }

  layoutRows(): void {
    const { count, first, label } = this;
    const rows: number[] = [];
    for (let ci = 0; ci < this.NC; ci++) {
      if (count[ci] > 0 && (count[ci] >= this.settings.minEps || ci === this.focus)) rows.push(ci);
    }
    if (this.settings.sort === 'count') rows.sort((a, b) => count[b] - count[a] || first[a] - first[b] || a - b);
    else if (this.settings.sort === 'name') {
      rows.sort((a, b) => Number(label[a] === HIDDEN) - Number(label[b] === HIDDEN) || label[a].localeCompare(label[b]) || a - b);
    } else rows.sort((a, b) => first[a] - first[b] || a - b);
    this.rows = rows;
    this.rowOf.fill(-1);
    rows.forEach((ci, r) => { this.rowOf[ci] = r; });
    this.groups = [];
    if (this.settings.sort === 'debut') {
      rows.forEach((ci, r) => {
        const arc = this.arcOfEp[first[ci]];
        const g = this.groups[this.groups.length - 1];
        if (g && g.arc === arc) g.end = r; else this.groups.push({ arc, start: r, end: r });
      });
    }
  }

  computeCostars(): void {
    this.costar = new Map();
    const f = this.focus;
    if (f < 0) return;
    const tally = new Map<number, number>();
    const a = this.apps[f];
    for (let i = 0; i < a.length && a[i] <= this.cutoff; i += 2) {
      if (!this.counts(a[i + 1])) continue;
      for (const x of this.data.episodes[a[i] - 1][3]) {
        const ci = x >> 3;
        if (ci === f || !this.counts(x & 7) || !this.revealed[ci]) continue;
        tally.set(ci, (tally.get(ci) ?? 0) + 1);
      }
    }
    [...tally].sort((p, q) => q[1] - p[1] || p[0] - q[0]).slice(0, 12).forEach(([ci, n]) => this.costar.set(ci, n));
  }

  setCutoff(n: number): void {
    this.settings.cutoff = clamp(Math.round(n) || 1, 1, this.E);
    this.derive();
  }

  setMode(inPerson: boolean): void { this.settings.inPerson = inPerson; this.derive(); }
  setMinEps(n: number): void { this.settings.minEps = n; this.layoutRows(); }
  setSort(s: SortMode): void { this.settings.sort = s; this.layoutRows(); }

  /** Select a character (pinned into the rows even if filtered out). Returns false if it can't be shown. */
  setFocus(ci: number): boolean {
    if (ci >= 0 && !this.count[ci]) return false;
    const pinnedBefore = this.focus >= 0 && this.count[this.focus] < this.settings.minEps;
    this.focus = ci;
    if ((ci >= 0 && this.rowOf[ci] < 0) || pinnedBefore) this.layoutRows();
    this.computeCostars();
    return true;
  }

  /** Counted appearances up to the cut-off, as `[episode, kind]` pairs. */
  *appearances(ci: number): Generator<[number, Kind]> {
    const a = this.apps[ci];
    for (let i = 0; i < a.length && a[i] <= this.cutoff; i += 2) {
      if (this.counts(a[i + 1])) yield [a[i], a[i + 1] as Kind];
    }
  }

  kindsBreakdown(ci: number): number[] {
    const t = [0, 0, 0, 0, 0];
    for (const [, k] of this.appearances(ci)) t[k]++;
    return t;
  }

  /** Kind of a counted appearance at episode n, or -1. */
  kindOf(ci: number, n: number): number {
    if (n < 1 || n > this.cutoff) return -1;
    const k = this.kindAt[ci * this.stride + n] - 1;
    return k >= 0 && this.counts(k) ? k : -1;
  }

  /** Characters met so far whose name or a so-far-used alias matches. Unrevealed characters never match. */
  search(text: string, limit = 9): SearchHit[] {
    const t = fold(text.trim());
    if (!t) return [];
    const out: SearchHit[] = [];
    for (let ci = 0; ci < this.NC; ci++) {
      const a = this.apps[ci];
      if (!this.revealed[ci] || !a.length || a[0] > this.cutoff || this.label[ci] === HIDDEN) continue;
      let best = 0, via = '';
      for (const n of [this.label[ci], ...this.aliases[ci]]) {
        const f = fold(n);
        let s = 0;
        if (f === t) s = 5;
        else if (f.startsWith(t)) s = 4;
        else if (f.split(/[\s.\-'"()/]+/).some((w) => w.startsWith(t))) s = 3;
        else if (f.includes(t)) s = 1;
        if (s && n !== this.label[ci]) s -= 0.5;
        if (s > best) { best = s; via = n === this.label[ci] ? '' : n; }
      }
      if (best > 0) {
        let appearances = 0;
        for (let i = 0; i < a.length && a[i] <= this.cutoff; i += 2) appearances++;
        out.push({ ci, score: best, via, appearances });
      }
    }
    return out.sort((x, y) => y.score - x.score || y.appearances - x.appearances).slice(0, limit);
  }

  /** Characters met so far, appearances so far, and arcs reached. */
  totals(): { met: number; appearances: number; arcs: number } {
    let met = 0, appearances = 0;
    for (let ci = 0; ci < this.NC; ci++) if (this.count[ci]) { met++; appearances += this.count[ci]; }
    return { met, appearances, arcs: this.arcOfEp[this.cutoff] + 1 };
  }
}
