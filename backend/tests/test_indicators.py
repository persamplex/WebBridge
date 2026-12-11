from webbridge.indicators import IndicatorCapture,recorded_indicators
from pydantic import ValidationError

def test_capture_only():
    item={"id":"limit","name":"Rate limit","kind":"rate_limited","selector":"#limit"}
    data={"name":"profile","version":1,"revision":0,"variant":"fast","items":[item]}
    assert IndicatorCapture.model_validate(data).items[0].kind=="rate_limited"
    for bad in ([item,item],[{**item,"actions":["reload"]}],[{**item,"selector":""}]):
        try:IndicatorCapture.model_validate({**data,"items":bad})
        except ValidationError:pass
        else:raise AssertionError("Invalid capture accepted")
    p={"indicators":[{**item,"kind":"blocked"}],"variants":{"fast":{"indicators":[item]},"other":{}}}
    assert recorded_indicators(p,"fast")==[item]
    assert recorded_indicators(p,"other")==[]
    assert recorded_indicators(p)[0]["kind"]=="blocked"
