import pytest
from fastapi import HTTPException
from webbridge.providers import split_model,variant_for,visible_models,activation_steps

def test_names_and_legacy_alias():
    assert split_model("site")==("site",None)
    assert split_model("site/gpt-6")==("site","gpt-6")
    with pytest.raises(HTTPException):split_model("site/a/b")
    p={"name":"site","status":"ready","version":2,"variants":{"gpt-6":{"status":"ready","validated_version":2},"stale":{"status":"ready","validated_version":1}}}
    assert list(visible_models(p,[]))==["site","site/gpt-6"]
    assert list(visible_models(p,["site/gpt-6"]))==["site/gpt-6"]
    assert list(visible_models(p,["site"]))==["site"]
    assert list(visible_models(p,["other"]))==[]
    with pytest.raises(HTTPException):variant_for(p,"stale")
    p["status"]="draft"
    assert list(visible_models(p,[]))==["site/gpt-6"]

def test_activation_accepts_click_recordings_and_legacy_verification():
    with pytest.raises(HTTPException):activation_steps([])
    loc={"role":"action","tag":"button","selectors":["#model"]}
    assert activation_steps([{"operation":"click","target":loc}])[0]["operation"]=="click"
    steps=activation_steps([{"operation":"click","target":loc},{"operation":"verify","target":loc,"check":"text","fixed_value":"GPT-6"}])
    assert steps[-1]["fixed_value"]=="GPT-6"

def test_independent_model_settings():
    from webbridge.providers import destination,model_workflows,model_elements,variant_ready
    p={"name":"site","status":"ready","version":2,"profile":"profile","client_id":"client","url":"https://example.test/",
       "elements":{"input":{"selectors":["#shared"]}},
       "workflows":{"reasoning_high":[{"operation":"click"}],"new_chat":[{"operation":"click"}]},
       "variants":{"plain":{"status":"ready","validated_version":2},
                   "thinking":{"status":"ready","validated_version":2,"revision":3,"validated_revision":3,
                               "elements":{"input":{"selectors":["#thinking"]}},
                               "workflows":{"reasoning_low":[{"operation":"click"}]}}}}
    assert set(model_workflows(p,"plain"))=={"new_chat"}
    assert set(model_workflows(p,"thinking"))=={"new_chat","reasoning_low"}
    assert "reasoning_high" in model_workflows(p)
    assert model_elements(p,"plain")==p["elements"]
    d=destination(p,"site/thinking")
    d["elements"]["input"]["selectors"].append("#another")
    d["workflows"]["reasoning_low"].clear()
    assert p["variants"]["thinking"]["elements"]["input"]["selectors"]==["#thinking"]
    assert p["variants"]["thinking"]["workflows"]["reasoning_low"]
    p["variants"]["thinking"]["revision"]+=1
    assert not variant_ready(p,p["variants"]["thinking"])
    assert list(visible_models(p,[]))==["site","site/plain"]
    with pytest.raises(HTTPException):variant_for(p,"thinking")

def test_variant_capability_routing():
    from webbridge.smart_engine import Engine
    p={"name":"site","profile":"profile","client_id":"client","url":"https://example.test/","status":"ready","version":2,
       "elements":{},"workflows":{"reasoning_high":[{}]},
       "variants":{"plain":{"status":"ready","validated_version":2},"think":{"status":"ready","validated_version":2,"workflows":{"reasoning_low":[{}]}}}}
    rows=Engine.safe_models([p],[])
    assert set(rows)=={"site","site/plain","site/think"}
    assert rows["site/plain"]["workflows"]=={}
    assert set(rows["site/think"]["workflows"])=={"reasoning_low"}
    assert set(Engine.safe_models([p],["site/plain"]))=={"site/plain"}
