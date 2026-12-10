"""Process-local admission control. Track HTTP until the final SSE frame is sent."""
from starlette.responses import JSONResponse

class Drain:
    def __init__(self):
        self.draining=False
        self.active=0

    def begin(self):
        self.draining=True

    def cancel(self):
        self.draining=False

    def status(self,bridge,studio):
        rpc=len(bridge.pending)
        tasks=sum(not task.done() for task in studio.tasks)
        # Browser-local validation can span multiple separate Studio requests.
        validations=len(studio.validations)
        return {"draining":self.draining,"active_requests":self.active,
                "active_rpc":rpc,"studio_tasks":tasks,"studio_validations":validations,
                "safe_to_restart":self.draining and not (self.active or rpc or tasks or validations)}

class DrainMiddleware:
    def __init__(self,app,gate):
        self.app=app
        self.gate=gate

    async def __call__(self,scope,receive,send):
        if scope["type"]!="http":
            return await self.app(scope,receive,send)
        path=scope.get("path","")
        root=scope.get("root_path","")
        if root and path.startswith(root+"/"):path=path[len(root):]
        method=scope.get("method","GET")
        tracked=(path.startswith("/v1/") and method not in ("GET","HEAD","OPTIONS")) or (path.startswith("/api/") and not path.startswith("/api/maintenance/") and method not in ("GET","HEAD","OPTIONS"))
        if not tracked:return await self.app(scope,receive,send)
        if self.gate.draining:
            message="WebBridge is draining active requests for maintenance. This request was not submitted. Retry after the server is available."
            response=JSONResponse({"error":{"message":message,"type":"server_error","code":"server_draining","param":None},"detail":message},status_code=503,headers={"Retry-After":"10","Cache-Control":"no-store"})
            return await response(scope,receive,send)
        self.gate.active+=1
        try:
            return await self.app(scope,receive,send)
        finally:
            self.gate.active-=1
