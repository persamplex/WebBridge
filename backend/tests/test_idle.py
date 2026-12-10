from webbridge.idle import idle_targets

def model(profile="a",client="one",url="https://example.test/",**extra):
    return {"profile":profile,"client_id":client,"url":url,"status":"ready","version":2,
            "elements":{"input":{},"response":{}},"session":{"strategy":"home","home_url":url},**extra}

def test_idle_targets_are_deterministic_and_client_scoped():
    rows=[model("z"),model("a"),model("x",client="two"),model("b",url="https://other.test/")]
    first=idle_targets(rows,"one")
    assert [t["profile"] for t in first]==["a","z","b"]
    assert idle_targets(list(reversed(rows)),"one")==first
    assert [t["profile"] for t in idle_targets(rows,"two")]==["x"]

def test_idle_excludes_non_ready_private_and_account_profiles():
    rows=[model("a",status="draft"),model("b",account_profile="secondary"),
          model("c",session={"strategy":"private","home_url":"https://example.test/"}),
          model("d",session={"strategy":"button","home_url":"https://example.test/"}),
          model("e",session={"strategy":"home","home_url":"https://other.test/"}),
          model("f",elements={}),model("g")]
    assert [t["profile"] for t in idle_targets(rows,"one")]==["g"]
