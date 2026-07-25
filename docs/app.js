/* ============================================================
   WAYPOINT — route optimizer logic
   v1: click to add stops (first = depot), optimize with a
   nearest-neighbor + 2-opt heuristic, compare vs naive order.
   Distances are straight-line (haversine) for now; swapping in
   real road distances is a later step (see optimizeRoute notes).
   ============================================================ */

// ---------- state ----------
const stops = [];            // [{ lat, lng, marker }]
let naiveOrder = [];         // indices into stops, in click order (closed loop)
let optimizedOrder = [];     // indices into stops, optimized (closed loop)
let routeLine = null;        // the currently drawn Leaflet polyline
let showing = "optimized";   // "optimized" | "naive"
let useRoads = false;        // false = straight-line, true = real road distances
let distMatrix = null;       // [i][j] road distance in km (null => use haversine)
let optGeom = null;          // optimized route traced along real roads ([[lat,lng]...])
let naiveGeom = null;        // naive route traced along real roads (null => straight)

// ---------- map ----------
const map = L.map("map", { zoomControl: true, attributionControl: true })
  .setView([42.3601, -71.0589], 13); // Boston-ish default

// dark cartographic basemap (free, no API key)
L.tileLayer(
  "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
  {
    maxZoom: 19,
    attribution:
      '&copy; OpenStreetMap &copy; CARTO',
  }
).addTo(map);

// ---------- geometry ----------
// Haversine great-circle distance in kilometers.
function haversine(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// The one distance function everything else calls. If we have a road
// distance matrix, use it; otherwise fall back to straight-line haversine.
// Takes STOP INDICES (not point objects) so a matrix lookup is trivial.
function dist(i, j) {
  if (distMatrix) return distMatrix[i][j];
  return haversine(stops[i], stops[j]);
}

// total length of a closed loop through `order` (returns to start)
function routeLength(order) {
  let total = 0;
  for (let i = 0; i < order.length; i++) {
    total += dist(order[i], order[(i + 1) % order.length]);
  }
  return total;
}

// ---------- optimization ----------
// Nearest-neighbor construction starting from the depot (index 0),
// then improved with 2-opt. Good enough for dozens of stops and
// runs instantly. Every distance goes through dist(i, j), so this
// same code optimizes straight-line OR real road distances unchanged.
function optimizeRoute() {
  const n = stops.length;
  if (n < 2) return [0];

  // --- nearest neighbor ---
  const visited = new Array(n).fill(false);
  const order = [0];
  visited[0] = true;
  for (let k = 1; k < n; k++) {
    const last = order[order.length - 1];
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      if (visited[i]) continue;
      const d = dist(last, i);
      if (d < bestD) { bestD = d; best = i; }
    }
    order.push(best);
    visited[best] = true;
  }

  // --- 2-opt improvement (keeps depot fixed at position 0) ---
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 1; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = order[i - 1];
        const b = order[i];
        const c = order[j];
        const d = order[(j + 1) % n];
        // current edges (a-b) + (c-d) vs swapped (a-c) + (b-d)
        const delta =
          dist(a, c) + dist(b, d) - dist(a, b) - dist(c, d);
        if (delta < -1e-9) {
          // reverse the segment between i and j
          let lo = i, hi = j;
          while (lo < hi) {
            [order[lo], order[hi]] = [order[hi], order[lo]];
            lo++; hi--;
          }
          improved = true;
        }
      }
    }
  }
  return order;
}

// Fetch a real driving-distance matrix from OSRM's public "table" service.
// Returns pairwise road distances (meters) between all stops; we store km.
// Throws on any failure so the caller can fall back to straight-line.
async function fetchRoadMatrix() {
  const coords = stops.map((s) => `${s.lng},${s.lat}`).join(";");
  const url = `https://router.project-osrm.org/table/v1/driving/${coords}?annotations=distance`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
  const data = await res.json();
  if (!data.distances) throw new Error("OSRM returned no distances");
  distMatrix = data.distances.map((row) => row.map((m) => m / 1000));
}

