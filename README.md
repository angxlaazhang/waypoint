# Waypoint — Route Optimizer

An interactive delivery-route optimizer. Drop stops on the map, and Waypoint finds a
short round-trip that visits every stop and returns to the depot — the
**Traveling Salesman Problem**, solved with a nearest-neighbor + 2-opt heuristic.

![Waypoint — an optimized delivery route traced along real Boston streets](preview.png)

## Features

- **Click-to-add stops** on an interactive map (first stop = depot).
- **Route optimization** — nearest-neighbor construction improved by 2-opt local search.
- **Naive vs optimized** toggle, with live distance and percent-saved stats.
- **Road Mode** — real driving distances *and* routes traced along actual streets
  (via the OSRM routing API), with an automatic straight-line fallback if the network
  is unavailable.
- **Soft dark UI** — mint-green (optimized) / coral-red (naive) / periwinkle (depot).

## Run it locally

No build step and no dependencies to install — it's plain HTML/CSS/JS. Any static
server works. A tiny zero-dependency one is included:

```
node server.js
```

Then open http://localhost:5173. (Or just open `docs/index.html` directly.)

## How it works

| Piece | What it does |
| --- | --- |
| `docs/index.html` | Structure — the HUD sidebar and the map |
| `docs/style.css` | The soft dark theme |
| `docs/app.js` | Map, click handling, the optimizer, and OSRM road integration |
| `server.js` | Optional local dev server (not needed in production) |

> The site lives in `docs/` so GitHub Pages can serve it from that folder.

Every distance flows through one `dist(i, j)` function, so the same optimizer runs on
straight-line *or* real road distances without changing the algorithm.

## Tech

Vanilla JavaScript, [Leaflet](https://leafletjs.com/) for the map, and the public
[OSRM](https://project-osrm.org/) API for road distances and geometry. No framework,
no backend.
