import {
  Activity,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Database,
  Download,
  Flame,
  Layers,
  LogIn,
  LogOut,
  Map as MapIcon,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Satellite,
  Search,
  UserPlus
} from "lucide-react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  getHotspots,
  getHotspotTotal,
  getLatestObservation,
  getLocationBounds,
  getLocations,
  getRuns,
  getSources,
  getStatistics,
  getSummary,
  getTrend,
  getAccess,
  requestAccess,
  recordGeoJsonExport,
  requestScene,
  type SharedAccess,
  type HotspotBbox,
  type HotspotFilters
} from "./api";
import hotspotIcon from "./assets/hotspot-icon.png";
import {
  formatWibDay,
  formatWibTimestamp,
  observationTimeMs,
  observationWindowBounds,
  recentCalendarDays,
  wibCalendarDate,
  type ObservationWindow,
  type RollingHours
} from "./observationTime";
import type {
  ClusterProjection,
  ClusterMethod,
  HotspotCollection,
  HotspotFeature,
  HotspotStatistics,
  HotspotTrend,
  HotspotKind,
  IngestionRun,
  LocationOptions,
  OperationalSummary,
  SceneResponse,
  SourceFile
} from "./types";
import {
  initializeAuthentication,
  login,
  logout,
  register,
  tokenProfile
} from "./keycloak";

