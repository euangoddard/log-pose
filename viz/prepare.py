"""Compact data/out/ into the single file the visualisation loads: viz/public/data.json.

Reads only data/out/ (never data/cache/ or the network). Run after `python -m data_lookup build`:

    uv run python -m viz.prepare        # or, from viz/: npm run data

The shape is mirrored by the TypeScript types in viz/src/types.ts; change both together.

Spoiler safety is enforced in the browser, but it needs two things from here:

- display names with the episode each was first used in, so the page never shows a name (or the wiki page
  title) the viewer has not reached yet;
- an appearance "kind", so a character seen only in silhouette can stay anonymous until revealed.
"""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_OUT = ROOT / "data" / "out"
PUBLIC = Path(__file__).resolve().parent / "public"

# Appearance kinds. The page draws each with a different mark shape.
PRESENT, FLASHBACK, FANTASY, DEPICTION, OBSCURED = range(5)
KIND_NAMES = ["present", "flashback", "fantasy", "depiction", "obscured"]

# Wiki notes are free text ("flashback; silhouette", "image and flashback", ...). Matched per part.
_OBSCURED = re.compile(
    r"\b(silhouette|shadowed|shadow|not fully seen|unclearly seen|unclear|partially seen|partial|"
    r"voice|legs only|hook only)\b"
)
_OBSCURED_EXACT = {"arm", "back", "partly", "mask", "masked"}
_FLASHBACK = re.compile(r"\bflashback\b|\bmemories\b|\brecap\b")
_FANTASY = re.compile(r"fantasy|imagination|illusion|hallucination|fictional|thoughts")
_DEPICTION = re.compile(
    r"image|poster|newspaper|photo|picture|portrait|drawing|broadcast|monitor|screen|statue|grave|"
    r"doll|\btoys?\b|credits|mentioned|skull|skeleton|balloon|mikoshi|\bcrows?\b"
)
_SPLIT = re.compile(r"[;,&]|\band\b")

# The arc template is inconsistent about this one spelling.
ARC_ALIASES = {"Post-Alabasta Arc": "Post-Arabasta Arc"}
NO_ARC = "Filler / specials"


def classify(note: str | None) -> int:
    """Map a wiki appearance note to a kind. Obscured wins: it decides whether identity is revealed."""
    if not note:
        return PRESENT
    parts = [p.strip() for p in _SPLIT.split(note.lower()) if p.strip()]
    if any(_OBSCURED.search(p) or p in _OBSCURED_EXACT for p in parts):
        return OBSCURED
    text = note.lower()
    if _FLASHBACK.search(text):
        return FLASHBACK
    if _FANTASY.search(text):
        return FANTASY
    if _DEPICTION.search(text):
        return DEPICTION
    return PRESENT


def arc_runs(episodes: list[dict]) -> tuple[list[list], list[int]]:
    """Consecutive runs of the same (normalised) arc, and each episode's run index."""
    runs: list[list] = []
    index: list[int] = []
    for ep in episodes:
        name = ARC_ALIASES.get(ep["arc"], ep["arc"]) or NO_ARC
        if runs and runs[-1][0] == name and runs[-1][2] == ep["episode"] - 1:
            runs[-1][2] = ep["episode"]
        else:
            runs.append([name, ep["episode"], ep["episode"]])
        index.append(len(runs) - 1)
    return runs, index


def compact(episodes_doc: dict, characters_doc: dict) -> dict:
    episodes = sorted(episodes_doc["episodes"], key=lambda e: e["episode"])
    numbers = [e["episode"] for e in episodes]
    if numbers != list(range(1, len(numbers) + 1)):
        raise ValueError("episodes are not numbered 1..N without gaps; the page indexes by episode number")

    wiki_url = {c["id"]: c.get("wiki_url") for c in characters_doc["characters"]}

    # Character index = order of first appearance (episode, then order within it): the default row order.
    first_seen: dict[str, tuple[int, int]] = {}
    names: dict[str, dict[str, list[int]]] = defaultdict(dict)  # id -> name -> [first_ep, count]
    voices: dict[str, Counter] = defaultdict(Counter)
    for ep in episodes:
        for ch in ep["characters"]:
            cid = ch["id"]
            first_seen.setdefault(cid, (ep["episode"], ch["order"]))
            entry = names[cid].setdefault(ch["name"], [ep["episode"], 0])
            entry[1] += 1
            for guest in ch.get("tvmaze") or []:
                if guest.get("voice_actor"):
                    voices[cid][guest["voice_actor"]] += 1
    ids = sorted(first_seen, key=lambda cid: first_seen[cid])
    index_of = {cid: i for i, cid in enumerate(ids)}

    arcs, arc_index = arc_runs(episodes)
    out_episodes = []
    for ep, arc_i in zip(episodes, arc_index):
        seen: set[int] = set()
        cast: list[int] = []
        for ch in sorted(ep["characters"], key=lambda c: c["order"]):
            ci = index_of[ch["id"]]
            if ci in seen:  # listed twice in one episode (e.g. real and illusion): keep the first
                continue
            seen.add(ci)
            cast.append(ci * 8 + classify(ch["note"]))
        out_episodes.append([ep["title"], ep.get("airdate"), arc_i, cast])

    out_characters = []
    for cid in ids:
        name_list = sorted(([n, first, count] for n, (first, count) in names[cid].items()), key=lambda x: x[1])
        out_characters.append([
            cid,
            wiki_url.get(cid),
            name_list,
            [va for va, _ in voices[cid].most_common(3)],
        ])

    return {
        "meta": {
            "generated_at": episodes_doc["meta"]["generated_at"],
            "attribution": episodes_doc["meta"]["attribution"],
            "kinds": KIND_NAMES,
            "format": {
                "arcs": "[name, first_episode, last_episode]",
                "episodes": "index i is episode i+1: [title, airdate, arc_index, cast]; cast entry = char_index*8+kind",
                "characters": "[wiki_id, wiki_url, [[display_name, first_episode, count]...], voice_actors]",
            },
        },
        "arcs": arcs,
        "episodes": out_episodes,
        "characters": out_characters,
    }


def main() -> None:
    episodes_doc = json.loads((DATA_OUT / "episodes.json").read_text(encoding="utf-8"))
    characters_doc = json.loads((DATA_OUT / "characters.json").read_text(encoding="utf-8"))
    data = compact(episodes_doc, characters_doc)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    target = PUBLIC / "data.json"
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    target.write_text(payload + "\n", encoding="utf-8")
    print(
        f"wrote {target.relative_to(ROOT)}: {len(data['episodes'])} episodes, "
        f"{len(data['characters'])} characters, {len(payload) / 1024:.0f} KiB"
    )


if __name__ == "__main__":
    main()
