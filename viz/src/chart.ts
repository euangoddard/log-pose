/**
 * The timeline, drawn on one 2D canvas.
 *
 * At its largest the chart is ~14k appearance runs over 1,697 rows. Drawing only the visible rows each
 * frame keeps pan/zoom at 60fps (a full-chart frame takes ~2ms); an SVG with that many nodes cannot.
 * Hit-testing is an array lookup rather than DOM events.
 */
import { esc, readColours, reducedMotion, type Colours } from './dom.ts';
import { clamp, HIDDEN, KIND_LABEL, OBSCURED, PRESENT, type Model } from './model.ts';

export interface ChartActions {
  focus(ci: number, opts?: { fly?: boolean }): void;
  showEpisode(n: number): void;
}

interface Camera {
  /** Left edge in episodes (0 = start of episode 1), top edge in rows, px per episode, px per row. */
  vx: number; vy: number; kx: number; ky: number;
}

type Hit =
  | { zone: 'arc'; arc: number; ep: number }
  | { zone: 'tick'; ep: number }
  | { zone: 'gutter'; row: number; ci: number }
  | { zone: 'row'; row: number; ci: number; ep: number }
  | { zone: 'mark'; row: number; ci: number; ep: number; kind: number };

const TOP = 58;
const LEGEND = 38; // room under the last row so the legend never hides it
const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];

export class Chart {
  private readonly ctx: CanvasRenderingContext2D;
  private C: Colours = readColours();
  private W = 0;
  private H = 0;
  private DPR = 1;
  private GUT = 190;
  readonly cam: Camera = { vx: 0, vy: 0, kx: 1, ky: 1 };
  private anim: { from: Camera; to: Camera; t0: number; ms: number } | null = null;
  private dirty = false;

  private hover: Extract<Hit, { ci: number }> | null = null;
  private hoverArc = -1;
  /** Highlighted episode column (hover, or a jump from the panel). */
  hoverEp = 0;

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private drag: { x: number; y: number; moved: boolean } | null = null;
  private pinch: { d: number; cx: number; cy: number } | null = null;
  private clickTimer = 0;

  private readonly canvas: HTMLCanvasElement;
  private readonly tip: HTMLElement;
  private readonly m: Model;
  private readonly actions: ChartActions;

  constructor(canvas: HTMLCanvasElement, tip: HTMLElement, model: Model, actions: ChartActions) {
    this.canvas = canvas;
    this.tip = tip;
    this.m = model;
    this.actions = actions;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas is not available');
    this.ctx = ctx;
    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  // ---------- geometry ----------
  private get PW() { return this.W - this.GUT; }
  private get PH() { return this.H - TOP - LEGEND; }
  private minKx() { return this.PW / this.m.cutoff; }
  private maxKx() { return 60; }
  private fitKy() { return Math.min(this.PH / Math.max(this.m.rows.length, 1), 24); }
  private maxKy() { return 40; }
  private sx(ep: number) { return this.GUT + (ep - 1 - this.cam.vx) * this.cam.kx; }
  private sy(row: number) { return TOP + (row - this.cam.vy) * this.cam.ky; }

  private clampCam(c: Camera = this.cam): Camera {
    c.kx = clamp(c.kx, this.minKx(), this.maxKx());
    c.ky = clamp(c.ky, Math.min(this.fitKy(), this.maxKy()), this.maxKy());
    c.vx = clamp(c.vx, 0, Math.max(0, this.m.cutoff - this.PW / c.kx));
    c.vy = clamp(c.vy, 0, Math.max(0, this.m.rows.length - this.PH / c.ky));
    return c;
  }

  private resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const oldW = this.W, oldH = this.H;
    this.DPR = window.devicePixelRatio || 1;
    this.W = r.width; this.H = r.height;
    this.GUT = this.W < 700 ? 118 : 190;
    this.canvas.width = Math.round(this.W * this.DPR);
    this.canvas.height = Math.round(this.H * this.DPR);
    if (!oldW) this.fitAll(false);
    else {
      this.cam.kx *= this.PW / Math.max(oldW - this.GUT, 1);
      if (oldH && this.cam.ky <= (oldH - TOP - LEGEND) / this.m.rows.length + 1e-6) this.cam.ky = this.fitKy();
      this.clampCam();
    }
    this.render();
  }