// Fetch the actual street geometry for a closed tour in `order` from OSRM's
// "route" service. Returns [[lat,lng]...] tracing real roads (loop closed).
async function fetchRoadGeometry(order) {
  const seq = [...order, order[0]]; // return to the depot
  const coords = seq.map((i) => `${stops[i].lng},${stops[i].lat}`).join(";");
  const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OSRM route HTTP ${res.status}`);
  const data = await res.json();
  const geo = data.routes && data.routes[0] && data.routes[0].geometry;
  if (!geo) throw new Error("OSRM returned no geometry");
  return geo.coordinates.map(([lng, lat]) => [lat, lng]); // GeoJSON is [lng,lat]
}

// ---------- markers ----------
function makeIcon(label, isDepot) {
  const size = isDepot ? 26 : 24;
  const cls = isDepot ? "wp-marker depot" : "wp-marker stop";
  const inner = isDepot ? `<span>${label}</span>` : label;
  return L.divIcon({
    className: "",
    html: `<div class="${cls}" style="width:${size}px;height:${size}px">${inner}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function addStop(lat, lng) {
  const isDepot = stops.length === 0;
  const label = isDepot ? "D" : String(stops.length);
  const marker = L.marker([lat, lng], { icon: makeIcon(label, isDepot) }).addTo(map);
  stops.push({ lat, lng, marker });
  distMatrix = null; // stops changed -> any cached road data is stale
  optGeom = null;
  naiveGeom = null;
  refresh();
}

// ---------- drawing ----------
function drawRoute(order, kind) {
  if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
  if (!order || order.length < 2) return;

  const optimized = kind === "optimized";

  // Use real road geometry if we fetched it; otherwise straight lines between stops.
  const geom = optimized ? optGeom : naiveGeom;
  let latlngs;
  if (geom) {
    latlngs = geom;           // already a closed loop tracing streets
  } else {
    latlngs = order.map((i) => [stops[i].lat, stops[i].lng]);
    latlngs.push(latlngs[0]); // close the loop back to depot
  }

  routeLine = L.polyline(latlngs, {
    color: optimized ? "#5ad19a" : "#f2705f",
    weight: optimized ? 3.5 : 2,
    dashArray: optimized ? null : "6 8",
    className: optimized ? "route-optimized" : "route-naive",
    lineJoin: "round",
  }).addTo(map);

  // "draw-on" animation for the optimized route (see note below)
  if (optimized) animateDraw(routeLine);
}

// Animate an SVG path so it looks hand-drawn from start to finish.
// Trick: set one dash exactly as long as the whole line, hide it by
// offsetting a full length, then transition the offset back to 0.
function animateDraw(line) {
  const path = line._path; // Leaflet stores the underlying <path> here
  if (!path || typeof path.getTotalLength !== "function") return;
  const len = path.getTotalLength();
  path.style.transition = "none";
  path.style.strokeDasharray = `${len} ${len}`;
  path.style.strokeDashoffset = String(len);
  path.getBoundingClientRect();          // force the browser to apply the above
  path.style.transition = "stroke-dashoffset 1.1s ease-out";
  path.style.strokeDashoffset = "0";
}

// Burst a few expanding "bubbles" out from a map point (the depot) when
// optimizing. Purely decorative: a positioned div per ring, auto-removed.
function spawnRipple(latlng) {
  const pt = map.latLngToContainerPoint(latlng);
  const container = map.getContainer();
  [0, 140, 280].forEach((delay) => {
    setTimeout(() => {
      const ring = document.createElement("div");
      ring.className = "map-ripple";
      ring.style.left = `${pt.x}px`;
      ring.style.top = `${pt.y}px`;
      container.appendChild(ring);
      ring.addEventListener("animationend", () => ring.remove());
    }, delay);
  });
}

// ---------- UI refresh ----------
const $ = (id) => document.getElementById(id);

function refresh() {
  const n = stops.length;
  $("stat-stops").textContent = n;

  // manifest list
  const manifest = $("manifest");
  if (n === 0) {
    manifest.innerHTML =
      '<li class="manifest-empty">Click the map to drop stops.<br />First stop = depot.</li>';
  } else {
    manifest.innerHTML = stops
      .map((s, i) => {
        const depot = i === 0;
        const idx = depot
          ? '<span class="idx depot">D</span>'
          : `<span class="idx">${i}</span>`;
        const name = depot ? "DEPOT" : `Stop ${i}`;
        return `<li>${idx}<span>${name}</span>
          <span class="coord">${s.lat.toFixed(3)}, ${s.lng.toFixed(3)}</span></li>`;
      })
      .join("");
  }

  // buttons enable/disable
  $("btn-optimize").disabled = n < 2;
  $("btn-clear").disabled = n === 0;

  // if a route was already computed but stops changed, invalidate it
  if (optimizedOrder.length && optimizedOrder.length !== n) {
    optimizedOrder = [];
    naiveOrder = [];
    $("btn-toggle").disabled = true;
    $("stat-naive").textContent = "—";
    $("stat-opt").textContent = "—";
    $("stat-save").textContent = "—";
    if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
    setFlag(n < 2 ? "AWAITING INPUT" : "READY TO OPTIMIZE", false);
  }
}

function setFlag(text, live) {
  const f = $("mode-flag");
  f.textContent = text;
  f.classList.toggle("live", !!live);
}

// Tween a number from 0 up to `to` on screen (700ms, ease-out cubic).
function countUp(el, to, decimals = 0, suffix = "") {
  const dur = 700;
  const start = performance.now();
  function frame(now) {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3); // ease-out: fast then settle
    el.textContent = (to * eased).toFixed(decimals) + suffix;
    if (t < 1) requestAnimationFrame(frame);
    else el.textContent = to.toFixed(decimals) + suffix;
  }
  requestAnimationFrame(frame);
}

