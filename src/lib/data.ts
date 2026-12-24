import { useSyncExternalStore } from "react";
import { boundsOf, polysToPath, villageKey } from "./geo";
import type {
  CatalogNode,
  Feature,
  Level,
  LngLat,
  MultiPolygon,
  RawFeatureTuple,
  TownBundle,
  Village,
} from "./types";

const DATA_BASE = `${import.meta.env.BASE_URL}data/`;

/* ───────────────────────── 版本通知 ───────────────────────── */

let version = 0;
const listeners = new Set<() => void>();

function bump() {
  version += 1;
  for (const l of listeners) l();
}

export function useDataVersion(): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => version,
    () => version,
  );
}

async function fetchGzJsonOnce<T>(path: string): Promise<T> {
  const res = await fetch(`${DATA_BASE}${path}`, { signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`加载失败（HTTP ${res.status}）：${path}`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 2) throw new Error(`数据为空：${path}`);
  const head = new Uint8Array(buf, 0, 2);
  // 有些静态托管会按 .gz 扩展名自动带上 Content-Encoding: gzip，浏览器已解压过一遍；
  // 这里按魔数判断：仍是 gzip 才自己解，否则直接当 JSON 解析。
  if (head[0] === 0x1f && head[1] === 0x8b) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("当前浏览器不支持 DecompressionStream，无法读取压缩数据");
    }
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    return JSON.parse(await new Response(stream).text()) as T;
  }
  return JSON.parse(new TextDecoder().decode(buf)) as T;
}

/** 取分片：网络抖动 / 超时自动重试（4xx 不重试）。 */
async function fetchGzJson<T>(path: string): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fetchGzJsonOnce<T>(path);
    } catch (err) {
      lastErr = err;
      if (err instanceof Error && /HTTP 4\d\d/.test(err.message)) throw err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 + attempt * 700));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`加载失败：${path}`);
}

/* ───────────────────────── 要素缓存 ───────────────────────── */

let provinces: Feature[] = [];
let decor: MultiPolygon | null = null;
let provincesLoaded = false;
let provincesPending: Promise<void> | null = null;

interface ProvinceBundle {
  code: string;
  cities: Feature[];
  counties: Feature[];
}

const featureByCode = new Map<string, Feature>();
const bundles = new Map<string, ProvinceBundle>();
const bundlePending = new Map<string, Promise<void>>();
const townBundles = new Map<string, TownBundle & { code: string }>();
const townPending = new Map<string, Promise<void>>();
const MAX_TOWN_BUNDLES = 48;

function decodeFeature(t: RawFeatureTuple, level: Level): Feature {
  const [code, name, parent, lon, lat, area, polys] = t;
  return {
    code,
    name,
    level,
    parent: parent ?? null,
    center: [lon, lat],
    area,
    bounds: boundsOf(polys),
    path: polysToPath(polys),
  };
}

export function ensureProvinces(): Promise<void> {
  if (provincesLoaded) return Promise.resolve();
  if (!provincesPending) {
    provincesPending = (async () => {
      const raw = await fetchGzJson<{ f: RawFeatureTuple[]; d: MultiPolygon | null }>("provinces.json.gz");
      provinces = raw.f.map((t) => decodeFeature(t, 0));
      decor = raw.d ?? null;
      for (const f of provinces) featureByCode.set(f.code, f);
      provincesLoaded = true;
      bump();
    })().finally(() => {
      provincesPending = null;
    });
  }
  return provincesPending;
}

export function ensureProvince(code: string): Promise<void> {
  if (bundles.has(code)) return Promise.resolve();
  let p = bundlePending.get(code);
  if (!p) {
    p = (async () => {
      const raw = await fetchGzJson<{ c: RawFeatureTuple[]; x: RawFeatureTuple[] }>(`prov/${code}.json.gz`);
      const cities = raw.c.map((t) => decodeFeature(t, 1));
      const counties = raw.x.map((t) => decodeFeature(t, 2));
      for (const f of cities) featureByCode.set(f.code, f);
      for (const f of counties) featureByCode.set(f.code, f);
      bundles.set(code, { code, cities, counties });
      bump();
    })().finally(() => {
      bundlePending.delete(code);
    });
    bundlePending.set(code, p);
  }
  return p;
}

