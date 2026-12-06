import { showCropAdvisory } from "./crop-advisory.js";

const areas = {
  parbhani: { name: "Parbhani", district: "Parbhani", state: "Maharashtra", latitude: 19.27, longitude: 76.76 },
  beed: { name: "Beed", district: "Beed", state: "Maharashtra", latitude: 18.99, longitude: 75.76 },
  washim: { name: "Washim", district: "Washim", state: "Maharashtra", latitude: 20.11, longitude: 77.13 },
};

const element = (id) => document.getElementById(id);
const formatAmount = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 });
const localDate = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const fullDate = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const localTime = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const hour = 3_600_000;
const radarLayer = "NISAR_L2_Geocoded_Polarimetric_Covariance";
let selectedArea = areas.parbhani;
let searchRequest;
let searchTimer;
let locationMap;
let locationMarker;
let areaRequest;
let forecastRequest;
let sceneRequest;
let pastRain;
let forecast;
let shownPeriod = "future";

function endpoint(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  return url.href;
}

async function getJSON(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function quantile(sorted, fraction) {
  const index = fraction * (sorted.length - 1);
  const low = Math.floor(index);
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low);
}

function sortedTotals(members, start, count) {
  return members.map((series) => series.slice(start, start + count).reduce((total, value) => total + value, 0))
    .sort((a, b) => a - b);
}

async function readForecast(area, model, signal) {
  const url = endpoint("https://ensemble-api.open-meteo.com/v1/ensemble", {
    latitude: area.latitude, longitude: area.longitude, hourly: "precipitation",
    models: model, timezone: "GMT", forecast_days: 5,
  });
  const { hourly } = await getJSON(url, signal);
  const times = hourly.time.map((time) => Date.parse(time + "Z"));
  const first = times.findIndex((time) => time > Date.now());
  if (first < 0 || times[first + 71] !== times[first] + 71 * hour) throw new Error("Incomplete hourly forecast");
  const members = Object.entries(hourly)
    .filter(([key, series]) => /^precipitation(?:_member\d+)?$/.test(key) &&
      Array.isArray(series) && series.slice(first, first + 72).length === 72 &&
      series.slice(first, first + 72).every(Number.isFinite))
    .map(([, series]) => series);
  if (members.length < 2) throw new Error("Incomplete forecast ensemble");
  const totals = sortedTotals(members, first, 72);
  const days = [0, 1, 2].map((day) => ({
    label: localDate.format(times[first] - hour + day * 24 * hour),
    amount: quantile(sortedTotals(members, first + day * 24, 24), 0.5),
  }));
  return { totals, days, start: times[first] - hour };
}

async function readRecentRain(area, signal) {
  const url = endpoint("https://historical-forecast-api.open-meteo.com/v1/forecast", {
    latitude: area.latitude, longitude: area.longitude, daily: "precipitation_sum",
    timezone: "Asia/Kolkata", past_days: 7, forecast_days: 0,
  });
  const { daily } = await getJSON(url, signal);
  if (daily.time.length !== 7 || daily.precipitation_sum.length !== 7 ||
      !daily.precipitation_sum.every(Number.isFinite)) throw new Error("Incomplete recent rainfall");
  return daily.time.map((date, i) => ({ label: localDate.format(new Date(date)), amount: daily.precipitation_sum[i] }));
}

function scenesURL(area, level, filters = {}) {
  return endpoint("https://api.daac.asf.alaska.edu/services/search/param", {
    dataset: "NISAR", processingLevel: level, intersectsWith: `POINT(${area.longitude} ${area.latitude})`,
    output: "geojson", maxResults: 200, ...filters,
  });
}

function showChance() {
  const threshold = Number(element("threshold").value);
  const count = forecast?.totals.filter((amount) => amount + 1e-8 >= threshold).length;
  element("chance").textContent = forecast ? `${Math.round(100 * count / forecast.totals.length)}%` : "—";
  element("chance-note").textContent = forecast ?
    `${count} of ${forecast.totals.length} model runs reach this total.` : "Over the next 72 hours.";
}