// ---------- actions ----------
async function runOptimize() {
  // bubble burst from the depot
  if (stops.length) spawnRipple(L.latLng(stops[0].lat, stops[0].lng));

  // If road mode is on, fetch real driving distances first.
  // Any failure silently falls back to straight-line so the demo survives.
  let roadFailed = false;
  if (useRoads) {
    setFlag("FETCHING ROAD DATA…", false);
    $("btn-optimize").disabled = true;
    try {
      await fetchRoadMatrix();
    } catch (err) {
      distMatrix = null;
      roadFailed = true;
    }
    $("btn-optimize").disabled = false;
  } else {
    distMatrix = null;
  }

  naiveOrder = stops.map((_, i) => i);        // click order
  optimizedOrder = optimizeRoute();           // heuristic order

  const naiveKm = routeLength(naiveOrder);
  const optKm = routeLength(optimizedOrder);
  const savedPct = naiveKm > 0 ? (1 - optKm / naiveKm) * 100 : 0;

  countUp($("stat-naive"), naiveKm, 1);
  countUp($("stat-opt"), optKm, 1);
  countUp($("stat-save"), savedPct, 0, "%");

  // In road mode, trace both routes along real streets. Failure => straight lines.
  optGeom = null;
  naiveGeom = null;
  if (distMatrix) {
    setFlag("TRACING ROADS…", false);
    $("btn-optimize").disabled = true;
    try {
      optGeom = await fetchRoadGeometry(optimizedOrder);
      naiveGeom = await fetchRoadGeometry(naiveOrder);
    } catch (err) {
      optGeom = null;
      naiveGeom = null;
    }
    $("btn-optimize").disabled = false;
  }

  showing = "optimized";
  drawRoute(optimizedOrder, "optimized");
  $("btn-toggle").disabled = false;
  $("btn-toggle").textContent = "SHOW NAIVE";
  if (distMatrix) setFlag("ROUTE OPTIMIZED · ROAD DISTANCES", true);
  else if (roadFailed) setFlag("ROADS UNREACHABLE · STRAIGHT-LINE", true);
  else setFlag("ROUTE OPTIMIZED", true);
}

function toggleView() {
  if (!optimizedOrder.length) return;
  if (showing === "optimized") {
    showing = "naive";
    drawRoute(naiveOrder, "naive");
    $("btn-toggle").textContent = "SHOW OPTIMIZED";
    setFlag("SHOWING NAIVE ORDER", false);
  } else {
    showing = "optimized";
    drawRoute(optimizedOrder, "optimized");
    $("btn-toggle").textContent = "SHOW NAIVE";
    setFlag("ROUTE OPTIMIZED", true);
  }
}

function clearAll() {
  stops.forEach((s) => map.removeLayer(s.marker));
  stops.length = 0;
  naiveOrder = [];
  optimizedOrder = [];
  distMatrix = null;
  optGeom = null;
  naiveGeom = null;
  if (routeLine) { map.removeLayer(routeLine); routeLine = null; }
  $("btn-toggle").disabled = true;
  $("stat-naive").textContent = "—";
  $("stat-opt").textContent = "—";
  $("stat-save").textContent = "—";
  refresh();
  setFlag("AWAITING INPUT", false);
}

// a spread of demo stops around Boston so the optimizer has something to chew on
function loadDemo() {
  clearAll();
  const demo = [
    [42.3601, -71.0589], // depot: downtown
    [42.3736, -71.1097], // Harvard
    [42.3398, -71.0892], // Fenway
    [42.3467, -71.0972], // BU
    [42.3875, -71.0995], // Somerville
    [42.3188, -71.0846], // Roxbury
    [42.3654, -71.0621], // North End
    [42.3505, -71.1054], // Brookline
    [42.3320, -71.0450], // Southie
    [42.3782, -71.0602], // Charlestown
  ];
  demo.forEach(([lat, lng]) => addStop(lat, lng));
  map.fitBounds(stops.map((s) => [s.lat, s.lng]), { padding: [60, 60] });
  setFlag("DEMO LOADED — READY", false);
}

function toggleRoads() {
  useRoads = !useRoads;
  distMatrix = null; // force a fresh fetch on next optimize
  optGeom = null;
  naiveGeom = null;
  const btn = $("btn-roads");
  btn.classList.toggle("active", useRoads);
  btn.textContent = useRoads ? "ROAD MODE: ON" : "ROAD MODE: OFF";
  setFlag(useRoads ? "ROAD MODE — RE-OPTIMIZE TO APPLY" : "STRAIGHT-LINE MODE", false);
}

// ---------- wiring ----------
map.on("click", (e) => addStop(e.latlng.lat, e.latlng.lng));
$("btn-optimize").addEventListener("click", runOptimize);
$("btn-toggle").addEventListener("click", toggleView);
$("btn-clear").addEventListener("click", clearAll);
$("btn-demo").addEventListener("click", loadDemo);
$("btn-roads").addEventListener("click", toggleRoads);
