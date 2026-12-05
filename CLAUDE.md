# CLAUDE.md

Notes for future sessions. README.md covers usage, output schema and status; HANDOFF.md is the original brief.

## What this project is

Which characters appear in each One Piece anime episode. **The end goal is visualisation.** `data_lookup/` only
gathers the data. A visualisation layer should be a separate directory that reads `data/out/` (JSON/CSV) and never
touches `data/cache/` or the network.

## Commands

```sh
uv run python -m data_lookup fetch [--start N --end N --contact X]   # network; resumable; ~30 min for a full run
uv run python -m data_lookup build                                   # offline; rewrites data/out/
uv run pytest
cd viz && npm run data        # data/out/ -> viz/public/data.json (uv run python -m viz.prepare)
cd viz && npm run images      # favicons + spoiler-safe OG image (episodes 1-61 only)
cd viz && npm run dev         # Vite dev server, http://127.0.0.1:5173/
cd viz && npm run typecheck && npm test && npm run build
```

Pushing to `main` deploys `viz/` to https://log-pose.euans.space (`.github/workflows/deploy.yml`, GitHub Pages).

There's no need to re-fetch to change parsing or matching: edit the code and rerun `build`.

## Layout

- `data_lookup/polite.py`: the only HTTP client. It handles per-host delay with jitter, robots.txt (RFC 9309),
  Retry-After, backoff, and raises `CrawlAborted` on 401/403, on HTML where JSON was expected, or when retries run out.
  Connection reuse is **off** on purpose (see gotchas).
- `wiki.py`: MediaWiki API, `action=query&prop=revisions`, 50 titles per request, `maxlag=5`.
- `tvmaze.py`: show **1505** (anime). The episode list is refreshed on every fetch; guestcast is fetched per episode.
- `wikitext.py`: parses `{{Episode Box}}`, the "Characters in Order of Appearance" section and the arc template.
- `matching.py`: episode pairing (position, checked by title) and name matching (exact, then token-subset, then fuzzy).
- `build.py`: cache to `data/out/{episodes.json, characters.json, episode_characters.csv, report.txt}`.
- `cache.py`: data paths and atomic JSON writes (0644).
- `tests/fixtures/`: real wikitext snapshots (CC BY-SA); add a fixture when fixing a parse bug.
- `viz/`: the visualisation, built with Vite + TypeScript and no framework (see `viz/README.md`).
  `prepare.py` compacts `data/out/` into `public/data.json`; `src/` draws it on one 2D canvas. Spoiler safety
  lives in `src/model.ts` and is tested in `model.test.ts`: labels come from display names first used by the
  cut-off, never the wiki id, and characters seen only obscured show as `???`. Any UI text about characters
  must come from `model.label`/`model.aliases`.
- `main.py`: leftover `uv init` placeholder, unused.

## Gotchas learned the hard way

- **Fandom HTML is behind Cloudflare** (403 challenge, including `/robots.txt`). Use only `/api.php`. Never add
  browser emulation, cookies or any other workaround; if the API starts blocking, stop and tell the user.
- **TVmaze 46065 is the Netflix live-action series.** The anime is 1505.
- **The wiki air date isn't in the wikitext** (a template computes it), so episodes are paired by position: wiki
  episode N is the Nth *regular* TVmaze episode sorted by air date. `position-unverified` in the report almost always
  means a different translation of the same title. Runs of consecutive flags would mean real drift.
- **Kept-alive connections to TVmaze stalled** for minutes, then reset. Keep `max_keepalive_connections=0`.
- Character `id` is the wiki page title (stable). Unlinked entries use the display name as the id, with curly
  apostrophes normalised.
- About 4% of TVmaze guests don't match. Most are aliases; see `report.txt` and the README's "Known gaps".

## Constraints (from the user)

- Be polite: single-threaded, `--wiki-delay` ≥ 5s (CLI enforces), no parallelism, stop when blocked.
- Runs via `uv` on a Mac. The visualisation uses Vite + TypeScript (latest versions) and its dev server.
- Don't put the user's email in requests (User-Agent etc.) unless they explicitly pass `--contact`.
- Wiki data is CC BY-SA 3.0 and TVmaze data is CC BY-SA 4.0: attribute both if anything is published
  (`meta.attribution` in output JSON).
- The user decides what to commit. This project has its own git repo (its parent folder `~/Projects` is a
  separate, unrelated repo). `data/cache/` is git-ignored; `data/out/` and `viz/public/data.json` are
  committed (since 2026-12-05).
