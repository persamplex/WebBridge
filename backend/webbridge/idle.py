"""Public, deterministic idle-page targets; no credentials or account snapshots."""
from urllib.parse import urlsplit
from collections import defaultdict

def idle_targets(models,client_id):
    grouped=defaultdict(list)
    for m in models:
        if m.get("client_id")!=client_id or m.get("status")!="ready" or m.get("account_profile"):continue
        session=m.get("session") or {}
        # A normal home page cannot establish a private or button-driven session.
        if session.get("strategy") in ("private","button","current"):continue
        try:
            u=urlsplit(m["url"]); origin=f"{u.scheme}://{u.netloc}"
            home=session.get("home_url") or origin+"/";h=urlsplit(home)
            if u.scheme not in ("http","https") or not u.hostname or u.username or u.password or h.username or h.password or (h.scheme,h.netloc)!=(u.scheme,u.netloc):continue
            if not m.get("profile") or not {"input","response"}<=m.get("elements",{}).keys():continue
            grouped[origin].append({"url":m["url"],"home_url":home,"profile":m["profile"],"version":m.get("version",0),"elements":m["elements"],"session":session or {"home_url":home}})
        except (KeyError,ValueError,TypeError):continue
    return [t for origin in sorted(grouped) for t in sorted(grouped[origin],key=lambda t:(t["profile"],t["home_url"]))]
