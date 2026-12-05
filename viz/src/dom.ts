export function $<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`missing element: ${selector}`);
  return el;
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Escape text for HTML. Wiki names and titles are data, never markup. */
export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ENTITIES[c]);

export const reducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Colour roles, read from the CSS custom properties so themes are defined in style.css only. */
export interface Colours {
  surface: string; line: string; text: string; text2: string; text3: string; gold: string;
  bar: string; band: string; grid: string; focus: string; costar: string; wash: string;
  /** Decorative accents (arc bands, slider), cycled in order. */
  tri: [string, string, string];
}

export function readColours(): Colours {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    surface: v('--surface'), line: v('--line'), text: v('--text'), text2: v('--text-2'), text3: v('--text-3'),
    gold: v('--gold'), bar: v('--c-bar'), band: v('--c-band'), grid: v('--c-grid'), focus: v('--c-focus'),
    costar: v('--c-costar'), wash: v('--c-wash'),
    tri: [v('--tri-1'), v('--tri-2'), v('--tri-3')],
  };
}
