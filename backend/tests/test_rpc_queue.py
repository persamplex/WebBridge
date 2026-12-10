import asyncio
from types import SimpleNamespace
from webbridge.automation import Bridge

def test_overflow_is_terminal():
    connection=object()
    queue=asyncio.Queue(maxsize=2)
    bridge=SimpleNamespace(pending={"r":("client",connection,queue)})
    for _ in range(10):
        Bridge.receive(bridge,"client",connection,{"id":"r","type":"rpc_delta","text":"snapshot"})
    Bridge.receive(bridge,"client",connection,{"id":"r","type":"rpc_result","result":"false success"})
    assert queue.qsize()==1
    assert queue.get_nowait()[0]=="error"