export function ensureTowns(code: string): Promise<void> {
  const existing = townBundles.get(code);
  if (existing) {
    townBundles.delete(code);
    townBundles.set(code, existing);
    return Promise.resolve();
  }
  let p = townPending.get(code);
  if (!p) {
    p = (async () => {
      const raw = await fetchGzJson<{ t: RawFeatureTuple[]; v: [string, string, number, number][] }>(
        `towns/${code}.json.gz`,
      );
      const villages: Village[] = raw.v.map(([name, town, lon, lat]) => ({ name, town, lon, lat }));
      const counts = new Map<string, number>();
      for (const v of villages) counts.set(v.town, (counts.get(v.town) ?? 0) + 1);
      const towns = raw.t.map((t) => {
        const f = decodeFeature(t, 3);
        if (!f.parent) f.parent = code;
        f.villageCount = counts.get(f.name) ?? 0;
        featureByCode.set(f.code, f);
        return f;
      });
      townBundles.set(code, { code, towns, villages });
      while (townBundles.size > MAX_TOWN_BUNDLES) {
        const first = townBundles.keys().next().value as string | undefined;
        if (!first || first === code) break;
        townBundles.delete(first);
      }
      bump();
    })().finally(() => {
      townPending.delete(code);
    });
    townPending.set(code, p);
  }
  return p;
}

export function getProvinces(): Feature[] {
  return provinces;
}
export function getDecor(): MultiPolygon | null {
  return decor;
}
export function isProvincesLoaded(): boolean {
  return provincesLoaded;
}
export function getProvinceBundles(): ProvinceBundle[] {
  return [...bundles.values()];
}
export function getTownBundles(): (TownBundle & { code: string })[] {
  return [...townBundles.values()];
}
export function getLoadedFeature(code: string | null | undefined): Feature | undefined {
  if (!code) return undefined;
  return featureByCode.get(code);
}

export function getTownBundle(code: string): (TownBundle & { code: string }) | undefined {
  const b = townBundles.get(code);
  if (b) {
    townBundles.delete(code);
    townBundles.set(code, b);
  }
  return b;
}

export function getTownVillages(countyCode: string, townName: string): Village[] {
  const b = townBundles.get(countyCode);
  if (!b) return [];
  return b.villages.filter((v) => v.town === townName);
}

/* ───────────────────────── 目录与搜索 ───────────────────────── */

let baseCatalog: CatalogNode[] = [];
let townCatalog: CatalogNode[] = [];
let catalogByCode = new Map<string, CatalogNode>();
let catalogChildren = new Map<string, CatalogNode[]>();
let catalogLoaded = false;
let catalogPending: Promise<void> | null = null;
let townIndexLoaded = false;
let townIndexPending: Promise<void> | null = null;

function registerNodes(nodes: CatalogNode[]) {
  for (const n of nodes) {
    catalogByCode.set(n.code, n);
    const key = n.parent ?? "";
    const list = catalogChildren.get(key);
    if (list) list.push(n);
    else catalogChildren.set(key, [n]);
  }
}

/** 省 / 市 / 县目录（小而快，启动必需）。 */
export function ensureCatalog(): Promise<void> {
  if (catalogLoaded) return Promise.resolve();
  if (!catalogPending) {
    let p: Promise<void>;
    p = (async () => {
      const raw = await fetchGzJson<{ n: [string, string, Level, string | null, number, number][] }>(
        "catalog.json.gz",
      );
      const nodes: CatalogNode[] = raw.n.map(([code, name, level, parent, lon, lat]) => ({
        code,
        name,
        level,
        parent: parent ?? null,
        center: [lon, lat],
      }));
      registerNodes(nodes);
      baseCatalog = nodes;
      catalogLoaded = true;
      bump();
    })().finally(() => {
      if (catalogPending === p) catalogPending = null;
    });
    catalogPending = p;
  }
  return catalogPending;
}

