# Frontend Documentation

This document describes the React frontend for BRIN Hotspot Modernization.

## Frontend Responsibilities

The frontend is an operational map dashboard for hotspot visualization. It is responsible for:

- Displaying hotspot clusters or pixels on an interactive MapLibre map.
- Fetching read-only data from the FastAPI backend.
- Providing filters for date, confidence, satellite, province, kota/kabupaten, and kecamatan.
- Switching between OpenStreetMap street tiles and ESRI World Imagery satellite tiles.
- Showing operational status, recent ingestion runs, and recent source files.
- Showing hotspot statistics and daily trends.
- Exporting the current map GeoJSON payload.

## Source Layout

| Path | Responsibility |
| --- | --- |
| `frontend/src/main.tsx` | React application entry point. |
| `frontend/src/App.tsx` | Main dashboard, map setup, filters, rails, charts, and helper functions. |
| `frontend/src/api.ts` | API client, query-string construction, date conversion, and mock fallback. |
| `frontend/src/types.ts` | TypeScript types matching API responses. |
| `frontend/src/mockData.ts` | Local fallback data used when the API is unavailable. |
| `frontend/src/styles.css` | Application layout and component styling. |
| `frontend/src/assets/hotspot-logo.png` | Dashboard logo. |
| `frontend/nginx.conf` | Nginx config for static frontend serving and `/api/*` proxying. |
| `frontend/Dockerfile` | Multi-stage production image build. |

## Runtime Architecture

The frontend is built with:

- React
- TypeScript
- Vite
- MapLibre GL
- Lucide React icons
- Nginx for production serving

Production container flow:

1. `frontend/Dockerfile` installs dependencies with `npm ci`.
2. Vite builds static assets into `dist/`.
3. Nginx serves the built assets on port `80`.
4. Nginx proxies `/api/*` requests to the API service inside the Docker Compose network.

The browser accesses the frontend at:

```text
http://localhost:8080
```

## API Client

`frontend/src/api.ts` uses this API base:

```ts
const API_BASE = import.meta.env.VITE_HOTSPOT_API_BASE ?? "/api/v1";
```

In Docker Compose, `/api/v1` is proxied by Nginx to the `api` container. For local Vite development, set `VITE_HOTSPOT_API_BASE` if the API is served elsewhere.

Example:

```bash
VITE_HOTSPOT_API_BASE=http://localhost:8000/api/v1 npm --prefix frontend run dev
```

Every API call falls back to mock data if the request fails. This keeps UI development possible when the database or API is not running.

## Main Data Flow

The main dashboard state is stored in `App.tsx`.

Important state groups:

| State | Purpose |
| --- | --- |
| `summary` | Operational summary totals and source-file statuses. |
| `hotspots` | GeoJSON map features and actual filtered total. |
| `statistics` | Grouped hotspot totals for the stacked bar chart. |
| `trend` | Daily hotspot totals for the line chart. |
| `runs` | Recent ingestion runs. |
| `sources` | Recent source-file checkpoint records. |
| `kind` | `cluster` or `pixel`. |
| `clusterProjection` | Fixed frontend cluster projection variant, `epsg4087`. |
| `satellites` | Selected satellite filters. |
| `minConfidence` | Minimum confidence threshold. |
| `observationWindow` | Either full WIB calendar dates or a rolling range in elapsed hours. |
| `province`, `kabupaten`, `kecamatan` | Administrative filters. |
| `rightRailOpen` | Right rail visibility. |
| `bottomRailOpen` | Statistics rail visibility. |
| `basemap` | `street` or `satellite`. |

When filters change, `refresh()` fetches summary, hotspots, statistics, trend, runs, and source files in parallel.

The map source is updated when `hotspots` changes. Region highlighting and basemap visibility are applied through MapLibre paint/layout updates.

## Default Date Behavior

On first load, the frontend requests the most recent observation and opens its WIB calendar date.

The dashboard displays observation times and groups the daily trend in WIB (`Asia/Jakarta`, UTC+07:00). GeoJSON carries UTC observation timestamps with an explicit offset.

| Button | Behavior |
| --- | --- |
| Last 24/48/72 hours | Elapsed hours ending at the current time. The range advances every minute and on Refresh. |
| Last 7 days | Seven full WIB calendar dates, including today. |
| Custom dates | Both dates are inclusive. The first day's lower bound is `00:00:00+07:00`, and the final day's upper bound is `23:59:59.999999+07:00`. |

Editing a date while a rolling preset is active switches to calendar dates. **Use full calendar dates** applies the displayed dates as full days.

## Map

The map is initialized once with MapLibre.

Basemaps:

| Basemap | Source |
| --- | --- |
| Street | OpenStreetMap raster tiles. |
| Satellite | ESRI World Imagery raster tiles. |

Hotspots are rendered from a GeoJSON source named `hotspots` as square footprint polygons:

- pixel and cluster modes use the same colored square footprint size.
- footprint size is zoom-aware, so low zooms use a minimum visible size while close zooms fall back to the satellite's nominal pixel footprint.

Map interactions:

