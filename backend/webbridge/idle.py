"""Public, deterministic idle-page targets; no credentials or account snapshots."""
from urllib.parse import urlsplit
from collections import defaultdict
import hashlib,json
from .providers import visible_models, destination, split_model

def idle_targets(models,client_id,eligible=None):
    """Prepare a home page for a validated execution destination, not a draft container.
    One deterministic representative per profile/home, with a fingerprint of mappings.
    """
    grouped=defaultdict(list)
    for profile in models:
        if profile.get("client_id")!=client_id or profile.get("account_profile"):continue
        names=list(visible_models(profile,[])) if profile.get("name") else ([None] if profile.get("status")=="ready" else [])
        # Prefer the legacy mapping if independently validated, otherwise use the
        # validated variant's effective session and mappings.
        seen=set()
        for name in names:
            m=destination(profile,name) if name is not None else profile
            if eligible is not None and not eligible(m):continue
            session=m.get("session") or {}
            if session.get("strategy") in ("private","button","current"):continue
            try:
                u=urlsplit(m["url"]);origin=f"{u.scheme}://{u.netloc}"
                home=session.get("home_url") or origin+"/";h=urlsplit(home)
                if u.scheme not in ("http","https") or not u.hostname or u.username or u.password or h.username or h.password or (h.scheme,h.netloc)!=(u.scheme,u.netloc):continue
                if not m.get("profile") or not {"input","response"}<=m.get("elements",{}).keys():continue
                if home in seen:continue
                seen.add(home)
                version=m.get("version",0)
                if name is not None and split_model(name)[1] is not None:
                    # Existing extension keys include version; invalidate a spare
                    # when the selected variant or its captured mappings change.
                    version=hashlib.sha256(json.dumps([version,name,m["elements"],session],sort_keys=True).encode()).hexdigest()[:24]
                grouped[origin].append({"url":m["url"],"home_url":home,"profile":m["profile"],"version":version,"elements":m["elements"],"session":session or {"home_url":home}})
            except (KeyError,ValueError,TypeError):continue
    return [t for origin in sorted(grouped) for t in sorted(grouped[origin],key=lambda t:(t["profile"],t["home_url"]))]