/** 乡镇索引（只有编码与名称，约 320KB gz）：后台加载，用于搜索乡镇与解析乡镇深链。 */
export function ensureTownIndex(): Promise<void> {
  if (townIndexLoaded) return Promise.resolve();
  if (!townIndexPending) {
    let p: Promise<void>;
    p = (async () => {
      const raw = await fetchGzJson<{ t: [string, string][] }>("towns-index.json.gz");
      const nodes: CatalogNode[] = raw.t.map(([code, name]) => ({
        code,
        name,
        level: 3,
        parent: code.length >= 12 ? code.slice(0, 6) : null,
        center: [0, 0],
      }));
      registerNodes(nodes);
      townCatalog = nodes;
      townIndexLoaded = true;
      bump();
    })().finally(() => {
      if (townIndexPending === p) townIndexPending = null;
    });
    townIndexPending = p;
  }
  return townIndexPending;
}

export function isCatalogLoaded(): boolean {
  return catalogLoaded;
}
export function isTownIndexLoaded(): boolean {
  return townIndexLoaded;
}
export function getCatalogNode(code: string | null | undefined): CatalogNode | undefined {
  if (!code) return undefined;
  return catalogByCode.get(code);
}
export function getCatalogChildren(code: string | null | undefined): CatalogNode[] {
  return catalogChildren.get(code ?? "") ?? [];
}
export function catalogPath(code: string): CatalogNode[] {
  const out: CatalogNode[] = [];
  let cur = catalogByCode.get(code);
  const guard = new Set<string>();
  while (cur && !guard.has(cur.code)) {
    guard.add(cur.code);
    out.unshift(cur);
    cur = cur.parent ? catalogByCode.get(cur.parent) : undefined;
  }
  return out;
}

export interface SearchHit {
  node: CatalogNode;
  path: CatalogNode[];
}

/** 按名称 / 编码搜索省、市、县、乡镇。 */
export function searchCatalog(query: string, limit = 8): SearchHit[] {
  const q = query.trim().replace(/\s+/g, "");
  if (!q || !catalogLoaded) return [];
  const scored: { node: CatalogNode; score: number }[] = [];
  const consider = (node: CatalogNode) => {
    const name = node.name;
    let score = -1;
    if (name === q) score = 0;
    else if (name.startsWith(q)) score = 1;
    else if (name.includes(q)) score = 2;
    else {
      const short = name.replace(
        /(特别行政区|维吾尔自治区|壮族自治区|回族自治区|自治区|自治州|自治县|地区|盟|省|市|区|县|旗)$/,
        "",
      );
      if (short && (short === q || short.startsWith(q))) score = 1.5;
      else if (short && short.includes(q)) score = 2.5;
    }
    if (score < 0 && /^\d+$/.test(q) && node.code.startsWith(q)) score = 2.6;
    if (score >= 0) scored.push({ node, score });
  };
  for (const node of baseCatalog) consider(node);
  if (townIndexLoaded) for (const node of townCatalog) consider(node);
  scored.sort((a, b) => a.score - b.score || a.node.level - b.node.level || a.node.code.localeCompare(b.node.code));
  return scored.slice(0, limit).map(({ node }) => ({ node, path: catalogPath(node.code) }));
}

/** 确保某节点对应层级数据已经加载，并返回要素。 */
export async function ensureFeatureLoaded(code: string): Promise<Feature | null> {
  await ensureCatalog();
  let node = catalogByCode.get(code);
  if (!node && /^\d{12}$/.test(code)) {
    await ensureTownIndex();
    node = catalogByCode.get(code);
  }
  if (!node) return null;
  if (node.level === 0) {
    await ensureProvinces();
    return getLoadedFeature(code) ?? null;
  }
  const path = catalogPath(code);
  const prov = path.find((n) => n.level === 0);
  if (node.level === 3) {
    await ensureProvinces();
    if (prov) await ensureProvince(prov.code);
    if (node.parent) await ensureTowns(node.parent);
  } else {
    if (prov) await ensureProvince(prov.code);
  }
  return getLoadedFeature(code) ?? null;
}

export { villageKey };
export type { LngLat };