  // ---------- camera ----------
  animateTo(target: Camera, ms = 520): void {
    this.clampCam(target);
    if (reducedMotion()) { Object.assign(this.cam, target); this.render(); return; }
    this.anim = { from: { ...this.cam }, to: target, t0: performance.now(), ms };
    this.render();
  }

  /** Interpolate offsets linearly and scales in log space, eased. */
  private stepAnim(now: number): boolean {
    const a = this.anim;
    if (!a) return false;
    const t = Math.min(1, (now - a.t0) / a.ms);
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const lerpLog = (p: number, q: number) => Math.exp(Math.log(p) + (Math.log(q) - Math.log(p)) * e);
    this.cam.kx = lerpLog(a.from.kx, a.to.kx);
    this.cam.ky = lerpLog(a.from.ky, a.to.ky);
    this.cam.vx = a.from.vx + (a.to.vx - a.from.vx) * e;
    this.cam.vy = a.from.vy + (a.to.vy - a.from.vy) * e;
    if (t >= 1) { Object.assign(this.cam, a.to); this.anim = null; }
    return true;
  }

  fitAll(animate = true): void {
    const t = { vx: 0, vy: 0, kx: this.minKx(), ky: this.fitKy() };
    if (animate) this.animateTo(t);
    else { Object.assign(this.cam, this.clampCam(t)); this.render(); }
  }

  zoomAt(px: number, py: number, fx: number, fy: number): void {
    const { cam } = this;
    const ex = cam.vx + (px - this.GUT) / cam.kx, ry = cam.vy + (py - TOP) / cam.ky;
    cam.kx = clamp(cam.kx * fx, this.minKx(), this.maxKx());
    cam.ky = clamp(cam.ky * fy, Math.min(this.fitKy(), this.maxKy()), this.maxKy());
    cam.vx = ex - (px - this.GUT) / cam.kx;
    cam.vy = ry - (py - TOP) / cam.ky;
    this.clampCam();
    this.render();
  }

  zoomCentre(f: number, animate = true): void {
    const { cam } = this;
    if (!animate) return this.zoomAt(this.GUT + this.PW / 2, TOP + this.PH / 2, f, f);
    this.animateTo({
      kx: cam.kx * f, ky: cam.ky * f,
      vx: cam.vx + (this.PW / cam.kx) * (1 - 1 / f) / 2,
      vy: cam.vy + (this.PH / cam.ky) * (1 - 1 / f) / 2,
    }, 300);
  }

  pan(dxPx: number, dyPx: number): void {
    this.cam.vx += dxPx / this.cam.kx;
    this.cam.vy += dyPx / this.cam.ky;
    this.clampCam();
    this.render();
  }
  panBy(fx: number, fy: number): void { this.pan(this.PW * fx, this.PH * fy); }

  flyToCharacter(ci: number): void {
    const { m } = this;
    const r = m.rowOf[ci];
    if (r < 0) return;
    const ky = Math.max(this.cam.ky, Math.min(16, this.maxKy()));
    const span = Math.max(m.last[ci] - m.first[ci] + 1, 20);
    const pad = span * 0.08;
    const kx = clamp(this.PW / (span + pad * 2), this.minKx(), this.maxKx());
    this.animateTo({ kx, ky, vx: m.first[ci] - 1 - pad, vy: r - this.PH / ky / 2 + 0.5 });
  }

  flyToEpisodes(s: number, e: number): void {
    const span = e - s + 1, pad = Math.max(1, span * 0.04);
    const kx = clamp(this.PW / (span + pad * 2), this.minKx(), this.maxKx());
    this.animateTo({ ...this.cam, kx, vx: s - 1 - pad });
  }

  /** Re-fit after the rows changed (cut-off, filter, sort, mode). */
  relayout(): void {
    if (this.m.focus >= 0) this.flyToCharacter(this.m.focus); else this.fitAll();
  }

  setTheme(): void { this.C = readColours(); this.render(); }

