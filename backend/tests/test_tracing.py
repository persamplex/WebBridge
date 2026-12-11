import asyncio
from webbridge.tracing import trace_context,context_for,event_context
from webbridge.topology import normalize

def test_concurrent_traces():
    p=normalize({"name":"site","client_id":"device","profile":"profile","url":"https://example.test/","variants":{"fast":{}}},migrating=True)
    async def work(trace):
        token=trace_context.set(context_for(trace,{**p,"destination_id":"site/fast"}))
        try:
            await asyncio.sleep(.01)
            row=event_context("rpc-child")
            assert row["trace_id"]==trace
            assert row["device_id"]=="device"
            assert row["model_id"]==p["variants"]["fast"]["model_id"]
            assert "url" not in row
        finally:trace_context.reset(token)
    async def run():
        await asyncio.gather(work("api-1"),work("api-2"))
        assert event_context("standalone")=={"trace_id":"standalone"}
    asyncio.run(run())
