"""Offline: turn the raw cache into the episode -> characters dataset. Makes no requests."""

from __future__ import annotations

import csv
import logging
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from . import tvmaze, wiki
from .cache import Layout, read_json, write_json
from .matching import name_match, pair_episode, wiki_name_variants
from .wikitext import parse_episode

log = logging.getLogger(__name__)

MATCH_RANK = {"exact": 0, "token-subset": 1, "fuzzy": 2}

ATTRIBUTION = (
    "Character lists from the One Piece Wiki (https://onepiece.fandom.com), "
    "licensed CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/); "
    "each episode record links its source page and revision. "
    "Air dates and guest cast from TVmaze (https://www.tvmaze.com/shows/1505), licensed CC BY-SA 4.0."
)


@dataclass
class Report:
    sections: dict[str, list[str]] = field(default_factory=lambda: defaultdict(list))

    def add(self, section: str, line: str) -> None:
        self.sections[section].append(line)

    def render(self, summary: list[str]) -> str:
        lines = ["One Piece episode characters: build report", "=" * 44, "", *summary, ""]
        for section, items in sorted(self.sections.items()):
            lines += [f"## {section} ({len(items)})", *(f"  {i}" for i in items), ""]
        if not self.sections:
            lines.append("No problems found.")
        return "\n".join(lines) + "\n"


def build(layout: Layout, start: int | None = None, end: int | None = None) -> dict[str, Path]:
    report = Report()
    tv_all = tvmaze.load_episode_list(layout)
    if tv_all is None:
        report.add("TVmaze episode list not cached (run fetch without --skip-tvmaze)", "no air dates or guest cast")
    tv_regular = tvmaze.regular_episodes(tv_all or [])
    tv_titles = [e.get("name") or "" for e in tv_regular]

    episodes: list[dict] = []
    tv_used: dict[int, list[int]] = defaultdict(list)
    for path in sorted(layout.cache.glob("wiki/Episode_*.json"), key=_episode_number):
        n = _episode_number(path)
        if (start is not None and n < start) or (end is not None and n > end):
            continue
        record = read_json(path)
        episode = _build_episode(n, record, tv_regular, tv_titles, layout, report)  # type: ignore[arg-type]
        if episode["tvmaze"]:
            tv_used[episode["tvmaze"]["id"]].append(n)
        episodes.append(episode)

    for tv_id, numbers in tv_used.items():
        if len(numbers) > 1:
            report.add("Several wiki episodes paired to one TVmaze episode", f"TVmaze {tv_id}: episodes {numbers}")
    numbers = [e["episode"] for e in episodes]
    if numbers:
        gaps = sorted(set(range(numbers[0], numbers[-1] + 1)) - set(numbers))
        if gaps:
            report.add("Episode numbers with no cache file (not fetched yet)", _ranges(gaps))

    characters = _character_index(episodes)
    generated_at = datetime.now(UTC).isoformat(timespec="seconds")
    meta = {"generated_at": generated_at, "attribution": ATTRIBUTION, "tvmaze_show_id": tvmaze.SHOW_ID}

    layout.out.mkdir(parents=True, exist_ok=True)
    paths = {
        "episodes": layout.out / "episodes.json",
        "characters": layout.out / "characters.json",
        "csv": layout.out / "episode_characters.csv",
        "report": layout.out / "report.txt",
    }
    write_json(paths["episodes"], {"meta": meta, "episodes": episodes})
    write_json(paths["characters"], {"meta": meta, "characters": characters})
    _write_csv(paths["csv"], episodes)

    pairing_methods = Counter(e["tvmaze"]["pairing"] for e in episodes if e["tvmaze"])
    summary = [
        f"Generated: {generated_at}",
        f"Episodes built: {len(episodes)}"
        + (f" ({numbers[0]}-{numbers[-1]})" if numbers else ""),
        f"Episodes with a character list: {sum(1 for e in episodes if e['characters'])}",
        f"Character appearances: {sum(len(e['characters']) for e in episodes)}",
        f"Distinct characters: {len(characters)}",
        f"TVmaze pairing: {dict(pairing_methods) or 'none'}",
        f"TVmaze guests matched to wiki characters: "
        f"{sum(1 for e in episodes for c in e['characters'] if c['tvmaze'])}"
        f", unmatched: {sum(len(e['tvmaze_only']) for e in episodes)}",
    ]
    paths["report"].write_text(report.render(summary), encoding="utf-8")
    for line in summary:
        log.info(line)
    return paths


