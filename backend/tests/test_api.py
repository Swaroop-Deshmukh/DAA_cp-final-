from fastapi.testclient import TestClient
from backend.app import app

client = TestClient(app)


def test_root_welcome():
    response = client.get("/")
    assert response.status_code == 200
    if "text/html" in response.headers.get("content-type", ""):
        assert "Adaptive CDN" in response.text
    else:
        data = response.json()
        assert data["status"] == "online"
        assert data["service"] == "Adaptive CDN Traffic Router API"


def test_static_assets_serving():
    css_res = client.get("/css/app.css")
    assert css_res.status_code == 200

    js_res = client.get("/js/app.js")
    assert js_res.status_code == 200
    assert "FlowGraph" in js_res.text


def test_health_check():
    response = client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert data["available"] is True
    assert "cdn_router" in data["executable"]


def test_network_topology():
    response = client.get("/api/network")
    assert response.status_code == 200
    data = response.json()
    assert data["totalDemand"] == 12000.0
    assert data["totalActiveCapacity"] == 20500.0
    assert len(data["regions"]) == 5
    assert len(data["servers"]) == 4
    assert len(data["links"]) == 20


def test_invalid_strategy_is_rejected():
    response = client.post("/api/live/config", json={"strategy": "Teleportation Routing"})
    assert response.status_code in (400, 422)
