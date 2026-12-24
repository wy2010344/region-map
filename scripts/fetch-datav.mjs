/**
 * 抓取阿里云 DataV.GeoAtlas 的省 / 市 / 县边界原始 JSON 并缓存到 scripts/.cache/datav/。
 * 用法：node scripts/fetch-datav.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "scripts/.cache/datav");
fs.mkdirSync(CACHE, { recursive: true });

const BASE = "https://geo.datav.aliyun.com/areas_v3/bound";
const UA = "Mozilla/5.0 (compatible; region-map-builder/1.0)";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRaw(code) {
  const file = path.join(CACHE, `${code}_full.json`);
  if (fs.existsSync(file)) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      /* 重新下载 */
    }
  }
  const url = `${BASE}/${code}_full.json`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
      if (res.status === 404) {
        fs.writeFileSync(file, JSON.stringify({ features: [] }));
        return { features: [] };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      JSON.parse(text);
      fs.writeFileSync(file, text);
      return JSON.parse(text);
    } catch (err) {
      if (attempt === 3) throw new Error(`${code}: ${err.message}`);
      await sleep(400 * attempt);
    }
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      done += 1;
      if (done % 25 === 0 || done === items.length) console.log(`  ${done}/${items.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const t0 = Date.now();
const nation = await fetchRaw("100000");
const provinces = (nation.features ?? []).filter(
  (f) => f.properties?.adcode && String(f.properties.adcode) !== "100000_JD",
);
console.log(`全国省级 ${provinces.length} 个`);

const pfiles = await mapLimit(provinces, 6, async (pf) => {
  const code = String(pf.properties.adcode);
  const json = await fetchRaw(code);
  return { pf, code, features: json.features ?? [] };
});

const cityFeats = [];
for (const { pf, code, features } of pfiles) {
  for (const f of features) {
    if (!f.properties?.adcode) continue;
    const p = f.properties;
    const isCity = String(p.level ?? "") === "city";
    // 东莞 / 中山 / 儋州 / 嘉峪关等不设区地级市 childrenNum=0，按县级处理
    const hasKids = Number(p.childrenNum ?? 0) > 0;
    if (isCity && hasKids) cityFeats.push({ f, province: code });
  }
}
console.log(`地市 ${cityFeats.length} 个，开始抓取地市边界…`);

const cfiles = await mapLimit(cityFeats, 8, async ({ f, province }) => {
  const code = String(f.properties.adcode);
  const json = await fetchRaw(code);
  return { code, province, features: json.features ?? [] };
});

let countyCount = 0;
for (const { features } of pfiles) {
  for (const f of features) {
    const p = f.properties ?? {};
    const adcode = p.adcode ? String(p.adcode) : "";
    if (!adcode) continue;
    const isCity = String(p.level ?? "") === "city";
    const hasKids = Number(p.childrenNum ?? 0) > 0;
    if (!isCity || !hasKids) countyCount += 1;
  }
}
for (const c of cfiles) countyCount += c.features.filter((f) => f.properties?.adcode).length;

console.log(`区县 ${countyCount} 个；原始 JSON 缓存于 ${CACHE}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
