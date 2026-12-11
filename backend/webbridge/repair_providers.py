"""Admin-managed external providers; credentials never returned by API.
Web-configured URLs use pinned public DNS results and verified TLS, no redirects.
Legacy server-managed providers retain their existing private-network support.
"""
import json,os,ipaddress,socket,ssl,http.client,tempfile,re
from pathlib import Path
from urllib.parse import urlsplit
from fastapi import HTTPException

def path():
    return Path(os.environ.get("WEBBRIDGE_MANAGED_REPAIR_PROVIDERS","/data/repair-providers-managed.json"))

def load():
    p=path()
    try:obj=json.loads(p.read_text())
    except FileNotFoundError:return {}
    if not isinstance(obj,dict):raise ValueError("Invalid managed provider configuration")
    return obj

def validate(data,old=None):
    if not isinstance(data,dict):raise HTTPException(422,"Invalid provider")
    name=data.get("name");url=data.get("url");model=data.get("model");token=data.get("token")
    if not isinstance(name,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}",name):raise HTTPException(422,"Provider name: use 1–64 letters, numbers, underscores or hyphens")
    try:
        u=urlsplit(url)
        if not isinstance(url,str) or len(url)>2048 or u.scheme!="https" or not u.hostname or u.username or u.password or u.fragment or u.query or u.port not in (443,None) or not u.path or any(ord(c)<33 for c in url):raise ValueError()
    except (ValueError,TypeError):raise HTTPException(422,"Use a public HTTPS chat-completions endpoint on port 443, without query or credentials")
    if not isinstance(model,str) or not 1<=len(model)<=200 or any(ord(c)<32 for c in model):raise HTTPException(422,"Specify the provider model")
    if token is None:token=(old or {}).get("token","")
    if not isinstance(token,str) or len(token)>4096 or any(ord(c)<32 or ord(c)>126 for c in token):raise HTTPException(422,"Invalid provider API key")
    budget=data.get("context_chars",50000)
    if type(budget) is not int or not 2048<=budget<=200000:raise HTTPException(422,"Context budget must be 2048–200000 characters")
    return name,{"url":url,"model":model,"token":token,"context_chars":budget,"managed":True}

def save(records):
    p=path();p.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=".repair-providers-",dir=p.parent)
    try:
        with os.fdopen(fd,"w") as f:
            os.fchmod(f.fileno(),0o600);json.dump(records,f);f.flush();os.fsync(f.fileno())
        os.replace(tmp,p)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

def resolve_public(host):
    addresses=list(dict.fromkeys(x[4][0] for x in socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)))
    if not addresses or any(not ipaddress.ip_address(x).is_global or ipaddress.ip_address(x).is_multicast for x in addresses):
        raise ValueError("Provider resolves to nonpublic address")
    return addresses[0]

class PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self,host,ip):
        super().__init__(host,443,timeout=40,context=ssl.create_default_context());self.ip=ip
    def connect(self):
        raw=socket.create_connection((self.ip,443),self.timeout)
        try:self.sock=self._context.wrap_socket(raw,server_hostname=self.host)
        except BaseException:raw.close();raise

def complete(config,body,headers):
    u=urlsplit(config["url"]);ip=resolve_public(u.hostname)
    conn=PinnedHTTPS(u.hostname,ip)
    try:
        conn.request("POST",u.path,body=json.dumps(body).encode(),headers=headers)
        response=conn.getresponse()
        if response.status!=200:raise HTTPException(502,"Provider HTTP "+str(response.status))
        raw=response.read(262145)
        if len(raw)>262144:raise ValueError("Provider response too large")
        return json.loads(raw)
    finally:conn.close()

def public_records():
    return [{"name":name,"url":c["url"],"model":c["model"],"context_chars":c.get("context_chars",50000),"has_token":bool(c.get("token"))} for name,c in load().items()]
