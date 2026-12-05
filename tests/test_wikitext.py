from pathlib import Path

from data_lookup.wikitext import clean_text, parse_characters, parse_episode, parse_template_params

FIXTURES = Path(__file__).parent / "fixtures"


def load(n: int) -> str:
    return (FIXTURES / f"Episode_{n}.wikitext").read_text(encoding="utf-8")


def test_episode_1_infobox_and_characters():
    page = parse_episode(load(1))
    assert page.number == 1
    assert page.title == "I'm Luffy! The Man Who Will Become the Pirate King!"
    assert page.arc == "Romance Dawn Arc"
    assert page.has_character_section
    assert [c.page for c in page.characters] == [
        "Shiro (Sailor)", "Tomeo", "Nami", "Alvida", "Koby", "Heppoko",
        "Peppoko", "Poppoko", "Monkey D. Luffy", "Roronoa Zoro",
    ]
    assert page.characters[0].name == "Shiro"  # piped label kept as display name
    assert "Shiro (Sailor)" in page.debuts
    assert page.unparsed_lines == []


def test_episode_500_notes_and_unlinked():
    page = parse_episode(load(500))
    assert page.title == "Stolen Freedom! The Nobles' Trap Draws Near the Three Brothers"
    by_name = {c.name: c for c in page.characters}
    assert by_name["Porchemy"].note == "flashback"
    assert by_name["Goa King"].page is None
    assert page.debuts == ["Sterry"]
    assert page.arc == "Post-War Arc"


def test_episode_1100_subpages_and_notes():
    page = parse_episode(load(1100))
    assert len(page.characters) == 33
    atlas = page.characters[2]
    assert (atlas.name, atlas.page, atlas.note) == ("Atlas", "Vegapunk/Atlas", "K.O.")
    assert [c.order for c in page.characters] == list(range(1, 34))
    assert page.arc == "Egghead Arc"


def test_missing_section():
    chars, found, _ = parse_characters("==Short Summary==\nText\n")
    assert (chars, found) == ([], False)


def test_nesting_groups_files_and_multi_links():
    text = """==Characters in Order of Appearance==
===Flashback===
*[[File:Thing.png]] [[Straw Hat Pirates]]
**[[Nami]] ''(flashback)''
**[[Usopp]] and [[Sanji]]
*[[Smoker]] (cover)<ref>note</ref>
*[[Monkey D. Garp]], father of [[Monkey D. Dragon]]
==Anime Notes==
*[[Not A Character]]
"""
    chars, found, unparsed = parse_characters(text)
    assert found and unparsed == []
    assert [(c.page, c.depth, c.parent, c.note) for c in chars] == [
        ("Straw Hat Pirates", 1, None, None),
        ("Nami", 2, "Straw Hat Pirates", "flashback"),
        ("Usopp", 2, "Straw Hat Pirates", None),
        ("Sanji", 2, "Straw Hat Pirates", None),
        ("Smoker", 1, None, "cover"),
        ("Monkey D. Garp", 1, None, None),
    ]
    assert all(c.group == "Flashback" for c in chars)


def test_template_params_respect_nesting():
    params = parse_template_params("{{Episode Box\n| a = [[X|Y]] {{T|1}}\n| b = 2\n}}", "Episode Box")
    assert params == {"a": "[[X|Y]] {{T|1}}", "b": "2"}


def test_clean_text():
    assert clean_text("'''Bold''' [[A|b]]<br/>{{Nihongo|x|y}} c<ref>r</ref>") == "Bold b c"


def test_scroll_box_variants_and_apostrophes():
    chars, _, unparsed = parse_characters("==Characters in Order of Appearance==\n{{Scroll_Box|\n*Kitton\u2019s grandfather\n}}\n")
    assert unparsed == []
    assert chars[0].name == "Kitton's grandfather"
