"""One Piece Wiki (onepiece.fandom.com) via the MediaWiki API.

The wiki's HTML pages answer plain HTTP clients with a Cloudflare challenge, so
this uses only the MediaWiki Action API, fetching raw wikitext for up to 50
episode pages per request (about 25 requests for the whole series) with
maxlag set, so the wiki can shed us when its database is busy.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Iterator
from datetime import UTC, datetime

from .cache import Layout, write_json
from .polite import CrawlAborted, PoliteClient

log = logging.getLogger(__name__)

HOST = "onepiece.fandom.com"
API = f"https://{HOST}/api.php"
PAGE_URL = f"https://{HOST}/wiki/"
BATCH_SIZE = 50  # MediaWiki's limit on titles per query for anonymous clients
MAXLAG_RETRIES = 5


def episode_title(number: int) -> str:
    return f"Episode {number}"


def page_url(title: str) -> str:
    return PAGE_URL + title.replace(" ", "_")


def fetch_episodes(client: PoliteClient, layout: Layout, numbers: Iterable[int], refresh: bool = False) -> None:
    numbers = list(numbers)
    todo = [n for n in numbers if refresh or not layout.wiki_episode(n).exists()]
    log.info("Wiki: %d episode pages to fetch, %d already cached", len(todo), len(numbers) - len(todo))
    for done, batch in enumerate(_chunks(todo, BATCH_SIZE), 1):
        pages = _query(client, [episode_title(n) for n in batch])
        fetched_at = datetime.now(UTC).isoformat(timespec="seconds")
        for n in batch:
            page = pages.get(episode_title(n))
            record: dict[str, object] = {"episode": n, "requested_title": episode_title(n), "fetched_at": fetched_at}
            if page is None or page.get("missing") or page.get("invalid"):
                record["missing"] = True
            else:
                revision = page["revisions"][0]
                record.update(
                    missing=False,
                    title=page["title"],
                    pageid=page["pageid"],
                    revid=revision.get("revid"),
                    timestamp=revision.get("timestamp"),
                    wikitext=revision["slots"]["main"]["content"],
                )
            write_json(layout.wiki_episode(n), record)
        log.info("Wiki: batch %d/%d (episodes %d-%d)", done, -(-len(todo) // BATCH_SIZE), batch[0], batch[-1])


def _query(client: PoliteClient, titles: list[str]) -> dict[str, dict]:
    """Requested title -> page object (following redirects and title normalisation)."""
    params = {
        "action": "query",
        "prop": "revisions",
        "rvprop": "content|ids|timestamp",
        "rvslots": "main",
        "titles": "|".join(titles),
        "redirects": "1",
        "format": "json",
        "formatversion": "2",
        "maxlag": "5",
    }
    for attempt in range(1, MAXLAG_RETRIES + 1):
        data = client.get_json(API, params)
        if not isinstance(data, dict):
            raise CrawlAborted("wiki API returned no data")
        error = data.get("error")
        if error and error.get("code") == "maxlag":
            log.warning("Wiki: database lagged, backing off (attempt %d/%d)", attempt, MAXLAG_RETRIES)
            client.pause(30.0 * attempt)
            continue
        if error:
            raise CrawlAborted(f"wiki API error {error.get('code')}: {error.get('info')}")
        break
    else:
        raise CrawlAborted("wiki API stayed lagged; try again later")

    query = data.get("query", {})
    renames: dict[str, str] = {}
    for step in ("normalized", "redirects"):
        for r in query.get(step, []):
            renames[r["from"]] = r["to"]
    by_title = {p["title"]: p for p in query.get("pages", [])}
    out = {}
    for t in titles:
        final, seen = t, set()
        while final in renames and final not in seen:
            seen.add(final)
            final = renames[final]
        if final in by_title:
            out[t] = by_title[final]
    return out


def _chunks(items: list[int], size: int) -> Iterator[list[int]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]
