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
