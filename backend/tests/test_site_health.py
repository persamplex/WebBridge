import asyncio
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest
from pydantic import ValidationError
from webbridge.automation import RuleConfig
from webbridge.smart_engine import Engine, EngineConfig

def model():
    return dict(name="site",profile="fixture-profile",client_id="browser",url="https://fixture.test/",version=1,status="ready",elements={})

def test_defaults_and_per_site_overrides():
    m=model();e=Engine(SimpleNamespace())
    assert e.effective_site_health(m) is None
    e.config=EngineConfig(health_monitor=True,health_interval_seconds=45,health_timeout_seconds=8)
    config=e.effective_site_health(m)
    assert config["site_health"]["interval_seconds"]==45
    assert config["site_health"]["timeout_seconds"]==8
    m["fallback"]={"site_health":{"enabled":False}}
    assert e.effective_site_health(m) is None
    assert e.effective_site_health(m,force=True)["site_health"]["enabled"] is True
    e.config=EngineConfig()
    m["fallback"]={"site_health":{"enabled":True,"interval_seconds":75,"timeout_seconds":12,"indicators":[{"name":"Ready","selector":"#ready"}]}}
    assert e.effective_site_health(m)["site_health"]["interval_seconds"]==75
    assert e.effective_site_health(m)["site_health"]["indicators"][0]["selector"]=="#ready"

def test_indicator_validation_and_legacy_rules():
    assert not RuleConfig.model_validate({"enabled":True,"rules":[]}).fatal_indicators
    c=RuleConfig.model_validate({"enabled":True,"fatal_indicators":[{"name":"Login","selector":"#login","error":"Login required"}]})
    assert c.fatal_indicators[0].error=="Login required"
    for payload in [
        {"site_health":{"interval_seconds":29}},
        {"site_health":{"timeout_seconds":121}},
        {"fatal_indicators":[{"name":"Error","selector":" ","error":"Invalid"}]},
        {"fatal_indicators":[{"name":"Error","selector":"#x","error":"Invalid","actions":["clear_site_data"]}]},
    ]:
        with pytest.raises(ValidationError):RuleConfig.model_validate(payload)

def test_probe_status_defer_and_configuration_change():
    async def scenario():
        m=model();m["fallback"]={"enabled":True,"fatal_indicators":[{"name":"Quota","selector":"#quota","error":"Quota exceeded"}],"site_health":{"enabled":True,"interval_seconds":30,"timeout_seconds":5,"indicators":[{"name":"Ready","selector":"#ready"}]}}
        bridge=SimpleNamespace(registry=SimpleNamespace(items={"browser":object()}),get=AsyncMock(return_value=m),rpc=AsyncMock(),event=AsyncMock())
        e=Engine(bridge);drain=SimpleNamespace(draining=False);fallback=e.effective_site_health(m)
        bridge.rpc.return_value={"status":"ready","reason":"ok","elements":{"input":"available","indicator_1":"available","secret":"not accepted"},"elapsed_ms":300}
        row=await e.probe_site(m,fallback,drain)
        assert row["status"]=="ready" and row["elements"]=={"input":"available","indicator_1":"available"}
        assert row["indicator_names"]["indicator_1"]=="Ready"
        assert bridge.rpc.await_args.args[1]=="site_health_probe"
        assert bridge.rpc.await_args.kwargs["timeout"]==15
        bridge.event.assert_awaited_with("site.health_ready","site",detail=bridge.event.await_args.kwargs["detail"])
        assert e.health_due["site"]>time.monotonic()+25
        bridge.rpc.return_value={"status":"deferred","reason":"site_busy"}
        row=await e.probe_site(m,fallback,drain)
        assert row["status"]=="deferred" and e.last_health["site"]["status"]=="ready"
        assert e.health_due["site"]<time.monotonic()+16
        bridge.rpc.return_value={"status":"failed","reason":"fatal_indicator","indicator":"Quota","elements":{},"elapsed_ms":20}
        assert (await e.probe_site(m,fallback,drain))["indicator"]=="Quota"
        assert bridge.event.await_args.args[0]=="site.health_failed"
        bridge.get.return_value={**m,"version":2}
        assert (await e.probe_site(m,fallback,drain))["reason"]=="configuration_changed"
        assert e.last_health["site"]["status"]=="failed"
    asyncio.run(scenario())
