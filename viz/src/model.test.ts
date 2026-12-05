import { describe, expect, it } from 'vitest';
import { HIDDEN, Model, type Settings } from './model.ts';
import type { OpData } from './types.ts';

// 0 Luffy: every episode. 1 Vivi: "Miss Wednesday" in ep 2, named "Nefertari Vivi" from ep 3.
// 2 Kaidou: silhouette in ep 2, revealed in ep 4. 3 Ace: flashback only, ep 3.
const P = 0, FLASH = 1, OBSC = 4;
const c = (ci: number, k: number) => ci * 8 + k;
const data: OpData = {
  meta: { generated_at: '2026-01-01T00:00:00Z', attribution: 'test', kinds: [] },
  arcs: [['First Arc', 1, 2], ['Second Arc', 3, 4]],
  episodes: [
    ['One', null, 0, [c(0, P)]],
    ['Two', null, 0, [c(0, P), c(1, P), c(2, OBSC)]],
    ['Three', null, 1, [c(1, P), c(0, P), c(3, FLASH)]],
    ['Four', null, 1, [c(2, P), c(0, P), c(1, P)]],
  ],
  characters: [
    ['Monkey D. Luffy', 'u', [['Luffy', 1, 4]], []],
    ['Nefertari Vivi', 'u', [['Miss Wednesday', 2, 1], ['Nefertari Vivi', 3, 2]], []],
    ['Kaidou', 'u', [['Kaidou', 2, 2]], []],
    ['Portgas D. Ace', 'u', [['Ace', 3, 1]], []],
  ],
};
const settings = (cutoff: number, extra: Partial<Settings> = {}): Settings =>
  ({ cutoff, minEps: 1, sort: 'debut', inPerson: false, theme: 'strawhat', ...extra });

describe('spoiler shield', () => {
  it('hides characters who have not appeared yet', () => {
    const m = new Model(data, settings(1));
    expect(m.rows).toEqual([0]);
    expect(m.search('vivi')).toEqual([]);
  });

  it('uses only names given by the cut-off, never the wiki id', () => {
    const m = new Model(data, settings(2));
    expect(m.label[1]).toBe('Miss Wednesday');
    expect(m.aliases[1]).toEqual([]);
    expect(m.search('vivi')).toEqual([]);
    expect(m.search('nefertari')).toEqual([]);
    expect(m.search('wednes').map((h) => h.ci)).toEqual([1]);

    m.setCutoff(3);
    expect(m.label[1]).toBe('Nefertari Vivi');
    expect(m.aliases[1]).toEqual(['Miss Wednesday']);
  });

  it('keeps silhouette-only characters anonymous and unsearchable until revealed', () => {
    const m = new Model(data, settings(3));
    expect(m.rows).toContain(2);
    expect(m.label[2]).toBe(HIDDEN);
    expect(m.search('kaid')).toEqual([]);
    m.setCutoff(4);
    expect(m.label[2]).toBe('Kaidou');
    expect(m.search('kaid').map((h) => h.ci)).toEqual([2]);
  });

  it('excludes unrevealed characters from co-stars', () => {
    const m = new Model(data, settings(3));
    m.setFocus(0);
    expect([...m.costar.keys()].sort()).toEqual([1, 3]);
  });

  it('drops the focus when the cut-off moves before it', () => {
    const m = new Model(data, settings(4));
    m.setFocus(2);
    m.setCutoff(3);
    expect(m.focus).toBe(-1);
  });

  it('clamps the cut-off to the episodes that exist', () => {
    expect(new Model(data, settings(99)).cutoff).toBe(4);
    expect(new Model(data, settings(0)).cutoff).toBe(1);
  });
});

describe('rows and counting', () => {
  it('orders by first appearance and filters by minimum episodes', () => {
    const m = new Model(data, settings(4, { minEps: 2 }));
    expect(m.rows).toEqual([0, 1, 2]); // Kaidou's silhouette counts as an appearance; Ace has only one
    m.setMinEps(1);
    expect(m.rows).toEqual([0, 1, 2, 3]);
    expect(m.groups.map((g) => [g.arc, g.start, g.end])).toEqual([[0, 0, 2], [1, 3, 3]]);
  });

  it('"in person only" drops other kinds from counts, rows and focus', () => {
    const m = new Model(data, settings(4, { inPerson: true }));
    expect(m.count[3]).toBe(0);
    expect(m.rows).not.toContain(3);
    expect(m.setFocus(3)).toBe(false);
    expect(m.count[2]).toBe(1);
  });

  it('pins a filtered-out focus into the rows and unpins it after', () => {
    const m = new Model(data, settings(4, { minEps: 3 }));
    expect(m.rows).toEqual([0, 1]);
    m.setFocus(3);
    expect(m.rows).toContain(3);
    m.setFocus(-1);
    expect(m.rows).toEqual([0, 1]);
  });

  it('merges consecutive same-kind episodes into runs', () => {
    const m = new Model(data, settings(4));
    expect(m.runs[0]).toEqual([1, 4, P]);
    expect(m.runs[2]).toEqual([2, 2, OBSC, 4, 4, P]);
  });
});
