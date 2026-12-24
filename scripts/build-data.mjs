/**
 * 生成 static 数据分片到 public/data/：
 *   provinces.json.gz          省级边界 + 九段线
 *   prov/{省码}.json.gz        该省地市边界 + 省会编码
 *   counties/{省码}.json.gz    该省区县边界 + 省府/市府驻地编码
 *   towns/{县级码}.json.gz     该县乡镇边界 + 乡镇村点数 + 县城所在乡镇编码（不含村点坐标）
 *   villages/{县级码}.json.gz  该县村点位（仅选中乡镇时按需加载）
 *   catalog.json.gz            省 / 市 / 县目录（供启动、面板与搜索）
 *   towns-index.json.gz        乡镇索引 [编码, 名称]（搜索用，后台加载）
 *
 * 坐标 WGS84 近似（原始数据为 GCJ-02，地图本身只做纯矢量渲染，不做投影转换）。
 * 用法：node scripts/build-data.mjs
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import {
  boundsOf,
  geometryToPolys,
  interiorPoint,
  multiAreaKm2,
  pointInPolygon,
  round4,
  simplifyPolys,
  spanTolerance,
  tidyRing,
} from "./lib/geo.mjs";
import { loadDatav } from "./lib/datav.mjs";
import { unzip } from "./lib/zip.mjs";
import {
  buildNeighborIndex,
  polysToLines,
  splitOutlineByClass,
  unionOutline,
} from "./lib/outline.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATAV_CACHE = path.join(ROOT, "scripts/.cache/datav");
const RUI_CACHE = path.join(ROOT, "scripts/.cache/rui");
const OUT = path.join(ROOT, "public/data");

const TOL_PROVINCE = 0.01;
const TOL_CITY = 0.003;
const TOL_COUNTY = 0.0015;
const TOL_DECOR = 0.004;

const r5 = (v) => Math.round(v * 1e5) / 1e5;
const roundCenter = (c) => [r5(c[0]), r5(c[1])];

function simplifyFeature(rawPolys, tol) {
  return simplifyPolys(
    rawPolys.map((poly) => poly.map((ring) => tidyRing(ring))),
    tol,
  );
}

/** 要素元组：[code, name, parent, lon, lat, area, polys] */
/** 点是否落在某组多边形（MultiPolygon）内。 */
function containsPoint(rawPolys, pt) {
  return rawPolys.some((poly) => pointInPolygon(pt[0], pt[1], poly));
}
// townTuples 末尾带一个村点数，用于面板列表统计但不用加载村点坐标
function toTuple(node, parent, rawPolys, tol) {
  const polys = simplifyFeature(rawPolys, tol);
  const area = Math.round(multiAreaKm2(rawPolys) * 10) / 10;
  const center = roundCenter(node.center ?? interiorPoint(simplifyFeature(rawPolys, tol)));
  return [node.code, node.name, parent, center[0], center[1], area, polys];
}

function writeGz(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = Buffer.from(JSON.stringify(obj), "utf8");
  const gz = zlib.gzipSync(buf, { level: 9 });
  fs.writeFileSync(file, gz);
  return { raw: buf.length, gz: gz.length };
}

const t0 = Date.now();
const { provinces, cities, counties, decor } = loadDatav(DATAV_CACHE);
console.log(`DataV: 省 ${provinces.length} / 市 ${cities.length} / 县 ${counties.length}`);

const catalog = [];
for (const p of provinces) {
  catalog.push([p.code, p.name, 0, null, ...roundCenter(p.center ?? interiorPoint(simplifyFeature(p.rawPolys, TOL_PROVINCE)))]);
}

let totalRaw = 0;
let totalGz = 0;
const add = (res) => {
  totalRaw += res.raw;
  totalGz += res.gz;
};

const provFeatures = provinces.map((p) => toTuple(p, null, p.rawPolys, TOL_PROVINCE));
const provPolys = new Map(provFeatures.map((t) => [t[0], t[6]]));

// 区县简化多边形与上级归属：用于推导上级边界（以下级网格为准）以及镇界对面的邻县判定
const countyPolys = new Map();
const countyMeta = new Map();

// 整理数据到省分片
const bundleStats = [];
const provincesOut = provFeatures;
const decorOut = decor ? simplifyPolys(decor, TOL_DECOR) : null;
add(writeGz(path.join(OUT, "provinces.json.gz"), { f: provincesOut, d: decorOut }));