def _build_episode(
    n: int, record: dict, tv_regular: list[dict], tv_titles: list[str], layout: Layout, report: Report
) -> dict:
    episode: dict = {
        "episode": n,
        "title": None,
        "title_kanji": None,
        "title_romaji": None,
        "airdate": None,
        "arc": None,
        "wiki": None,
        "tvmaze": None,
        "characters": [],
        "tvmaze_only": [],
    }
    page = None
    if record.get("missing"):
        report.add("No wiki page", f"Episode {n}")
    else:
        page = parse_episode(record["wikitext"])
        episode.update(
            title=page.title,
            title_kanji=page.kanji,
            title_romaji=page.romaji,
            arc=page.arc,
            wiki={"title": record["title"], "url": wiki.page_url(record["title"]), "revid": record.get("revid")},
        )
        if page.number is not None and page.number != n:
            report.add("Infobox number differs from page name", f"Episode {n}: infobox says {page.number}")
        if not page.has_character_section:
            report.add("No 'Characters in Order of Appearance' section", f"Episode {n}")
        elif not page.characters:
            report.add("Empty character list", f"Episode {n}")
        for line in page.unparsed_lines:
            report.add("Unparsed lines in character section", f"Episode {n}: {line[:120]}")
        debuts = set(page.debuts)
        for c in page.characters:
            if c.page is None:
                report.add("Unlinked character (no wiki page; id is the name)", f"Episode {n}: {c.name}")
            if c.depth > 1:
                report.add("Nested list item (check whether parent is a group)", f"Episode {n}: {c.parent} > {c.name}")
            episode["characters"].append(
                {
                    "order": c.order,
                    "id": c.page or c.name,
                    "name": c.name,
                    "linked": c.page is not None,
                    "note": c.note,
                    "debut": c.page in debuts if c.page else False,
                    "depth": c.depth,
                    "parent": c.parent,
                    "group": c.group,
                    "tvmaze": [],
                }
            )

    pairing = pair_episode(n, page.title if page else None, tv_titles) if tv_titles else None
    if pairing is None:
        if tv_titles:
            report.add("No TVmaze episode at this position", f"Episode {n}")
        return episode

    tv = tv_regular[pairing.tvmaze_index]
    episode["airdate"] = tv.get("airdate") or None
    episode["tvmaze"] = {
        "id": tv["id"],
        "name": tv.get("name"),
        "season": tv.get("season"),
        "number": tv.get("number"),
        "airdate": tv.get("airdate") or None,
        "url": tv.get("url"),
        "pairing": pairing.method,
        "title_similarity": round(pairing.similarity, 3),
    }
    if pairing.method == "title":
        report.add(
            "Paired by title, not position (numbering drift?)",
            f"Episode {n} -> TVmaze position {pairing.tvmaze_index + 1}: {tv.get('name')!r}",
        )
    elif pairing.method == "position-unverified":
        report.add(
            "Paired by position only; titles disagree",
            f"Episode {n}: wiki {episode['title']!r} vs TVmaze {tv.get('name')!r} ({pairing.similarity:.2f})",
        )

    guests = tvmaze.load_guestcast(layout, tv["id"])
    if guests is None:
        if tv.get("airdate"):
            report.add("TVmaze guest cast not fetched", f"Episode {n} (TVmaze {tv['id']})")
        return episode
    _attach_guests(episode, guests)
    for g in episode["tvmaze_only"]:
        report.add("TVmaze guest with no matching wiki character", f"Episode {n}: {g['character']} ({g['voice_actor']})")
    return episode


