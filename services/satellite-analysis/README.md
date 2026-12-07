# AgriNova Satellite Analysis Service

This stateless FastAPI service accepts a GeoJSON field boundary and returns an image overlay plus georeferenced bounds. It starts in `SATELLITE_MODE=simulation`, generating deterministic Sentinel-2-style NDVI and NDWI preview data that is repeatable for the same polygon and safe for interface testing. No agricultural decision should be made from simulated values.

For a Cloud Run deployment, build from this directory, set `SATELLITE_MODE=simulation` for preview or `SATELLITE_MODE=earth_engine` for production, set `EARTH_ENGINE_PROJECT`, and use a service identity registered to Earth Engine. You **must** set `AGRINOVA_SERVICE_KEY` (a long random string) and put the same value in the web app's `SATELLITE_ANALYSIS_API_KEY`; the web app sends it as `X-AgriNova-Service-Key`. Without it the service rejects every `/v1/analyze` request (fail-closed). For local experiments only, `AGRINOVA_ALLOW_NO_KEY=1` disables the check. API docs (`/docs`) are off unless `AGRINOVA_ENABLE_DOCS=1`.

```bash
gcloud run deploy agrinova-satellite --source . --region <region> --set-env-vars SATELLITE_MODE=simulation
```

When switching to production, configure the Earth Engine-enabled project and workload/service-account permissions before setting `SATELLITE_MODE=earth_engine`.
