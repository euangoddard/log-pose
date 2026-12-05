/** Side panel: overview, character detail, episode cast, and the list view (the chart's data as text). */
import { esc } from './dom.ts';
import { HIDDEN, KIND_LABEL, type Model } from './model.ts';

export interface PanelActions {
  focus(ci: number): void;
  clearFocus(): void;
  showEpisode(n: number): void;
  closeEpisode(): void;
  flyToEpisodes(s: number, e: number): void;
  /** Jump the chart to an episode without leaving the current panel. */
  peekEpisode(n: number): void;
}

type Tab = 'detail' | 'list';

export class Panel {
  /** Episode shown in the panel; 0 when showing the focus or the overview. */
  episode = 0;
  private listLimit = 200;
  private readonly m: Model;
  private readonly detail: HTMLElement;
  private readonly list: HTMLElement;
  private readonly tabs: HTMLButtonElement[];
  private readonly actions: PanelActions;

  constructor(root: HTMLElement, model: Model, actions: PanelActions) {
    this.m = model;
    this.actions = actions;
    this.detail = root.querySelector<HTMLElement>('#detail')!;
    this.list = root.querySelector<HTMLElement>('#list')!;
    this.tabs = [...root.querySelectorAll<HTMLButtonElement>('.tabs button')];
    this.tabs.forEach((b) => b.addEventListener('click', () => this.selectTab(b.dataset.tab as Tab)));
    this.detail.addEventListener('click', (e) => this.onDetailClick(e));
    this.list.addEventListener('click', (e) => {
      if ((e.target as Element).closest('[data-more]')) { this.listLimit += 400; this.renderList(); return; }
      const tr = (e.target as Element).closest<HTMLElement>('[data-ci]');
      if (tr) this.actions.focus(Number(tr.dataset.ci));
    });
  }

  selectTab(name: Tab): void {
    this.tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    this.detail.hidden = name !== 'detail';
    this.list.hidden = name !== 'list';
    if (name === 'list') this.renderList();
  }

  render(): void {
    const m = this.m;
    if (this.episode > m.cutoff) this.episode = 0;
    if (this.episode) this.renderEpisode(this.episode);
    else if (m.focus >= 0) this.renderCharacter(m.focus);
    else this.renderOverview();
    if (!this.list.hidden) this.renderList();
  }

  private onDetailClick(e: MouseEvent): void {
    const t = (e.target as Element).closest<HTMLElement>('[data-ci],[data-ep],[data-act],[data-arc]');
    if (!t) return;
    const { act, ci, arc, ep } = t.dataset;
    if (act === 'clear') this.actions.clearFocus();
    else if (act === 'back') this.actions.closeEpisode();
    else if (ci) this.actions.focus(Number(ci));
    else if (arc) { const [, s, end] = this.m.data.arcs[Number(arc)]; this.actions.flyToEpisodes(s, Math.min(end, this.m.cutoff)); }
    else if (ep) {
      const n = Number(ep);
      if (t.closest('.eplist,.stat')) this.actions.peekEpisode(n); else this.actions.showEpisode(n);
    }
  }

  private rankItem(ci: number, n: number, max: number): string {
    return `<li data-ci="${ci}"><span>${esc(this.m.label[ci])}</span><span class="n">${n}</span><span class="bar" style="width:${(n / max) * 100}%"></span></li>`;
  }

