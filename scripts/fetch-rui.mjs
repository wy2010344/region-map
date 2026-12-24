/**
 * 批量下载锐多宝 (map.ruiduobao.com) 县级批量包（乡镇边界 + 村点位）到 scripts/.cache/rui/{code}.zip。
 * 普通县走 county 接口；不设区地级市（东莞/中山/儋州/嘉峪关）等 county 接口失败时回退 city 接口。
 * 可重复运行：已有有效 zip 会跳过，所以中断后直接重跑即可续传；失败的单位也会在下次重跑时再试。
 *
 * 可选环境变量：
 *   RUI_CONCURRENCY  并发数（默认 24；服务器吃紧时用 4~8 重试失败的）
 *   RUI_TIMEOUT_MS   单次请求超时毫秒（默认 45000；慢时可用 120000）
 * 用法：node scripts/fetch-rui.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatav } from "./lib/datav.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATAV_CACHE = path.join(ROOT, "scripts/.cache/datav");
const CACHE = path.join(ROOT, "scripts/.cache/rui");
fs.mkdirSync(CACHE, { recursive: true });

const CONCURRENCY = Math.max(1, Number(process.env.RUI_CONCURRENCY ?? 24) || 24);
const TIMEOUT_MS = Math.max(5000, Number(process.env.RUI_TIMEOUT_MS ?? 45000) || 45000);
const ATTEMPTS = Math.max(1, Number(process.env.RUI_ATTEMPTS ?? 2) || 2);

const { counties } = loadDatav(DATAV_CACHE);
const codes = counties.map((c) => c.code);
console.log(`待抓取县级单位 ${codes.length} 个（并发 ${CONCURRENCY}，单次超时 ${TIMEOUT_MS}ms）`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isZip = (buf) => buf && buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;

async function tryFetch(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; region-map-builder/1.0)" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const cause = err?.cause?.code ?? err?.name ?? "fetch";
    return { err: String(cause) };
  }
  const ct = res.headers.get("content-type") ?? "";
  if (!res.ok || !ct.includes("zip")) {
    try {
      await res.arrayBuffer();
    } catch {
      /* ignore */
    }
    return { err: `HTTP ${res.status} ${ct.split(";")[0]}` };
  }
  try {
    const buf = Buffer.from(await res.arrayBuffer());
    if (!isZip(buf)) return { err: "not-zip" };
    return { buf };
  } catch (err) {
    return { err: String(err?.name ?? "body") };
  }
}

async function fetchUnit(code) {
  const file = path.join(CACHE, `${code}.zip`);
  if (fs.existsSync(file) && fs.statSync(file).size > 2000) return { status: "cached" };
  const base = "https://map.ruiduobao.com";
  const q = "format=geojson&year=2023&village=point_plus_xiang";
  const candidates = [
    `${base}/downloadCountyBatch/county/${code}?${q}`,
    `${base}/downloadCityBatch/city/${code}?${q}`,
  ];
  let lastErr = "";
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    for (const url of candidates) {
      const r = await tryFetch(url);
      if (r.buf) {
        fs.writeFileSync(file, r.buf);
        return { status: "ok" };
      }
      lastErr = r.err;
      await sleep(400 + attempt * 700);
    }
  }
  return { status: "fail", err: lastErr };
}

let next = 0;
let done = 0;
let ok = 0;
let cached = 0;
let fail = 0;
const failed = [];
const t0 = Date.now();

async function worker() {
  while (next < codes.length) {
    const i = next++;
    const code = codes[i];
    const res = await fetchUnit(code);
    if (res.status === "ok") ok += 1;
    else if (res.status === "cached") cached += 1;
    else {
      fail += 1;
      failed.push(`${code}(${res.err})`);
      console.log(`  ✗ ${code} 失败：${res.err}`);
    }
    done += 1;
    if (done % 25 === 0 || done === codes.length) {
      const sec = (Date.now() - t0) / 1000;
      console.log(
        `${done}/${codes.length} (新增 ${ok} / 缓存 ${cached} / 失败 ${fail}) ${sec.toFixed(0)}s，预计剩余 ${((sec / done) * (codes.length - done)).toFixed(0)}s`,
      );
    }
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(`完成：新增 ${ok}，缓存 ${cached}，失败 ${fail}，用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
if (failed.length) console.log(`失败列表: ${failed.join(", ")}`);
