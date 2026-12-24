/**
 * 从一组相邻多边形推导「并集外轮廓」，用于上级边界的“以下级为准”绘制：
 * 直接把最细一级的网格线按层级重新组合、着色、加粗。
 */

const q = (v) => Math.round(v * 1e6);
const ptKey = (p) => `${q(p[0])},${q(p[1])}`;
function edgeKey(a, b) {
  const ka = ptKey(a);
  const kb = ptKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

export function lineAreaDeg2(line) {
  let a = 0;
  for (let i = 0; i + 1 < line.length; i++) a += line[i][0] * line[i + 1][1] - line[i + 1][0] * line[i][1];
  return Math.abs(a / 2);
}

/** 并集外轮廓：只出现一次的边连成折线（闭合环首尾点重复）。 */
export function unionOutlineRaw(polysList) {
  const edges = new Map();
  for (const polys of polysList) {
    for (const poly of polys) {
      for (const ring of poly) {
        for (let i = 0; i + 1 < ring.length; i++) {
          const a = ring[i];
          const b = ring[i + 1];
          const k = edgeKey(a, b);
          const e = edges.get(k);
          if (e) e.count += 1;
          else edges.set(k, { a, b, count: 1 });
        }
      }
    }
  }
  const boundary = [];
  for (const e of edges.values()) if (e.count === 1) boundary.push(e);

  const adj = new Map();
  for (let i = 0; i < boundary.length; i++) {
    const e = boundary[i];
    const ka = ptKey(e.a);
    const kb = ptKey(e.b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push(i);
    adj.get(kb).push(i);
  }
  const used = new Uint8Array(boundary.length);
  const lines = [];
  const walk = (i) => {
    if (used[i]) return;
    const e = boundary[i];
    used[i] = 1;
    const pts = [e.a, e.b];
    for (const dir of [1, 0]) {
      while (true) {
        const end = dir ? pts[pts.length - 1] : pts[0];
        const list = adj.get(ptKey(end)) ?? [];
        let next = -1;
        for (const j of list)
          if (!used[j]) {
            next = j;
            break;
          }
        if (next < 0) break;
        used[next] = 1;
        const ne = boundary[next];
        const other = ptKey(ne.a) === ptKey(end) ? ne.b : ne.a;
        if (dir) {
          pts.push(other);
          if (ptKey(other) === ptKey(pts[0])) break;
        } else {
          pts.unshift(other);
          if (ptKey(other) === ptKey(pts[pts.length - 1])) break;
        }
      }
    }
    lines.push(pts);
  };
  // 开口折线优先从端点（度不为 2）起步，闭合环随后处理
  for (let i = 0; i < boundary.length; i++) {
    if (used[i]) continue;
    const e = boundary[i];
    if ((adj.get(ptKey(e.a))?.length ?? 0) !== 2 || (adj.get(ptKey(e.b))?.length ?? 0) !== 2) walk(i);
  }
  for (let i = 0; i < boundary.length; i++) if (!used[i]) walk(i);
  return lines;
}

/** 环的等距面积与周长（度²），用来识别简化不一致留下的细长碎屑环。 */
function ringStats(line) {
  let a = 0;
  let p = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [x1, y1] = line[i];
    const [x2, y2] = line[i + 1];
    a += x1 * y2 - x2 * y1;
    const dx = (x2 - x1) * Math.cos(((y1 + y2) * 0.5 * Math.PI) / 180);
    const dy = y2 - y1;
    p += Math.hypot(dx, dy);
  }
  const area = Math.abs(a / 2);
  const compact = p > 0 ? (4 * Math.PI * area) / (p * p) : 0;
  return { area, compact };
}

/**
 * 过滤简化产生的细碎环：面积过小的闭环，以及面积不大且极细长（紧致度很低）的条状碎屑。
 * 面积阈值单位 deg²：1.5e-4 约 1.6 km²（lat 25° 附近）。
 */
export function unionOutline(polysList, minAreaDeg2 = 1.5e-4) {
  const lines = unionOutlineRaw(polysList);
  const out = [];
  for (const l of lines) {
    if (l.length < 2) continue;
    const closed = ptKey(l[0]) === ptKey(l[l.length - 1]);
    if (closed) {
      const { area, compact } = ringStats(l);
      if (area < minAreaDeg2) continue;
      if (area < 0.01 && compact < 0.06) continue;
    }
    out.push(l);
  }
  return out;
}

/** 把多边形环直接转成轮廓折线（不做并集，用于没有下级时的回退）。 */
export function polysToLines(polys) {
  const out = [];
  for (const poly of polys) for (const ring of poly) out.push(ring);
  return out;
}

/** 点在线段集合上的最近距离（经度按纬度余弦缩放，单位：度）。 */
function pointSegDist2(px, py, ax, ay, bx, by, cos) {
  let x = ax;
  let y = ay;
  const dx = bx - ax;
  const dy = by - ay;
  if (dx !== 0 || dy !== 0) {
    const t = ((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = bx;
      y = by;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  const ex = (px - x) * cos;
  const ey = py - y;
  return ex * ex + ey * ey;
}

/**
 * 邻近县索引：用已简化的区县多边形找某个镇界轮廓点对面的邻县。
 * meta: Map<countyCode, { prov, city }>，polys: Map<countyCode, MultiPolygon>
 */
export function buildNeighborIndex(meta, polys) {
  const CELL = 0.15;
  const grid = new Map();
  const bboxes = new Map();
  const segs = new Map();
  for (const [code, p] of polys) {
    let minLon = Infinity;
    let minLat = Infinity;
    let maxLon = -Infinity;
    let maxLat = -Infinity;
    const list = [];
    for (const poly of p)
      for (const ring of poly) {
        for (const [lon, lat] of ring) {
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
        for (let i = 0; i + 1 < ring.length; i++) list.push([ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]]);
      }
    bboxes.set(code, { minLon, minLat, maxLon, maxLat });
    segs.set(code, list);
    for (let gx = Math.floor(minLon / CELL); gx <= Math.floor(maxLon / CELL); gx++)
      for (let gy = Math.floor(minLat / CELL); gy <= Math.floor(maxLat / CELL); gy++) {
        const k = `${gx},${gy}`;
        const arr = grid.get(k);
        if (arr) arr.push(code);
        else grid.set(k, [code]);
      }
  }
  const FAR_DEG = 4 / 111; // 约 4km 内找不到邻县 → 视为省界/国界/海岸
  /**
   * 返回某点对面的邻县编码；超过约 4km 返回 null（外轮廓）。
   * 返回值 { code, distKm }。
   */
  return function nearestOther(self, lon, lat) {
    const gx = Math.floor(lon / CELL);
    const gy = Math.floor(lat / CELL);
    const cos = Math.cos((lat * Math.PI) / 180);
    let best = null;
    let bestD = FAR_DEG * FAR_DEG;
    const seen = new Set();
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(`${gx + dx},${gy + dy}`);
        if (!list) continue;
        for (const code of list) {
          if (code === self || seen.has(code)) continue;
          seen.add(code);
          const b = bboxes.get(code);
          const bdx = Math.max(b.minLon - lon, 0, lon - b.maxLon);
          const bdy = Math.max(b.minLat - lat, 0, lat - b.maxLat);
          if (bdx * bdx + bdy * bdy >= bestD) continue;
          for (const [x1, y1, x2, y2] of segs.get(code)) {
            const d = pointSegDist2(lon, lat, x1, y1, x2, y2, cos);
            if (d < bestD) {
              bestD = d;
              best = code;
            }
          }
        }
      }
    if (!best) return null;
    return { code: best, distKm: Math.sqrt(bestD) * 111 };
  };
}

/**
 * 把县界轮廓按对面邻县的归属切成三段：xb（县界，同市）、cb（市界）、pb（省界/外边）。
 * classify(lon, lat) → "xb" | "cb" | "pb"
 */
export function splitOutlineByClass(lines, classifyPoint) {
  const STEP = 0.005; // 约 500m 采样一次，转折处二分细化
  const out = { xb: [], cb: [], pb: [] };
  const classifySeg = (line, i) => {
    const a = line[i];
    const b = line[i + 1];
    return classifyPoint((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
  };
  for (const line of lines) {
    const n = line.length - 1;
    if (n <= 0) continue;
    const samples = [];
    const addSample = (idx) => {
      if (samples.length && samples[samples.length - 1].idx === idx) return;
      samples.push({ idx, cls: classifySeg(line, idx) });
    };
    addSample(0);
    let lastPt = line[0];
    for (let i = 1; i < n; i++) {
      const p = line[i];
      if (Math.hypot(p[0] - lastPt[0], p[1] - lastPt[1]) >= STEP) {
        addSample(i - 1);
        lastPt = p;
      }
    }
    addSample(n - 1);
    const segCls = new Array(n).fill(null);
    for (let s = 0; s < samples.length - 1; s++) {
      const a = samples[s];
      const b = samples[s + 1];
      const end = b.idx;
      if (a.cls === b.cls) {
        for (let i = a.idx; i <= end; i++) segCls[i] = a.cls;
      } else {
        // 二分找类别切换的段
        let lo = a.idx + 1;
        let hi = end;
        let t = end;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (classifySeg(line, mid) === a.cls) lo = mid + 1;
          else {
            t = mid;
            hi = mid - 1;
          }
        }
        // 区间内可能多次切换：只修一次，其余按首尾类别填充
        for (let i = a.idx; i < t; i++) segCls[i] = a.cls;
        for (let i = t; i <= end; i++) segCls[i] = b.cls;
      }
    }
    // 合并相邻同类段为折线
    let start = 0;
    let cur = segCls[0];
    for (let i = 1; i <= n; i++) {
      const c = i < n ? segCls[i] : null;
      if (c !== cur) {
        out[cur].push(line.slice(start, i + 1));
        start = i;
        cur = c;
      }
    }
  }
  return out;
}

/** 折线数组 → SVG path（M/L），坐标已由 polysToPath 同样规则投影到 BASE 世界坐标。 */
export function linesToPathStr(lines, mercX, mercY, BASE) {
  let d = "";
  for (const line of lines) {
    if (!line || line.length < 2) continue;
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      const x = (mercX(p[0]) * BASE).toFixed(1);
      const y = (mercY(p[1]) * BASE).toFixed(1);
      d += `${i === 0 ? "M" : "L"}${x} ${y}`;
    }
  }
  return d;
}