const SATELLITES = ["snpp", "noaa20", "aqua", "tera", "landsat8"];
const SATELLITE_COLORS: Record<string, string> = {
  snpp: "#b7192b",
  noaa20: "#e76f2c",
  aqua: "#2f80ed",
  tera: "#287c56",
  landsat8: "#6f4dbf"
};
const SATELLITE_PIXEL_SIZE_METERS: Record<string, number> = {
  snpp: 375,
  noaa20: 375,
  aqua: 1000,
  tera: 1000,
  landsat8: 30
};
const CONFIDENCE_BANDS = [
  { label: "Low", min: 0, max: 7 },
  { label: "Medium", min: 8, max: 8 },
  { label: "High", min: 9, max: 9 }
] as const;
const ROLLING_HOURS = [24, 48, 72] as const;
const ROLLING_REFRESH_MS = 60_000;
const HOTSPOT_FILL_LAYER = "hotspot-footprints";
const HOTSPOT_FOOTPRINT_EDGE_LAYER = "hotspot-footprint-visibility";
const HOTSPOT_CENTER_LAYER = "hotspot-centers";
const HOTSPOT_ADJACENT_MARKER_LAYER = "hotspot-adjacent-markers";
const SCENE_OVERLAY_SOURCE = "geocatalog-scene-overlay";
const SCENE_OVERLAY_LAYER = "geocatalog-scene-overlay";
const DEFAULT_MAP_CENTER: [number, number] = [118, -2.5];
const DEFAULT_MAP_ZOOM = 4.3;
type Basemap = "street" | "satellite";
type DetailSection = "status" | "runs" | "sources";
type ScreenPoint = { x: number; y: number };
type BboxSelectionState = {
  active: boolean;
  dragging: boolean;
  start: ScreenPoint | null;
  current: ScreenPoint | null;
};

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export default function App() {
  const mapRef = useRef<maplibregl.Map | null>(null);
  const mapNodeRef = useRef<HTMLDivElement | null>(null);
  const bottomRailRef = useRef<HTMLElement | null>(null);
  const railResizeRef = useRef<{ y: number; height: number } | null>(null);
  const defaultDateInitializedRef = useRef(false);
  const viewportRefreshTimeoutRef = useRef<number | null>(null);
  const latestHotspotRequestRef = useRef(0);
  const latestFilterRequestRef = useRef(0);
  const filtersRef = useRef<HotspotFilters | null>(null);
  const [summary, setSummary] = useState<OperationalSummary | null>(null);
  const [latestObservationAt, setLatestObservationAt] = useState<string | null>(null);
  const [hotspots, setHotspots] = useState<HotspotCollection | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [statistics, setStatistics] = useState<HotspotStatistics | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [trend, setTrend] = useState<HotspotTrend | null>(null);
  const [statisticsSearch, setStatisticsSearch] = useState("");
  const [trendSelection, setTrendSelection] = useState<{
    level: "province" | "kabupaten" | "kecamatan";
    value: string;
    label: string;
  } | null>(null);
  const [runs, setRuns] = useState<IngestionRun[]>([]);
  const [sources, setSources] = useState<SourceFile[]>([]);
  const [kind, setKind] = useState<HotspotKind>("cluster");
  const [clusterMethod, setClusterMethod] = useState<ClusterMethod>("distance");
  const clusterProjection: ClusterProjection = clusterMethod === "adjacent" ? "local_utm" : "epsg4087";
  const [satellites, setSatellites] = useState<string[]>(["snpp", "noaa20", "aqua", "tera"]);
  const [minConfidence, setMinConfidence] = useState(0);
  const [observationWindow, setObservationWindow] = useState<ObservationWindow>(
    { mode: "calendar", from: "", to: "" }
  );
  const { observedFrom, observedTo } = observationWindowBounds(observationWindow);
  const fromDate = observationWindow.mode === "calendar" ? observationWindow.from : wibCalendarDate(observedFrom);
  const toDate = observationWindow.mode === "calendar" ? observationWindow.to : wibCalendarDate(observedTo);
  const rollingHours = observationWindow.mode === "rolling" ? observationWindow.hours : null;
  const [province, setProvince] = useState("");
  const [kabupaten, setKabupaten] = useState("");
  const [kecamatan, setKecamatan] = useState("");
  const [locations, setLocations] = useState<LocationOptions>({
    provinces: [],
    kabupaten: [],
    kecamatan: []
  });
  const [selected, setSelected] = useState<GeoJSON.Feature | null>(null);
  const [previewVisible, setPreviewVisible] = useState(false);
  const [hotspotsHidden, setHotspotsHidden] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightRailOpen, setRightRailOpen] = useState(false);
  const [bottomRailOpen, setBottomRailOpen] = useState(false);
  const [bottomRailHeight, setBottomRailHeight] = useState<number | null>(null);
  const [detailSections, setDetailSections] = useState<Record<DetailSection, boolean>>({
    status: true,
    runs: true,
    sources: true
  });
  const [basemap, setBasemap] = useState<Basemap>("street");
  const [bboxSelection, setBboxSelection] = useState<BboxSelectionState>({
    active: false,
    dragging: false,
    start: null,
    current: null
  });
  const [isExporting, setIsExporting] = useState(false);
  const [currentCounts, setCurrentCounts] = useState({ clusters: 0, pixels: 0 });
  const [authenticated, setAuthenticated] = useState(false);
  const [access, setAccess] = useState<SharedAccess | null>(null);
  const [accessRole, setAccessRole] = useState<"explorer" | "mage" | "sage">("explorer");
  const [accessError, setAccessError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [accessLoading, setAccessLoading] = useState(true);
  const activeFilters = useMemo<HotspotFilters>(
    () => ({
      kind,
      clusterProjection,
      clusterMethod,
      satellites,
      minConfidence,
      observedFrom,
      observedTo,
      province,
      kabupaten,
      kecamatan
    }),
    [
      kind,
      clusterProjection,
      clusterMethod,
      satellites,
      minConfidence,
      observedFrom,
      observedTo,
      province,
      kabupaten,
      kecamatan
    ]
  );
  const trendFilters = useMemo<HotspotFilters>(() => {
    if (!trendSelection) return activeFilters;
    return { ...activeFilters, [trendSelection.level]: trendSelection.value };
  }, [activeFilters, trendSelection]);

  const latest = useMemo(() => latestObservationAt ?? latestObservation(summary), [latestObservationAt, summary]);
  const latestRunsBySatellite = useMemo(() => latestRunPerSatellite(runs), [runs]);
  const latestSourcesBySatellite = useMemo(() => latestSourcesPerSatellite(sources, 2), [sources]);
  const sourceStatusRows = useMemo(() => {
    const rows = summary?.source_statuses ?? [];
    return SATELLITES.flatMap((satellite) => {
      const satelliteRows = rows.filter((status) => status.satellite === satellite);
      return satelliteRows.length > 0
        ? satelliteRows
        : [{ satellite, status: "no sources", count: 0 }];
    });
  }, [summary]);
  // The map request is bbox-aware, so this count reflects the current viewport
  // while the metric cards below keep the full filtered totals.
  const visibleCount = hotspots?.total ?? hotspots?.features.length ?? 0;
  const membership = access?.memberships.find(
    (item) => item.application === "hotspot-new" && item.status === "active"
  );

  useEffect(() => {
    void initializeAuthentication()
      .then(async (isAuthenticated) => {
        setAuthenticated(isAuthenticated);
        if (isAuthenticated) {
          setAccess(await getAccess());
        }
      })
      .catch((error) => {
        setAccessError(error instanceof Error ? error.message : "Authentication failed");
      })
      .finally(() => setAccessLoading(false));
  }, []);

  async function submitAccessRequest() {
    setAccessLoading(true);
    setAccessError("");
    try {
      await requestAccess(accessRole);
      setAccess(await getAccess());
    } catch (error) {
      setAccessError(error instanceof Error ? error.message : "Access request failed");
    } finally {
      setAccessLoading(false);
    }
  }

  useEffect(() => {
    if (!mapNodeRef.current || mapRef.current) {
      return;
    }
    // The map style is defined inline so street and satellite basemaps can be
    // switched by toggling layer visibility without rebuilding the map.
    mapRef.current = new maplibregl.Map({
      container: mapNodeRef.current,
      center: DEFAULT_MAP_CENTER,
      zoom: DEFAULT_MAP_ZOOM,
      style: {
        version: 8,
        sources: {
          osm: {
            type: "raster",
            tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
            tileSize: 256,
            attribution: "OpenStreetMap"
          },
          esriWorldImagery: {
            type: "raster",
            tiles: [
              "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            ],
            tileSize: 256,
            attribution: "Esri World Imagery"
          }
        },
        layers: [
          { id: "osm", type: "raster", source: "osm" },
          {
            id: "esri-world-imagery",
            type: "raster",
            source: "esriWorldImagery",
            layout: { visibility: "none" }
          }
        ]
      }
    });
    mapRef.current.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    mapRef.current.on("style.load", () => {
      // Hotspots share one source; distance centers render above their translucent extents.
      mapRef.current?.addSource("hotspots", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
      });
      mapRef.current?.addLayer({
        id: HOTSPOT_FILL_LAYER,
        type: "fill",
        source: "hotspots",
        filter: ["!=", ["get", "is_cluster_center"], true],
        paint: {
          "fill-color": confidenceColorExpression(),
          "fill-opacity": hotspotOpacityExpression("", "", "")
        }
      });
      mapRef.current?.addLayer({
        id: HOTSPOT_FOOTPRINT_EDGE_LAYER,
        type: "line",
        source: "hotspots",
        filter: ["==", ["get", "is_adjacent_footprint"], true],
        layout: { "line-join": "miter" },
        paint: {
          "line-color": confidenceColorExpression(),
          "line-opacity": hotspotOpacityExpression("", "", ""),
          "line-width": ["get", "display_stroke_px"]
        }
      });
      mapRef.current?.addLayer({
        id: HOTSPOT_CENTER_LAYER,
        type: "fill",
        source: "hotspots",
        filter: ["==", ["get", "is_cluster_center"], true],
        paint: {
          "fill-color": confidenceColorExpression(),
          "fill-opacity": hotspotOpacityExpression("", "", "")
        }
      });
      mapRef.current?.addLayer({
        id: HOTSPOT_ADJACENT_MARKER_LAYER,
        type: "circle",
        source: "hotspots",
        filter: ["==", ["get", "is_adjacent_marker"], true],
        paint: {
          "circle-color": confidenceColorExpression(),
          "circle-opacity": adjacentMarkerOpacityExpression("", "", ""),
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 6, 8, 6, 10, 3, 12, 0],
          "circle-stroke-color": "#ffffff",
          "circle-stroke-width": 1,
          "circle-stroke-opacity": adjacentMarkerOpacityExpression("", "", "")
        }
      });
      for (const layer of [HOTSPOT_FILL_LAYER, HOTSPOT_FOOTPRINT_EDGE_LAYER,
                           HOTSPOT_CENTER_LAYER, HOTSPOT_ADJACENT_MARKER_LAYER]) {
        mapRef.current?.on("click", layer, (event) => {
          clearScenePreview();
          setSelected(event.features?.[0] ?? null);
        });
        mapRef.current?.on("mouseenter", layer, () => {
          mapRef.current!.getCanvas().style.cursor = "pointer";
        });
        mapRef.current?.on("mouseleave", layer, () => {
          mapRef.current!.getCanvas().style.cursor = "";
        });
      }
      mapRef.current?.on("moveend", scheduleViewportHotspotRefresh);
      setMapReady(true);
      void refreshViewportHotspots();
    });
    return () => {
      if (viewportRefreshTimeoutRef.current) {
        window.clearTimeout(viewportRefreshTimeoutRef.current);
      }
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    void refreshOperational();
  }, []);

  useEffect(() => {
    if (membership?.role === "god") {
      void refreshOperational();
    } else {
      setRuns([]);
      setSources([]);
    }
  }, [membership?.role]);

  useEffect(() => {
    if (defaultDateInitializedRef.current || observedFrom || observedTo) {
      void refresh();
    }
  }, [activeFilters]);

  useEffect(() => {
    if (rollingHours === null) return;
    const timer = window.setInterval(() => {
      const endMs = Date.now();
      setObservationWindow((current) => current.mode === "rolling" ? { ...current, endMs } : current);
      refreshLatestObservation();
    }, ROLLING_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [rollingHours]);

  useEffect(() => {
    if (!defaultDateInitializedRef.current && !observedFrom && !observedTo) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void getTrend(trendFilters)
        .then((data) => { if (current) setTrend(data); })
        .catch((error) => {
          console.error("Could not load daily trend", error);
          if (current) setTrend(null);
        });
    }, trendSelection?.value.startsWith("%") ? 250 : 0);
    return () => { current = false; window.clearTimeout(timeout); };
  }, [trendFilters, refreshKey]);

  useEffect(() => {
    setStatisticsSearch("");
    setTrendSelection(null);
  }, [province, kabupaten, kecamatan]);

  useEffect(() => {
    if (!defaultDateInitializedRef.current && !observedFrom && !observedTo) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void getStatistics(activeFilters, statisticsSearch)
        .then((data) => { if (current) setStatistics(data); })
        .catch((error) => {
          console.error("Could not load statistics", error);
          if (current) setStatistics(null);
        });
    }, statisticsSearch ? 250 : 0);
    return () => { current = false; window.clearTimeout(timeout); };
  }, [activeFilters, statisticsSearch, refreshKey]);

  useEffect(() => {
    filtersRef.current = activeFilters;
  }, [activeFilters]);

  useEffect(() => {
    void refreshLocations(province, kabupaten);
  }, [province, kabupaten]);

  useEffect(() => {
    void zoomToSelectedLocation();
  }, [province, kabupaten, kecamatan]);

  useEffect(() => {
    const source = mapRef.current?.getSource("hotspots") as maplibregl.GeoJSONSource | undefined;
    if (source && hotspots) {
      source.setData(hotspotFootprints(hotspots, kind, clusterMethod,
        mapRef.current?.getZoom() ?? DEFAULT_MAP_ZOOM));
    }
  }, [hotspots, kind, clusterMethod, mapReady]);

  useEffect(() => {
    updateMapRegionHighlight();
  }, [province, kabupaten, kecamatan, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const layer of [HOTSPOT_FILL_LAYER, HOTSPOT_FOOTPRINT_EDGE_LAYER,
                         HOTSPOT_CENTER_LAYER, HOTSPOT_ADJACENT_MARKER_LAYER]) {
      if (map.getLayer(layer)) {
        map.setLayoutProperty(layer, "visibility", hotspotsHidden ? "none" : "visible");
      }
    }
  }, [hotspotsHidden, mapReady]);

  useEffect(() => {
    updateBasemap();
  }, [basemap, mapReady]);

  useEffect(() => {
    window.setTimeout(() => mapRef.current?.resize(), 0);
  }, [sidebarCollapsed, rightRailOpen, bottomRailOpen]);

  useEffect(() => {
    if (!bboxSelection.active) {
      return;
    }
    const cancelSelection = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setBboxSelection(inactiveBboxSelection());
      }
    };
    window.addEventListener("keydown", cancelSelection);
    return () => window.removeEventListener("keydown", cancelSelection);
  }, [bboxSelection.active]);

  function initializeDefaultDate(timestamp: string | null | undefined) {
    if (defaultDateInitializedRef.current) return;
    const latestDate = wibCalendarDate(timestamp);
    if (latestDate) setCalendarDates(latestDate, latestDate);
  }

  function refreshLatestObservation() {
    void getLatestObservation().then((value) => {
      setLatestObservationAt(value);
      initializeDefaultDate(value);
    }).catch((error) => console.error("Could not load latest observation", error));
  }

  function refreshOperational() {
    refreshLatestObservation();
    if (membership?.role === "god") {
      void getSources().then(setSources)
        .catch((error) => console.error("Could not load source files", error));
      void getRuns().then(setRuns).catch((error) => console.error("Could not load runs", error));
    }
    void getSummary().then((data) => {
      setSummary(data);
      initializeDefaultDate(latestObservation(data));
    }).catch((error) => {
      console.error("Could not load summary", error);
      setLoadError("Summary is unavailable. Try Refresh.");
    });
  }

  function refresh() {
    const filters = activeFilters;
    const bbox = currentMapBbox();
    const hotspotRequestId = ++latestHotspotRequestRef.current;
    const filterRequestId = ++latestFilterRequestRef.current;
    const hotspotRequest = shouldFetchHotspotFeatures(filters, bbox)
      ? getHotspots(filters, bbox, true)
      : Promise.resolve(emptyHotspotCollection());
    void hotspotRequest.then((data) => {
      if (hotspotRequestId === latestHotspotRequestRef.current) {
        setHotspots(data);
        setLoadError("");
      }
    }).catch((error) => {
      console.error("Could not load hotspots", error);
      if (hotspotRequestId === latestHotspotRequestRef.current) {
        setHotspots(emptyHotspotCollection());
        setLoadError("Hotspots are unavailable. Try Refresh.");
      }
    });
    for (const totalKind of ["cluster", "pixel"] as const) {
      void getHotspotTotal(filters, totalKind).then((total) => {
        if (filterRequestId === latestFilterRequestRef.current) {
          setCurrentCounts((counts) => ({ ...counts,
            [totalKind === "cluster" ? "clusters" : "pixels"]: total }));
        }
      }).catch((error) => {
        console.error(`Could not load ${totalKind} total`, error);
        if (filterRequestId === latestFilterRequestRef.current) {
          setCurrentCounts((counts) => ({ ...counts,
            [totalKind === "cluster" ? "clusters" : "pixels"]: 0 }));
        }
      });
    }
  }

  async function refreshLocations(selectedProvince: string, selectedKabupaten: string) {
    try {
      setLocations(await getLocations(selectedProvince, selectedKabupaten));
    } catch (error) {
      console.error("Could not load locations", error);
    }
  }

  async function zoomToSelectedLocation() {
    if (!province && !kabupaten && !kecamatan) {
      return;
    }
    try {
      const response = await getLocationBounds(province, kabupaten, kecamatan);
      if (response.bbox) fitMapToBbox(response.bbox);
    } catch (error) {
      console.error("Could not load location bounds", error);
    }
  }

  async function refreshViewportHotspots() {
    const filters = currentFilters();
    const bbox = currentMapBbox();
    const hotspotRequestId = ++latestHotspotRequestRef.current;
    if (!shouldFetchHotspotFeatures(filters, bbox)) {
      setHotspots(emptyHotspotCollection());
      return;
    }
    try {
      const hotspotData = await getHotspots(filters, bbox, true);
      if (hotspotRequestId === latestHotspotRequestRef.current) {
        setHotspots(hotspotData);
        setLoadError("");
      }
    } catch (error) {
      console.error("Could not load viewport hotspots", error);
      if (hotspotRequestId === latestHotspotRequestRef.current) {
        setHotspots(emptyHotspotCollection());
        setLoadError("Hotspots are unavailable. Try Refresh.");
      }
    }
  }

  function scheduleViewportHotspotRefresh() {
    if (viewportRefreshTimeoutRef.current) {
      window.clearTimeout(viewportRefreshTimeoutRef.current);
    }
    viewportRefreshTimeoutRef.current = window.setTimeout(() => {
      void refreshViewportHotspots();
    }, 250);
  }

  function currentFilters() {
    return filtersRef.current ?? activeFilters;
  }

  function currentMapBbox(): HotspotBbox | null {
    const bounds = mapRef.current?.getBounds();
    if (!bounds) {
      return null;
    }
    const west = clampLongitude(bounds.getWest());
    const east = clampLongitude(bounds.getEast());
    return [
      Math.min(west, east),
      clampLatitude(bounds.getSouth()),
      Math.max(west, east),
      clampLatitude(bounds.getNorth())
    ];
  }

  function fitMapToBbox([west, south, east, north]: HotspotBbox) {
    const map = mapRef.current;
    if (!map || west === east || south === north) {
      return;
    }
    map.fitBounds(
      [
        [west, south],
        [east, north]
      ],
      {
        duration: 700,
        maxZoom: kecamatan ? 12 : kabupaten ? 10 : 7,
        padding: {
          top: 100,
          bottom: bottomRailOpen ? 260 : 80,
          left: sidebarCollapsed ? 100 : 380,
          right: rightRailOpen ? 420 : 100
        }
      }
    );
  }

  function resetMapView() {
    clearScenePreview();
    setSelected(null);
    mapRef.current?.flyTo({ center: DEFAULT_MAP_CENTER, zoom: DEFAULT_MAP_ZOOM, duration: 700 });
  }

  function resizeStatistics(event: PointerEvent<HTMLButtonElement>) {
    if (!railResizeRef.current) return;
    setBottomRailHeight(Math.max(200, Math.min(
      window.innerHeight - 80,
      railResizeRef.current.height + railResizeRef.current.y - event.clientY
    )));
  }

  function shouldFetchHotspotFeatures(filters: HotspotFilters, bbox: HotspotBbox | null) {
    if (!bbox) {
      return false;
    }
    return (
      defaultDateInitializedRef.current ||
      Boolean(filters.observedFrom.trim() || filters.observedTo.trim())
    );
  }

  function toggleBboxSelection() {
    setBboxSelection((current) =>
      current.active
        ? inactiveBboxSelection()
        : { active: true, dragging: false, start: null, current: null }
    );
  }

  function startBboxSelection(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }
    const point = pointerPoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    setBboxSelection({ active: true, dragging: true, start: point, current: point });
  }

  function moveBboxSelection(event: PointerEvent<HTMLDivElement>) {
    const point = pointerPoint(event);
    setBboxSelection((current) =>
      current.active && current.dragging
        ? { ...current, current: point }
        : current
    );
  }

  function finishBboxSelection(event: PointerEvent<HTMLDivElement>) {
    if (
      !bboxSelection.active ||
      !bboxSelection.dragging ||
      !bboxSelection.start ||
      !bboxSelection.current
    ) {
      return;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const selectedBbox = selectedMapBbox(bboxSelection.start, bboxSelection.current);
    if (!selectedBbox) {
      setBboxSelection({ active: true, dragging: false, start: null, current: null });
      return;
    }
    setBboxSelection(inactiveBboxSelection());
    fitMapToBbox(selectedBbox);
  }

  function selectedMapBbox(start: ScreenPoint, current: ScreenPoint): HotspotBbox | null {
    const map = mapRef.current;
    if (!map) {
      return null;
    }
    const minX = Math.min(start.x, current.x);
    const maxX = Math.max(start.x, current.x);
    const minY = Math.min(start.y, current.y);
    const maxY = Math.max(start.y, current.y);
    if (maxX - minX < 10 || maxY - minY < 10) {
      return null;
    }
    const southwest = map.unproject([minX, maxY]);
    const northeast = map.unproject([maxX, minY]);
    return [
      Math.min(southwest.lng, northeast.lng),
      clampLatitude(Math.min(southwest.lat, northeast.lat)),
      Math.max(southwest.lng, northeast.lng),
      clampLatitude(Math.max(southwest.lat, northeast.lat))
    ];
  }

  function toggleSatellite(satellite: string) {
    setSatellites((current) =>
      current.includes(satellite)
        ? current.filter((item) => item !== satellite)
        : [...current, satellite]
    );
  }

  function toggleDetailSection(section: DetailSection) {
    setDetailSections((current) => ({ ...current, [section]: !current[section] }));
  }

  function updateProvince(value: string) {
    // Downstream administrative selections are only valid within their parent.
    setProvince(value);
    setKabupaten("");
    setKecamatan("");
  }

  function updateKabupaten(value: string) {
    setKabupaten(value);
    setKecamatan("");
  }

  function setCalendarDates(from: string, to: string) {
    defaultDateInitializedRef.current = true;
    setObservationWindow({ mode: "calendar", from, to });
  }

  function applyRollingPreset(hours: RollingHours) {
    defaultDateInitializedRef.current = true;
    setObservationWindow({ mode: "rolling", hours, endMs: Date.now() });
  }

  function refreshDashboard() {
    void refreshOperational();
    if (rollingHours !== null) {
      applyRollingPreset(rollingHours);
    } else {
      void refresh();
      setRefreshKey((key) => key + 1);
    }
  }

  function updateBasemap() {
    const map = mapRef.current;
    if (!map?.getLayer("osm") || !map.getLayer("esri-world-imagery")) {
      return;
    }
    map.setLayoutProperty("osm", "visibility", basemap === "street" ? "visible" : "none");
    map.setLayoutProperty(
      "esri-world-imagery",
      "visibility",
      basemap === "satellite" ? "visible" : "none"
    );
  }

  function clearScenePreview() {
    removeSceneOverlay(mapRef.current);
    setPreviewVisible(false);
    setHotspotsHidden(false);
  }

  function updateMapRegionHighlight() {
    const map = mapRef.current;
    if (!map?.getLayer(HOTSPOT_FILL_LAYER)) {
      return;
    }
    for (const layer of [HOTSPOT_FILL_LAYER, HOTSPOT_CENTER_LAYER]) {
      map.setPaintProperty(layer, "fill-color", hotspotColorExpression(province, kabupaten, kecamatan));
      map.setPaintProperty(layer, "fill-opacity", hotspotOpacityExpression(province, kabupaten, kecamatan));
    }
    map.setPaintProperty(HOTSPOT_FOOTPRINT_EDGE_LAYER, "line-color",
      hotspotColorExpression(province, kabupaten, kecamatan));
    map.setPaintProperty(HOTSPOT_FOOTPRINT_EDGE_LAYER, "line-opacity",
      hotspotOpacityExpression(province, kabupaten, kecamatan));
    map.setPaintProperty(HOTSPOT_ADJACENT_MARKER_LAYER, "circle-color",
      hotspotColorExpression(province, kabupaten, kecamatan));
    for (const property of ["circle-opacity", "circle-stroke-opacity"] as const) {
      map.setPaintProperty(HOTSPOT_ADJACENT_MARKER_LAYER, property,
        adjacentMarkerOpacityExpression(province, kabupaten, kecamatan));
    }
  }

  async function exportGeoJson() {
    setIsExporting(true);
    try {
      // Map rendering is bbox-aware, but export must represent the complete
      // sidebar filter set. Intentionally omit bbox here.
      const filteredHotspots = await getHotspots(activeFilters, null);
      const blob = new Blob([JSON.stringify(filteredHotspots, null, 2)], {
        type: "application/geo+json"
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = geoJsonExportName(activeFilters, observationWindow);
      link.click();
      URL.revokeObjectURL(url);
      await recordGeoJsonExport(filteredHotspots.features.length).catch((error) => {
        console.warn("Could not record GeoJSON export activity", error);
      });
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <main className={`app-shell ${rightRailOpen ? "" : "rail-collapsed"} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <aside className={`sidebar ${sidebarCollapsed ? "collapsed" : ""}`}>
        <div className="brand">
          <button className="brand-logo-button" onClick={() => setSidebarCollapsed((collapsed) => !collapsed)} title="Toggle sidebar" aria-label="Toggle sidebar">
            <img className="brand-logo" src={hotspotIcon} alt="" />
          </button>
          {!sidebarCollapsed ? (
          <button className="brand-title" onClick={resetMapView} title="Reset map to Indonesia">
            <span className="brand-name">BRIN Fire Hotspot</span>
            <span className="brand-subtitle">Indonesia active fire monitoring</span>
          </button>
          ) : null}
        </div>

        {!sidebarCollapsed ? (
        <>
        <section className="panel access-panel">
          {accessLoading ? <p>Checking account…</p> : null}
          {!accessLoading && !authenticated ? (
            <>
              <strong>Satellite scene access</strong>
              <p>Sign in to request imagery and download scene assets.</p>
              <div className="access-actions">
                <button onClick={() => void login()}><LogIn size={14} /> Sign in</button>
                <button onClick={() => void register()}><UserPlus size={14} /> Register</button>
              </div>
            </>
          ) : null}
          {!accessLoading && authenticated && membership ? (
            <>
              <strong>{tokenProfile().name || tokenProfile().email}</strong>
              <p>{membership.role}{membership.role === "mage" ? ` · ${formatCount(membership.token_balance)} tokens` : ""}</p>
              <button onClick={() => void logout()}><LogOut size={14} /> Sign out</button>
            </>
          ) : null}
          {!accessLoading && authenticated && !membership ? (
            <>
              <strong>{tokenProfile().name || tokenProfile().email}</strong>
              {access?.pending_requests.some((item) => item.application === "hotspot-new") ? (
                <p>Your Hotspot access request is awaiting approval.</p>
              ) : (
                <div className="access-request-row">
                  <select
                    value={accessRole}
                    onChange={(event) => setAccessRole(event.target.value as typeof accessRole)}
                  >
                    <option value="explorer">Explorer</option>
                    <option value="mage">Mage</option>
                    <option value="sage">Sage</option>
                  </select>
                  <button onClick={() => void submitAccessRequest()}>Request access</button>
                </div>
              )}
              <button className="link-button" onClick={() => void logout()}>Sign out</button>
            </>
          ) : null}
          {accessError ? <p className="access-error">{accessError}</p> : null}
        </section>
        <section className="panel metrics">
          <Metric icon={<Layers size={18} />} label="Clusters" value={currentCounts.clusters} />
          <Metric icon={<Flame size={18} />} label="Pixels" value={currentCounts.pixels} />
          <Metric
            className="metric-wide"
            icon={<Activity size={18} />}
            label="Latest observation"
            value={formatWibTimestamp(latest)}
          />
        </section>
        {loadError && <p className="panel access-error" role="alert">{loadError}</p>}

        <section className="panel controls">
          <div className="panel-title">
            <Search size={16} />
            <span>Filters</span>
          </div>
          <div className="segmented">
            <button className={kind === "cluster" ? "active" : ""} onClick={() => { clearScenePreview(); setSelected(null); setKind("cluster"); }}>Cluster</button>
            <button className={kind === "pixel" ? "active" : ""} onClick={() => { clearScenePreview(); setSelected(null); setKind("pixel"); }}>Pixel</button>
          </div>
          {kind === "cluster" ? (
            <div className="segmented cluster-methods" aria-label="Cluster view">
              <button className={clusterMethod === "distance" ? "active" : ""} onClick={() => { clearScenePreview(); setSelected(null); setClusterMethod("distance"); }}>Center and circle</button>
              <button className={clusterMethod === "adjacent" ? "active" : ""} onClick={() => { clearScenePreview(); setSelected(null); setClusterMethod("adjacent"); }}>Connected footprints</button>
            </div>
          ) : null}
          {kind === "cluster" && clusterMethod === "distance" ? (
            <p className="helper-text">Circles enclose detected pixels, not fire area; they are enlarged at low zoom for visibility.</p>
          ) : null}
          {kind === "cluster" && clusterMethod === "adjacent" ? (
            <p className="helper-text">Within a scene, SNPP and NOAA20 footprints with gaps under one pixel width on both axes share a cluster; overlaps merge. Map polygons fill connected gaps, but reported area excludes them. Enlarged low-zoom shapes may appear to overlap.</p>
          ) : null}
          <div className="control-group">
            <div className="segmented confidence-presets" role="group" aria-label="Minimum confidence">
              {CONFIDENCE_BANDS.map(({ label, min }) => (
                <button key={label} aria-pressed={minConfidence === min}
                  className={minConfidence === min ? "active" : ""}
                  onClick={() => setMinConfidence(min)}>{label}</button>
              ))}
            </div>
            <details className="confidence-mapping">
              <summary>Numeric threshold and sensor mapping</summary>
              <label className="range-label">
                <span>Numeric minimum (0–9) <strong aria-hidden="true">{minConfidence}</strong></span>
                <input min="0" max="9" value={minConfidence}
                  onChange={(event) => setMinConfidence(Number(event.target.value))} type="range" />
              </label>
              <p>Low includes all scores, Medium includes 8–9, and High includes only 9.</p>
              <p>VIIRS (SNPP, NOAA-20) keeps its source codes 7, 8 and 9. Landsat 8 translates its source
                labels to 7 (Low), 8 (Medium) and 9 (High).</p>
              <p>MODIS (Aqua, Terra) maps its source scores to 7 (above 0 through 30), 8 (above 30
                through 80), and 9 (above 80). The parser skips scores of 0 or below.</p>
              <p>Cluster confidence is the rounded mean of the member pixel scores.</p>
            </details>
          </div>
          <div className="datetime-grid">
            <label>
              From date (WIB)
              <input
                type="date"
                value={fromDate}
                onChange={(event) => setCalendarDates(event.target.value, toDate)}
              />
            </label>
            <label>
              To date (WIB)
              <input
                type="date"
                value={toDate}
                onChange={(event) => setCalendarDates(fromDate, event.target.value)}
              />
            </label>
          </div>
          <div className="date-preset-grid">
            {ROLLING_HOURS.map((hours) => (
              <button key={hours} className="date-filter-button" aria-pressed={rollingHours === hours}
                onClick={() => applyRollingPreset(hours)}>Last {hours} hours</button>
            ))}
            <button className="date-filter-button" title="Seven calendar dates in WIB, including today"
              onClick={() => {
                const range = recentCalendarDays(7);
                setCalendarDates(range.from, range.to);
              }}>Last 7 days</button>
          </div>
          {rollingHours !== null && (
            <div className="control-group">
              <span>{formatWibTimestamp(observedFrom, "medium")} – {formatWibTimestamp(observedTo, "medium")}</span>
              <button className="date-filter-button" onClick={() => setCalendarDates(fromDate, toDate)}>
                Use full calendar dates
              </button>
            </div>
          )}
          <label className="text-filter">
            Provinsi
            <input
              className={!province ? "unselected" : ""}
              list="province-options"
              value={province}
              onChange={(event) => updateProvince(event.target.value)}
              placeholder="All provinces"
            />
            <datalist id="province-options">
              {locations.provinces.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          </label>
          <label className="text-filter">
            Kota/Kabupaten
            <input
              className={!kabupaten ? "unselected" : ""}
              disabled={!province}
              list="kabupaten-options"
              value={kabupaten}
              onChange={(event) => updateKabupaten(event.target.value)}
              placeholder={province ? "All kota/kabupaten in selected province" : "Select provinsi first"}
            />
            <datalist id="kabupaten-options">
              {locations.kabupaten.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          </label>
          <label className="text-filter">
            Kecamatan
            <input
              className={!kecamatan ? "unselected" : ""}
              disabled={!kabupaten}
              list="kecamatan-options"
              value={kecamatan}
              onChange={(event) => setKecamatan(event.target.value)}
              placeholder={kabupaten ? "All kecamatan in selected kota/kabupaten" : "Select kota/kabupaten first"}
            />
            <datalist id="kecamatan-options">
              {locations.kecamatan.map((option) => (
                <option key={option} value={option} />
              ))}
            </datalist>
          </label>
          <div className="satellite-grid">
            {SATELLITES.map((satellite) => (
              <button
                key={satellite}
                className={satellites.includes(satellite) ? "selected" : ""}
                onClick={() => toggleSatellite(satellite)}
              >
                <Satellite size={15} />
                {satelliteLabel(satellite)}
              </button>
            ))}
          </div>
        </section>
        </>
        ) : null}
      </aside>

      <section className="map-area">
        <div className="map-toolbar">
          <div className="toolbar-count">
            <strong>{formatCount(hotspotsHidden ? 0 : visibleCount)}</strong>
            <span> visible {kind}s</span>
          </div>
          <div className="basemap-switch" aria-label="Basemap">
            <MapIcon className="segmented-icon" size={16} />
            <button className={basemap === "street" ? "active" : ""} onClick={() => setBasemap("street")}>
              Street
            </button>
            <button className={basemap === "satellite" ? "active" : ""} onClick={() => setBasemap("satellite")}>
              Satellite
            </button>
          </div>
          <button className="toolbar-button" onClick={() => setRightRailOpen((open) => !open)}>
            {rightRailOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            Details
          </button>
          <button className="toolbar-button" onClick={() => setBottomRailOpen((open) => !open)}><BarChart3 size={16} /> Statistics</button>
          <button
            className={`toolbar-button ${bboxSelection.active ? "active" : ""}`}
            onClick={toggleBboxSelection}
          >
            <Crosshair size={16} /> Bbox
          </button>
          <button className="toolbar-button" onClick={refreshDashboard}><RefreshCw size={16} /> Refresh</button>
          {previewVisible ? (
            <button className="toolbar-button" aria-pressed={hotspotsHidden} onClick={() => setHotspotsHidden((hidden) => !hidden)}>
              {hotspotsHidden ? "Show" : "Hide"} hotspot {kind === "cluster" ? "clusters" : "pixels"}
            </button>
          ) : null}
          <button className="toolbar-button" onClick={() => void exportGeoJson()} disabled={isExporting}>
            <Download size={16} /> {isExporting ? "Exporting" : "GeoJSON"}
          </button>
        </div>
        <div ref={mapNodeRef} className="map" />
        {bboxSelection.active && (
          <div
            className="bbox-selection-layer"
            onPointerDown={startBboxSelection}
            onPointerMove={moveBboxSelection}
            onPointerUp={finishBboxSelection}
            onPointerCancel={() => setBboxSelection(inactiveBboxSelection())}
          >
            {bboxSelection.dragging && bboxSelection.start && bboxSelection.current && (
              <div
                className="bbox-selection-box"
                style={selectionBoxStyle(bboxSelection.start, bboxSelection.current)}
              />
            )}
          </div>
        )}
        {selected && (
          <FeatureInspector
            key={JSON.stringify([selected.id, selected.geometry, selected.properties?.scene_id, selected.properties?.observed_at])}
            feature={selected}
            previewVisible={previewVisible}
            onClose={() => {
              clearScenePreview();
              setSelected(null);
            }}
            onScenePreview={(scene) => {
              if (scene) {
                showSceneOverlay(mapRef.current, scene);
                setPreviewVisible(true);
                setHotspotsHidden(false);
              } else {
                clearScenePreview();
              }
            }}
          />
        )}
        {bottomRailOpen && (
          <section className="bottom-rail" ref={bottomRailRef}
            style={bottomRailHeight === null ? undefined : { height: bottomRailHeight }}>
            <button className="statistics-resize-handle"
              aria-label="Resize statistics panel"
              title="Drag to resize statistics panel"
              onPointerDown={(event) => {
                railResizeRef.current = {
                  y: event.clientY,
                  height: bottomRailRef.current?.offsetHeight ?? 0
                };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={resizeStatistics}
              onPointerUp={() => { railResizeRef.current = null; }}
              onPointerCancel={() => { railResizeRef.current = null; }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                setBottomRailHeight(Math.max(200, Math.min(window.innerHeight - 80,
                  (bottomRailRef.current?.offsetHeight ?? 200) + (event.key === "ArrowUp" ? 40 : -40)
                )));
              }}
            />
            <div className="statistics-grid">
              <StatisticsPanel
                kind={kind}
                statistics={statistics}
                satellites={satellites}
                province={province}
                kabupaten={kabupaten}
                kecamatan={kecamatan}
                search={statisticsSearch}
                selectedValue={trendSelection?.value ?? ""}
                onSearch={(value) => {
                  setStatisticsSearch(value);
                  const level = statistics?.level;
                  if (level && level !== "satellite") {
                    setTrendSelection(value ? { level, value: `%${value}%`, label: value } : null);
                  }
                }}
                onSelect={(value) => {
                  setStatisticsSearch(value);
                  const level = statistics?.level;
                  if (level && level !== "satellite") {
                    setTrendSelection({ level, value, label: value });
                  }
                }}
              />
              <TrendPanel kind={kind} trend={trend} satellites={satellites}
                location={trendSelection?.label || kecamatan || kabupaten || province} />
            </div>
          </section>
        )}
      </section>

      {rightRailOpen && (
        <aside className="right-rail">
          <section className="panel status-panel">
            <button className="panel-title collapsible-title" onClick={() => toggleDetailSection("status")}>
              <span><Layers size={16} /> Status</span>
              {detailSections.status ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {detailSections.status ? (
              <div className="collapsible-content">
                {sourceStatusRows.map((status) => (
                  <div className="status-row" key={`${status.satellite}-${status.status}`}>
                    <span>{satelliteLabel(status.satellite)} · {status.status}</span>
                    <strong>{status.count}</strong>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
          <section className="panel list-panel">
            <button className="panel-title collapsible-title" onClick={() => toggleDetailSection("runs")}>
              <span><Activity size={16} /> Recent Runs</span>
              {detailSections.runs ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {detailSections.runs ? (
              <div className="collapsible-content">
                {latestRunsBySatellite.map((run) => (
                  <Row
                    key={run.id}
                    title={`${satelliteLabel(run.satellite)} ${run.status}`}
                    meta={formatWibTimestamp(run.started_at)}
                  />
                ))}
              </div>
            ) : null}
          </section>
          <section className="panel">
            <button className="panel-title collapsible-title" onClick={() => toggleDetailSection("sources")}>
              <span><Database size={16} /> Source Files</span>
              {detailSections.sources ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {detailSections.sources ? (
              <div className="collapsible-content">
                {latestSourcesBySatellite.map(([satellite, satelliteSources]) => (
                  <div className="satellite-group" key={satellite}>
                    <div className="group-title">{satelliteLabel(satellite)}</div>
                    {satelliteSources.map((source) => (
                      <Row
                        key={`${source.satellite}-${source.path}`}
                        title={source.status}
                        meta={source.path.split("/").at(-1) ?? source.path}
                      />
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        </aside>
      )}
    </main>
  );
}

function latestRunPerSatellite(runs: IngestionRun[]) {
  // The API returns recent runs globally; the right rail needs one latest item
  // per satellite to avoid letting busy satellites hide quieter ones.
  const latest = new Map<string, IngestionRun>();
  for (const run of runs) {
    const current = latest.get(run.satellite);
    if (!current || new Date(run.started_at) > new Date(current.started_at)) {
      latest.set(run.satellite, run);
    }
  }
  return Array.from(latest.values()).sort((a, b) => a.satellite.localeCompare(b.satellite));
}

function latestSourcesPerSatellite(sources: SourceFile[], limit: number) {
  // Group source files by satellite so the operator can see recent checkpoint
  // activity across all enabled feeds.
  const grouped = new Map<string, SourceFile[]>();
  for (const source of sources) {
    const items = grouped.get(source.satellite) ?? [];
    items.push(source);
    grouped.set(source.satellite, items);
  }
  return Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([satellite, items]) => [
      satellite,
      items
        .sort((a, b) => sourceTime(b) - sourceTime(a))
        .slice(0, limit)
    ] as const);
}

function sourceTime(source: SourceFile) {
  const value = source.processed_at ?? source.observed_at;
  return value ? observationTimeMs(value) : 0;
}

function inactiveBboxSelection(): BboxSelectionState {
  return { active: false, dragging: false, start: null, current: null };
}

function geoJsonExportName(filters: HotspotFilters, range: ObservationWindow) {
  const [from, to] = range.mode === "rolling"
    ? [filters.observedFrom.replace(/[:.]/g, ""), filters.observedTo.replace(/[:.]/g, "")]
    : [range.from, range.to];
  const datePart = from && from === to ? from : `${from || "start"}_${to || "end"}`;
  return `brin-hotspots-${filters.kind}-${datePart}.geojson`;
}

function pointerPoint(event: PointerEvent<HTMLDivElement>): ScreenPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: event.clientX - rect.left,
    y: event.clientY - rect.top
  };
}

function selectionBoxStyle(start: ScreenPoint, current: ScreenPoint) {
  const left = Math.min(start.x, current.x);
  const top = Math.min(start.y, current.y);
  return {
    left,
    top,
    width: Math.abs(current.x - start.x),
    height: Math.abs(current.y - start.y)
  };
}

/**
 * Mirrors the MapLibre confidence color expression for React-rendered controls.
 * Stops are intentionally shared by value with confidenceColorExpression().
 */
function confidenceColor(confidence: number) {
  const stops = [
    { value: 0, color: [255, 255, 255] },
    { value: 6, color: [244, 211, 94] },
    { value: 8, color: [242, 142, 43] },
    { value: 9, color: [215, 25, 32] }
  ];
  const clamped = Math.max(0, Math.min(9, confidence));
  const upperIndex = stops.findIndex((stop) => clamped <= stop.value);
  const upper = stops[Math.max(upperIndex, 1)];
  const lower = stops[Math.max(upperIndex - 1, 0)];
  const span = upper.value - lower.value || 1;
  const ratio = (clamped - lower.value) / span;
  const rgb = lower.color.map((channel, index) =>
    Math.round(channel + (upper.color[index] - channel) * ratio)
  );
  return `rgb(${rgb.join(", ")})`;
}

/**
 * MapLibre expression for hotspot confidence colors.
 * The same stop values are used by confidenceColor() for the sidebar scale.
 */
function confidenceColorExpression(): maplibregl.ExpressionSpecification {
  return [
    "interpolate",
    ["linear"],
    ["get", "confidence"],
    0,
    "#ffffff",
    6,
    "#f4d35e",
    8,
    "#f28e2b",
    9,
    "#d71920"
  ];
}

function hotspotColorExpression(
  province: string,
  kabupaten: string,
  kecamatan: string
): maplibregl.ExpressionSpecification {
  const confidenceColor = confidenceColorExpression();
  const regionMatch = regionMatchExpression(province, kabupaten, kecamatan);
  if (!regionMatch) {
    return confidenceColor;
  }
  // Keep selected-region hotspots on the confidence ramp and grey out
  // non-selected regions without removing them from spatial context.
  return ["case", regionMatch, confidenceColor, "#9aa6b5"];
}

function hotspotOpacityExpression(
  province: string,
  kabupaten: string,
  kecamatan: string
): maplibregl.ExpressionSpecification {
  const regionMatch = regionMatchExpression(province, kabupaten, kecamatan);
  const extent: maplibregl.ExpressionSpecification = ["==", ["get", "is_cluster_extent"], true];
  const normalOpacity: maplibregl.ExpressionSpecification = ["case", extent, 0.2, 0.9];
  if (!regionMatch) {
    return normalOpacity;
  }
  return ["case", regionMatch, normalOpacity, ["case", extent, 0.08, 0.32]];
}

function adjacentMarkerOpacityExpression(
  province: string,
  kabupaten: string,
  kecamatan: string
): maplibregl.ExpressionSpecification {
  const opacity = hotspotOpacityExpression(province, kabupaten, kecamatan);
  return ["interpolate", ["linear"], ["zoom"], 0, opacity, 8, opacity, 12, 0];
}

function regionMatchExpression(
  province: string,
  kabupaten: string,
  kecamatan: string
): maplibregl.ExpressionSpecification | null {
  // Match the most specific administrative selection currently active.
  if (kecamatan) {
    return ["==", ["get", "kecamatan"], kecamatan];
  }
  if (kabupaten) {
    return ["==", ["get", "kabupaten"], kabupaten];
  }
  if (province) {
    return ["==", ["get", "province"], province];
  }
  return null;
}

function StatisticsPanel({
  kind,
  statistics,
  satellites,
  province,
  kabupaten,
  kecamatan,
  search,
  selectedValue,
  onSearch,
  onSelect
}: {
  kind: HotspotKind;
  statistics: HotspotStatistics | null;
  satellites: string[];
  province: string;
  kabupaten: string;
  kecamatan: string;
  search: string;
  selectedValue: string;
  onSearch: (value: string) => void;
  onSelect: (value: string) => void;
}) {
  const isAdministrativeLevel = statistics?.level !== "satellite";
  const searchLabel = statistics?.level === "kabupaten" ? "Search kota/kabupaten"
    : statistics?.level === "kecamatan" ? "Search kecamatan" : "Search provinsi";
  const items = statistics?.items ?? [];
  const maxTotal = Math.max(...items.map((item) => item.total), 0);
  return (
    <section className="panel statistics-panel">
      <div className="panel-title">
        <BarChart3 size={16} />
        <span>Statistics</span>
      </div>
      <div className="chart-context">
        <strong>{statisticsTitle(statistics?.level, province, kabupaten, kecamatan)}</strong>
        <span>{kind}s by selected satellites</span>
      </div>
      {isAdministrativeLevel && (
        <label className="province-search">
          <Search size={15} />
          <input type="search" placeholder={searchLabel} aria-label={searchLabel}
            value={search}
            onChange={(event) => onSearch(event.target.value)} />
        </label>
      )}
      <div className="chart-legend">
        {satellites.map((satellite) => (
          <span key={satellite}>
            <i style={{ background: satelliteColor(satellite) }} />
            {satelliteLabel(satellite)}
          </span>
        ))}
      </div>
      <div className="stacked-chart">
        {items.length === 0 && <div className="empty-chart">No matching hotspots</div>}
        {items.map((item) => (
          <button type="button" className="chart-row province-chart-row" key={item.label}
            aria-pressed={isAdministrativeLevel && selectedValue === item.label}
            disabled={!isAdministrativeLevel}
            onClick={() => onSelect(item.label)}>
            <span className="chart-row-label">
              <span>{item.label}</span>
              <strong>{formatCount(item.total)}</strong>
            </span>
            <span className="chart-track">
              <span className="chart-stack" style={{ width: `${barWidth(item.total, maxTotal)}%` }}>
                {satellites.map((satellite) => {
                  const value = item.satellites[satellite] ?? 0;
                  if (value <= 0) {
                    return null;
                  }
                  return (
                    <span
                      key={satellite}
                      title={`${satelliteLabel(satellite)}: ${formatCount(value)}`}
                      style={{
                        background: satelliteColor(satellite),
                        width: `${(value / item.total) * 100}%`
                      }}
                    />
                  );
                })}
              </span>
            </span>
            <span className="chart-values">
              {satellites
                .filter((satellite) => (item.satellites[satellite] ?? 0) > 0)
                .map((satellite) => (
                  <span key={satellite} style={{ color: satelliteColor(satellite) }}>
                    {satelliteLabel(satellite)} {formatCount(item.satellites[satellite])}
                  </span>
                ))}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function TrendPanel({
  kind,
  trend,
  satellites,
  location
}: {
  kind: HotspotKind;
  trend: HotspotTrend | null;
  satellites: string[];
  location: string;
}) {
  const items = trend?.items ?? [];
  const satelliteTotals = satellites
    .map((satellite) => ({
      satellite,
      total: items.reduce((sum, item) => sum + (item.satellites[satellite] ?? 0), 0)
    }))
    .filter((item) => item.total > 0);
  // The backend returns satellite counts by day; the frontend adds the total
  // series so operators can compare individual feeds with aggregate activity.
  const series = [
    ...satellites.map((satellite) => ({
      key: satellite,
      label: satelliteLabel(satellite),
      color: satelliteColor(satellite),
      values: items.map((item) => item.satellites[satellite] ?? 0)
    })),
    {
      key: "total",
      label: "TOTAL",
      color: "#142333",
      values: items.map((item) => item.total)
    }
  ];
  const maxValue = Math.max(...series.flatMap((item) => item.values), 0);
  return (
    <section className="panel trend-panel">
      <div className="panel-title">
        <Activity size={16} />
        <span>Daily Trend</span>
      </div>
      <div className="chart-context">
        <strong>{kind}s per day (WIB)</strong>
        <span>{location || "Selected satellites and total"}</span>
      </div>
      <div className="trend-summary">
        <strong>{formatCount(items.reduce((sum, item) => sum + item.total, 0))} total</strong>
        {satelliteTotals.map((item) => (
          <span key={item.satellite} style={{ color: satelliteColor(item.satellite) }}>
            {satelliteLabel(item.satellite)} {formatCount(item.total)}
          </span>
        ))}
      </div>
      <div className="chart-legend">
        {series.map((item) => (
          <span key={item.key}>
            <i style={{ background: item.color }} />
            {item.label}
          </span>
        ))}
      </div>
      {items.length === 0 ? (
        <div className="empty-chart">No matching hotspots</div>
      ) : (
        <>
          <svg className="line-chart" viewBox="0 0 640 220" role="img" aria-label="Daily hotspot trend">
            <line className="axis-line" x1="42" y1="174" x2="610" y2="174" />
            <line className="axis-line" x1="42" y1="24" x2="42" y2="174" />
            {[0.25, 0.5, 0.75, 1].map((tick) => (
              <line
                className="grid-line"
                key={tick}
                x1="42"
                x2="610"
                y1={174 - tick * 150}
                y2={174 - tick * 150}
              />
            ))}
            {series.map((item) => (
              <polyline
                fill="none"
                key={item.key}
                points={linePoints(item.values, maxValue)}
                stroke={item.color}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={item.key === "total" ? 3 : 2}
              />
            ))}
            {items.map((item, index) => (
              <text className="axis-label" key={item.date} x={xPosition(index, items.length)} y="198">
                {formatWibDay(item.date)}
              </text>
            ))}
            <text className="axis-value" x="8" y="30">{formatCount(maxValue)}</text>
            <text className="axis-value" x="8" y="178">0</text>
          </svg>
          <div className="trend-day-values">
            {items.map((item) => {
              const dailySatellites = satellites
                .map((satellite) => ({
                  satellite,
                  total: item.satellites[satellite] ?? 0
                }))
                .filter((dailyItem) => dailyItem.total > 0);
              return (
                <details className="trend-day" key={item.date}>
                  <summary>
                    <strong>
                      <span className="trend-day-date">{formatWibDay(item.date)}</span>
                      <span>{formatCount(item.total)} total</span>
                    </strong>
                    <span className="trend-day-platforms">
                    {dailySatellites.map((dailyItem) => (
                      <span key={dailyItem.satellite} style={{ color: satelliteColor(dailyItem.satellite) }}>
                        {satelliteLabel(dailyItem.satellite)} {formatCount(dailyItem.total)}
                      </span>
                    ))}
                    </span>
                  </summary>
                  <div className="confidence-table-wrap">
                    <strong>{kind === "pixel" ? "Pixels" : "Clusters"} by confidence</strong>
                    <table className="confidence-table">
                      <thead><tr><th scope="col">Platform</th>
                        {CONFIDENCE_BANDS.map((band) =>
                          <th scope="col" key={band.label}
                            style={{ color: confidenceColor(band.max) }}>{band.label}</th>)}
                        <th scope="col">Total</th>
                      </tr></thead>
                      <tbody>
                        {[
                          ...SATELLITES.filter((satellite) => satellites.includes(satellite) &&
                            (item.satellites[satellite] ?? 0) > 0).map((satellite) => ({
                            label: satelliteLabel(satellite),
                            counts: item.satellite_confidences[satellite] ?? {},
                            total: item.satellites[satellite] ?? 0
                          })),
                          { label: "Total", counts: item.confidences, total: item.total }
                        ].map((row) => (
                          <tr key={row.label}>
                            <th scope="row">{row.label}</th>
                            {CONFIDENCE_BANDS.map((band) => <td key={band.label}>
                              {formatCount(countConfidenceBand(row.counts, band))}
                            </td>)}
                            <td>{formatCount(row.total)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

function Metric({
  className = "",
  icon,
  label,
  value
}: {
  className?: string;
  icon: React.ReactNode;
  label: string;
  value: number | string | undefined;
}) {
  return (
    <div className={`metric ${className}`.trim()}>
      {icon}
      <span>{label}</span>
      <strong>{value ?? "-"}</strong>
    </div>
  );
}

function statisticsTitle(
  level: HotspotStatistics["level"] | undefined,
  province: string,
  kabupaten: string,
  kecamatan: string
) {
  if (level === "satellite") {
    return `Hotspots in ${kecamatan}`;
  }
  if (level === "kecamatan") {
    return `Kecamatan in ${kabupaten}`;
  }
  if (level === "kabupaten") {
    return `Kota/kabupaten in ${province}`;
  }
  return "Hotspots per provinsi";
}

function barWidth(total: number, maxTotal: number) {
  if (maxTotal <= 0) {
    return 0;
  }
  // Preserve a small visible bar for non-zero values in very skewed groups.
  return Math.max((total / maxTotal) * 100, 3);
}

type HotspotFootprintProperties = HotspotFeature["properties"] & {
  center_latitude: number;
  center_longitude: number;
  is_cluster_extent?: boolean;
  is_cluster_center?: boolean;
  is_adjacent_footprint?: boolean;
  is_adjacent_marker?: boolean;
  display_stroke_px?: number;
};

function hotspotFootprints(
  collection: HotspotCollection,
  kind: HotspotKind,
  method: ClusterMethod,
  zoom: number
): GeoJSON.FeatureCollection<
  GeoJSON.Point | GeoJSON.Polygon | GeoJSON.MultiPolygon,
  HotspotFootprintProperties
> {
  return {
    type: "FeatureCollection",
    features: collection.features.flatMap((feature) => hotspotFootprint(feature, kind, method, zoom))
  };
}

function emptyHotspotCollection(): HotspotCollection {
  return { type: "FeatureCollection", total: 0, features: [] };
}

function hotspotFootprint(
  feature: HotspotFeature,
  kind: HotspotKind,
  method: ClusterMethod,
  zoom: number
): GeoJSON.Feature<
  GeoJSON.Point | GeoJSON.Polygon | GeoJSON.MultiPolygon,
  HotspotFootprintProperties
>[] {
  if (feature.geometry.type === "MultiPolygon") {
    if (typeof feature.properties.center_latitude !== "number" ||
        typeof feature.properties.center_longitude !== "number") return [];
    const latitude = feature.properties.center_latitude;
    const pixelSizeMeters = SATELLITE_PIXEL_SIZE_METERS[feature.properties.satellite] ?? 1000;
    const actualHalfSideMeters = pixelSizeMeters / 2;
    const visibleHalfSideMeters = zoom >= 12 ? actualHalfSideMeters
      : Math.max(actualHalfSideMeters, minimumVisibleHalfSideMeters(latitude, zoom));
    const footprint: GeoJSON.Feature<GeoJSON.MultiPolygon, HotspotFootprintProperties> = {
      type: "Feature",
      id: feature.id,
      geometry: feature.geometry,
      properties: {
        ...feature.properties,
        center_latitude: latitude,
        center_longitude: feature.properties.center_longitude,
        is_adjacent_footprint: true,
        display_stroke_px: 2 * (visibleHalfSideMeters - actualHalfSideMeters) /
          metersPerPixel(latitude, zoom)
      }
    };
    return [footprint, {
      type: "Feature",
      id: feature.id === undefined ? undefined : `${feature.id}-marker`,
      geometry: {
        type: "Point",
        coordinates: [feature.properties.center_longitude, latitude]
      },
      properties: {
        ...footprint.properties,
        is_adjacent_footprint: false,
        is_adjacent_marker: true
      }
    }];
  }
  if (feature.geometry.type !== "Point") {
    return [];
  }
  const [longitude, latitude] = feature.geometry.coordinates;
  const pixelSizeMeters =
    SATELLITE_PIXEL_SIZE_METERS[feature.properties.satellite] ??
    (feature.properties.radius_meters ? feature.properties.radius_meters / 3 : 1000);
  const actualHalfSideMeters = pixelSizeMeters / 2;
  const visibleHalfSideMeters = minimumVisibleHalfSideMeters(latitude, zoom);
  const halfSideMeters =
    zoom >= 12 ? actualHalfSideMeters : Math.max(actualHalfSideMeters, visibleHalfSideMeters);
  const circle = kind === "cluster" && method === "distance";
  const radiusMeters = Math.max(feature.properties.radius_meters ?? pixelSizeMeters / Math.SQRT2,
    zoom >= 12 ? 0 : halfSideMeters * 2);
  const extent: GeoJSON.Feature<GeoJSON.Polygon, HotspotFootprintProperties> = {
    type: "Feature",
    id: feature.id,
    properties: {
      ...feature.properties,
      center_latitude: latitude,
      center_longitude: longitude,
      is_cluster_extent: circle
    },
    geometry: {
      type: "Polygon",
      coordinates: [circle
        ? circleCoordinates(longitude, latitude, radiusMeters)
        : squareCoordinates(longitude, latitude, halfSideMeters)]
    }
  };
  if (!circle) return [extent];
  return [extent, {
    ...extent,
    id: feature.id === undefined ? undefined : `${feature.id}-center`,
    properties: { ...extent.properties, is_cluster_extent: false, is_cluster_center: true },
    geometry: {
      type: "Polygon",
      coordinates: [circleCoordinates(longitude, latitude, halfSideMeters)]
    }
  }];
}

function minimumVisibleHalfSideMeters(latitude: number, zoom: number) {
  return Math.min(metersPerPixel(latitude, zoom) * 3, 20_000);
}

function metersPerPixel(latitude: number, zoom: number) {
  return 156543.03392 * Math.cos((latitude * Math.PI) / 180) / 2 ** zoom;
}

function squareCoordinates(
  longitude: number,
  latitude: number,
  halfSideMeters: number
): GeoJSON.Position[] {
  const latDelta = halfSideMeters / 111_320;
  const lonScale = Math.max(Math.cos((latitude * Math.PI) / 180), 0.15);
  const lonDelta = halfSideMeters / (111_320 * lonScale);
  const west = longitude - lonDelta;
  const east = longitude + lonDelta;
  const south = latitude - latDelta;
  const north = latitude + latDelta;
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
}

function circleCoordinates(longitude: number, latitude: number, radiusMeters: number): GeoJSON.Position[] {
  const longitudeScale = Math.max(Math.cos((latitude * Math.PI) / 180), 0.15);
  return Array.from({ length: 33 }, (_, index) => {
    const angle = (index * Math.PI * 2) / 32;
    return [
      longitude + radiusMeters * Math.cos(angle) / (111_320 * longitudeScale),
      latitude + radiusMeters * Math.sin(angle) / 111_320
    ];
  });
}

function satelliteColor(satellite: string) {
  return SATELLITE_COLORS[satellite] ?? "#627184";
}

function satelliteLabel(satellite: string) {
  return satellite.toLowerCase() === "tera" ? "TERRA" : satellite.toUpperCase();
}

function clampLatitude(value: number) {
  return Math.max(-90, Math.min(90, value));
}

function clampLongitude(value: number) {
  return Math.max(-180, Math.min(180, value));
}

function linePoints(values: number[], maxValue: number) {
  if (values.length === 0) {
    return "";
  }
  return values
    .map((value, index) => `${xPosition(index, values.length)},${yPosition(value, maxValue)}`)
    .join(" ");
}

function xPosition(index: number, count: number) {
  if (count <= 1) {
    return 326;
  }
  return 42 + (index / (count - 1)) * 568;
}

function yPosition(value: number, maxValue: number) {
  if (maxValue <= 0) {
    return 174;
  }
  return 174 - (value / maxValue) * 150;
}

function Row({ title, meta }: { title: string; meta: string }) {
  return (
    <div className="data-row">
      <strong>{title}</strong>
      <span>{meta}</span>
    </div>
  );
}

function FeatureInspector({
  feature,
  previewVisible,
  onClose,
  onScenePreview
}: {
  feature: GeoJSON.Feature;
  previewVisible: boolean;
  onClose: () => void;
  onScenePreview: (scene: SceneResponse | null) => void;
}) {
  const props = feature.properties ?? {};
  const coordinates = pointCoordinates(feature);
  const [scene, setScene] = useState<SceneResponse | null>(null);
  const [sceneError, setSceneError] = useState("");
  const [sceneLoading, setSceneLoading] = useState(false);

  useEffect(() => {
    if (scene?.status !== "pending") {
      return;
    }
    const retry = window.setTimeout(
      () => void loadScene(false),
      (scene.retry_after_seconds ?? 60) * 1000
    );
    return () => window.clearTimeout(retry);
  }, [scene]);

  async function loadScene(acquire = false) {
    if (!coordinates || !props.observed_at || !props.satellite) {
      return;
    }
    setSceneLoading(true);
    setSceneError("");
    onScenePreview(null);
    try {
      const resolved = await requestScene({
        satellite: String(props.satellite),
        observed_at: String(props.observed_at),
        longitude: coordinates.longitude,
        latitude: coordinates.latitude,
        scene_id: props.scene_id ? String(props.scene_id) : null,
        pixel_size_meters: SATELLITE_PIXEL_SIZE_METERS[String(props.satellite)] ?? 1000,
        acquire
      });
      setScene(resolved);
    } catch (error) {
      setSceneError(error instanceof Error ? error.message : "Could not request satellite scene");
    } finally {
      setSceneLoading(false);
    }
  }

  return (
    <div className="inspector">
      <button className="inspector-close" onClick={onClose} aria-label="Close">×</button>
      <h2>{satelliteLabel(String(props.satellite ?? ""))} hotspot</h2>
      <dl>
        <dt>Coordinates</dt><dd>{formatCoordinates(coordinates)}</dd>
        <dt>Confidence</dt><dd>{formatConfidence(props.confidence)}</dd>
        <dt>Observed</dt><dd>{formatWibTimestamp(props.observed_at, "medium")}</dd>
        <dt>Province</dt><dd>{String(props.province ?? "-")}</dd>
        <dt>Kabupaten</dt><dd>{String(props.kabupaten ?? "-")}</dd>
        <dt>Kecamatan</dt><dd>{String(props.kecamatan ?? "-")}</dd>
        <dt>Scene</dt><dd>{String(props.scene_id ?? "-")}</dd>
        {typeof props.pixel_count === "number" ? (
          <><dt>Detected pixels</dt><dd>{props.pixel_count}</dd></>
        ) : null}
        {(props.is_cluster_extent === true || props.is_cluster_center === true) &&
         typeof props.radius_meters === "number" ? (
          <><dt>Approximate enclosing radius</dt>
          <dd>{props.radius_meters.toLocaleString()} m</dd></>
        ) : null}
        {typeof props.footprint_area_m2 === "number" ? (
          <><dt>Approximate active-fire detection footprint area</dt>
          <dd>{(props.footprint_area_m2 / 10_000).toFixed(2)} ha</dd></>
        ) : null}
      </dl>
      <button
        className="scene-request-button"
        disabled={sceneLoading || !coordinates || !props.observed_at}
        onClick={() => void loadScene(false)}
      >
        {sceneLoading ? "Checking GeoCatalog…" : "Load satellite scene"}
      </button>
      {scene?.status === "ready" && scene.asset_url ? (
        <p className="scene-status">
          {scene.can_acquire ? "Radiance available." : "Scene ready."} <a href={scene.asset_url} target="_blank" rel="noreferrer">Download radiance</a>
        </p>
      ) : null}
      {scene?.status === "ready" && scene.dataset ? (
        <p className="scene-status">Catalog dataset: {scene.dataset.title}</p>
      ) : null}
      {scene?.status === "ready" && (scene.reason || !scene.overlay_url) ? (
        <p className="scene-status">{scene.reason || "No map preview is available for this dataset."}</p>
      ) : null}
      {scene?.status === "ready" && scene.overlay_url && scene.overlay_bbox ? (
        <button
          className="scene-preview-toggle"
          role="switch"
          aria-checked={previewVisible}
          onClick={() => onScenePreview(previewVisible ? null : scene)}
        >
          {previewVisible ? "Hide preview from map" : "Show preview on map"}
        </button>
      ) : null}
      {scene?.status === "ready" && scene.can_acquire ? (
        <button className="scene-preview-toggle" disabled={sceneLoading} onClick={() => void loadScene(true)}>
          {sceneLoading ? "Requesting…" : "Re-acquire incomplete scene bundle"}
        </button>
      ) : null}
      {scene?.status === "ready" && scene.bundle_url ? (
        <p className="scene-status">
          <a href={scene.bundle_url}>Download complete bundle (.tar)</a>
        </p>
      ) : null}
      {scene?.status === "ready" && scene.assets.length > 0 ? (
        <ul className="scene-assets">
          {scene.assets.map((asset) => (
            <li key={asset.id}>
              <a href={asset.download_url}>{sceneAssetLabel(asset.role)}</a>
              <span>{asset.title}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {scene?.status === "pending" ? (
        <p className="scene-status">
          {scene.job?.provider === "local"
            ? "GeoCatalog is rendering the fire image from the ground-station pass…"
            : "GeoCatalog queued this scene for download and indexing."}
        </p>
      ) : null}
      {scene?.status === "unavailable" ? (
        <>
          <p className="scene-status">{scene.reason}</p>
          {scene.can_acquire ? (
            <div className="scene-acquisition-choice">
              <button disabled={sceneLoading} onClick={() => void loadScene(true)}>
                {sceneLoading ? "Requesting…" : "Queue acquisition"}
              </button>
              <button disabled={sceneLoading} onClick={() => setScene(null)}>Not now</button>
            </div>
          ) : null}
        </>
      ) : null}
      {sceneError ? <p className="scene-status scene-error">{sceneError}</p> : null}
    </div>
  );
}

function removeSceneOverlay(map: maplibregl.Map | null) {
  if (!map) return;
  if (map.getLayer(SCENE_OVERLAY_LAYER)) {
    map.removeLayer(SCENE_OVERLAY_LAYER);
  }
  if (map.getSource(SCENE_OVERLAY_SOURCE)) {
    map.removeSource(SCENE_OVERLAY_SOURCE);
  }
}

function showSceneOverlay(map: maplibregl.Map | null, scene: SceneResponse) {
  if (!map || !scene.overlay_url || !scene.overlay_bbox) {
    return;
  }
  removeSceneOverlay(map);
  const [west, south, east, north] = scene.overlay_bbox;
  map.addSource(SCENE_OVERLAY_SOURCE, {
    type: "image",
    url: scene.overlay_url,
    coordinates: [
      [west, north],
      [east, north],
      [east, south],
      [west, south]
    ]
  });
  map.addLayer(
    {
      id: SCENE_OVERLAY_LAYER,
      type: "raster",
      source: SCENE_OVERLAY_SOURCE,
      paint: { "raster-opacity": 0.82 }
    },
    HOTSPOT_FILL_LAYER
  );
  map.fitBounds(
    [
      [west, south],
      [east, north]
    ],
    { padding: 64, maxZoom: 12 }
  );
}

function sceneAssetLabel(role: string) {
  return {
    radiance: "Radiance",
    geolocation: "Geolocation",
    overlay: "Map overlay GeoTIFF",
    "overlay-preview": "Map preview PNG"
  }[role] ?? "Scene asset";
}

function pointCoordinates(feature: GeoJSON.Feature) {
  const props = feature.properties ?? {};
  if (
    typeof props.center_latitude === "number" &&
    typeof props.center_longitude === "number"
  ) {
    return { latitude: props.center_latitude, longitude: props.center_longitude };
  }
  if (!feature.geometry || feature.geometry.type !== "Point") {
    return null;
  }
  const [longitude, latitude] = feature.geometry.coordinates;
  return { latitude, longitude };
}

function formatCoordinates(coordinates: { latitude: number; longitude: number } | null) {
  if (!coordinates) {
    return "-";
  }
  return `${coordinates.latitude.toFixed(6)}, ${coordinates.longitude.toFixed(6)}`;
}

function formatConfidence(score: unknown) {
  if (typeof score !== "number") return "—";
  const band = CONFIDENCE_BANDS.find(({ min, max }) => score >= min && score <= max);
  return band ? `${band.label} (${score})` : String(score);
}

function countConfidenceBand(counts: Record<number, number>, band: (typeof CONFIDENCE_BANDS)[number]) {
  let total = 0;
  for (let score: number = band.min; score <= band.max; score++) total += counts[score] ?? 0;
  return total;
}

function formatCount(value: number) {
  return new Intl.NumberFormat("id-ID").format(value);
}

function latestObservation(summary: OperationalSummary | null) {
  return summary?.satellites
    .map((item) => item.latest_observed_at)
    .filter((value): value is string => Boolean(value))
    .sort((a, b) => observationTimeMs(a) - observationTimeMs(b))
    .at(-1);
}
