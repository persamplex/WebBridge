import pytest
from webbridge.streaming import AppendOnly

def test_live_bold_and_code():
    s=AppendOnly()
    assert s.update("**Hel**")=="**Hel"
    assert s.update("**Hello**")=="lo"
    assert s.update("**Hello**\n\n```py\nprint(1)\n```")=="**\n\n```py\nprint(1)"
    assert s.update("**Hello**\n\n```py\nprint(1)\nprint(2)\n```")=="\nprint(2)"
    assert s.update("**Hello**\n\n```py\nprint(1)\nprint(2)\n```",True)=="\n```"

def test_live_plain_and_revision():
    s=AppendOnly()
    assert s.update("Hello")=="Hello"
    assert s.update("Hello world")==" world"
    assert s.update("Revised")==""
    with pytest.raises(ValueError):s.update("Revised",True)

def test_live_link():
    s=AppendOnly()
    assert s.update("[Hel](https://example.com)")=="[Hel"
    assert s.update("[Hello](https://example.com)")=="lo"
    assert s.update("[Hello](https://example.com)",True)=="](https://example.com)"

def test_link_prefix_matches_previous_semantics():
    import re
    from webbridge.streaming import live_prefix
    old = re.compile(r"\]\([^\n]*\)$")
    for value in ["[a](b)", "[a](b) [c](d)", "[a](b) tail", "first\n[a](b)", "]("*10000+"x", "]("*10000+")"]:
        assert live_prefix(value)==old.sub("",value)

def test_structured_unicode_prefix():
    from webbridge.streaming import structured_text_prefix
    assert structured_text_prefix(r'{"content":"hi \ud83d') == "hi "
    assert structured_text_prefix(r'{"content":"hi \ud83d\ude00 there"}') == "hi 😀 there"
    assert structured_text_prefix(r'{"content":"hi \ud83d\u0041"}') == "hi "
