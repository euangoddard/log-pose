"""TVmaze API (https://www.tvmaze.com/api). API only: TVmaze's HTML pages sit behind a browser check."""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime

from .cache import Layout, read_json, write_json
from .polite import PoliteClient

log = logging.getLogger(__name__)

HOST = "api.tvmaze.com"
SHOW_ID = 1505  # "One Piece" (anime, Fuji TV, 1999). 46065 is the Netflix live-action series.
BASE = f"https://{HOST}"


def fetch_episode_list(client: PoliteClient, layout: Layout) -> list[dict]:
    """Always refreshed: one request, and it is how new episodes are discovered."""
    episodes = client.get_json(f"{BASE}/shows/{SHOW_ID}/episodes", {"specials": "1"})
    if not isinstance(episodes, list):
        raise RuntimeError(f"TVmaze returned no episode list for show {SHOW_ID}")
    write_json(layout.tvmaze_episodes, episodes)
    log.info("TVmaze: %d episodes listed (%d regular)", len(episodes), len(regular_episodes(episodes)))
    return episodes


def load_episode_list(layout: Layout) -> list[dict] | None:
    path = layout.tvmaze_episodes
    return read_json(path) if path.exists() else None  # type: ignore[return-value]


def regular_episodes(episodes: list[dict]) -> list[dict]:
    """Regular (numbered) episodes in broadcast order, the order wiki numbering follows."""
    regular = [e for e in episodes if e.get("type") == "regular"]
    return sorted(regular, key=lambda e: (e.get("airdate") or "9999-99-99", e.get("season") or 0, e.get("number") or 0))


def aired_count(episodes: list[dict], today: date | None = None) -> int:
    today_s = (today or date.today()).isoformat()
    return sum(1 for e in regular_episodes(episodes) if e.get("airdate") and e["airdate"] <= today_s)


def fetch_guestcast(client: PoliteClient, layout: Layout, episodes: list[dict], refresh: bool = False) -> None:
    todo = [e for e in episodes if refresh or not layout.tvmaze_guestcast(e["id"]).exists()]
    log.info("TVmaze guestcast: %d to fetch, %d already cached", len(todo), len(episodes) - len(todo))
    for i, episode in enumerate(todo, 1):
        cast = client.get_json(f"{BASE}/episodes/{episode['id']}/guestcast")
        write_json(
            layout.tvmaze_guestcast(episode["id"]),
            {
                "episode_id": episode["id"],
                "fetched_at": datetime.now(UTC).isoformat(timespec="seconds"),
                "missing": cast is None,
                "guestcast": cast if isinstance(cast, list) else [],
            },
        )
        if i % 25 == 0 or i == len(todo):
            log.info("TVmaze guestcast: %d/%d", i, len(todo))


def load_guestcast(layout: Layout, episode_id: int) -> list[dict] | None:
    path = layout.tvmaze_guestcast(episode_id)
    if not path.exists():
        return None
    return read_json(path)["guestcast"]  # type: ignore[index]