  private renderCharacter(ci: number): void {
    const m = this.m;
    const ch = m.data.characters[ci];
    const t = m.kindsBreakdown(ci);
    const total = t.reduce((p, q) => p + q, 0);
    const span = m.last[ci] - m.first[ci] + 1;
    const known = m.label[ci] !== HIDDEN;

    // presence per arc, for the arcs reached so far
    const lastArc = m.arcOfEp[m.cutoff];
    const per = new Array<number>(lastArc + 1).fill(0);
    const eps: string[] = [];
    for (const [n, k] of m.appearances(ci)) {
      per[m.arcOfEp[n]]++;
      eps.push(`<button class="k${k}" data-ep="${n}" title="${esc(m.episodeTitle(n))} (${KIND_LABEL[k]})">${n}</button>`);
    }
    const strip = per.map((n, i) => {
      const [name, s, e] = m.data.arcs[i];
      const len = Math.min(e, m.cutoff) - s + 1;
      const h = n ? Math.max(12, Math.round((n / len) * 100)) : 0;
      return `<i class="${n ? '' : 'zero'}" style="height:${h}%" data-arc="${i}" title="${esc(name)}: ${n} of ${len} episodes"></i>`;
    }).join('');
    const kindNames = KIND_LABEL.map((k, i) => (t[i] ? `<span>${k}: ${t[i]}</span>` : '')).join('');
    const kindBar = t.map((n, i) => (n ? `<i style="flex:${n};opacity:${[1, 0.7, 0.5, 0.35, 0.22][i]}" title="${KIND_LABEL[i]}: ${n}"></i>` : '')).join('');
    const maxCo = m.costar.values().next().value ?? 1;
    const va = ch[3].length ? `<h3>Japanese voice (TVmaze)</h3><p>${ch[3].map(esc).join(', ')}</p>` : '';
    // Link via a search on the spoiler-safe label: the wiki page title (and so its URL) can give the game away.
    const wikiHref = `https://onepiece.fandom.com/wiki/Special:Search?query=${encodeURIComponent(m.label[ci])}`;
    const wiki = known && ch[1]
      ? `<p class="spoiler-link"><a href="${esc(wikiHref)}" target="_blank" rel="noopener noreferrer">Look up on the One Piece Wiki ↗</a> — careful: the wiki covers the whole story.</p>`
      : '';

    this.detail.innerHTML = `
      <button class="back" data-act="clear">← overview</button>
      <div class="eyebrow">${known ? 'Character' : 'Not yet revealed'}</div>
      <h2>${esc(m.label[ci])}</h2>
      ${m.aliases[ci].length ? `<div class="aliases">also seen as ${m.aliases[ci].map(esc).join(', ')}</div>` : ''}
      <div class="stats">
        <div class="stat"><b>${m.count[ci]}</b><span>episodes</span></div>
        <div class="stat"><b data-ep="${m.first[ci]}">${m.first[ci]}</b><span>first seen</span></div>
        <div class="stat"><b data-ep="${m.last[ci]}">${m.last[ci]}</b><span>latest so far</span></div>
      </div>
      <p class="muted" style="margin:10px 0 0">In ${Math.round((m.count[ci] / span) * 100)}% of episodes since their first appearance (${esc(m.episodeTitle(m.first[ci]))}).</p>
      ${total ? `<div class="kinds">${kindBar}</div><div class="kinds-legend">${kindNames}</div>` : ''}
      <h3>Presence by arc</h3>
      <div class="arcstrip">${strip}</div>
      <div class="arcstrip-caption"><span>${esc(m.arcShort(0))}</span><span>${esc(m.arcShort(lastArc))}</span></div>
      <h3>Most often alongside</h3>
      ${this.egoGraph(ci)}
      <ol class="rank costar">${[...m.costar].map(([c, n]) => this.rankItem(c, n, maxCo)).join('')}</ol>
      ${va}
      <h3>Episodes (${eps.length})</h3>
      <div class="eplist">${eps.join('')}</div>
      ${wiki}`;
  }

  /** The selected character in the middle, top co-stars around; edge weight = shared episodes. */
  private egoGraph(ci: number): string {
    const m = this.m;
    const items = [...m.costar];
    if (!items.length) return '<p class="muted">Nobody else yet.</p>';
    const W = 380, H = 250, cx = W / 2, cy = H / 2, R = 92;
    const max = items[0][1];
    const short = (s: string) => (s.length > 17 ? s.slice(0, 16) + '…' : s);
    const nodes = items.map(([c, n], i) => {
      const ang = -Math.PI / 2 + (i / items.length) * Math.PI * 2;
      const x = cx + Math.cos(ang) * R * 0.95, y = cy + Math.sin(ang) * R * 1.05;
      const anchor = Math.abs(Math.cos(ang)) < 0.2 ? 'middle' : Math.cos(ang) > 0 ? 'start' : 'end';
      const tx = x + (anchor === 'middle' ? 0 : anchor === 'start' ? 9 : -9);
      const ty = y + (anchor === 'middle' ? (Math.sin(ang) > 0 ? 17 : -10) : 4);
      return { c, n, x, y, anchor, tx, ty };
    });
    const edges = nodes.map((p) =>
      `<line x1="${cx}" y1="${cy}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="var(--c-costar)" stroke-opacity="${(0.25 + 0.6 * p.n / max).toFixed(2)}" stroke-width="${(1 + 5 * p.n / max).toFixed(1)}" stroke-linecap="round"/>`).join('');
    const dots = nodes.map((p) => `<g class="node" data-ci="${p.c}"><title>${esc(m.label[p.c])}: ${p.n} shared episodes</title>
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(3.5 + 4 * p.n / max).toFixed(1)}" fill="var(--c-costar)" stroke="var(--surface)" stroke-width="2"/>
      <text x="${p.tx.toFixed(1)}" y="${p.ty.toFixed(1)}" text-anchor="${p.anchor}">${esc(short(m.label[p.c]))}</text></g>`).join('');
    return `<svg class="ego" viewBox="0 0 ${W} ${H}" role="img" aria-label="Top co-stars of ${esc(m.label[ci])}">
      ${edges}${dots}
      <circle cx="${cx}" cy="${cy}" r="12" fill="var(--c-focus)" stroke="var(--surface)" stroke-width="2.5"><animate attributeName="r" values="11;13;11" dur="2.4s" repeatCount="indefinite"/></circle>
    </svg>`;
  }