def _attach_guests(episode: dict, guests: list[dict]) -> None:
    chars = episode["characters"]
    variants = [wiki_name_variants(c["name"], c["id"] if c["linked"] else None) for c in chars]
    for g in guests:
        tv_name = ((g.get("character") or {}).get("name") or "").strip()
        guest = {
            "character": tv_name,
            "voice_actor": (g.get("person") or {}).get("name"),
            "tvmaze_character_id": (g.get("character") or {}).get("id"),
            "tvmaze_person_id": (g.get("person") or {}).get("id"),
        }
        best: tuple[int, int] | None = None  # (rank, character index)
        for i, names in enumerate(variants):
            how = name_match(names, tv_name)
            if how is not None and (best is None or MATCH_RANK[how] < best[0]):
                best = (MATCH_RANK[how], i)
        if best is None:
            episode["tvmaze_only"].append(guest)
        else:
            how = next(k for k, v in MATCH_RANK.items() if v == best[0])
            chars[best[1]]["tvmaze"].append({**guest, "match": how})


def _character_index(episodes: list[dict]) -> list[dict]:
    index: dict[str, dict] = {}
    for e in episodes:
        for c in e["characters"]:
            entry = index.setdefault(
                c["id"],
                {
                    "id": c["id"],
                    "linked": c["linked"],
                    "wiki_url": wiki.page_url(c["id"]) if c["linked"] else None,
                    "names": [],
                    "debut_episode": None,
                    "episodes": [],
                    "appearances": [],
                    "voice_actors": [],
                },
            )
            if c["name"] not in entry["names"]:
                entry["names"].append(c["name"])
            if c["debut"] and entry["debut_episode"] is None:
                entry["debut_episode"] = e["episode"]
            if e["episode"] not in entry["episodes"]:
                entry["episodes"].append(e["episode"])
            entry["appearances"].append({"episode": e["episode"], "order": c["order"], "note": c["note"]})
            for t in c["tvmaze"]:
                if t["voice_actor"] and t["voice_actor"] not in entry["voice_actors"]:
                    entry["voice_actors"].append(t["voice_actor"])
    for entry in index.values():
        entry["first_episode"] = entry["episodes"][0]
        entry["last_episode"] = entry["episodes"][-1]
        entry["episode_count"] = len(entry["episodes"])
    return sorted(index.values(), key=lambda x: (-x["episode_count"], x["id"]))


CSV_FIELDS = [
    "episode", "airdate", "arc", "episode_title", "order", "character_id", "character_name", "linked",
    "note", "debut", "depth", "parent", "tvmaze_character", "voice_actor", "tvmaze_match",
]


def _write_csv(path: Path, episodes: list[dict]) -> None:
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=CSV_FIELDS)
        writer.writeheader()
        for e in episodes:
            for c in e["characters"]:
                writer.writerow(
                    {
                        "episode": e["episode"],
                        "airdate": e["airdate"],
                        "arc": e["arc"],
                        "episode_title": e["title"],
                        "order": c["order"],
                        "character_id": c["id"],
                        "character_name": c["name"],
                        "linked": c["linked"],
                        "note": c["note"],
                        "debut": c["debut"],
                        "depth": c["depth"],
                        "parent": c["parent"],
                        "tvmaze_character": "; ".join(t["character"] for t in c["tvmaze"]),
                        "voice_actor": "; ".join(t["voice_actor"] or "" for t in c["tvmaze"]),
                        "tvmaze_match": "; ".join(t["match"] for t in c["tvmaze"]),
                    }
                )


def _episode_number(path: Path) -> int:
    m = re.search(r"Episode_(\d+)\.json$", path.name)
    return int(m.group(1)) if m else -1


def _ranges(numbers: list[int]) -> str:
    out, run = [], [numbers[0]]
    for n in numbers[1:]:
        if n == run[-1] + 1:
            run.append(n)
        else:
            out.append(run)
            run = [n]
    out.append(run)
    return ", ".join(f"{r[0]}-{r[-1]}" if len(r) > 1 else str(r[0]) for r in out)
