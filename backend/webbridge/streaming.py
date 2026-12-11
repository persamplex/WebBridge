"""Append-only SSE adapter for live DOM snapshots."""
import re

# DOM renderers close inline formatting, links and fences on every snapshot.
# Those closing delimiters may move as the last element grows.

_TAIL_FENCE = re.compile(r"\n`{3,}$")
_TAIL_INLINE = re.compile(r"(?:\*{1,3}|_{1,3}|~{2}|`+)$")


def live_prefix(value: str) -> str:
    end = value
    while end:
        # The old unanchored regex rescanned every link opener on long lines.
        boundary = len(end) - int(end.endswith("\n"))
        line_start = end.rfind("\n", 0, boundary) + 1
        link_start = end.find("](", line_start, boundary) if end[boundary-1:boundary] == ")" else -1
        trimmed = end[:link_start] + end[boundary:] if link_start >= 0 else end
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
    def __init__(self, stability=0, markdown=True, confirm_first=True):
        self.sent = ""
        self.stability = stability
        self.markdown = markdown
        self.confirm_first = confirm_first
        self.previous = ""

    def update(self, snapshot: str, final: bool = False) -> str:
        value = snapshot if final or not self.markdown else live_prefix(snapshot)
        if not final and self.stability:
            common=0
            if not self.previous and not self.confirm_first:
                common=len(value)
            else:
                for a,b in zip(value,self.previous):
                    if a!=b:break
                    common+=1
            self.previous=value
            value=value[:min(common,max(0,len(value)-self.stability))]
        if not value.startswith(self.sent):
            if final:
                raise ValueError("Website revised already-streamed text")
            return ""
        delta = value[len(self.sent):]
        self.sent = value
        return delta

def structured_text_prefix(snapshot):
    """Only expose the leading text content field, never raw tool JSON."""
    import json
    match=re.match(r'^\s*(?:```(?:json)?\s*)?\{\s*"content"\s*:\s*"',snapshot)
    if not match:return ""
    raw=snapshot[match.end():]
    out=[]
    i=0
    while i<len(raw):
        c=raw[i]
        if c=='"':break
        if c=='\\':
            size=6 if raw[i:i+2]=='\\u' else 2
            if i+size>len(raw):break
            try:c=json.loads('"'+raw[i:i+size]+'"')
            except ValueError:break
            if 0xD800<=ord(c)<=0xDBFF:
                # A JSON escaped non-BMP character arrives as two UTF-16 halves.
                if i+12>len(raw) or raw[i+6:i+8]!=r"\u":break
                try:c=json.loads('"'+raw[i:i+12]+'"')
                except ValueError:break
                size=12
            if any(0xD800<=ord(x)<=0xDFFF for x in c):break
            i+=size
        else:
            if ord(c)<32:break
            i+=1
        out.append(c)
    return "".join(out)

def classify_stream(snapshot):
    """Classify a snapshot without exposing a JSON envelope or tool arguments."""
    value=snapshot.lstrip("\ufeff \t\r\n")
    if not value:return "empty",""
    # A renderer may expose a literal tool language label as plain text.
    # Do not publish it (including an incomplete label) as user content.
    from .json_bridge import literal_intent
    if literal_intent(value) or "wb-tool".startswith(value) or value.startswith("wb-tool-"):return "structured_pending",""
    prefix=structured_text_prefix(value)
    if prefix:return "json_content",prefix
    if value.startswith(("{","[","`","~~~")):return "structured_pending",""
    # Plain-text fallback: never stream an embedded protocol object or fenced tool code.
    boundary=re.search(r'(?m)^\s*(?:```|~~~)|\{\s*"(?:content|tool_calls|function|choices)"\s*:|(?im:^\s*\*\*Tool calls\*\*)',value)
    if boundary:
        return "plain_prefix",snapshot[:len(snapshot)-len(value)+boundary.start()].rstrip()
    # Do not publish a potential partial JSON opener.
    return "plain_text",snapshot
