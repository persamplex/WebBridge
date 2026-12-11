"""Conservative, reversible prompt packing. Original API definitions remain authoritative."""
from copy import deepcopy
import re
from .json_bridge import dumps

def compact_text(text):
    # Only remove consecutive identical prose lines and excess blank lines outside fenced code.
    lines=text.splitlines(keepends=True)
    out=[]; fence=None; previous=None; blank=0
    for line in lines:
        marker=re.match(r"^[ \t]*(`{3,}|~{3,})(.*)$",line.rstrip("\r\n"))
        if fence is not None:
            out.append(line)
            if marker and marker[1][0]==fence[0] and len(marker[1])>=len(fence) and not marker[2].strip():
                fence=None;previous=None;blank=0
            continue
        if marker:
            fence=marker[1];out.append(line);previous=None;blank=0;continue
        if not line.strip():
            blank+=1
            if blank<=1:out.append(line)
            continue
        blank=0
        if line==previous and len(line.strip())>40 and not line.startswith((" ","\t")):continue
        out.append(line);previous=line
    return "".join(out)

def optimize(messages, protocol):
    packed=deepcopy(messages); cfg=deepcopy(protocol)
    for row in packed:
        if row["role"] in ("system","developer"):
            row["content"]=compact_text(row["content"])
    # Preserve complete schemas and all tools, especially execute and skill.
    for f in cfg["definitions"].values():
        if isinstance(f.get("description"),str):f["description"]=compact_text(f["description"])
    cfg["compat"]=True
    return packed,cfg

def eligible(protocol):
    return "execute" in protocol["definitions"] or "skill" in protocol["definitions"] or any(n.startswith("openchamber_") for n in protocol["definitions"])
