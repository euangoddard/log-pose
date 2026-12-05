# Handoff: One Piece per-episode character list (Fandom wiki + TVmaze)

> **Update (2026-12-05): implemented in `data_lookup/` (see README.md).** Findings that changed the plan:
> - Fandom's HTML pages (even `robots.txt`) answer plain HTTP with a Cloudflare challenge (403), but the MediaWiki API (`/api.php`) works normally. The code uses only the API, fetching wikitext for 50 episodes per request (~25 requests instead of ~1,150).
> - TVmaze show **46065 is the Netflix live-action series**. The anime is **1505**.
> - `/episodes/:id/guestcast` exists and returns `[{person, character, self, voice}]`, as assumed.
> - The wiki's air date is computed by a template and isn't in the wikitext, so episodes are paired with TVmaze by position (wiki N = Nth regular TVmaze episode) and checked by title.
> - The section id `Characters_in_Order_of_Appearance` and list format are confirmed. Entries carry notes such as `''(flashback)''` and `''(K.O.)''`, which are kept.
>
> The text below is the original handoff, kept for history.

## Goal
Euan wants a list of which characters appear in **each episode of the One Piece anime** (not just first appearance, which is all onepieceapi.com gives). Neither Wikipedia nor IMDb has a full list.

Chosen approach: crawl the **One Piece Wiki** (onepiece.fandom.com), whose `/wiki/Episode_N` pages should each have a "Characters in Order of Appearance" section, and cross-reference with the **TVmaze API** (show id 46065) guest cast. The crawl may take hours and must be **polite** (no overloading servers, no bans).

## What exists
`onepiece_episode_characters.py` - single-file Python script for `uv run` (PEP 723 deps: httpx, beautifulsoup4).

- `fetch --contact you@example.com [--start N --end N --wiki-delay 6 --tvmaze-delay 1.5 --skip-tvmaze]`
  Slow, resumable crawl into `./op_cache/`. Phase 1: TVmaze episode list + `/episodes/:id/guestcast` per episode. Phase 2: wiki `Episode_N` HTML pages. Politeness: single-threaded, jittered delay, robots.txt + Crawl-delay honoured, descriptive User-Agent with contact, Retry-After + exponential backoff, circuit breaker (aborts on 403 or 5 consecutive failures), 404 markers cached.
- `build`
  Offline. Parses the cache, pairs each wiki episode with a TVmaze episode (by air date, falling back to position), matches character names (exact / token-subset / fuzzy), writes `op_out/episode_characters.json`, `.csv` and `report.txt` (flagged problems).

## Status: what is and isn't verified
- Verified: script compiles; `parse_wiki_characters` and `name_match` work on **hand-written mock HTML** (old `<h2><span class="mw-headline" id=...>` and new `<div class="mw-heading"><h2 id=...>` markup, nested lists, File: links skipped, stops at next heading).
- **NOT verified (my sandbox could not reach Fandom, and `pip` was offline):**
  1. Real Fandom episode page structure. The section id `Characters_in_Order_of_Appearance`, the infobox selector (`aside.portable-infobox`), and the "Japanese air date" format (`Month D, YYYY`) are assumptions. Fandom may also serve bot-protection pages to plain HTTP clients.
  2. That `https://api.tvmaze.com/episodes/:id/guestcast` exists and returns `[{person, character, voice, self}]`. I believe it is in the TVmaze API docs but did not test it. TVmaze HTML pages showed a "Validating your browser" check, so do NOT scrape their HTML; use the API only.
  3. TVmaze numbering: its episode URLs mix `1x01` and date-style slugs, so absolute episode numbers may not line up with the wiki. That is why `build` pairs by air date first, position second.
  4. The script has never been run end-to-end with `uv`.
- Known limitation: TVmaze's API gives **guest** cast per episode, not main cast per episode, so the cross-reference only covers guest/recurring characters.

## Suggested next steps
1. `uv run onepiece_episode_characters.py fetch --contact <email> --start 1 --end 5`, then `build`. Open `op_cache/wiki/Episode_1.html` and confirm the characters section exists and the parse in `op_out/episode_characters.json` is sensible. Fix selectors in `parse_wiki_characters` if not (no re-crawl needed; `build` is offline).
2. Check `op_cache/tvmaze_guestcast/*.json` are non-empty. If the endpoint is wrong, check https://www.tvmaze.com/api and fix.
3. Spot-check episodes across eras (e.g. 1, 100, 500, 900, a recent one) for air-date pairing; read `op_out/report.txt`.
4. Only then run the full crawl, ~2.5h at defaults (~1,150 episodes x ~6s). Run it in a terminal/tmux; it is safe to Ctrl-C and resume. Do not lower `--wiki-delay` below ~5s and do not parallelise.
5. If Fandom blocks plain HTTP or robots.txt disallows the pages, stop (do not work around it); alternatives are the MediaWiki API on a different mirror, or asking Fandom/wiki admins.

## Constraints and preferences
- Be respectful: low rate, identifiable User-Agent, obey robots.txt, stop when blocked rather than retrying aggressively.
- User is on a Mac, wants to run via `uv`.
- Wiki text is CC-BY-SA; attribute the One Piece Wiki if the data is published.
