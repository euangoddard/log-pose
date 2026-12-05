# Log Pose: interactive character timeline

An explorable, spoiler-safe view of which characters appear in which episode. Each row is a character and
each column an episode. Rows run in order of first appearance, so the chart reads as a cascade of everyone
the crew meets.

Built with Vite 8 and TypeScript 7 (no framework). Requires Node 20.19+ (tested on 24) and `uv`.

```sh
cd viz
npm install
npm run data        # data/out/ -> public/data.json (~390 KiB); rerun after `python -m data_lookup build`
npm run dev         # development server with hot reload: http://127.0.0.1:5173/
```

| script | what it does |
|---|---|
| `npm run dev` | Vite dev server (hot module reload) |
| `npm run typecheck` | `tsc` with strict settings, no emit |
| `npm test` | Vitest unit tests (`src/**/*.test.ts`), including the spoiler rules |
| `npm run build` | type-check, then a static production build in `dist/` |
| `npm run preview` | serve `dist/` locally at http://127.0.0.1:4173/ |
| `npm run data` | `uv run python -m viz.prepare`, which reads only `data/out/` |
| `npm run images` | `uv run python -m viz.make_images`: favicons and the share image (needs `rsvg-convert`) |

## What it does

- **Spoiler shield.** It asks how far you've watched on first visit (stored in `localStorage`). Nothing later
  ever reaches the screen:
  - no later episodes, titles or arc names;
  - no characters who debut later;
  - no names a character only gets later. Labels come from the display names the wiki used up to the cut-off,
    never the wiki page title, so Vivi is "Miss Wednesday" until episode 65 and Law is "Trafalgar Law" until 685.
  - nobody whose only appearances so far are a silhouette, shadow or voice. They show as **???** and can't
    be searched (for example, Kaidou and Big Mom between episodes 314 and 616).

  Dragging the slider ahead shows only the episode number. It reveals nothing new until you let go.
- **Search** covers names and aliases seen so far.
- **Selecting a character** (click a row, a name, a search result or anything in the panel) does four things:
  - washes their episodes across the whole chart, so you can see who else is around;
  - highlights their top 12 co-stars, both in the chart and in a small network graph;
  - shows their presence by arc and their appearances broken down by kind;
  - lists every episode they're in.
- **Episode panel:** click an episode number on the axis to see its cast in order of appearance, with first
  appearances starred.
- **Mark shape shows the kind of appearance:** full bar = in person, thin bar = flashback, dots = fantasy,
  ticks = picture or screen, dashed outline = silhouette or voice. "In person only" hides everything but full
  bars and recounts.
- **Navigation:**
  - scroll pans; Shift+scroll moves sideways; drag pans; pinch zooms on touch screens;
  - Ctrl/⌘+scroll zooms; Alt+scroll zooms episodes only; double-click zooms in;
  - clicking an arc band zooms to that arc;
  - keys: `/` search, `+` and `−` zoom, `0` fit, arrow keys pan, `Esc` deselect.
- **List tab:** the same rows as a text table, for accessibility and for scanning.
- Four colour themes, picked with the swatches in the toolbar and remembered between visits:
  - **Straw Hat** (default): night sea, with Luffy's blue for bars, red for the selected character and straw
    gold for co-stars;
  - **Wanted Poster**: parchment and ink;
  - **Marine**: white, navy and red;
  - **Night Sea**: the original deep blue.

  Each theme's three data colours pass the dataviz checks for brightness, colour-blind separation and
  contrast. Decorative colour (the header stripe, arc bands and slider) always sits next to a text label.
  Themes are defined only in `src/style.css`.

## Deployment

Every push to `main` deploys to https://log-pose.euans.space through `.github/workflows/deploy.yml`. It runs
`npm ci`, `npm test` and `npm run build` with Node 24, then publishes `viz/dist` with the official Pages actions.
You can also start it by hand from the Actions tab.

- **Data:** CI doesn't run Python. Regenerate `public/data.json` locally (`npm run data`) and commit it.
- **Custom domain:** it's set in the repository's Pages settings, because Actions-based Pages ignores CNAME
  files. DNS is a Cloudflare record pointing at GitHub Pages.

## Sharing and search engines

- **Head metadata:** `index.html` has the title, a ~150-character meta description, `theme-color`, Open Graph
  and Twitter card tags, and `WebApplication` structured data (JSON-LD) that credits both data sources. A
  `<noscript>` paragraph gives crawlers and no-JS visitors a plain description; `public/robots.txt` allows
  everything.
- **Icons:** `favicon.svg`, `favicon-32.png` and `apple-touch-icon.png`, a plain straw hat (not official artwork).
- **Share image:** `og-image.png`, 1200×630. It's generated from the data but only from episodes 1–61, so a
  link preview can't spoil anyone. Regenerate it with `npm run images`.
- **Absolute URLs:** social sites need full URLs for `og:image`. The deployed origin,
  `https://log-pose.euans.space`, is set in `.env.production`, so `npm run build` writes absolute canonical,
  `og:url`, `og:image` and JSON-LD URLs. The dev server keeps them root-relative and leaves out the canonical
  and `og:url` tags (`vite.config.ts`, plugin `site-url`). To build for another origin, run
  `SITE_URL=https://other.domain npm run build`.
- `public/robots.txt` points at `public/sitemap.xml`, which lists the single page.

## Why Canvas and not SVG

At its largest the chart has 1,697 rows, 1,180 columns and about 14,000 appearance runs. Exploring it means
continuous pan and zoom. As SVG that's tens of thousands of DOM nodes re-laid out on every wheel event, and
hit-testing goes through the DOM. With one 2D canvas the page draws only the rows and episodes in view, and
hit-testing is an array lookup (`kindAt[character][episode]`). Measured in Chrome on a Mac:

| view | median frame draw |
|---|---|
| everything (1,697 rows × 1,180 episodes) | ~2 ms |
| mid zoom | ~0.2 ms |
| close zoom | ~0.1 ms |

WebGL would add complexity for no visible gain at this size. Small, low-count graphics (the co-star network)
are inline SVG, where the DOM is a convenience rather than a cost.

## Files

- `make_images.py`: draws the favicons and the share image as SVG and renders them with `rsvg-convert`.
- `prepare.py`: compacts `data/out/` into `public/data.json`.
  - Classifies the wiki's free-text appearance notes into five kinds; tests are in
    `../tests/test_viz_prepare.py`.
  - Records the episode each display name was first used in.
  - Merges `Post-Alabasta`/`Post-Arabasta` and labels episodes with no arc as "Filler / specials".
- `src/types.ts`: the `data.json` shape. Keep it in step with `prepare.py`.
- `src/model.ts`: all derived state and **all spoiler logic** (labels, aliases, `???`, rows, co-stars,
  search). It has no DOM code; `model.test.ts` covers it.
- `src/chart.ts`: the canvas timeline (camera, drawing, hit-testing, pointer, wheel and touch input).
- `src/panel.ts`: overview, character, episode and list views. `src/search.ts`: search box.
  `src/cutoff.ts`: the spoiler slider.
- `src/main.ts`: loads data, wires modules together, handles settings (`localStorage`), toolbar and keyboard.
- `src/style.css`: layout and both themes. The canvas reads its colours from the CSS custom properties.
- `public/data.json`: generated, and reproducible from `data/out/`. Whether to commit it is your call.

Data attribution (CC BY-SA 3.0 for the wiki, CC BY-SA 4.0 for TVmaze) is shown in the page footer.
