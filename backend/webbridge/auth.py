"""Persistent signed administrator sessions; separate API credentials."""
import hashlib
import hmac
import secrets
import time
from collections import defaultdict,deque

from fastapi import Header, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from .security import matches,digest_key

class Login(BaseModel):
    password: str = Field(min_length=1,max_length=512)

class AdminAuth:
    cookie="wb_session"
    lifetime=30*24*60*60
    def __init__(self,app,settings):
        self.secret=settings.admin_token
        self.attempts=defaultdict(deque)
        self.register(app)

    def issue(self):
        body=f"{int(time.time())+self.lifetime}.{secrets.token_urlsafe(16)}"
        return body+"."+hmac.new(self.secret.encode(),body.encode(),hashlib.sha256).hexdigest()

    def valid(self,token):
        if not token or len(token)>250:return False
        try:
            body,signature=token.rsplit(".",1)
            expiry=int(body.split(".",1)[0])
            return expiry>=time.time() and expiry<=time.time()+self.lifetime+60 and matches(signature,hmac.new(self.secret.encode(),body.encode(),hashlib.sha256).hexdigest())
        except (ValueError,TypeError):
            return False

    async def require(self,request:Request,authorization:str=Header(default="")):
        if matches(authorization,"Bearer "+self.secret): return
        if not self.valid(request.cookies.get(self.cookie)):
            raise HTTPException(401,"Sign in to your WebBridge workspace",headers={"WWW-Authenticate":"Bearer"})
        if request.method not in {"GET","HEAD","OPTIONS"}:
            origin=request.headers.get("origin","")
            expected=f"{request.url.scheme}://{request.headers.get('host','')}"
            if origin!=expected: raise HTTPException(403,"Cross-origin request rejected")

    def register(self,app):
        @app.post("/api/auth/login")
        async def login(data:Login,request:Request,response:Response):
            ip=request.client.host if request.client else "unknown"
            timestamp=time.monotonic()
            if len(self.attempts)>5000:
                for k in list(self.attempts):
                    if not self.attempts[k] or timestamp-self.attempts[k][-1]>600:self.attempts.pop(k,None)
            q=self.attempts[ip]
            while q and timestamp-q[0]>300:q.popleft()
            if len(q)>=8:raise HTTPException(429,"Too many sign-in attempts. Try again in five minutes.")
            if not matches(data.password,self.secret):
                q.append(timestamp);raise HTTPException(401,"Incorrect administrator password")
            self.attempts.pop(ip,None)
            response.set_cookie(self.cookie,self.issue(),max_age=self.lifetime,httponly=True,secure=request.url.scheme=="https",samesite="strict",path=request.scope.get("root_path") or "/")
            response.headers["Cache-Control"]="no-store"
            return {"authenticated":True}

        @app.get("/api/auth/session")
        async def session(request:Request):
            return {"authenticated":self.valid(request.cookies.get(self.cookie))}

        @app.post("/api/auth/logout")
        async def logout(request:Request,response:Response):
            response.delete_cookie(self.cookie,path=request.scope.get("root_path") or "/",samesite="strict",secure=request.url.scheme=="https",httponly=True)
            return {"authenticated":False}
