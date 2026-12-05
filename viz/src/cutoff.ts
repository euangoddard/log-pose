/**
 * The spoiler shield: "watched up to episode N".
 *
 * Dragging ahead previews only the episode number; titles, arcs and data change when the slider is released.
 * The strip behind the slider shows arc boundaries as unnamed segments, so it reveals pacing but not story.
 */
import { $, type Colours } from './dom.ts';
import type { Model } from './model.ts';

export class Cutoff {
  private readonly range = $<HTMLInputElement>('#cut');
  private readonly num = $<HTMLInputElement>('#cutNum');
  private readonly strip = $<HTMLCanvasElement>('#strip');
  private readonly title = $('#cutTitle');
  private readonly sub = $('#cutSub');
  private colours: Colours;
  private readonly m: Model;

  constructor(model: Model, colours: Colours, onCommit: (n: number) => void) {
    this.m = model;
    this.colours = colours;
    this.range.max = this.num.max = String(model.E);
    this.range.addEventListener('input', () => { this.num.value = this.range.value; this.label(Number(this.range.value)); });
    this.range.addEventListener('change', () => onCommit(Number(this.range.value)));
    this.num.addEventListener('change', () => onCommit(Number(this.num.value)));
    $('#cutMinus').addEventListener('click', () => onCommit(model.cutoff - 1));
    $('#cutPlus').addEventListener('click', () => onCommit(model.cutoff + 1));
    new ResizeObserver(() => this.drawStrip()).observe(this.strip);
    this.sync();
  }

  /** Reflect the model's committed cut-off. */
  sync(): void {
    this.range.value = this.num.value = String(this.m.cutoff);
    this.label(this.m.cutoff);
    this.drawStrip();
  }

  setColours(c: Colours): void { this.colours = c; this.drawStrip(); }

  private label(n: number): void {
    const m = this.m;
    if (n <= m.cutoff) {
      const [title, airdate, arc] = m.data.episodes[n - 1];
      this.title.textContent = `Episode ${n}: ${title}`;
      this.sub.textContent = `${m.arcName(arc)}${airdate ? ` · aired ${airdate}` : ''}`;
    } else {
      this.title.textContent = `Episode ${n}`;
      this.sub.textContent = `release to reveal everything up to here (${n - m.cutoff} more)`;
    }
  }

  private drawStrip(): void {
    const r = this.strip.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    this.strip.width = Math.round(r.width * dpr);
    this.strip.height = Math.round(r.height * dpr);
    const c = this.strip.getContext('2d');
    if (!c) return;
    const { colours: C, m } = this;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = r.width, h = r.height, px = (n: number) => ((n - 1) / m.E) * w;
    c.fillStyle = C.surface; c.fillRect(0, 0, w, h);
    m.data.arcs.forEach(([, s, e], i) => {
      const watched = s <= m.cutoff;
      c.fillStyle = watched ? C.tri[i % 3] : C.text3;
      c.globalAlpha = watched ? 0.85 : (i % 2 ? 0.12 : 0.2);
      const x0 = px(s), x1 = watched ? px(Math.min(e, m.cutoff) + 1) : px(e + 1);
      c.fillRect(x0, 0, Math.max(x1 - x0 - 0.5, 0.5), h);
      if (watched && e > m.cutoff) { c.globalAlpha = 0.2; c.fillStyle = C.text3; c.fillRect(x1, 0, px(e + 1) - x1, h); }
    });
    c.globalAlpha = 1;
  }
}