  // ---------- drawing ----------
  render(): void {
    if (this.dirty) return;
    this.dirty = true;
    requestAnimationFrame((now) => {
      this.dirty = false;
      const moving = this.stepAnim(now);
      this.draw();
      if (moving) this.render();
    });
  }

  private roundBar(x: number, y: number, w: number, h: number): void {
    const { ctx } = this;
    if (h >= 7 && w >= 6) { ctx.beginPath(); ctx.roundRect(x, y, w, h, Math.min(4, h / 2, w / 2)); ctx.fill(); }
    else ctx.fillRect(x, y, w, h);
  }

  /** Each kind has its own mark shape, so kind never depends on colour. */
  private drawRun(s: number, e: number, k: number, y: number, bh: number, alpha: number): void {
    const { ctx } = this;
    const kx = this.cam.kx;
    const x = this.sx(s);
    const w = Math.max((e - s + 1) * kx - (kx >= 6 ? 1.5 : 0), 1.2);
    if (k === PRESENT) { ctx.globalAlpha = alpha; this.roundBar(x, y, w, bh); return; }
    if (bh < 3) { ctx.globalAlpha = alpha * (k === OBSCURED ? 0.3 : 0.5); ctx.fillRect(x, y, w, bh); return; }
    if (k === 1) { // flashback: thin bar
      const h = Math.max(bh * 0.38, 1.5);
      ctx.globalAlpha = alpha * 0.85;
      this.roundBar(x, y + (bh - h) / 2, w, h);
    } else if (k === 2) { // fantasy: dots
      ctx.globalAlpha = alpha * 0.9;
      if (kx < 4) { const h = Math.max(bh * 0.25, 1); ctx.fillRect(x, y + (bh - h) / 2, w, h); return; }
      const d = Math.min(kx * 0.55, bh * 0.55);
      for (let n = s; n <= e; n++) { ctx.beginPath(); ctx.arc(this.sx(n) + kx / 2, y + bh / 2, d / 2, 0, 7); ctx.fill(); }
    } else if (k === 3) { // picture / screen: ticks
      ctx.globalAlpha = alpha * 0.85;
      const tw = Math.max(1.5, Math.min(3, kx * 0.3));
      for (let n = s; n <= e; n++) ctx.fillRect(this.sx(n) + (kx - tw) / 2, y, tw, bh);
    } else { // silhouette / voice: dashed outline
      ctx.globalAlpha = alpha * 0.9;
      ctx.setLineDash([3, 2]);
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x + 0.6, y + 0.6, Math.max(w - 1.2, 0.5), bh - 1.2);
      ctx.setLineDash([]);
    }
  }

  /** Draw a character's runs between the visible episodes. */
  private drawRow(ci: number, y: number, bh: number, alpha: number, epFrom: number, epTo: number): void {
    const rr = this.m.runs[ci];
    const cut = this.m.cutoff;
    for (let i = 0; i < rr.length; i += 3) {
      const s = rr[i];
      if (s > cut || s > epTo) break;
      const e = Math.min(rr[i + 1], cut), k = rr[i + 2];
      if (e < epFrom || !this.m.counts(k)) continue;
      this.drawRun(s, e, k, y, bh, alpha);
    }
  }

  private draw(): void {
    const { ctx, C, m, cam } = this;
    const pw = this.PW, ph = this.H - TOP;
    ctx.setTransform(this.DPR, 0, 0, this.DPR, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);
    ctx.fillStyle = C.surface; ctx.globalAlpha = 0.55; ctx.fillRect(0, 0, this.W, this.H); ctx.globalAlpha = 1;

    const epFrom = Math.max(1, Math.floor(cam.vx) + 1);
    const epTo = Math.min(m.cutoff, Math.ceil(cam.vx + pw / cam.kx));
    const r0 = Math.max(0, Math.floor(cam.vy));
    const r1 = Math.min(m.rows.length - 1, Math.ceil(cam.vy + ph / cam.ky));
    const ky = cam.ky;
    const gap = ky >= 8 ? 2 : ky >= 4 ? 1 : 0;
    const bh = Math.max(ky - gap, 0.45);

    ctx.save();
    ctx.beginPath(); ctx.rect(this.GUT, TOP, pw, ph); ctx.clip();

    // arc bands
    for (let i = m.arcOfEp[epFrom]; i < m.data.arcs.length && m.data.arcs[i][1] <= epTo; i++) {
      const [, s, e] = m.data.arcs[i];
      const x = this.sx(s), x2 = this.sx(Math.min(e, m.cutoff) + 1);
      if (i % 2 === 0) { ctx.fillStyle = C.band; ctx.fillRect(x, TOP, x2 - x, ph); }
      ctx.fillStyle = C.grid; ctx.fillRect(Math.round(x), TOP, 1, ph);
    }

    // the selected character's episodes, washed across every row
    if (m.focus >= 0) {
      ctx.fillStyle = C.wash;
      const rr = m.runs[m.focus];
      for (let i = 0; i < rr.length; i += 3) {
        const s = rr[i];
        if (s > m.cutoff) break;
        if (!m.counts(rr[i + 2])) continue;
        const e = Math.min(rr[i + 1], m.cutoff);
        if (e < epFrom || s > epTo) continue;
        ctx.fillRect(this.sx(s), TOP, Math.max((e - s + 1) * cam.kx, 1), ph);
      }
    }

    // debut-arc separators
    ctx.fillStyle = C.grid;
    for (const g of m.groups) {
      if (g.start > r0 && g.start <= r1) ctx.fillRect(this.GUT, Math.round(this.sy(g.start)) - (gap ? 1 : 0), pw, 1);
    }

    // highlighted episode column
    if (this.hoverEp && this.hoverEp <= m.cutoff) {
      ctx.fillStyle = C.grid; ctx.fillRect(this.sx(this.hoverEp), TOP, Math.max(cam.kx, 1), ph);
    }

    // rows
    const dim = m.focus >= 0;
    const baseAlpha = ky < 1 ? 0.95 : 0.82;
    for (let r = r0; r <= r1; r++) {
      const ci = m.rows[r];
      if (ci === m.focus) continue; // drawn last, on top
      const isCo = m.costar.has(ci);
      const isHover = this.hover?.ci === ci;
      if (isHover && ky >= 3) { ctx.globalAlpha = 0.08; ctx.fillStyle = C.text; ctx.fillRect(this.GUT, this.sy(r), pw, ky); }
      ctx.fillStyle = ctx.strokeStyle = isCo ? C.costar : C.bar;
      const alpha = isHover ? 1 : isCo ? 0.95 : dim ? 0.28 : baseAlpha;
      this.drawRow(ci, this.sy(r) + gap / 2, bh, alpha, epFrom, epTo);
    }
    ctx.globalAlpha = 1;

    // selected character, with glow
    const fr = m.focus >= 0 ? m.rowOf[m.focus] : -1;
    if (fr >= r0 && fr <= r1) {
      ctx.globalAlpha = 0.1; ctx.fillStyle = C.focus; ctx.fillRect(this.GUT, this.sy(fr), pw, ky); ctx.globalAlpha = 1;
      ctx.fillStyle = ctx.strokeStyle = C.focus;
      ctx.shadowColor = C.focus; ctx.shadowBlur = 10;
      this.drawRow(m.focus, this.sy(fr) + gap / 2, Math.max(bh, 2), 1, epFrom, epTo);
      ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    }
    ctx.restore();

    this.drawGutter(r0, r1);
    this.drawAxis(epFrom, epTo);

    if (!m.rows.length) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = C.text2;
      ctx.font = '500 15px system-ui, sans-serif';
      ctx.fillText(`Nobody has appeared in ${m.settings.minEps}+ episodes by episode ${m.cutoff} yet.`, this.GUT + pw / 2, TOP + ph / 2 - 12);
      ctx.font = '400 13px system-ui, sans-serif'; ctx.fillStyle = C.text3;
      ctx.fillText('Set “Show” to everyone, or move the spoiler shield forward.', this.GUT + pw / 2, TOP + ph / 2 + 12);
    }

    // spoiler edge: the timeline simply ends at the cut-off
    const xEnd = this.sx(m.cutoff + 1);
    if (xEnd < this.W - 2) {
      ctx.fillStyle = C.gold; ctx.globalAlpha = 0.7; ctx.fillRect(Math.round(xEnd), TOP - 6, 2, ph + 6); ctx.globalAlpha = 1;
      ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('you are here', xEnd + 6, TOP + 6);
    }
  }

  private ellipsize(text: string, max: number): string {
    const { ctx } = this;
    if (ctx.measureText(text).width <= max) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= max) lo = mid; else hi = mid - 1;
    }
    return lo ? text.slice(0, lo) + '…' : '';
  }

  private drawGutter(r0: number, r1: number): void {
    const { ctx, C, m, GUT, H } = this;
    ctx.fillStyle = C.surface; ctx.globalAlpha = 0.9; ctx.fillRect(0, TOP, GUT, H - TOP); ctx.globalAlpha = 1;
    ctx.fillStyle = C.line; ctx.fillRect(GUT - 1, TOP, 1, H - TOP);
    const ky = this.cam.ky;
    ctx.save(); ctx.beginPath(); ctx.rect(0, TOP, GUT, H - TOP); ctx.clip();
    if (ky >= 9) {
      const size = Math.min(13, Math.max(9.5, ky * 0.62));
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (let r = r0; r <= r1; r++) {
        const ci = m.rows[r], y = this.sy(r) + ky / 2;
        const isF = ci === m.focus, isH = this.hover?.ci === ci, isCo = m.costar.has(ci);
        ctx.font = `${isF || isH ? 650 : 450} ${size}px system-ui, sans-serif`;
        ctx.fillStyle = isF || isH ? C.text : m.label[ci] === HIDDEN ? C.text3 : C.text2;
        ctx.fillText(this.ellipsize(m.label[ci], GUT - 28), GUT - 12, y);
        if (isF || isCo) { ctx.fillStyle = isF ? C.focus : C.costar; ctx.beginPath(); ctx.arc(GUT - 6, y, 2.6, 0, 7); ctx.fill(); }
      }
    } else if (m.groups.length) {
      // zoomed out: label blocks of characters by the arc they debuted in
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      for (const g of m.groups) {
        const ya = Math.max(this.sy(g.start), TOP), yb = Math.min(this.sy(g.end + 1), H);
        if (yb <= TOP || ya >= H) continue;
        const h = yb - ya;
        ctx.fillStyle = C.line; ctx.fillRect(GUT - 8, ya + 1, 2, Math.max(h - 2, 1));
        if (h >= 13) {
          ctx.font = '500 11px system-ui, sans-serif'; ctx.fillStyle = C.text2;
          ctx.fillText(this.ellipsize(`${m.arcShort(g.arc)} · ${g.end - g.start + 1}`, GUT - 24), 10, ya + h / 2);
        }
      }
    } else {
      ctx.font = '500 11px system-ui, sans-serif'; ctx.fillStyle = C.text3; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText('zoom in for names', 10, TOP + 8);
    }
    ctx.restore();
    ctx.fillStyle = C.surface; ctx.fillRect(0, 0, GUT, TOP);
    ctx.font = '600 10.5px system-ui, sans-serif'; ctx.fillStyle = C.text3; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(`${m.rows.length.toLocaleString()} CHARACTERS`, 12, TOP - 26);
    ctx.font = '400 10.5px system-ui, sans-serif';
    const order = { debut: 'in order of first appearance', count: 'most episodes first', name: 'A–Z' }[m.settings.sort];
    ctx.fillText(order, 12, TOP - 12);
  }

  private drawAxis(epFrom: number, epTo: number): void {
    const { ctx, C, m, cam, GUT } = this;
    const pw = this.PW;
    ctx.save(); ctx.beginPath(); ctx.rect(GUT, 0, pw, TOP); ctx.clip();
    ctx.fillStyle = C.surface; ctx.fillRect(GUT, 0, pw, TOP);
    const bandY = 6, bandH = 22;
    for (let i = m.arcOfEp[epFrom]; i < m.data.arcs.length && m.data.arcs[i][1] <= epTo; i++) {
      const [, s, e] = m.data.arcs[i];
      const x = this.sx(s), x2 = this.sx(Math.min(e, m.cutoff) + 1);
      const hot = this.hoverArc === i;
      ctx.fillStyle = hot ? C.gold : C.tri[i % 3];
      ctx.globalAlpha = hot ? 0.34 : 0.2;
      ctx.fillRect(x + 0.5, bandY, Math.max(x2 - x - 1, 0.5), bandH);
      ctx.globalAlpha = 0.9;
      ctx.fillRect(x + 0.5, bandY + bandH - 2, Math.max(x2 - x - 1, 0.5), 2);
      ctx.globalAlpha = 1;
      const vis0 = Math.max(x, GUT), vis1 = Math.min(x2, this.W);
      if (vis1 - vis0 > 30) {
        ctx.font = '600 11px system-ui, sans-serif'; ctx.fillStyle = hot ? C.text : C.text2;
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        const t = this.ellipsize(m.arcShort(i), vis1 - vis0 - 12);
        if (t) ctx.fillText(t, vis0 + 6, bandY + bandH / 2 + 0.5);
      }
    }
    const step = STEPS.find((s) => s * cam.kx >= 44) ?? 500;
    ctx.font = '500 10.5px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    if (epFrom === 1 && step > 1) { ctx.fillStyle = C.text3; ctx.fillText('1', this.sx(1) + cam.kx / 2 + 4, TOP - 8); }
    for (let n = Math.max(step, Math.ceil(epFrom / step) * step); n <= epTo; n += step) {
      const x = this.sx(n) + cam.kx / 2;
      ctx.fillStyle = C.line; ctx.fillRect(Math.round(x), TOP - 5, 1, 5);
      ctx.fillStyle = C.text3; ctx.fillText(String(n), x, TOP - 8);
    }
    if (this.hoverEp && this.hoverEp <= m.cutoff) {
      const x = this.sx(this.hoverEp) + cam.kx / 2, t = `ep ${this.hoverEp}`;
      ctx.font = '650 11px system-ui, sans-serif';
      const w = ctx.measureText(t).width + 12;
      ctx.fillStyle = C.gold; ctx.beginPath(); ctx.roundRect(x - w / 2, TOP - 21, w, 17, 5); ctx.fill();
      ctx.fillStyle = C.surface; ctx.fillText(t, x, TOP - 8.5);
    }
    ctx.restore();
    ctx.fillStyle = C.line; ctx.fillRect(GUT, TOP - 1, pw, 1);
  }

  // ---------- hit testing ----------
  private hit(px: number, py: number): Hit | null {
    const { m, cam } = this;
    if (px < 0 || py < 0 || px > this.W || py > this.H) return null;
    const ep = Math.floor(cam.vx + (px - this.GUT) / cam.kx) + 1;
    if (py < TOP) {
      if (px < this.GUT || ep < 1 || ep > m.cutoff) return null;
      return py < 30 ? { zone: 'arc', arc: m.arcOfEp[ep], ep } : { zone: 'tick', ep };
    }
    const row = Math.floor(cam.vy + (py - TOP) / cam.ky);
    if (row < 0 || row >= m.rows.length) return null;
    const ci = m.rows[row];
    if (px < this.GUT) return { zone: 'gutter', row, ci };
    if (ep < 1 || ep > m.cutoff) return { zone: 'row', row, ci, ep: 0 };
    // forgiving: when episodes are thin, snap to an appearance within ~4px
    const reach = Math.max(0, Math.round(4 / cam.kx));
    for (let d = 0; d <= reach; d++) {
      for (const n of d ? [ep - d, ep + d] : [ep]) {
        const kind = m.kindOf(ci, n);
        if (kind >= 0) return { zone: 'mark', row, ci, ep: n, kind };
      }
    }
    return { zone: 'row', row, ci, ep };
  }

  private showTip(h: Hit | null, px: number, py: number): void {
    const { tip, m } = this;
    if (!h || (h.zone !== 'mark' && h.zone !== 'arc')) { tip.hidden = true; return; }
    if (h.zone === 'arc') {
      const [name, s, e] = m.data.arcs[h.arc];
      tip.innerHTML = `<b>${esc(name)}</b><span class="ep">Episodes ${s}–${Math.min(e, m.cutoff)}${e > m.cutoff ? ' so far' : ''}</span><br><span class="kind">click to zoom in</span>`;
    } else {
      const debut = h.ep === m.first[h.ci] ? ' · first appearance' : '';
      tip.innerHTML = `<b>${esc(m.label[h.ci])}</b><span class="ep">Ep ${h.ep}: ${esc(m.episodeTitle(h.ep))}</span><br>` +
        `<span class="kind">${KIND_LABEL[h.kind]}${debut}</span>`;
    }
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = px + 14, y = py + 16;
    if (x + r.width > this.W - 8) x = px - r.width - 14;
    if (y + r.height > this.H - 8) y = py - r.height - 12;
    tip.style.transform = `translate(${Math.max(4, x)}px, ${Math.max(4, y)}px)`;
  }

  // ---------- input ----------
  private local(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private hoverAt(x: number, y: number): void {
    const h = this.hit(x, y);
    this.hover = h && 'ci' in h ? h : null;
    this.hoverEp = h && (h.zone === 'mark' || h.zone === 'tick' || h.zone === 'row') ? h.ep : 0;
    this.hoverArc = h?.zone === 'arc' ? h.arc : -1;
    this.canvas.classList.toggle('pointing', !!h);
    this.showTip(h, x, y);
    this.render();
  }

  private click(x: number, y: number): void {
    const h = this.hit(x, y);
    if (!h) return;
    if (h.zone === 'arc') { const [, s, e] = this.m.data.arcs[h.arc]; this.flyToEpisodes(s, Math.min(e, this.m.cutoff)); }
    else if (h.zone === 'tick') this.actions.showEpisode(h.ep);
    else this.actions.focus(h.ci, { fly: h.zone === 'gutter' });
  }

  private bindEvents(): void {
    const { canvas } = this;
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = this.local(e);
      this.pointers.set(e.pointerId, { x, y });
      this.anim = null;
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
        this.drag = null;
      } else this.drag = { x, y, moved: false };
    });

    canvas.addEventListener('pointermove', (e) => {
      const [x, y] = this.local(e);
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x, y });
      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const f = d / this.pinch.d;
        this.zoomAt(this.pinch.cx, this.pinch.cy, f, f);
        this.pinch.d = d;
        return;
      }
      const drag = this.drag;
      if (drag) {
        const dx = x - drag.x, dy = y - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) > 4) { drag.moved = true; canvas.classList.add('dragging'); this.tip.hidden = true; }
        if (drag.moved) { this.pan(-dx, -dy); drag.x = x; drag.y = y; return; }
      }
      this.hoverAt(x, y);
    });

    const endPointer = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      canvas.classList.remove('dragging');
      if (this.drag && !this.drag.moved && e.type === 'pointerup') {
        // Wait briefly so a double-click (zoom) doesn't also select the row under it.
        const [x, y] = this.local(e);
        clearTimeout(this.clickTimer);
        this.clickTimer = window.setTimeout(() => this.click(x, y), e.pointerType === 'mouse' ? 230 : 0);
      }
      this.drag = null;
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.hover = null; this.hoverEp = 0; this.hoverArc = -1; this.tip.hidden = true;
      this.render();
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.anim = null;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.H : 1;
      const [x, y] = this.local(e);
      if (e.ctrlKey || e.metaKey) { const f = Math.exp(-e.deltaY * unit * 0.01); this.zoomAt(x, y, f, f); }
      else if (e.altKey) { const f = Math.exp(-(e.deltaY || e.deltaX) * unit * 0.01); this.zoomAt(x, y, f, 1); }
      else this.pan((e.shiftKey ? e.deltaY : e.deltaX) * unit, (e.shiftKey ? 0 : e.deltaY) * unit);
      this.hoverAt(x, y);
    }, { passive: false });

    canvas.addEventListener('dblclick', (e) => {
      clearTimeout(this.clickTimer);
      const [x, y] = this.local(e);
      const f = e.shiftKey ? 0.5 : 2;
      this.zoomAt(x, y, f, f);
    });
  }
}
