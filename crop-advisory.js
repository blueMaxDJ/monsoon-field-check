const pdfBuild = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/legacy/build/";
const districtsPage = "https://mausam.imd.gov.in/responsive/agromet_adv_ser_district_current_en.php";
const cropNames = new Map(Object.entries({
  "arhar": "Pigeon pea",
  "bajra": "Pearl millet",
  "banana": "Banana",
  "barley": "Barley",
  "bengal gram": "Chickpea",
  "black gram": "Black gram",
  "brinjal": "Brinjal",
  "chick pea": "Chickpea",
  "chickpea": "Chickpea",
  "chilli": "Chilli",
  "citrus": "Citrus",
  "coconut": "Coconut",
  "cotton": "Cotton",
  "fennel": "Fennel",
  "finger millet": "Finger millet",
  "gram": "Chickpea",
  "green gram": "Green gram",
  "groundnut": "Groundnut",
  "horse gram": "Horse gram",
  "jowar": "Sorghum",
  "lentil": "Lentil",
  "linseed": "Linseed",
  "maize": "Maize",
  "mango": "Mango",
  "moong": "Green gram",
  "mustard": "Mustard",
  "onion": "Onion",
  "paddy": "Rice",
  "papaya": "Papaya",
  "pearl millet": "Pearl millet",
  "pigeon pea": "Pigeon pea",
  "pigeonpea": "Pigeon pea",
  "pomegranate": "Pomegranate",
  "potato": "Potato",
  "ragi": "Finger millet",
  "red gram": "Pigeon pea",
  "rice": "Rice",
  "safflower": "Safflower",
  "sapota": "Sapota",
  "sorghum": "Sorghum",
  "soy bean": "Soybean",
  "soybean": "Soybean",
  "sugarcane": "Sugarcane",
  "sunflower": "Sunflower",
  "tomato": "Tomato",
  "turmeric": "Turmeric",
  "wheat": "Wheat",
}));

const bulletinDate = new Intl.DateTimeFormat("en-IN", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});

let request;

function pdfRows(items) {
  const rows = [];
  const sorted = items.filter((item) => item.str?.trim())
    .sort((first, second) => second.transform[5] - first.transform[5]);
  for (const item of sorted) {
    const y = item.transform[5];
    const entry = { text: item.str.trim(), x: item.transform[4] };
    if (rows.length && rows.at(-1).y - y <= 2.5) rows.at(-1).entries.push(entry);
    else rows.push({ y, entries: [entry] });
  }
  return rows.map(({ entries }) => entries.sort((first, second) => first.x - second.x));
}

function issueDate(text) {
  const match = text.match(/(?:issued\s+on|\bdate)\s*:?\s*(?:[a-z]+,?\s+)?(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})\b/i);
  if (!match) return null;
  const fields = match[1].split(/[./-]/).map(Number);
  const [year, month, day] = fields[0] >= 2000 ? fields : fields.reverse();
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

function normalized(text) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}

function listedCrops(pages) {
  const crops = new Set();
  let columnEnd = null;
  for (const rows of pages) {
    for (const row of rows) {
      const heading = row.findIndex(({ text }, index) => /^(?:name of )?crop(?:\s*\(stage\))?$/i.test(text) ||
        /^of crop$/i.test(text) && /^name$/i.test(row[index - 1]?.text));
      if (heading >= 0 && /advisory/i.test(row.slice(heading + 1).map(({ text }) => text).join(" "))) {
        const cropX = /^of crop$/i.test(row[heading].text) ? row[heading - 1].x : row[heading].x;
        const next = row[heading + 1];
        columnEnd = /^stage$/i.test(next.text) ? cropX + 0.65 * (next.x - cropX) : cropX + 45;
        continue;
      }
      if (columnEnd === null) continue;
      const label = row.filter(({ x }) => x < columnEnd).map(({ text }) => text).join(" ");
      if (/^(?:sms advisory|horticulture specific advisory|livestock|animal husbandry|poultry|fishery|this agro advisory)\b/i.test(label)) {
        columnEnd = null;
        continue;
      }
      const key = normalized(label.split("(")[0]).replace(/^(?:rabi|rabbi|kharif) /, "");
      const crop = cropNames.get(key);
      if (crop) crops.add(crop);
    }
  }
  return [...crops].slice(0, 4);
}

async function readBulletin(url, district, signal) {
  const response = await fetch(url, { signal, cache: "no-cache" });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/pdf")) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > 5_000_000 || signal.aborted) return null;
  const pdfjs = await import(pdfBuild + "pdf.min.mjs");
  if (signal.aborted) return null;
  pdfjs.GlobalWorkerOptions.workerSrc = pdfBuild + "pdf.worker.min.mjs";
  const task = pdfjs.getDocument({ data: bytes, stopAtErrors: true });
  try {
    const doc = await task.promise;
    const pages = [];
    for (let number = 1; number <= Math.min(doc.numPages, 5); number++) {
      if (signal.aborted) return null;
      const page = await doc.getPage(number);
      pages.push(pdfRows((await page.getTextContent()).items));
    }
    const header = pages[0].slice(0, 14).map((row) => row.map(({ text }) => text).join(" ")).join("\n");
    const name = normalized(district);
    const words = " " + normalized(header) + " ";
    if (!words.includes(" " + name + " district ") && !words.includes(" district " + name + " ")) return null;
    const date = issueDate(header);
    if (!date) return null;
    return { date, crops: listedCrops(pages) };
  } finally {
    await task.destroy();
  }
}

export async function showCropAdvisory(area) {
  request?.abort();
  const current = new AbortController();
  request = current;
  const status = document.getElementById("crop-status");
  const list = document.getElementById("crop-list");
  const link = document.getElementById("crop-bulletin");
  const note = document.getElementById("crop-note");
  list.replaceChildren();
  note.hidden = true;
  link.href = districtsPage;
  link.textContent = "Browse IMD district bulletins";
  if (!area.district || !area.state) {
    status.textContent = "Search by district name to see its crops here.";
    return;
  }
  status.textContent = "Checking the latest IMD bulletin for " + area.district + "…";
  const url = new URL("https://imdagrimet.gov.in/Services/DistrictBulletin.php");
  url.search = new URLSearchParams({ district: area.district, language: "English", state: area.state });
  try {
    const signal = AbortSignal.any([current.signal, AbortSignal.timeout(15000)]);
    const bulletin = await readBulletin(url, area.district, signal);
    if (current.signal.aborted) return;
    if (!bulletin) {
      status.textContent = "No verified bulletin found for " + area.district + ".";
      return;
    }
    link.href = url;
    link.textContent = "Read the IMD bulletin";
    const issued = bulletinDate.format(bulletin.date);
    const age = Date.now() - bulletin.date.getTime();
    if (age < -86_400_000 || age > 8 * 86_400_000) {
      status.textContent = "No recent bulletin for " + area.district + ". The latest available is dated " + issued + ".";
      return;
    }
    if (!bulletin.crops.length) {
      status.textContent = "Open the " + area.district + " bulletin dated " + issued + " for crop advice.";
      return;
    }
    status.textContent = area.district + " district · IMD bulletin issued " + issued;
    for (const crop of bulletin.crops) {
      const item = document.createElement("li");
      item.textContent = crop;
      list.append(item);
    }
    note.hidden = false;
  } catch {
    if (!current.signal.aborted) status.textContent = "Could not load the local crop advisory right now.";
  }
}
