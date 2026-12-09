"""Append-only SSE adapter for live DOM snapshots."""
import re

# DOM renderers close inline formatting, links and fences on every snapshot.
# Those closing delimiters may move as the last element grows.
_TAIL_LINK = re.compile(r"\]\([^\n]*\)$")
_TAIL_FENCE = re.compile(r"\n`{3,}$")
_TAIL_INLINE = re.compile(r"(?:\*{1,3}|_{1,3}|~{2}|`+)$")


def live_prefix(value: str) -> str:
    end = value
    while end:
        trimmed = _TAIL_LINK.sub("", end)
        trimmed = _TAIL_FENCE.sub("", trimmed)
        trimmed = _TAIL_INLINE.sub("", trimmed)
        if trimmed == end:
            break
        end = trimmed
    return end


class AppendOnly:
    """Emit new content immediately; retain only a potentially moving suffix.

    If a website revises already published content, wait for its next snapshot.
    A final incompatible revision is an explicit error, never a duplicate or
    silently truncated successful response.
    """
    def __init__(self):
        self.sent = ""

    def update(self, snapshot: str, final: bool = False) -> str:
        value = snapshot if final else live_prefix(snapshot)
        if not value.startswith(self.sent):
            if final:
                raise ValueError("Website revised already-streamed text")
            return ""
        delta = value[len(self.sent):]
        self.sent = value
        return delta
