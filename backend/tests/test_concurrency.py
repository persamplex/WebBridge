import asyncio
from webbridge.concurrency import ConversationScheduler, ModelGate

def test_independent_conversations_and_exclusive_edit():
    async def scenario():
        scheduler=ConversationScheduler(2);gate=ModelGate()
        release=asyncio.Event(); first=asyncio.Event(); second=asyncio.Event()
        same=asyncio.Event(); third=asyncio.Event(); edit=asyncio.Event()
        async def run(key,entered):
            async with scheduler.run(gate,"site",key):
                entered.set()
                await release.wait()
        async def writer():
            async with gate:edit.set()
        a=asyncio.create_task(run("parent",first))
        await asyncio.wait_for(first.wait(),1)
        b=asyncio.create_task(run("subagent",second))
        await asyncio.wait_for(second.wait(),1)
        c=asyncio.create_task(run("parent",same))
        d=asyncio.create_task(run("third",third))
        e=asyncio.create_task(writer())
        await asyncio.sleep(.01)
        assert not same.is_set() and not third.is_set() and not edit.is_set()
        assert gate.locked()
        release.set()
        await asyncio.wait_for(asyncio.gather(a,b,c,d,e),1)
        assert edit.is_set() and not gate.locked() and not scheduler.conversations
    asyncio.run(scenario())

def test_cancelled_waiter_releases_conversation_reference():
    async def scenario():
        scheduler=ConversationScheduler(1);gate=ModelGate()
        async with scheduler.run(gate,"site","a"):
            async def waiting():
                async with scheduler.run(gate,"site","a"):pass
            task=asyncio.create_task(waiting())
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)
            assert scheduler.conversations["a"][1]==1
        assert not scheduler.conversations and not gate.locked()
    asyncio.run(scenario())
