"""Security checks for the satellite service. Run: python test_security.py"""
import os

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
SQUARE = [[77.58, 12.96], [77.59, 12.96], [77.59, 12.97], [77.58, 12.97], [77.58, 12.96]]


def body(coordinates=None):
    return {"boundary": {"type": "Polygon", "coordinates": [coordinates or SQUARE]}, "indexType": "ndvi"}


def main() -> None:
    os.environ.pop("AGRINOVA_SERVICE_KEY", None)
    os.environ.pop("AGRINOVA_ALLOW_NO_KEY", None)
    # Fail closed: no key configured -> refuse.
    assert client.post("/v1/analyze", json=body()).status_code == 503

    os.environ["AGRINOVA_SERVICE_KEY"] = "a-long-test-key-123"
    assert client.post("/v1/analyze", json=body()).status_code == 401
    assert client.post("/v1/analyze", json=body(), headers={"X-AgriNova-Service-Key": "wrong"}).status_code == 401
    ok = client.post("/v1/analyze", json=body(), headers={"X-AgriNova-Service-Key": "a-long-test-key-123"})
    assert ok.status_code == 200, ok.text

    headers = {"X-AgriNova-Service-Key": "a-long-test-key-123"}
    # Out-of-range coordinates, degenerate polygon, and oversized polygon are rejected.
    assert client.post("/v1/analyze", json=body([[500, 12], [77.59, 12.96], [77.59, 12.97], [500, 12]]), headers=headers).status_code == 422
    assert client.post("/v1/analyze", json=body([[1, 1], [1, 1], [1, 1], [1, 1]]), headers=headers).status_code == 422
    bowtie = [[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]
    assert client.post("/v1/analyze", json=body(bowtie), headers=headers).status_code == 422
    huge = [[77.0 + i * 1e-6, 12.0] for i in range(2_500)] + [[77.0, 12.0]]
    assert client.post("/v1/analyze", json=body(huge), headers=headers).status_code == 422

    # Health check is public and leaks nothing; docs are off by default.
    assert client.get("/healthz").json() == {"status": "ok"}
    assert client.get("/docs").status_code == 404
    print("Satellite service security checks passed")


if __name__ == "__main__":
    main()
