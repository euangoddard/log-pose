"""Offline parsing of One Piece Wiki episode wikitext.

Only the parts needed for the episode -> characters table are understood:
the {{Episode Box}} infobox, the "Characters in Order of Appearance" list,
and the arc navigation template at the foot of the page.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

CHARACTERS_HEADING = "Characters in Order of Appearance"
SKIP_NAMESPACES = ("file:", "image:", "category:", "template:")

_HEADING = re.compile(r"^(={2,6})\s*(.*?)\s*\1\s*$", re.M)
_LINK = re.compile(r"\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]")
_NOTE = re.compile(r"''\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*''|\(([^()]*)\)\s*$")
_COMMENT = re.compile(r"<!--.*?-->", re.S)
_REF = re.compile(r"<ref[^>/]*/>|<ref[^>]*>.*?</ref>", re.S | re.I)
_BR = re.compile(r"<br\s*/?>", re.I)
_TAG = re.compile(r"</?[a-z][^>]*>", re.I)


@dataclass
class Character:
    order: int
    name: str  # as displayed in the list
    page: str | None  # wiki page title, the stable character id; None if unlinked
    note: str | None  # e.g. "flashback", "K.O.", "fantasy", "silhouette"
    depth: int = 1  # list nesting level
    parent: str | None = None  # page (or name) of the enclosing list item
    group: str | None = None  # sub-heading inside the section, if any


@dataclass
class EpisodePage:
    number: int | None
    title: str | None
    kanji: str | None
    romaji: str | None
    english: str | None
    airdate: str | None  # only present on some pages; usually computed by a template
    arc: str | None
    debuts: list[str] = field(default_factory=list)  # pages listed in charDebut
    characters: list[Character] = field(default_factory=list)
    has_character_section: bool = False
    unparsed_lines: list[str] = field(default_factory=list)


def parse_episode(wikitext: str) -> EpisodePage:
    box = parse_template_params(wikitext, "Episode Box") or {}
    number = _int_or_none(clean_text(box.get("#", "")))
    characters, found, unparsed = parse_characters(wikitext)
    return EpisodePage(
        number=number,
        title=clean_text(box.get("Translation", "")) or None,
        kanji=clean_text(box.get("Kanji", "")) or None,
        romaji=clean_text(box.get("Romaji", "")) or None,
        english=clean_text(box.get("English", "")) or None,
        airdate=clean_text(box.get("Airdate", "")) or None,
        arc=parse_arc(wikitext),
        debuts=[page for page, _ in _links(box.get("charDebut", ""))],
        characters=characters,
        has_character_section=found,
        unparsed_lines=unparsed,
    )


def parse_characters(wikitext: str) -> tuple[list[Character], bool, list[str]]:
    """Return (characters, section_found, lines that looked like content but were not understood)."""
    section = _section(wikitext, CHARACTERS_HEADING)
    if section is None:
        return [], False, []

    characters: list[Character] = []
    unparsed: list[str] = []
    parents: dict[int, str] = {}  # depth -> id of the latest item at that depth
    group: str | None = None
    section = _COMMENT.sub("", section)

    for raw in section.splitlines():
        line = raw.strip()
        if not line or line in ("}}", "|}") or line.lower().replace("_", " ").startswith("{{scroll box"):
            continue
        heading = _HEADING.match(line)
        if heading:
            group = clean_text(heading.group(2)) or None
            continue
        bullet = re.match(r"^([*#:]+)\s*(.*)$", line)
        if not bullet:
            unparsed.append(line)
            continue
        depth = len(bullet.group(1))
        for name, page, note in _parse_item(bullet.group(2)):
            characters.append(
                Character(
                    order=len(characters) + 1,
                    name=name,
                    page=page,
                    note=note,
                    depth=depth,
                    parent=parents.get(depth - 1) if depth > 1 else None,
                    group=group,
                )
            )
            parents[depth] = page or name
            for deeper in [d for d in parents if d > depth]:
                del parents[deeper]
    return characters, True, unparsed


def _parse_item(text: str) -> list[tuple[str, str | None, str | None]]:
    """One list item -> one or more (display name, page, note)."""
    text = _REF.sub("", text)
    notes: list[str] = []

    def take_note(m: re.Match[str]) -> str:
        notes.append(clean_text(m.group(1) if m.group(1) is not None else m.group(2)))
        return " "

    text = _NOTE.sub(take_note, text).strip()
    note = "; ".join(n for n in notes if n) or None
    links = [(page, label) for page, label in _links(text)]

    if not links:
        # Unlinked names become ids, so make apostrophe style consistent across pages.
        name = clean_text(text).rstrip(":").strip().replace("\u2019", "'")
        return [(name, None, note)] if name else []

    # Several links joined only by separators ("[[A]] and [[B]]") are several characters;
    # otherwise the first link is the character and the rest is description.
    residue = clean_text(_LINK.sub("", text))
    if len(links) > 1 and re.fullmatch(r"[\s,&/:;]*(?:(?:and|&)[\s,&/:;]*)*", residue):
        return [(label, page, note) for page, label in links]
    page, label = links[0]
    return [(label, page, note)]


def parse_arc(wikitext: str) -> str | None:
    section = _section(wikitext, "Site Navigation")
    if not section:
        return None
    for name in re.findall(r"\{\{\s*([^|{}\n]+?)\s*(?:\||\}\})", section):
        if name.endswith("Arc"):
            return name
    return None


def parse_template_params(wikitext: str, template: str) -> dict[str, str] | None:
    """Named parameters of the first {{template ...}}, with nested markup kept raw."""
    start = re.search(r"\{\{\s*" + re.escape(template) + r"\s*(?=[|}\n])", wikitext, re.I)
    if not start:
        return None
    i = start.end()
    depth_t, depth_l = 0, 0
    parts: list[str] = []
    current: list[str] = []
    while i < len(wikitext):
        two = wikitext[i : i + 2]
        if two == "{{":
            depth_t += 1
            current.append(two)
            i += 2
            continue
        if two == "}}":
            if depth_t == 0:
                break
            depth_t -= 1
            current.append(two)
            i += 2
            continue
        if two == "[[":
            depth_l += 1
        elif two == "]]":
            depth_l = max(depth_l - 1, 0)
        if wikitext[i] == "|" and depth_t == 0 and depth_l == 0:
            parts.append("".join(current))
            current = []
            i += 1
            continue
        current.append(wikitext[i])
        i += 1
    parts.append("".join(current))

    params: dict[str, str] = {}
    for part in parts:
        if "=" in part:
            key, value = part.split("=", 1)
            params[key.strip()] = value.strip()
    return params


def clean_text(text: str) -> str:
    """Wikitext -> readable plain text (links to labels, markup and templates dropped)."""
    text = _COMMENT.sub("", text)
    text = _REF.sub("", text)
    text = _BR.sub(" ", text)
    text = _LINK.sub(lambda m: m.group(2) if m.group(2) is not None else m.group(1), text)
    prev = None
    while prev != text:  # innermost templates first
        prev = text
        text = re.sub(r"\{\{[^{}]*\}\}", "", text)
    text = _TAG.sub("", text)
    text = text.replace("'''", "").replace("''", "")
    return re.sub(r"\s+", " ", text).strip()


def normalise_page(title: str) -> str:
    title = title.split("#", 1)[0].replace("_", " ").strip()
    title = re.sub(r"\s+", " ", title)
    return title[:1].upper() + title[1:]


def _links(text: str) -> list[tuple[str, str]]:
    out = []
    for m in _LINK.finditer(text):
        target = m.group(1).strip()
        if target.lower().startswith(SKIP_NAMESPACES) or target.startswith(":"):
            continue
        page = normalise_page(target)
        if not page:
            continue
        label = clean_text(m.group(2)) if m.group(2) else page
        out.append((page, label or page))
    return out


def _section(wikitext: str, heading: str) -> str | None:
    """Body of the level-2 section with this heading, up to the next level-2 heading."""
    headings = list(_HEADING.finditer(wikitext))
    for idx, m in enumerate(headings):
        if len(m.group(1)) == 2 and clean_text(m.group(2)).lower() == heading.lower():
            end = len(wikitext)
            for later in headings[idx + 1 :]:
                if len(later.group(1)) == 2:
                    end = later.start()
                    break
            return wikitext[m.end() : end]
    return None


def _int_or_none(text: str) -> int | None:
    m = re.match(r"\d+", text)
    return int(m.group()) if m else None
