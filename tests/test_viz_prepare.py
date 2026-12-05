import pytest

from viz.prepare import DEPICTION, FANTASY, FLASHBACK, OBSCURED, PRESENT, arc_runs, classify, compact


@pytest.mark.parametrize(
    "note, kind",
    [
        (None, PRESENT),
        ("K.O.", PRESENT),
        ("in Nami's body", PRESENT),
        ("in Sanji's body, after back to his body", PRESENT),  # "back" inside a phrase isn't obscured
        ("flashback", FLASHBACK),
        ("flashback & fantasy", FLASHBACK),
        ("fantasy", FANTASY),
        ("imagination", FANTASY),
        ("wanted poster", DEPICTION),
        ("newspaper image", DEPICTION),
        ("silhouette", OBSCURED),
        ("flashback; silhouette", OBSCURED),  # obscured wins: it decides whether identity shows
        ("image; shadowed", OBSCURED),
        ("voice in Den Den Mushi", OBSCURED),
        ("back", OBSCURED),
    ],
)
def test_classify(note, kind):
    assert classify(note) == kind


def test_arc_runs_normalise_and_split():
    eps = [
        {"episode": 1, "arc": "Post-Arabasta Arc"},
        {"episode": 2, "arc": "Post-Alabasta Arc"},
        {"episode": 3, "arc": None},
        {"episode": 4, "arc": "Post-Arabasta Arc"},
    ]
    runs, index = arc_runs(eps)
    assert runs == [["Post-Arabasta Arc", 1, 2], ["Filler / specials", 3, 3], ["Post-Arabasta Arc", 4, 4]]
    assert index == [0, 0, 1, 2]


def _ch(order, cid, name, note=None, va=None):
    return {
        "order": order,
        "id": cid,
        "name": name,
        "note": note,
        "tvmaze": [{"voice_actor": va}] if va else [],
    }


def test_compact_orders_characters_and_tracks_name_first_use():
    episodes_doc = {
        "meta": {"generated_at": "t", "attribution": "a"},
        "episodes": [
            {"episode": 1, "title": "One", "airdate": "x", "arc": "A",
             "characters": [_ch(1, "Crocodile", "Mr. 0", "silhouette"), _ch(2, "Luffy", "Luffy", va="V")]},
            {"episode": 2, "title": "Two", "airdate": "y", "arc": "A",
             "characters": [_ch(1, "Luffy", "Luffy"), _ch(2, "Crocodile", "Crocodile")]},
        ],
    }
    characters_doc = {"characters": [{"id": "Luffy", "wiki_url": "u"}, {"id": "Crocodile", "wiki_url": None}]}
    data = compact(episodes_doc, characters_doc)
    assert [c[0] for c in data["characters"]] == ["Crocodile", "Luffy"]
    assert data["characters"][0][2] == [["Mr. 0", 1, 1], ["Crocodile", 2, 1]]
    assert data["characters"][1][3] == ["V"]
    assert data["episodes"][0][3] == [0 * 8 + OBSCURED, 1 * 8 + PRESENT]
    assert data["arcs"] == [["A", 1, 2]]


def test_compact_rejects_gaps():
    doc = {"meta": {"generated_at": "t", "attribution": "a"},
           "episodes": [{"episode": 2, "title": "", "airdate": None, "arc": None, "characters": []}]}
    with pytest.raises(ValueError):
        compact(doc, {"characters": []})
