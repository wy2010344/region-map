/**
 * 解析 DataV.GeoAtlas 缓存，产出省 / 市 / 县层级节点（含原始多边形）。
 */
import fs from "node:fs";
import path from "node:path";
import { geometryToPolys } from "./geo.mjs";

export function loadDatav(cacheDir) {
  const read = (code) => JSON.parse(fs.readFileSync(path.join(cacheDir, `${code}_full.json`), "utf8"));
  const nation = read("100000");
  const provinces = [];
  let decor = null;

  for (const f of nation.features ?? []) {
    const p = f.properties ?? {};
    const code = String(p.adcode ?? "");
    if (!code) continue;
    const polys = geometryToPolys(f.geometry);
    if (code === "100000_JD") {
      if (polys.length) decor = polys;
      continue;
    }
    if (!polys.length) continue;
    provinces.push({
      code,
      name: String(p.name ?? "").trim(),
      center: centerFromProps(p),
      rawPolys: polys,
      children: [],
    });
  }
  provinces.sort((a, b) => a.code.localeCompare(b.code));

  const cities = [];
  const counties = [];
  const countyByCode = new Map();

  for (const prov of provinces) {
    let provJson;
    try {
      provJson = read(prov.code);
    } catch {
      continue;
    }
    const provFeats = (provJson.features ?? []).filter((f) => f.properties?.adcode);
    for (const f of provFeats) {
      const p = f.properties;
      const code = String(p.adcode);
      const polys = geometryToPolys(f.geometry);
      if (!polys.length) continue;
      const isCity = String(p.level ?? "") === "city" && Number(p.childrenNum ?? 0) > 0;
      if (isCity) {
        const city = {
          code,
          name: String(p.name ?? "").trim(),
          parent: prov.code,
          isCity: true,
          center: centerFromProps(p),
          rawPolys: polys,
          children: [],
        };
        cities.push(city);
        prov.children.push(city);
        let cityJson = null;
        try {
          cityJson = read(code);
        } catch {
          cityJson = null;
        }
        for (const cf of cityJson?.features ?? []) {
          const cp = cf.properties ?? {};
          const ccode = String(cp.adcode ?? "");
          if (!ccode) continue;
          const cpolys = geometryToPolys(cf.geometry);
          if (!cpolys.length) continue;
          const county = {
            code: ccode,
            name: String(cp.name ?? "").trim(),
            parent: code,
            center: centerFromProps(cp),
            rawPolys: cpolys,
          };
          if (!countyByCode.has(ccode)) {
            counties.push(county);
            countyByCode.set(ccode, county);
            city.children.push(county);
          }
        }
      } else {
        // 直辖市辖区、省直辖县级单位、不设区地级市（东莞/中山/儋州/嘉峪关）
        const county = {
          code,
          name: String(p.name ?? "").trim(),
          parent: prov.code,
          center: centerFromProps(p),
          rawPolys: polys,
        };
        if (!countyByCode.has(code)) {
          counties.push(county);
          countyByCode.set(code, county);
          prov.children.push(county);
        }
      }
    }
  }

  counties.sort((a, b) => a.code.localeCompare(b.code));
  return { provinces, cities, counties, decor };
}

export function centerFromProps(p) {
  for (const key of ["center", "centroid"]) {
    const c = p[key];
    if (Array.isArray(c) && c.length >= 2) {
      const lon = Number(c[0]);
      const lat = Number(c[1]);
      if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat];
    }
  }
  return null;
}
