import { Button } from "@/components/ui/button";
import { MapView } from "@/components/Map";
import { appendBoundaryPoint, cornersToText, parseCornerText, pointsFromBoundary, toFeatureBoundary, type BoundaryPosition, type FieldBoundary } from "./fieldBoundary";
import { Crosshair, Eraser, Keyboard, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

export type { FieldBoundary } from "./fieldBoundary";

type Coordinates = { latitude: number; longitude: number };

type FieldBoundaryDrawerProps = {
  boundary: FieldBoundary | null;
  initialCenter?: Coordinates;
  onChange: (boundary: FieldBoundary | null) => void;
};

const worldCenter = { lat: 20, lng: 0 };

export function FieldBoundaryDrawer({ boundary, initialCenter, onChange }: FieldBoundaryDrawerProps) {
  const mapRef = useRef<google.maps.Map | null>(null);
  const polygonRef = useRef<google.maps.Polygon | null>(null);
  const polylineRef = useRef<google.maps.Polyline | null>(null);
  const [points, setPoints] = useState(() => pointsFromBoundary(boundary));
  const [isLocating, setIsLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  // Typing corners works without the map (no API key, offline, or a farmer
  // reading coordinates off a phone GPS). It opens by itself if the map fails.
  const [manualOpen, setManualOpen] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [cornerText, setCornerText] = useState(() => cornersToText(pointsFromBoundary(boundary)));
  const [cornerError, setCornerError] = useState("");

  const drawGeometry = useCallback((map: google.maps.Map, currentPoints: BoundaryPosition[]) => {
    polygonRef.current?.setMap(null);
    polylineRef.current?.setMap(null);
    polygonRef.current = null;
    polylineRef.current = null;
    const path = currentPoints.map(([longitude, latitude]) => ({ lat: latitude, lng: longitude }));
    if (path.length >= 3) {
      polygonRef.current = new google.maps.Polygon({
        paths: path,
        strokeColor: "#2D6A4F",
        strokeOpacity: 1,
        strokeWeight: 2,
        fillColor: "#78b985",
        fillOpacity: 0.2,
        clickable: false,
        map,
      });
    } else if (path.length > 0) {
      polylineRef.current = new google.maps.Polyline({ path, strokeColor: "#2D6A4F", strokeOpacity: 0.9, strokeWeight: 2, map });
    }
  }, []);

  const applyPoints = useCallback((nextPoints: BoundaryPosition[]) => {
    setPoints(nextPoints);
    if (mapRef.current) drawGeometry(mapRef.current, nextPoints);
    onChange(toFeatureBoundary(nextPoints));
  }, [drawGeometry, onChange]);

  const handleMapReady = useCallback((map: google.maps.Map) => {
    mapRef.current = map;
    drawGeometry(map, points);
    map.addListener("click", (event: google.maps.MapMouseEvent) => {
      if (!event.latLng) return;
      setLocationMessage("");
      setPoints(previous => {
        const next = appendBoundaryPoint(previous, [event.latLng!.lng(), event.latLng!.lat()]);
        drawGeometry(map, next);
        onChange(toFeatureBoundary(next));
        return next;
      });
    });
  }, [drawGeometry, onChange, points]);

  useEffect(() => {
    if (mapRef.current) drawGeometry(mapRef.current, points);
  }, [drawGeometry, points]);

  useEffect(() => {
    const storedPoints = pointsFromBoundary(boundary);
    if (storedPoints.length >= 3 && JSON.stringify(storedPoints) !== JSON.stringify(points)) setPoints(storedPoints);
  }, [boundary, points]);

  function applyCornerText() {
    const parsed = parseCornerText(cornerText);
    if ("error" in parsed) {
      setCornerError(parsed.error);
      return;
    }
    setCornerError("");
    applyPoints(parsed.points);
  }

  const handleMapError = useCallback((message: string) => {
    setMapError(message);
    setManualOpen(true);
  }, []);

  function centerOnBrowserLocation() {
    if (!navigator.geolocation) {
      setLocationMessage("Location services are unavailable in this browser. Pan the map manually and draw the field boundary.");
      return;
    }
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      position => {
        mapRef.current?.panTo({ lat: position.coords.latitude, lng: position.coords.longitude });
        mapRef.current?.setZoom(16);
        setLocationMessage("Map centered on your device. Click at least three points around the field boundary.");
        setIsLocating(false);
      },
      () => {
        setLocationMessage("AgriNova could not access this device’s location. Pan the map manually and draw the field boundary.");
        setIsLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }

  const complete = points.length >= 3;
  const center = initialCenter ? { lat: initialCenter.latitude, lng: initialCenter.longitude } : worldCenter;
  return <div className="grid gap-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><p className="text-sm font-medium text-[#254334]">Field boundary</p><p className="mt-0.5 text-xs text-[#61736a]">{mapError ? "Type the corners of the field below." : "Click around the edge of the field, or type the corners. Three or more points create a saved GeoJSON polygon."}</p></div>
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" aria-pressed={manualOpen} onClick={() => setManualOpen(open => !open)}><Keyboard className="h-3.5 w-3.5" /> Type corners</Button><Button type="button" variant="outline" size="sm" className="border-[#cddbd0] text-[#1e5a3c] hover:bg-[#eff7f0]" onClick={centerOnBrowserLocation} disabled={isLocating || Boolean(mapError)}><Crosshair className="h-3.5 w-3.5" /> {isLocating ? "Locating…" : "Centre on me"}</Button><Button type="button" variant="outline" size="sm" aria-label="Undo the latest boundary point" onClick={() => applyPoints(points.slice(0, -1))} disabled={!points.length}><Undo2 className="h-3.5 w-3.5" /> Undo</Button><Button type="button" variant="outline" size="sm" aria-label="Clear the field boundary" className="text-[#a14332] hover:bg-[#fff1ee] hover:text-[#a14332]" onClick={() => applyPoints([])} disabled={!points.length}><Eraser className="h-3.5 w-3.5" /> Clear</Button></div>
    </div>
    <div className="overflow-hidden rounded-xl border border-[#bfd3c3] bg-[#eef5ef]"><MapView className={mapError ? "h-auto" : "h-72"} initialCenter={center} initialZoom={initialCenter ? 15 : 2} onMapReady={handleMapReady} onMapError={handleMapError} fallback={<p className="p-3 text-xs leading-5 text-[#7a5a1e]" role="status">The map could not be shown ({mapError}). You can still save the field by typing its corners.</p>} /></div>
    {manualOpen ? <div className="grid gap-2 rounded-xl border border-[#dce6dc] bg-white p-3">
      <label htmlFor="field-corners" className="text-xs font-medium text-[#254334]">Corners, one per line: latitude, longitude</label>
      <textarea id="field-corners" className="min-h-28 rounded-lg border border-[#cfd8cf] p-2 font-mono text-xs" placeholder={"12.9716, 77.5946\n12.9716, 77.5960\n12.9705, 77.5960\n12.9705, 77.5946"} value={cornerText} onChange={event => setCornerText(event.target.value)} />
      {cornerError ? <p className="text-xs text-[#a14332]" role="alert">{cornerError}</p> : null}
      <div><Button type="button" size="sm" className="bg-[#2D6A4F] text-white hover:bg-[#1b4332]" onClick={applyCornerText}>Use these corners</Button></div>
    </div> : null}
    <p className={`min-h-5 text-xs ${complete ? "text-[#2D6A4F]" : "text-[#64766b]"}`} role="status">{complete ? `Boundary complete: ${points.length} vertices will be stored as GeoJSON.` : `${points.length}/3 boundary vertices selected.`}</p>
    {locationMessage ? <p className="text-xs leading-5 text-[#a14332]" role="status">{locationMessage}</p> : null}
  </div>;
}
