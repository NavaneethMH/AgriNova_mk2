"""Stateless AgriNova satellite-analysis service.

SATELLITE_MODE=simulation provides deterministic Sentinel-2-style NDVI and NDWI
preview overlays for UI and workflow validation. Switch to earth_engine after
deploying with a registered Earth Engine Cloud project and service identity.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import math
import os
from datetime import UTC, datetime
from typing import Literal

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field, field_validator

# Interactive API docs are handy locally but advertise the API publicly; only
# enable them when explicitly asked for.
_docs_enabled = os.getenv("AGRINOVA_ENABLE_DOCS") == "1"
app = FastAPI(
    title="AgriNova Satellite Analysis",
    version="1.0.0",
    docs_url="/docs" if _docs_enabled else None,
    redoc_url=None,
    openapi_url="/openapi.json" if _docs_enabled else None,
)

MAX_RING_VERTICES = 2_000
MAX_POLYGON_RINGS = 20
MAX_TOTAL_VERTICES = 5_000


def _orientation(a, b, c) -> int:
    value = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1])
    if abs(value) < 1e-18:
        return 0
    return 1 if value > 0 else 2


def _on_segment(p, q, r) -> bool:
    return min(p[0], r[0]) <= q[0] <= max(p[0], r[0]) and min(p[1], r[1]) <= q[1] <= max(p[1], r[1])


def _segments_intersect(p1, q1, p2, q2) -> bool:
    o1, o2 = _orientation(p1, q1, p2), _orientation(p1, q1, q2)
    o3, o4 = _orientation(p2, q2, p1), _orientation(p2, q2, q1)
    if o1 != o2 and o3 != o4:
        return True
    return (
        (o1 == 0 and _on_segment(p1, p2, q1))
        or (o2 == 0 and _on_segment(p1, q2, q1))
        or (o3 == 0 and _on_segment(p2, p1, q2))
        or (o4 == 0 and _on_segment(p2, q1, q2))
    )


def ring_self_intersects(ring) -> bool:
    """Same rule as shared/polygon.ts in the web app: non-neighbouring edges must not touch."""
    points = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
    count = len(points)
    if count < 4:
        return False
    for i in range(count):
        for j in range(i + 1, count):
            if (j + 1) % count == i or (i + 1) % count == j:
                continue
            if _segments_intersect(points[i], points[(i + 1) % count], points[j], points[(j + 1) % count]):
                return True
    return False


class PolygonGeometry(BaseModel):
    type: Literal["Polygon"]
    coordinates: list[list[tuple[float, float]]]

    @field_validator("coordinates")
    @classmethod
    def ensure_closed_polygon(cls, coordinates: list[list[tuple[float, float]]]):
        if not coordinates or len(coordinates[0]) < 4:
            raise ValueError("A polygon needs at least four positions including the closing position.")
        if len(coordinates) > MAX_POLYGON_RINGS or any(len(ring) > MAX_RING_VERTICES for ring in coordinates):
            raise ValueError("The polygon has too many rings or vertices.")
        for ring in coordinates:
            for longitude, latitude in ring:
                if not (math.isfinite(longitude) and math.isfinite(latitude)):
                    raise ValueError("Coordinates must be finite numbers.")
                if not (-180 <= longitude <= 180 and -90 <= latitude <= 90):
                    raise ValueError("Coordinates must be [longitude, latitude] within valid ranges.")
        ring = coordinates[0]
        if ring[0] != ring[-1]:
            raise ValueError("The polygon ring must be closed.")
        if len(set(ring[:-1])) < 3:
            raise ValueError("The polygon needs at least three distinct points.")
        if sum(len(r) for r in coordinates) > MAX_TOTAL_VERTICES:
            raise ValueError("The polygon has too many vertices.")
        if any(ring_self_intersects(r) for r in coordinates):
            raise ValueError("The polygon edges cross over each other.")
        return coordinates


class GeoJsonFeature(BaseModel):
    type: Literal["Feature"]
    properties: dict = Field(default_factory=dict)
    geometry: PolygonGeometry


class AnalysisRequest(BaseModel):
    boundary: GeoJsonFeature | PolygonGeometry
    indexType: Literal["ndvi", "ndwi"]


class Bounds(BaseModel):
    north: float
    south: float
    east: float
    west: float


class AnalysisResponse(BaseModel):
    provider: str
    indexType: Literal["ndvi", "ndwi"]
    overlayUrl: str
    bounds: Bounds
    meanValue: float
    acquiredAt: datetime
    cloudPercent: float
    mode: Literal["simulation", "earth_engine"]


def polygon_from_boundary(boundary: GeoJsonFeature | PolygonGeometry) -> PolygonGeometry:
    return boundary.geometry if isinstance(boundary, GeoJsonFeature) else boundary


def bounds_for(boundary: GeoJsonFeature | PolygonGeometry) -> Bounds:
    ring = polygon_from_boundary(boundary).coordinates[0]
    longitudes = [point[0] for point in ring]
    latitudes = [point[1] for point in ring]
    return Bounds(north=max(latitudes), south=min(latitudes), east=max(longitudes), west=min(longitudes))


def deterministic_value(boundary: GeoJsonFeature | PolygonGeometry, index_type: str) -> float:
    serialized = repr(polygon_from_boundary(boundary).coordinates) + index_type
    digest = hashlib.sha256(serialized.encode("utf-8")).hexdigest()
    seed = int(digest[:8], 16) / 0xFFFFFFFF
    return round((-0.05 + seed * 0.78) if index_type == "ndvi" else (-0.25 + seed * 0.62), 2)


def normalized_polygon(boundary: GeoJsonFeature | PolygonGeometry, bounds: Bounds) -> str:
    ring = polygon_from_boundary(boundary).coordinates[0]
    width = max(bounds.east - bounds.west, 1e-9)
    height = max(bounds.north - bounds.south, 1e-9)
    points = []
    for longitude, latitude in ring:
        x = 24 + (longitude - bounds.west) / width * 720
        y = 24 + (bounds.north - latitude) / height * 432
        points.append(f"{x:.1f},{y:.1f}")
    return " ".join(points)


def simulated_overlay(boundary: GeoJsonFeature | PolygonGeometry, index_type: str, bounds: Bounds, mean_value: float) -> str:
    palette = ("#e74c3c", "#f5c542", "#72b95f", "#176b47") if index_type == "ndvi" else ("#a046dc", "#5487d8", "#42bad0", "#155e9e")
    polygon = normalized_polygon(boundary, bounds)
    gradient = "".join(f'<stop offset="{index * 33}%" stop-color="{color}" />' for index, color in enumerate(palette))
    circles = "".join(
        f'<circle cx="{120 + index * 105}" cy="{235 + math.sin(index * 1.9) * 90:.1f}" r="{92 + (index % 3) * 14}" fill="{palette[(index + 1) % 4]}" opacity="0.34" />'
        for index in range(7)
    )
    label = html.escape(f"SIMULATED {index_type.upper()}  ·  {mean_value:+.2f}")
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="768" height="480" viewBox="0 0 768 480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">{gradient}</linearGradient><clipPath id="field"><polygon points="{polygon}" /></clipPath><pattern id="grid" width="30" height="30" patternUnits="userSpaceOnUse"><path d="M 30 0 L 0 0 0 30" fill="none" stroke="#ffffff" stroke-opacity="0.18" /></pattern></defs><rect width="768" height="480" fill="#0b2031" opacity="0.12"/><g clip-path="url(#field)"><rect width="768" height="480" fill="url(#g)"/>{circles}<rect width="768" height="480" fill="url(#grid)"/></g><polygon points="{polygon}" fill="none" stroke="#ffffff" stroke-width="4" stroke-opacity="0.92"/><rect x="24" y="24" width="256" height="42" rx="12" fill="#10251d" fill-opacity="0.78"/><text x="42" y="51" fill="white" font-family="Arial,sans-serif" font-size="16" font-weight="700">{label}</text></svg>'''
    return "data:image/svg+xml;base64," + base64.b64encode(svg.encode("utf-8")).decode("ascii")


def analyze_simulation(request: AnalysisRequest) -> AnalysisResponse:
    bounds = bounds_for(request.boundary)
    mean_value = deterministic_value(request.boundary, request.indexType)
    return AnalysisResponse(provider="sentinel-2-simulated", indexType=request.indexType, overlayUrl=simulated_overlay(request.boundary, request.indexType, bounds, mean_value), bounds=bounds, meanValue=mean_value, acquiredAt=datetime.now(UTC), cloudPercent=round(6 + abs(mean_value) * 17, 1), mode="simulation")


def validate_service_key(service_key: str | None):
    """Fail closed: with no key configured the service refuses every request.

    The old check skipped validation when AGRINOVA_SERVICE_KEY was unset, so a
    deployment that forgot the variable was open to the whole internet (and, in
    earth_engine mode, would spend your Earth Engine quota for anyone).
    For local experiments only, set AGRINOVA_ALLOW_NO_KEY=1.
    """
    expected = os.getenv("AGRINOVA_SERVICE_KEY", "")
    if not expected:
        if os.getenv("AGRINOVA_ALLOW_NO_KEY") == "1":
            return
        raise HTTPException(status_code=503, detail="Satellite service key is not configured.")
    # compare_digest takes the same time whether the first or last character is wrong,
    # so the key can't be guessed one character at a time by timing responses.
    if not service_key or not hmac.compare_digest(service_key.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Invalid satellite service key.")


@app.get("/healthz")
def healthz():
    # Public liveness probe for Cloud Run; reveals nothing about configuration.
    return {"status": "ok"}


@app.post("/v1/analyze", response_model=AnalysisResponse)
def analyze(request: AnalysisRequest, service_key: str | None = Header(default=None, alias="X-AgriNova-Service-Key")):
    validate_service_key(service_key)
    mode = os.getenv("SATELLITE_MODE", "simulation")
    if mode == "simulation":
        return analyze_simulation(request)
    if mode != "earth_engine":
        raise HTTPException(status_code=500, detail="Unsupported SATELLITE_MODE.")
    # The real Earth Engine implementation is intentionally isolated from the simulator.
    # It will be enabled only when the Cloud Run service has a registered project identity.
    from app.providers.earth_engine import analyze_earth_engine
    return analyze_earth_engine(request)
