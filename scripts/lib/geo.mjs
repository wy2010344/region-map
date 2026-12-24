/**
 * 几何与地理计算（构建脚本共用）。
 * 与 src/lib/geo.ts 保持同样的简化 / 面积 / 内部点规则。
 */

export const KM_PER_LAT = 110.57;
export const KM_PER_LON_EQ = 111.32;

export function sqSegDist(p, a, b) {
  let x = a[0];
  let y = a[1];
  const dx = b[0] - x;
  const dy = b[1] - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b[0];
      y = b[1];
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }
  const ex = p[0] - x;
  const ey = p[1] - y;
  return ex * ex + ey * ey;
}

/** 闭合环的 Douglas-Peucker 简化（迭代实现，避免超长环递归过深）。 */
export function simplifyRing(ring, tol) {
  const n = ring.length;
  if (n <= 6) return ring;
  const sqTol = tol * tol;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    if (last - first < 2) continue;
    let maxSq = sqTol;
    let idx = -1;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(ring[i], ring[first], ring[last]);
      if (d > maxSq) {
        maxSq = d;
        idx = i;
      }
    }
    if (idx >= 0) {
      keep[idx] = 1;
      stack.push([first, idx], [idx, last]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(ring[i]);
  return out.length >= 4 ? out : ring;
}

export function round4(v) {
  return Math.round(v * 1e4) / 1e4;
}

export function tidyRing(ring) {
  const out = [];
  for (const [lon, lat] of ring) {
    const p = [round4(lon), round4(lat)];
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) out.push([first[0], first[1]]);
  return out.length >= 4 ? out : ring;
}

/** GeoJSON Polygon / MultiPolygon → MultiPolygon（过滤退化环）。 */
export function geometryToPolys(geometry) {
  if (!geometry || !geometry.coordinates) return [];
  const toRing = (r) => {
    if (!Array.isArray(r) || r.length < 4) return null;
    const ring = [];
    for (const pt of r) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      ring.push([lon, lat]);
    }
    if (ring.length < 4) return null;
    const a = ring[0];
    const b = ring[ring.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]);
    return ring;
  };
  const toPoly = (p) => {
    if (!Array.isArray(p)) return [];
    const rings = p.map(toRing).filter((r) => r !== null);
    return rings.length ? rings : [];
  };
  if (geometry.type === "Polygon") {
    const poly = toPoly(geometry.coordinates);
    return poly.length ? [poly] : [];
  }
  if (geometry.type === "MultiPolygon") {
    if (!Array.isArray(geometry.coordinates)) return [];
    return geometry.coordinates.map(toPoly).filter((p) => p.length > 0);
  }
  return [];
}

export function simplifyPolys(polys, tol) {
  const out = [];
  for (const poly of polys) {
    const rings = poly
      .map((ring) => tidyRing(simplifyRing(ring, tol)))
      .filter((ring) => ring.length >= 4);
    if (rings.length) out.push(rings);
  }
  return out;
}

export function spanTolerance(polysList) {
  const b = boundsOf(polysList);
  if (!b) return 0.0004;
  const span = Math.max(b.maxLon - b.minLon, b.maxLat - b.minLat);
  return Math.min(0.002, Math.max(0.0003, span * 0.0008));
}

export function boundsOf(polysList) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const polys of polysList)
    for (const poly of polys)
      for (const ring of poly)
        for (const [lon, lat] of ring) {
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
  if (!Number.isFinite(minLon)) return null;
  return { minLon, minLat, maxLon, maxLat };
}

export function ringAreaKm2(ring) {
  if (ring.length < 4) return 0;
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    sum += x1 * y2 - x2 * y1;
  }
  let lat0 = 0;
  for (const p of ring) lat0 += p[1];
  lat0 /= ring.length;
  return (sum / 2) * KM_PER_LON_EQ * Math.cos((lat0 * Math.PI) / 180) * KM_PER_LAT;
}

export function polygonAreaKm2(poly) {
  let a = 0;
  for (const ring of poly) a += ringAreaKm2(ring);
  return Math.abs(a);
}

export function multiAreaKm2(polys) {
  let a = 0;
  for (const poly of polys) a += polygonAreaKm2(poly);
  return a;
}

function ringLat(ring) {
  let s = 0;
  for (const p of ring) s += p[1];
  return ring.length ? s / ring.length : 0;
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const hit = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(lon, lat, poly) {
  if (!poly.length || !pointInRing(lon, lat, poly[0])) return false;
  for (let i = 1; i < poly.length; i++) {
    if (pointInRing(lon, lat, poly[i])) return false;
  }
  return true;
}

function ringCentroid(ring) {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-18) {
    let sx = 0;
    let sy = 0;
    for (const p of ring) {
      sx += p[0];
      sy += p[1];
    }
    return [sx / Math.max(1, ring.length), sy / Math.max(1, ring.length)];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/**
 * 多边形内部一个适合放标签的点：
 * 先试面积加权质心（在内部就用），否则在包围盒网格里找"离边界最远"的内部点。
 */
export function interiorPoint(polys) {
  if (!polys.length) return [0, 0];
  let best = polys[0];
  let bestArea = -1;
  for (const poly of polys) {
    const a = Math.abs(ringAreaKm2(poly[0] ?? []));
    if (a > bestArea) {
      bestArea = a;
      best = poly;
    }
  }
  const c = ringCentroid(best[0] ?? []);
  if (pointInPolygon(c[0], c[1], best)) return c;
  const { minLon, minLat, maxLon, maxLat } = boundsOf([[best]]);
  const outer = best[0] ?? [];
  const step = Math.max(1, Math.floor(outer.length / 120));
  const samples = [];
  for (let i = 0; i < outer.length; i += step) samples.push(outer[i]);
  let bestPt = null;
  let bestScore = -1;
  const N = 24;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const lon = minLon + ((maxLon - minLon) * i) / N;
      const lat = minLat + ((maxLat - minLat) * j) / N;
      if (!pointInPolygon(lon, lat, best)) continue;
      let d = Infinity;
      for (const s of samples) {
        const dx = (lon - s[0]) * Math.cos((lat * Math.PI) / 180);
        const dy = lat - s[1];
        const dd = dx * dx + dy * dy;
        if (dd < d) d = dd;
      }
      if (d > bestScore) {
        bestScore = d;
        bestPt = [lon, lat];
      }
    }
  }
  return bestPt ?? c;
}