function chart() {
  const historical = shownPeriod === "past";
  const series = historical ? pastRain : forecast?.days ?? forecast;
  const container = element("chart");
  element("past-tab").setAttribute("aria-pressed", String(historical));
  element("future-tab").setAttribute("aria-pressed", String(!historical));
  element("chart-note").textContent = historical ?
    "Model estimates for the last seven complete days." :
    "Middle forecast from the model runs for each 24-hour period.";
  container.replaceChildren();
  if (!Array.isArray(series)) {
    container.textContent = series === null ? "Rainfall data is currently unavailable." : "Loading rainfall…";
    return;
  }
  const max = Math.max(1, ...series.map(({ amount }) => amount));
  for (const { label, amount } of series) {
    const row = document.createElement("div");
    row.className = "chart-row";
    const date = document.createElement("span");
    date.textContent = label;
    const track = document.createElement("span");
    track.className = "bar-track";
    track.setAttribute("aria-hidden", "true");
    const bar = document.createElement("span");
    bar.className = "bar";
    bar.style.width = `${100 * amount / max}%`;
    track.append(bar);
    const value = document.createElement("span");
    value.className = "bar-value";
    value.textContent = `${formatAmount.format(amount)} mm`;
    row.append(date, track, value);
    container.append(row);
  }
}

async function updateRadar(area, signal) {
  const image = element("radar-image");
  const status = element("radar-state");
  image.removeAttribute("src");
  const fullScene = element("scene-image-link");
  fullScene.hidden = true;
  status.hidden = false;
  status.textContent = "Loading radar imagery…";
  element("radar-caption").textContent = "L-band radar backscatter";
  const bbox = [area.longitude - 0.22, area.latitude - 0.11, area.longitude + 0.22, area.latitude + 0.11].map((coordinate) => coordinate.toFixed(3)).join(",");
  const viewer = (date) => endpoint("https://worldview.earthdata.nasa.gov/", {
    l: `Reference_Labels_15m,${radarLayer}_12Day`, v: bbox, t: date + "-T00:00:00Z",
  });
  element("map-link").href = viewer(new Date().toISOString().slice(0, 10));
  try {
    const { features } = await getJSON(scenesURL(area, "GCOV", { maxResults: 15 }), signal);
    const latest = features.find(({ properties }) => properties.fileID?.startsWith("NISAR_L2_PR_GCOV"));
    if (!latest) throw new Error("No GCOV scene");
    const date = latest.properties.startTime.slice(0, 10);
    const browse = latest.properties.browse?.filter((url) => url.startsWith("https://nisar.asf.earthdatacloud.nasa.gov/")) ?? [];
    const thumbnail = browse.find((url) => url.endsWith("_LATLON_thumbnail.png"));
    const fullImage = browse.find((url) => url.endsWith("_LATLON.png"));
    if (signal.aborted) return;
    element("map-link").href = viewer(date);
    if (fullImage) {
      fullScene.href = fullImage;
      fullScene.hidden = false;
    }
    if (!thumbnail) throw new Error("No public browse image");
    image.alt = `NISAR radar scene whose footprint intersects ${area.name}`;
    image.onload = () => {
      if (signal.aborted) return;
      status.hidden = true;
      element("radar-caption").textContent = `${fullDate.format(new Date(date))} · Radar image covering the selected point`;
    };
    image.onerror = () => {
      if (!signal.aborted) status.textContent = "Preview unavailable. Open the interactive map.";
    };
    image.src = thumbnail;
  } catch {
    if (!signal.aborted) status.textContent = "No radar preview available. Try the interactive map.";
  }
}

