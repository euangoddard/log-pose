"""Where raw responses live on disk. Fetching only ever adds to the cache; build only reads it."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Layout:
    root: Path  # the data directory

    @property
    def cache(self) -> Path:
        return self.root / "cache"

    @property
    def out(self) -> Path:
        return self.root / "out"

    def wiki_episode(self, number: int) -> Path:
        return self.cache / "wiki" / f"Episode_{number}.json"

    @property
    def tvmaze_episodes(self) -> Path:
        return self.cache / "tvmaze" / "episodes.json"

    def tvmaze_guestcast(self, episode_id: int) -> Path:
        return self.cache / "tvmaze" / "guestcast" / f"{episode_id}.json"


def write_json(path: Path, data: object) -> None:
    """Write atomically, so an interrupted crawl never leaves a half-written cache file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=1)
        os.chmod(tmp, 0o644)  # mkstemp creates 0600; outputs are meant to be read by other tools
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def read_json(path: Path) -> object:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)
