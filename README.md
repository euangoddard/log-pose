# one-piece-lineage

Which characters appear in each episode of the One Piece anime. The project is
headed towards visualising that data. For now it contains only the data lookup,
in [`data_lookup/`](data_lookup/). A visualisation layer should read
`data/out/` and nothing else.

## Usage

```sh
uv run python -m data_lookup fetch --contact you@example.com   # slow, polite, resumable
uv run python -m data_lookup build                             # offline: data/cache -> data/out
uv run pytest
```

`fetch` options: `--start N`, `--end N` (default: latest aired episode on
TVmaze), `--wiki-delay` (default 6s, minimum 5), `--tvmaze-delay` (default
1.5s), `--skip-wiki`, `--skip-tvmaze`, `--refresh`, `--data-dir`. It is safe to
Ctrl-C; rerunning skips anything already cached. Rerun it with no arguments
from time to time to pick up new episodes. `--contact` (or `OP_LINEAGE_CONTACT`)
goes into the User-Agent so site operators can reach you. Without it, you get
a warning.

A full fetch is about 25 wiki API requests (50 episode pages each) plus one
TVmaze request per episode for guest cast, about 35 minutes at the defaults.

## Sources and how they're used

| Source | Used for | Access |
|---|---|---|
| [One Piece Wiki](https://onepiece.fandom.com) | Character list per episode ("Characters in Order of Appearance"), titles, arc, debuts | MediaWiki API, batched wikitext (`action=query&prop=revisions`), `maxlag=5` |
| [TVmaze](https://www.tvmaze.com/shows/1505) show **1505** | Air dates, guest cast and voice actors | REST API (`/shows/1505/episodes`, `/episodes/:id/guestcast`) |

Politeness (`data_lookup/polite.py`): single-threaded, jittered per-host
delay, robots.txt per RFC 9309 including Crawl-delay, Retry-After honoured,
exponential backoff. It **stops** on 401/403, on HTML where JSON was expected
(bot protection), on a 5xx robots.txt, or after 5 failed attempts at one
request. When it stops, investigate rather than work around the block.

## Output (`data/out/`)

- **`episodes.json`**: `{meta, episodes: [...]}`. One record per episode:
  `episode`, `title`, `title_kanji`, `title_romaji`, `airdate`, `arc`,
  `wiki {title, url, revid}`, `tvmaze {id, name, season, number, airdate, url, pairing, title_similarity}`,
  `characters: [{order, id, name, linked, note, debut, depth, parent, group, tvmaze: [{character, voice_actor, match, ...}]}]`,
  and `tvmaze_only`, the TVmaze guests that matched no wiki character.
- **`characters.json`**: `{meta, characters: [...]}`, one record per
  character: `id`, `names`, `wiki_url`, `debut_episode`, `first_episode`,
  `last_episode`, `episode_count`, `episodes`, `appearances [{episode, order, note}]`,
  `voice_actors`. Sorted by episode count.
- **`episode_characters.csv`**: one row per (episode, character) appearance,
  ready for pandas, a spreadsheet or a charting tool.
- **`report.txt`**: everything that needs a human look. It lists unpaired or
  doubtfully paired episodes, missing sections, unlinked names, unmatched
  TVmaze guests, nested list items and unparsed lines.

A character's `id` is its wiki page title, such as `Monkey D. Luffy` or
`Vegapunk/Atlas`, which is stable across episodes and display names. A few
list entries have no wiki page. For those, `linked` is false and the id is the
name as written. `note` holds the wiki's annotation: `flashback`, `K.O.`,
`fantasy`, `silhouette`, `cover` and so on. Filter on it if, for example,
flashbacks shouldn't count as appearances.

### Caveats

- **Episode pairing.** TVmaze numbers this show by year (season 2024, episode
  12). Wiki episode N is paired with the Nth regular TVmaze episode by air
  date, then checked against the title. If a neighbouring episode's title
  matches better, that wins (`pairing: "title"`). If no title agrees, the
  positional pairing is kept and flagged (`position-unverified`). That is
  usually just a different translation of the same title.
- **TVmaze coverage.** TVmaze provides guest cast only, not main cast per
  episode, so the voice-actor cross-reference covers guest and recurring
  characters.
- Unmatched guests are often name variants, such as TVmaze's "Tsurujo" for
  the wiki's "Tsuru", or characters the wiki list omits.

## Status (2026-12-05)

The data lookup is complete, and a full crawl has been run and built.

| | |
|---|---|
| Episodes | 1,180 (1 to 1180, all aired so far); every one has a character list |
| Character appearances | 30,639 |
| Distinct characters | 1,697 (9 unlinked list entries, such as "Goa King") |
| TVmaze pairing | 1,111 by position with matching titles; 69 by position with differently translated titles; no drift |
| TVmaze guests | 15,352 matched to a wiki character, 685 (about 4%) unmatched |

How it got here:

1. **Verified the handoff's assumptions** with single requests before writing
   code (see the update at the top of `HANDOFF.md`). Fandom's HTML and
   `robots.txt` return a Cloudflare challenge, but the MediaWiki API does not.
   TVmaze show 46065 is the live-action series; the anime is 1505.
   `/episodes/:id/guestcast` exists. The wiki's air date isn't in the page
   wikitext.
2. **Built `data_lookup/`** with fetchers, wikitext parsing, matching and the
   offline build. Tests use real wikitext snapshots (episodes 1, 500 and 1100).
3. **Spot-checked** episodes 1–5, 100, 500, 900, 1100 and 1180 before the full
   run.
4. **Full crawl.** The wiki side took 24 API requests. The TVmaze guestcast
   crawl stalled on a reused HTTP connection (minutes per request, then
   "connection reset"), so connection reuse was turned off. The resumed crawl
   then ran at about 1.8s per request.
5. **Fixes from the full build.** `{{Scroll_Box|` (underscore variant) is now
   recognised, and curly apostrophes in unlinked names are normalised so
   "Kitton's grandfather" is one id.

Known gaps and ideas:

- The 685 unmatched TVmaze guests are mostly aliases, such as "Chadros
  Higelyges" for Brownbeard, "Gloriosa" for Nyon and "Kozuki Sukiyaki" for
  Tenguyama Hitetsu. The rest are characters TVmaze credits that the wiki's
  list for that episode omits. Alias resolution, for example from wiki
  redirects or character infobox names, would close most of the gap.
- The crawl ran without `--contact`. Add one for future runs.
- `arc` comes from the navigation template at the foot of each page, so it is
  best-effort.

## Licensing and attribution

The wiki text is CC BY-SA 3.0 and TVmaze data is CC BY-SA 4.0. Anything
published from `data/out/` must credit the One Piece Wiki and TVmaze and be
shared under the same licence. `meta.attribution` in each JSON file carries
the wording.