function renderSceneRows(scenes) {
  const table = document.createElement("table");
  const headings = table.createTHead().insertRow();
  for (const title of ["Acquired (UTC)", "Source file"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = title;
    headings.append(cell);
  }
  const rows = table.createTBody();
  for (const scene of scenes.slice(0, 10)) {
    const row = rows.insertRow();
    row.insertCell().textContent = fullDate.format(new Date(scene.startTime));
    const link = document.createElement("a");
    link.href = scene.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Download HDF5";
    row.insertCell().append(link);
  }
  element("scenes").replaceChildren(table);
}

async function updateScenes(area) {
  sceneRequest?.abort();
  sceneRequest = new AbortController();
  const { signal } = sceneRequest;
  const summary = element("scene-summary");
  summary.textContent = "Checking the satellite catalogue…";
  element("scenes").replaceChildren();
  const historic = element("period").value === "monsoon";
  const start = new Date(Date.now() - 90 * 24 * hour).toISOString();
  const filters = historic ? { start: "2026-06-01T00:00:00Z", end: "2026-09-30T23:59:59Z" } : { start };
  try {
    const { features } = await getJSON(scenesURL(area, "SME2", filters), signal);
    const byDate = new Map();
    for (const { properties } of features) {
      const { startTime, url, fileID } = properties;
      if (!startTime || !url?.startsWith("https://nisar.asf.earthdatacloud.nasa.gov/")) continue;
      const date = startTime.slice(0, 10);
      if (!byDate.has(date) || /_P05036_/.test(fileID)) byDate.set(date, properties);
    }
    if (signal.aborted) return;
    const scenes = [...byDate.values()].sort((a, b) => b.startTime.localeCompare(a.startTime));
    if (!scenes.length) {
      summary.textContent = "No soil moisture scenes found for this location and date range.";
      return;
    }
    const latest = fullDate.format(new Date(scenes[0].startTime));
    summary.textContent = `${scenes.length} capture ${scenes.length === 1 ? "date" : "dates"} · Latest ${latest}${scenes.length > 10 ? " · Showing the 10 most recent" : ""}`;
    renderSceneRows(scenes);
  } catch {
    if (!signal.aborted) summary.textContent = "The satellite catalogue is unavailable right now.";
  }
}

function updateArea(area) {
  areaRequest?.abort();
  areaRequest = new AbortController();
  const { signal } = areaRequest;
  pastRain = undefined;
  element("past-total").textContent = "—";
  element("past-note").textContent = "Loading recent rainfall…";
  updateForecast(area);
  updateScenes(area);
  updateRadar(area, signal);

  readRecentRain(area, signal).then((rain) => {
    if (signal.aborted) return;
    pastRain = rain;
    element("past-total").textContent = `${formatAmount.format(rain.reduce((total, day) => total + day.amount, 0))} mm`;
    element("past-note").textContent = `${rain[0].label}–${rain.at(-1).label} · Model estimate`;
    chart();
  }).catch(() => {
    if (signal.aborted) return;
    pastRain = null;
    element("past-note").textContent = "Recent rainfall is currently unavailable.";
    chart();
  });
}

function updateForecast(area) {
  forecastRequest?.abort();
  forecastRequest = new AbortController();
  const { signal } = forecastRequest;
  const model = element("forecast-model").value;
  forecast = undefined;
  element("forecast-range").textContent = "—";
  element("forecast-note").textContent = "Loading rainfall forecast…";
  showChance();
  chart();

  readForecast(area, model, signal).then((result) => {
    if (signal.aborted) return;
    forecast = result;
    const low = formatAmount.format(quantile(forecast.totals, 0.1));
    const high = formatAmount.format(quantile(forecast.totals, 0.9));
    element("forecast-range").textContent = low === high ? `${low} mm` : `${low}–${high} mm`;
    element("forecast-note").textContent = `Middle 80% of model runs · From ${localTime.format(forecast.start)} IST`;
    showChance();
    chart();
  }).catch(() => {
    if (signal.aborted) return;
    forecast = null;
    element("forecast-note").textContent = "Rainfall forecast is currently unavailable.";
    showChance();
    chart();
  });
}

function displayCoordinates(latitude, longitude) {
  return `${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°`;
}

function selectArea(area, shortcut = "", recenter = true) {
  selectedArea = area;
  clearTimeout(searchTimer);
  searchRequest?.abort();
  element("search-status").textContent = "";
  element("search-results").hidden = true;
  element("search-results").replaceChildren();
  element("location").value = shortcut;
  element("latitude").value = area.latitude;
  element("longitude").value = area.longitude;
  element("selected-location").textContent = `${area.name} · ${displayCoordinates(area.latitude, area.longitude)}`;
  if (locationMap) {
    const point = [area.latitude, area.longitude];
    locationMarker.setLatLng(point);
    if (recenter && element("map-picker").open) locationMap.setView(point, Math.max(locationMap.getZoom(), 8));
  }
  showCropAdvisory(area);
  updateArea(area);
}

function selectCoordinates(latitude, longitude, recenter) {
  selectArea({ name: "Selected point", latitude, longitude }, "", recenter);
}

async function searchPlaces() {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  searchRequest = new AbortController();
  const { signal } = searchRequest;
  const query = element("place-query").value.trim();
  const status = element("search-status");
  const list = element("search-results");
  list.replaceChildren();
  list.hidden = true;
  if (query.length < 2) {
    status.textContent = "Enter at least two characters to search.";
    return;
  }
  status.textContent = "Searching for places…";
  const url = endpoint("https://geocoding-api.open-meteo.com/v1/search", {
    name: query, countryCode: "IN", count: 5, language: "en",
  });
  try {
    const { results = [] } = await getJSON(url, signal);
    if (signal.aborted) return;
    const places = results.filter((place) => place.country_code === "IN" &&
      Number.isFinite(place.latitude) && Number.isFinite(place.longitude));
    if (!places.length) {
      status.textContent = "No matching places. Try a nearby town or pick a point on the map.";
      return;
    }
    for (const place of places) {
      const region = [place.admin2, place.admin1].filter((name) => name && name !== place.name);
      const name = [place.name, ...new Set(region)].join(", ");
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      button.addEventListener("click", () => {
        element("place-query").value = place.name;
        selectArea({ name, latitude: place.latitude, longitude: place.longitude,
          district: place.admin2 ?? (place.feature_code === "ADM2" ? place.name : undefined), state: place.admin1 });
        element("rainfall-title").focus();
      });
      item.append(button);
      list.append(item);
    }
    status.textContent = `${places.length} matching ${places.length === 1 ? "place" : "places"}. Choose a result.`;
    list.hidden = false;
  } catch {
    if (!signal.aborted) status.textContent = "Place search is unavailable. You can still use the map or enter coordinates.";
  }
}

function openLocationMap() {
  if (!element("map-picker").open) return;
  if (locationMap) {
    locationMap.invalidateSize();
    if (!locationMap.getBounds().contains(locationMarker.getLatLng())) locationMap.panTo(locationMarker.getLatLng());
    return;
  }
  const leaflet = window.L;
  if (!leaflet) {
    element("location-map").hidden = true;
    element("map-hint").textContent = "The map is unavailable. Enter coordinates below.";
    return;
  }
  locationMap = leaflet.map("location-map", { scrollWheelZoom: false });
  locationMap.fitBounds([[6.5, 67], [37.5, 98]], { padding: [12, 12] });
  const tiles = leaflet.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(locationMap);
  tiles.on("tileerror", () => {
    element("map-hint").textContent = "Some map tiles could not load. You can also enter coordinates below.";
  });
  locationMarker = leaflet.circleMarker([selectedArea.latitude, selectedArea.longitude], {
    radius: 8, color: "#ffffff", weight: 3, fillColor: "#116248", fillOpacity: 1, interactive: false,
  }).addTo(locationMap);
  locationMap.on("click", ({ latlng }) => {
    selectCoordinates(Number(latlng.lat.toFixed(5)), Number(latlng.wrap().lng.toFixed(5)), false);
  });
}

element("location").addEventListener("change", (event) => {
  const shortcut = event.target.value;
  selectArea(areas[shortcut], shortcut);
});
element("place-search").addEventListener("submit", (event) => {
  event.preventDefault();
  searchPlaces();
});
element("place-query").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  element("search-status").textContent = "";
  element("search-results").hidden = true;
  if (event.target.value.trim().length >= 3) searchTimer = setTimeout(searchPlaces, 400);
});
element("map-picker").addEventListener("toggle", openLocationMap);
element("coordinate-form").addEventListener("submit", (event) => {
  event.preventDefault();
  selectCoordinates(element("latitude").valueAsNumber, element("longitude").valueAsNumber, true);
});
element("threshold").addEventListener("change", showChance);
element("forecast-model").addEventListener("change", () => updateForecast(selectedArea));
element("period").addEventListener("change", () => updateScenes(selectedArea));
for (const [id, period] of [["past-tab", "past"], ["future-tab", "future"]]) {
  element(id).addEventListener("click", () => { shownPeriod = period; chart(); });
}
selectArea(selectedArea, "parbhani");
