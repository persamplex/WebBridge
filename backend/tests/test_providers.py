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
    assert list(visible_models(p,[]))==[]

def test_activation_accepts_click_recordings_and_legacy_verification():
    with pytest.raises(HTTPException):activation_steps([])
    loc={"role":"action","tag":"button","selectors":["#model"]}
    assert activation_steps([{"operation":"click","target":loc}])[0]["operation"]=="click"
    steps=activation_steps([{"operation":"click","target":loc},{"operation":"verify","target":loc,"check":"text","fixed_value":"GPT-6"}])
    assert steps[-1]["fixed_value"]=="GPT-6"
