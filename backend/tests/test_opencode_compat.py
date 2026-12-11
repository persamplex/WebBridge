from webbridge.opencode_compat import compact_text


def test_nested_shorter_or_mixed_fences_preserve_literal_text():
    line = "A repeated literal line that should remain exactly as written.\n"
    fence = chr(96)
    fixture = (
        fence * 4 + "markdown\r\n" + fence * 3 + "text\r\n"
        + line * 2 + fence * 3 + "\n" + "~~~\n" + line * 2
        + fence * 4 + "not-a-closer\n" + line * 2 + fence * 4 + " \n"
    )
    assert compact_text(fixture) == fixture


def test_unclosed_fence_preserves_literal_text_but_prose_still_compacts():
    line = "A repeated literal line that should remain exactly as written.\n"
    assert compact_text("~~~text\n" + line * 2 + "\n\n") == "~~~text\n" + line * 2 + "\n\n"
    assert compact_text(line * 2 + "\n\n") == line + "\n"


def test_longer_matching_closer_restores_prose_compaction():
    line = "A repeated literal line that should remain exactly as written.\n"
    fenced = "~~~text\n" + line * 2 + "~~~~\t\n"
    assert compact_text(fenced + line * 2) == fenced + line