for (const prov of provinces) {
  const cityTuples = [];
  const countyTuples = [];
  const cityGroups = [];
  const directPolys = [];
  for (const child of prov.children) {
    if (child.isCity) {
      // city（地级）
      cityTuples.push(toTuple(child, prov.code, child.rawPolys, TOL_CITY));
      catalog.push([child.code, child.name, 1, prov.code, ...roundCenter(child.center ?? interiorPoint(simplifyFeature(child.rawPolys, TOL_CITY)))]);
      const groupPolys = [];
      for (const county of child.children ?? []) {
        const tuple = toTuple(county, child.code, county.rawPolys, TOL_COUNTY);
        countyTuples.push(tuple);
        groupPolys.push(tuple[6]);
        countyPolys.set(county.code, tuple[6]);
        countyMeta.set(county.code, { prov: prov.code, city: child.code });
        catalog.push([county.code, county.name, 2, child.code, ...roundCenter(county.center ?? interiorPoint(simplifyFeature(county.rawPolys, TOL_COUNTY)))]);
      }
      if (groupPolys.length) cityGroups.push({ code: child.code, polys: groupPolys });
    } else {
      // 省直辖县级单位 / 直辖市区
      const tuple = toTuple(child, prov.code, child.rawPolys, TOL_COUNTY);
      countyTuples.push(tuple);
      directPolys.push(tuple[6]);
      countyPolys.set(child.code, tuple[6]);
      countyMeta.set(child.code, { prov: prov.code, city: prov.code });
      catalog.push([child.code, child.name, 2, prov.code, ...roundCenter(child.center ?? interiorPoint(simplifyFeature(child.rawPolys, TOL_COUNTY)))]);
    }
  }

  // 政府驻地：省府所在市 / 省府所在区县 / 各市府所在区县（看上级中心点落在哪个下级多边形内）
  let seatCity = null;
  let seatCounty = null;
  const citySeatCounty = {};
  if (prov.center) {
    for (const child of prov.children) {
      if (child.isCity) {
        if (!seatCity && containsPoint(child.rawPolys, prov.center)) seatCity = child.code;
        if (child.center && !citySeatCounty[child.code]) {
          const seat = (child.children ?? []).find((county) => containsPoint(county.rawPolys, child.center));
          if (seat) citySeatCounty[child.code] = seat.code;
        }
      } else if (!seatCounty && containsPoint(child.rawPolys, prov.center)) {
        seatCounty = child.code;
      }
    }
    if (!seatCounty) {
      for (const child of prov.children) {
        if (!child.isCity) continue;
        const seat = (child.children ?? []).find((county) => containsPoint(county.rawPolys, prov.center));
        if (seat) {
          seatCounty = seat.code;
          break;
        }
      }
    }
  }

  // 上级边界从下级网格推导：市级轮廓取各地市所辖区县的并集外轮廓，
  // 省级轮廓有地市时取地市并集、无地市（直辖市/台湾）回退为省自身轮廓；深度 1 的省界取地市并集。
  // 省级轮廓含省直辖县级单位，否则这些区域会在省界轮廓里留下“洞”
  const provUpper =
    cityTuples.length || directPolys.length
      ? unionOutline([...cityTuples.map((t) => t[6]), ...directPolys])
      : polysToLines(provPolys.get(prov.code) ?? []);
  const cityUpper = {};
  for (const g of cityGroups) cityUpper[g.code] = unionOutline(g.polys);
  const countyProvUpper = countyTuples.length
    ? unionOutline(countyTuples.map((t) => t[6]))
    : provUpper;

  const cityRes = writeGz(path.join(OUT, "prov", `${prov.code}.json.gz`), {
    c: cityTuples,
    sc: seatCity,
    pb: provUpper,
  });
  add(cityRes);
  const countyRes = writeGz(path.join(OUT, "counties", `${prov.code}.json.gz`), {
    x: countyTuples,
    sx: seatCounty,
    cx: citySeatCounty,
    cb: cityUpper,
    pb: countyProvUpper,
  });
  add(countyRes);
  bundleStats.push({ code: prov.code, name: prov.name, cities: cityTuples.length, counties: countyTuples.length, rawKB: ((cityRes.raw + countyRes.raw) / 1024) | 0, gzKB: ((cityRes.gz + countyRes.gz) / 1024) | 0 });
}

