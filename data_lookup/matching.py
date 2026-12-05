"""Matching wiki data to TVmaze data: episode pairing and character-name matching."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher

TITLE_OK = 0.6  # similarity at or above which two episode titles are taken to agree
NAME_FUZZY = 0.85
PAIRING_WINDOW = 3  # how far from the positional guess to look for a better title match


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.lower().replace("’", "'")
    text = re.sub(r"[^a-z0-9']+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def title_similarity(a: str | None, b: str | None) -> float:
    if not a or not b:
        return 0.0
    na, nb = normalise(a), normalise(b)
    if not na or not nb:
        return 0.0
    ratio = SequenceMatcher(None, na, nb).ratio()
    ta, tb = set(na.split()), set(nb.split())
    jaccard = len(ta & tb) / len(ta | tb)
    return max(ratio, jaccard)


@dataclass
class Pairing:
    tvmaze_index: int  # index into the list of regular TVmaze episodes
    method: str  # "position", "title" (offset from position) or "position-unverified"
    similarity: float


def pair_episode(number: int, wiki_title: str | None, tv_titles: list[str]) -> Pairing | None:
    """Pair wiki episode `number` with a TVmaze regular episode.

    TVmaze has no absolute episode number for this show (seasons are years), so the
    guess is position (episode N is the Nth regular episode by air date), checked
    against the title. If the title disagrees, a nearby episode with a matching
    title wins; if none matches, the positional guess is kept and flagged.
    """
    guess = number - 1
    if not 0 <= guess < len(tv_titles):
        return None
    if wiki_title is None:
        return Pairing(guess, "position-unverified", 0.0)
    at_guess = title_similarity(wiki_title, tv_titles[guess])
    if at_guess >= TITLE_OK:
        return Pairing(guess, "position", at_guess)
    best = max(
        (i for i in range(guess - PAIRING_WINDOW, guess + PAIRING_WINDOW + 1) if 0 <= i < len(tv_titles)),
        key=lambda i: title_similarity(wiki_title, tv_titles[i]),
    )
    best_sim = title_similarity(wiki_title, tv_titles[best])
    if best_sim >= TITLE_OK:
        return Pairing(best, "title", best_sim)
    return Pairing(guess, "position-unverified", at_guess)


def name_match(wiki_names: list[str], tvmaze_name: str) -> str | None:
    """How a TVmaze character name matches any of a wiki character's names.

    Returns "exact", "token-subset" or "fuzzy", or None for no match.
    `wiki_names` should include the display name and page title (and the last part
    of a sub-page title such as "Vegapunk/Atlas").
    """
    tv = normalise(tvmaze_name)
    if not tv:
        return None
    candidates = [normalise(n) for n in wiki_names if n]
    candidates = [c for c in candidates if c]
    if tv in candidates:
        return "exact"
    tv_tokens = set(tv.split())
    for c in candidates:
        c_tokens = set(c.split())
        shorter, longer = sorted((tv_tokens, c_tokens), key=len)
        # A one-token subset must be a substantial word, not "d" or "the".
        if shorter <= longer and (len(shorter) > 1 or len(next(iter(shorter))) >= 4):
            return "token-subset"
    if any(SequenceMatcher(None, tv, c).ratio() >= NAME_FUZZY for c in candidates):
        return "fuzzy"
    return None


def wiki_name_variants(name: str, page: str | None) -> list[str]:
    names = [name]
    if page:
        names.append(page)
        names.append(re.sub(r"\s*\([^)]*\)$", "", page))  # "Shiro (Sailor)" -> "Shiro"
        if "/" in page:
            names.append(page.rsplit("/", 1)[1])
    return list(dict.fromkeys(names))