- Clicking a hotspot opens the feature inspector.
- Hovering over a hotspot changes the cursor.
- Activating the Bbox toolbar button lets the operator drag a rectangle, zoom the map to that area, and refresh the visible hotspots from the new viewport.
- Switching basemap toggles raster layer visibility.
- Exporting GeoJSON requests the full sidebar-filtered hotspot set from the API, independent of the current map viewport bbox.
- Selecting province, kota/kabupaten, or kecamatan zooms the map to that administrative area.
- Selecting province, kota/kabupaten, or kecamatan keeps matching hotspots colored and greys out non-selected hotspots.

## Hotspot Colors and Confidence Scale

Confidence values are numeric from `0` to `9`.

The map uses a continuous color ramp:

```text
0 = white
6 = yellow
8 = orange
9 = red
```

The minimum-confidence buttons are cumulative. Low includes all stored scores (0-9), Medium includes 8-9, and High includes only 9. The numeric filter remains available under **Numeric threshold and sensor mapping**. The inspector displays both the class and stored score.

| Source | Interpretation of the stored score |
| --- | --- |
| VIIRS (SNPP, NOAA-20) | The parser keeps the source score. The documented source codes are Low 7, Medium 8 and High 9. |
| Landsat 8 (OLI) | The parser maps the source confidence labels to 7, 8 and 9. |
| MODIS (Aqua, Terra) | Positive source values up to and including 30 map to 7, values above 30 through 80 map to 8, and values above 80 map to 9. The parser skips nonpositive values. |
| Cluster | The stored score is the rounded mean of member pixel scores. |

The July 2020 LAPAN manual defines MODIS raw confidence ranges of 0-29, 30-79 and 80-100. The current normalized archive and parser differ at 0, 30 and 80. Historical normalized rows contain the bucketed score and cannot resolve these boundaries from the stored score alone.

The React helper `confidenceColor()` mirrors the MapLibre expression returned by `confidenceColorExpression()`. Keep those stop values aligned when changing the ramp.

## Filters

The dashboard supports these filters:

| Filter | UI | API behavior |
| --- | --- | --- |
| Cluster/pixel | Segmented control | Sends `kind=cluster` or `kind=pixel`. |
| Clustering projection | Hidden frontend setting | Sends `cluster_projection=epsg4087` for cluster requests. Alternative stored variants remain available through the API. |
| Minimum confidence | Low, Medium, High, or numeric slider | Sends the inclusive stored `min_confidence`. |
| Observation window | Rolling preset or calendar dates in WIB | Sends inclusive `observed_from` and `observed_to` with explicit offsets. |
| Province | Searchable datalist input | Sends `province`; resets kabupaten and kecamatan when changed. |
| Kota/kabupaten | Searchable datalist input | Sends `kabupaten`; enabled after province selection; resets kecamatan when changed. |
| Kecamatan | Searchable datalist input | Sends `kecamatan`; enabled after kabupaten selection. |
| Satellites | Toggle buttons | Sends repeated `satellite` query parameters. |

When no satellite is selected, the frontend returns empty hotspot/statistics/trend responses locally instead of querying the API.

## Rails and Panels

The right rail is hidden by default. It contains:

1. Status counts by satellite and source-file status.
2. Latest ingestion run per satellite.
3. Latest two source files per satellite.

The bottom rail is hidden by default. It contains:

1. A stacked bar chart.
2. A daily trend line chart.

Both rails are controlled from the map toolbar.

## Statistics Chart

The stacked bar chart uses `/statistics`.

Grouping level depends on administrative selection:

| Selection | Chart grouping |
| --- | --- |
| no province | hotspots by province |
| province | hotspots by kota/kabupaten |
| kota/kabupaten | hotspots by kecamatan |
| kecamatan | hotspots by satellite |

Bars are stacked by selected satellites and show values for each chart row.

## Daily Trend Chart

The line chart uses `/trend`.

It shows:

- one line per selected satellite
- one total line
- daily counts for the current filter range

The chart uses the same filters as the map and statistics panel.

## GeoJSON Export

The GeoJSON export button downloads the current `hotspots` payload from frontend state. The frontend requests matching clusters or pixels inside the current map viewport, so the export matches the visualized map data.

## Local Development

Install dependencies:

```bash
npm --prefix frontend install
```

Run the Vite dev server:

```bash
VITE_HOTSPOT_API_BASE=http://localhost:8000/api/v1 npm --prefix frontend run dev
```

Build the frontend:

```bash
npm --prefix frontend run build
```

Build the Docker image:

```bash
docker compose build frontend
```

Run the frontend service:

```bash
docker compose up -d frontend
```

Run API and frontend together:

```bash
docker compose up --build db api frontend
```

## Production Notes

- Rebuild the frontend image after frontend code or asset changes.
- Restart the frontend container after rebuilding if it is already running.
- Keep API and frontend versions aligned because TypeScript types mirror API response schemas.
- The frontend requests hotspot features with a bbox matching the current map viewport. The sidebar metric cards still use full filtered totals.
- ESRI World Imagery is a basemap only. Actual source-scene overlays require future backend raster tile serving and frontend scene-layer controls.

## Verification

Use these checks before handing off frontend changes:

```bash
npm --prefix frontend run build
docker compose build frontend
```

For visual changes, run the stack and inspect:

```bash
docker compose up -d db api frontend
```

Open:

```text
http://localhost:8080
```