// 乡镇数据（缓存存在才处理）
const leafUnits = [...counties];
const nearestOtherCounty = buildNeighborIndex(countyMeta, countyPolys);
let townFiles = 0;
let townMissing = 0;
let villageTotal = 0;
let townTotal = 0;
let seatFallback = 0;
let seatMissing = 0;
const missing = [];

function readTownZip(unitCode) {
  const file = path.join(RUI_CACHE, `${unitCode}.zip`);
  if (!fs.existsSync(file)) return null;
  try {
    return unzip(fs.readFileSync(file));
  } catch (err) {
    console.warn(`  解析失败 ${unitCode}: ${err.message}`);
    return null;
  }
}

for (const unit of leafUnits) {
  const entries = readTownZip(unit.code);
  if (!entries) {
    townMissing += 1;
    missing.push(unit.code);
    continue;
  }
  const townEntry = entries.find((e) => e.name.includes("乡镇边界"));
  const villageEntry = entries.find((e) => e.name.includes("村位置"));
  if (!townEntry) {
    townMissing += 1;
    missing.push(unit.code);
    continue;
  }
  let tj;
  try {
    tj = JSON.parse(townEntry.data.toString("utf8"));
  } catch {
    townMissing += 1;
    missing.push(unit.code);
    continue;
  }
  const raw = [];
  for (const f of tj.features ?? []) {
    const p = f.properties ?? {};
    const name = String(p.name ?? "").trim();
    const code = String(p.code ?? p.adcode ?? "").trim();
    const polys = f.geometry ? geometryToPolys(f.geometry) : [];
    if (!name || !code || !polys.length) continue;
    raw.push({ code, name, polys });
  }
  if (!raw.length) {
    townMissing += 1;
    missing.push(unit.code);
    continue;
  }
  for (const t of raw) t.bbox = boundsOf([t.polys]);

  const tol = spanTolerance(raw.map((r) => r.polys));

  // 村点位归属乡镇：锐多宝的乡镇界多为 2020 年前后的旧称（如“城区街道办事处”“锡城镇”），
  // 村点属性 xiang 是较新的街道名（如“宝华街道”），名称对不上时按点位落在哪个乡镇多边形里归。
  const townNameSet = new Set(raw.map((t) => t.name));
  const pickTown = (lon, lat, xiang) => {
    if (townNameSet.has(xiang)) return xiang;
    for (const t of raw) {
      const b = t.bbox;
      if (lon < b.minLon || lon > b.maxLon || lat < b.minLat || lat > b.maxLat) continue;
      if (t.polys.some((poly) => pointInPolygon(lon, lat, poly))) return t.name;
    }
    // 落在所有乡镇界之外（边界毛刺 / 飞地）：归到最近的乡镇中心（限定 25km 内）
    let best = "";
    let bestD = 0.25 * 0.25;
    for (const t of raw) {
      const b = t.bbox;
      const cx = (b.minLon + b.maxLon) / 2;
      const cy = (b.minLat + b.maxLat) / 2;
      const d = (cx - lon) ** 2 + (cy - lat) ** 2;
      if (d < bestD) {
        bestD = d;
        best = t.name;
      }
    }
    return best || xiang;
  };

  const villages = [];
  if (villageEntry) {
    try {
      const vj = JSON.parse(villageEntry.data.toString("utf8"));
      for (const f of vj.features ?? []) {
        const c = f.geometry?.coordinates;
        if (!Array.isArray(c) || c.length < 2) continue;
        const lon = Number(c[0]);
        const lat = Number(c[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        const p = f.properties ?? {};
        const name = String(p.cun ?? p.name ?? "").trim();
        if (!name) continue;
        const xiang = String(p.xiang ?? "").trim();
        villages.push([name, pickTown(lon, lat, xiang), round4(lon), round4(lat)]);
      }
    } catch {
      /* 村点解析失败不影响乡镇边界 */
    }
  }

  const counts = new Map();
  for (const v of villages) counts.set(v[1], (counts.get(v[1]) ?? 0) + 1);

  const townTuples = [];
  const centers = new Map();
  for (const t of raw) {
    const polys = simplifyPolys(t.polys, tol);
    if (!polys.length) continue;
    const area = Math.round(multiAreaKm2(t.polys) * 10) / 10;
    const center = roundCenter(interiorPoint(polys));
    centers.set(t.code, center);
    townTuples.push([t.code, t.name, unit.code, center[0], center[1], area, polys, counts.get(t.name) ?? 0]);
    catalog.push([t.code, t.name, 3, unit.code, center[0], center[1]]);
  }
  if (!townTuples.length) {
    townMissing += 1;
    missing.push(unit.code);
    continue;
  }

  // 县城所在乡镇：县政府驻地（县级中心点）落在哪个乡镇多边形内
  const seatPoint = unit.center ?? interiorPoint(simplifyFeature(unit.rawPolys, TOL_COUNTY));
  let seatTown = raw.find((t) => containsPoint(t.polys, seatPoint))?.code ?? null;
  if (!seatTown) {
    let bestD = 0.35 * 0.35;
    for (const t of raw) {
      const c = centers.get(t.code);
      if (!c) continue;
      const d = (c[0] - seatPoint[0]) ** 2 + (c[1] - seatPoint[1]) ** 2;
      if (d < bestD) {
        bestD = d;
        seatTown = t.code;
      }
    }
    if (seatTown) seatFallback += 1;
    else seatMissing += 1;
  }

  // 上级边界以下级（乡镇）网格为准：县界轮廓取自本县乡镇并集，
  // 再按轮廓外侧相邻县的归属拆成县界（同市）/ 市界 / 省界（含国界、海岸）。
  // 各层按「包含关系」累积：省界同时也是市界、县界，市界同时也是县界，
  // 这样渲染时同一段重叠边可以叠出 4/3/2 层颜色（数圈数就知道这条边属于几级）。
  const outline = unionOutline(townTuples.map((t) => t[6]));
  const ownMeta = countyMeta.get(unit.code) ?? { prov: unit.code.slice(0, 2) + "0000", city: unit.code };
  const split = splitOutlineByClass(outline, (lon, lat) => {
    const nb = nearestOtherCounty(unit.code, lon, lat);
    if (!nb) return "pb";
    const m = countyMeta.get(nb.code);
    if (!m || m.prov !== ownMeta.prov) return "pb";
    if (m.city !== ownMeta.city) return "cb";
    return "xb";
  });
  const xbAll = [...split.xb, ...split.cb, ...split.pb];
  const cbAll = [...split.cb, ...split.pb];

  add(writeGz(path.join(OUT, "towns", `${unit.code}.json.gz`), { t: townTuples, s: seatTown, xb: xbAll, cb: cbAll, pb: split.pb }));
  add(writeGz(path.join(OUT, "villages", `${unit.code}.json.gz`), { v: villages }));
  townFiles += 1;
  townTotal += townTuples.length;
  villageTotal += villages.length;
  if (townFiles % 100 === 0) console.log(`  乡镇分片 ${townFiles}/${leafUnits.length} …`);
}

catalog.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
// 目录分两份：省/市/县（启动必需，小）与乡镇索引（仅编码+名称，搜索时后台加载，别拖慢首屏）
const baseCatalog = catalog.filter((n) => n[2] <= 2);
const townIndex = catalog.filter((n) => n[2] === 3).map((n) => [n[0], n[1]]);
add(writeGz(path.join(OUT, "catalog.json.gz"), { n: baseCatalog }));
add(writeGz(path.join(OUT, "towns-index.json.gz"), { t: townIndex }));

console.log(`乡镇分片: ${townFiles} 个县，${townTotal} 个乡镇，${villageTotal} 个村点；缺失 ${townMissing}`);
console.log(`县城所在乡镇: 直接命中 ${townFiles - seatFallback - seatMissing}，最近兜底 ${seatFallback}，未找到 ${seatMissing}`);
if (missing.length) console.log(`缺失示例: ${missing.slice(0, 20).join(", ")}${missing.length > 20 ? " …" : ""}`);
bundleStats.sort((a, b) => b.gzKB - a.gzKB);
console.log("省分片大小 Top 8 (raw/gz KB):");
for (const s of bundleStats.slice(0, 8)) console.log(`  ${s.name} ${s.code}: ${s.cities}市 ${s.counties}县, ${s.rawKB}/${s.gzKB}`);
console.log(`全部输出: raw ${(totalRaw / 1048576).toFixed(1)}MB → gz ${(totalGz / 1048576).toFixed(1)}MB，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
