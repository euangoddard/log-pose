/** Search box with suggestions. Matching (and its spoiler rules) lives in Model.search. */
import { esc } from './dom.ts';
import type { Model, SearchHit } from './model.ts';

export function setupSearch(input: HTMLInputElement, list: HTMLUListElement, model: Model, onPick: (ci: number) => void): void {
  let hits: SearchHit[] = [];
  let sel = 0;
  const box = input.parentElement!;

  const close = () => { list.hidden = true; box.setAttribute('aria-expanded', 'false'); };
  const mark = () => list.querySelectorAll('li[role=option]').forEach((li, i) => li.setAttribute('aria-selected', String(i === sel)));

  const show = () => {
    hits = model.search(input.value);
    sel = 0;
    if (!input.value.trim()) return close();
    list.innerHTML = hits.length
      ? hits.map((h, i) => `<li role="option" data-i="${i}" aria-selected="${i === sel}"><span>${esc(model.label[h.ci])}${h.via ? ` <span class="alias">“${esc(h.via)}”</span>` : ''}</span><span class="meta">${h.appearances} ep · from ${model.apps[h.ci][0]}</span></li>`).join('')
      : `<li class="empty">No one by that name yet: they may not have appeared by episode ${model.cutoff}.</li>`;
    list.hidden = false;
    box.setAttribute('aria-expanded', 'true');
  };

  const pick = (i: number) => {
    const h = hits[i];
    if (!h) return;
    close();
    input.value = '';
    input.blur();
    onPick(h.ci);
  };

  input.addEventListener('input', show);
  input.addEventListener('focus', () => { if (input.value) show(); });
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (hits.length) { sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; mark(); }
    } else if (e.key === 'Enter') { e.preventDefault(); pick(sel); }
    else if (e.key === 'Escape') { input.value = ''; close(); input.blur(); }
  });
  list.addEventListener('mousedown', (e) => {
    const li = (e.target as Element).closest<HTMLElement>('li[data-i]');
    if (li) { e.preventDefault(); pick(Number(li.dataset.i)); }
  });
}