  private renderEpisode(n: number): void {
    const m = this.m;
    const [title, airdate, arc, castList] = m.data.episodes[n - 1];
    const cast = castList.map((x) => {
      const ci = x >> 3, k = x & 7;
      const isNew = m.apps[ci][0] === n;
      return `<li data-ci="${ci}" class="${isNew ? 'new' : ''}">${esc(m.label[ci])}${k ? ` <span class="k">${KIND_LABEL[k]}</span>` : ''}</li>`;
    }).join('');
    this.detail.innerHTML = `
      <button class="back" data-act="back">← ${m.focus >= 0 ? esc(m.label[m.focus]) : 'overview'}</button>
      <div class="eyebrow">Episode ${n} · ${esc(m.arcName(arc))}</div>
      <h2>${esc(title)}</h2>
      <p class="muted">${airdate ? `Aired ${esc(airdate)}` : ''}</p>
      <div class="pager">
        ${n > 1 ? `<button class="more" data-ep="${n - 1}">‹ ep ${n - 1}</button>` : ''}
        ${n < m.cutoff ? `<button class="more" data-ep="${n + 1}">ep ${n + 1} ›</button>` : ''}
      </div>
      <h3>Cast in order of appearance (${castList.length}) <span class="star-key">★ first appearance</span></h3>
      <ul class="cast">${cast}</ul>`;
  }

  private renderOverview(): void {
    const m = this.m;
    const { met, appearances, arcs } = m.totals();
    const all = [...Array(m.NC).keys()];
    const top = all.filter((ci) => m.count[ci] && m.revealed[ci]).sort((a, b) => m.count[b] - m.count[a]).slice(0, 10);
    const arcNow = m.arcOfEp[m.cutoff];
    const arcStart = m.data.arcs[arcNow][1];
    const newcomers = all.filter((ci) => m.first[ci] >= arcStart && m.revealed[ci])
      .sort((a, b) => m.count[b] - m.count[a]).slice(0, 12);
    this.detail.innerHTML = `
      <div class="eyebrow">Your voyage so far</div>
      <h2>${m.cutoff} episode${m.cutoff > 1 ? 's' : ''} in</h2>
      <p class="muted" style="margin:2px 0 0">Currently in the ${esc(m.arcName(arcNow))}.</p>
      <div class="stats">
        <div class="stat"><b>${met.toLocaleString()}</b><span>characters met</span></div>
        <div class="stat"><b>${appearances.toLocaleString()}</b><span>appearances</span></div>
        <div class="stat"><b>${arcs}</b><span>arcs</span></div>
      </div>
      <h3>Most seen</h3>
      <ol class="rank">${top.map((ci) => this.rankItem(ci, m.count[ci], m.count[top[0]])).join('')}</ol>
      ${newcomers.length ? `<h3>New in this arc</h3><ul class="cast">${newcomers.map((ci) => `<li data-ci="${ci}">${esc(m.label[ci])} <span class="k">ep ${m.first[ci]}</span></li>`).join('')}</ul>` : ''}
      <h3>Tips</h3>
      <p class="muted">Click any row to follow a character: the episodes they're in light up across the chart and their closest co-stars glow. Scroll to move, Ctrl/⌘ + scroll to zoom, Alt + scroll to stretch episodes.</p>`;
  }

  private renderList(): void {
    const m = this.m;
    const body = m.rows.slice(0, this.listLimit).map((ci) =>
      `<tr data-ci="${ci}"><td>${esc(m.label[ci])}</td><td class="num">${m.first[ci]}</td><td class="num">${m.last[ci]}</td><td class="num">${m.count[ci]}</td></tr>`).join('');
    this.list.innerHTML = `<table class="listtable"><thead><tr><th>Character</th><th>First</th><th>Latest</th><th>Eps</th></tr></thead><tbody>${body}</tbody></table>
      ${m.rows.length > this.listLimit ? `<button class="more" data-more>Show more (${m.rows.length - this.listLimit} left)</button>` : ''}`;
  }
}
