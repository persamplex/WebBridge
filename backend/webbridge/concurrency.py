"""Bounded conversation concurrency with exclusive configuration operations."""
import asyncio
from collections import defaultdict
from contextlib import asynccontextmanager

class ModelGate:
    def __init__(self):
        self.condition=asyncio.Condition()
        self.readers=0
        self.writer=False
        self.waiting_writers=0

    def locked(self):
        return bool(self.readers or self.writer or self.waiting_writers)

    async def __aenter__(self):
        async with self.condition:
            self.waiting_writers+=1
            try:
                await self.condition.wait_for(lambda:not self.writer and not self.readers)
                self.writer=True
            finally:
                self.waiting_writers-=1
                self.condition.notify_all()
        return self

    async def __aexit__(self,*exc):
        async with self.condition:
            self.writer=False
            self.condition.notify_all()

    @asynccontextmanager
    async def shared(self):
        async with self.condition:
            await self.condition.wait_for(lambda:not self.writer and not self.waiting_writers)
            self.readers+=1
        try:
            yield
        finally:
            async with self.condition:
                self.readers-=1
                self.condition.notify_all()

class FairSlots:
    """Bounded site slots; equal priority is FIFO, older waits gain priority."""
    def __init__(self, limit):
        self.limit=limit
        self.active=0
        self.exclusive=False
        self.waiters=[]
        self.condition=asyncio.Condition()
        self.sequence=0

    def locked(self):
        return self.exclusive or self.active>=self.limit or bool(self.waiters)

    @asynccontextmanager
    async def acquire(self,priority=50,aging=5,exclusive=False):
        async with self.condition:
            clock=asyncio.get_running_loop().time
            self.sequence+=1
            ticket=(priority,clock(),self.sequence,max(1,aging))
            self.waiters.append(ticket)
            def first():
                now=clock()
                return min(self.waiters,key=lambda w:(w[0]-int((now-w[1])/w[3]),w[2]))==ticket
            try:
                await self.condition.wait_for(lambda:not self.exclusive and self.active<self.limit and (not exclusive or self.active==0) and first())
                self.active+=1
                self.exclusive=exclusive
            finally:
                self.waiters.remove(ticket)
                self.condition.notify_all()
        try:
            yield
        finally:
            async with self.condition:
                self.active-=1
                if exclusive:self.exclusive=False
                self.condition.notify_all()

class ConversationScheduler:
    def __init__(self, limit=2):
        self.limit=limit
        self.slots={}
        self.conversations={}

    def busy(self, gate, site, key):
        slot=self.slots.get(site)
        return gate.writer or bool(gate.waiting_writers) or bool(slot and slot.locked()) or key in self.conversations

    @asynccontextmanager
    async def run(self, gate, site, key, priority=50, aging=5,exclusive=False):
        lock,users=self.conversations.get(key,(asyncio.Lock(),0))
        self.conversations[key]=(lock,users+1)
        try:
            async with lock:
                slot=self.slots.setdefault(site,FairSlots(self.limit))
                try:
                    async with slot.acquire(priority,aging,exclusive), gate.shared():
                        yield
                finally:
                    if not slot.active and not slot.waiters and self.slots.get(site) is slot:
                        self.slots.pop(site,None)
        finally:
            _,users=self.conversations[key]
            if users==1:self.conversations.pop(key,None)
            else:self.conversations[key]=(lock,users-1)
