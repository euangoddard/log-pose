from data_lookup.matching import name_match, pair_episode, title_similarity, wiki_name_variants


def test_name_match_levels():
    assert name_match(["Rob Lucci"], "Rob Lucci") == "exact"
    assert name_match(wiki_name_variants("Monkey D. Luffy", "Monkey D. Luffy"), "Luffy") == "token-subset"
    assert name_match(wiki_name_variants("Atlas", "Vegapunk/Atlas"), "Atlas") == "exact"
    assert name_match(["Trafalgar D. Water Law"], "Trafalgar D Water Law") == "exact"
    assert name_match(["Portgas D. Ace"], "Portgaz D. Ace") == "fuzzy"
    assert name_match(["Borsalino"], "Kizaru") is None
    assert name_match(["Monkey D. Luffy"], "D") is None  # short tokens are not evidence


def test_title_similarity_ignores_markup_noise():
    assert title_similarity("Powers on a Different Level! Luffy vs. Lucci!", "Powers on a Different Level! Luffy vs. Lucci!") == 1.0
    assert title_similarity("Stolen Freedom!", "Something else entirely") < 0.6


def test_pairing_by_position_then_title():
    tv = ["A first title", "Second episode here", "The third one", "Fourth episode title"]
    assert pair_episode(2, "Second episode here", tv).method == "position"
    drifted = pair_episode(2, "The third one", tv)
    assert (drifted.tvmaze_index, drifted.method) == (2, "title")
    unverified = pair_episode(2, "Completely unrelated words", tv)
    assert (unverified.tvmaze_index, unverified.method) == (1, "position-unverified")
    assert pair_episode(9, "x", tv) is None
