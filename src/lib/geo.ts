import type { Bounds, Feature, LngLat, MultiPolygon, Village } from "./types";

/** 世界坐标基准：Web Mercator 归一化坐标乘以 BASE。 */
export const BASE = 1 << 20;
export const WORLD_AT_Z0 = 256;

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function mercX(lon: number): number {
  return (lon + 180) / 360;
}

export function mercY(lat: number): number {
  const c = clamp(lat, -85.05112878, 85.05112878);
  const s = Math.sin((c * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

export function invMercX(x: number): number {
  return x * 360 - 180;
}

export function invMercY(y: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
}

export function boundsOf(polys: MultiPolygon): Bounds {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const poly of polys) {
    for (const ring of poly) {
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  return { minLon, minLat, maxLon, maxLat };
}

export function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return a.minLon <= b.maxLon && a.maxLon >= b.minLon && a.minLat <= b.maxLat && a.maxLat >= b.minLat;
}

export function unionBounds(list: Bounds[]): Bounds | null {
  if (!list.length) return null;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const b of list) {
    if (b.minLon < minLon) minLon = b.minLon;
    if (b.maxLon > maxLon) maxLon = b.maxLon;
    if (b.minLat < minLat) minLat = b.minLat;
    if (b.maxLat > maxLat) maxLat = b.maxLat;
  }
  return { minLon, minLat, maxLon, maxLat };
}

/** 把 MultiPolygon 转成预先投影到 BASE 世界坐标的 SVG path。 */
export function polysToPath(polys: MultiPolygon): string {
  let d = "";
  for (const poly of polys) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!;
        const x = (mercX(p[0]) * BASE).toFixed(1);
        const y = (mercY(p[1]) * BASE).toFixed(1);
        d += `${i === 0 ? "M" : "L"}${x} ${y}`;
      }
      d += "Z";
    }
  }
  return d;
}

/** 把轮廓折线数组（并集边界等）转成预先投影到 BASE 世界坐标的 SVG path。 */
export function linesToPath(lines: LngLat[][]): string {
  let d = "";
  for (const line of lines) {
    if (!line || line.length < 2) continue;
    for (let i = 0; i < line.length; i++) {
      const p = line[i]!;
      const x = (mercX(p[0]) * BASE).toFixed(1);
      const y = (mercY(p[1]) * BASE).toFixed(1);
      d += `${i === 0 ? "M" : "L"}${x} ${y}`;
    }
  }
  return d;
}

export function distanceKm(a: LngLat, b: LngLat): number {
  const R = 6371.0088;
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearingDeg(a: LngLat, b: LngLat): number {
  const toRad = Math.PI / 180;
  const φ1 = a[1] * toRad;
  const φ2 = b[1] * toRad;
  const Δλ = (b[0] - a[0]) * toRad;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const DIRS = ["正北", "东北", "正东", "东南", "正南", "西南", "正西", "西北"] as const;

export function bearingLabel(deg: number): string {
  return DIRS[Math.round(deg / 45) % 8]!;
}

export function formatDistance(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

export function villageKey(v: Village): string {
  return `${v.town}|${v.name}|${v.lon},${v.lat}`;
}

/** 地图上常用的省级简称（用于标注与面包屑）。 */
export function shortProvinceName(name: string): string {
  return name.replace(/(壮族自治区|回族自治区|维吾尔自治区|特别行政区|自治区|省|市)$/u, "");
}

export interface Camera {
  lon: number;
  lat: number;
  zoom: number;
}

export interface Padding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export function fitBoundsCamera(
  bounds: Bounds,
  size: { w: number; h: number },
  pad: Padding,
  minZoom: number,
  maxZoom: number,
): Camera {
  const x1 = mercX(bounds.minLon);
  const x2 = mercX(bounds.maxLon);
  const y1 = mercY(bounds.maxLat);
  const y2 = mercY(bounds.minLat);
  const availW = Math.max(40, size.w - pad.left - pad.right);
  const availH = Math.max(40, size.h - pad.top - pad.bottom);
  const zoomX = Math.log2(availW / (Math.max(1e-9, x2 - x1) * WORLD_AT_Z0));
  const zoomY = Math.log2(availH / (Math.max(1e-9, y2 - y1) * WORLD_AT_Z0));
  const zoom = clamp(Math.min(zoomX, zoomY), minZoom, maxZoom);
  const worldPx = WORLD_AT_Z0 * 2 ** zoom;
  const mx = (x1 + x2) / 2 - (pad.left + availW / 2 - size.w / 2) / worldPx;
  const my = (y1 + y2) / 2 - (pad.top + availH / 2 - size.h / 2) / worldPx;
  return { lon: invMercX(mx), lat: invMercY(my), zoom };
}

/** 以屏幕点为锚缩放相机。 */
export function zoomCameraAt(cam: Camera, px: number, py: number, newZoom: number, size: { w: number; h: number }): Camera {
  const z = clamp(newZoom, 2.4, 15.2);
  const px0 = WORLD_AT_Z0 * 2 ** cam.zoom;
  const mx = mercX(cam.lon) + (px - size.w / 2) / px0;
  const my = mercY(cam.lat) + (py - size.h / 2) / px0;
  const px1 = WORLD_AT_Z0 * 2 ** z;
  return {
    lon: invMercX(mx - (px - size.w / 2) / px1),
    lat: invMercY(my - (py - size.h / 2) / px1),
    zoom: z,
  };
}

/** 相机可见区域的经纬度范围（用于判断要加载哪些省 / 县分片）。 */
export function viewBounds(cam: Camera, size: { w: number; h: number }): Bounds {
  const worldPx = WORLD_AT_Z0 * 2 ** cam.zoom;
  const cx = mercX(cam.lon);
  const cy = mercY(cam.lat);
  const halfW = size.w / 2 / worldPx;
  const halfH = size.h / 2 / worldPx;
  return {
    minLon: invMercX(cx - halfW),
    maxLon: invMercX(cx + halfW),
    minLat: invMercY(cy + halfH),
    maxLat: invMercY(cy - halfH),
  };
}

export function visibleLonSpan(cam: Camera, width: number): number {
  const worldPx = WORLD_AT_Z0 * 2 ** cam.zoom;
  return (width / worldPx) * 360;
}

export function projectScreen(cam: Camera, size: { w: number; h: number }, lon: number, lat: number): [number, number] {
  const worldPx = WORLD_AT_Z0 * 2 ** cam.zoom;
  return [size.w / 2 + (mercX(lon) - mercX(cam.lon)) * worldPx, size.h / 2 + (mercY(lat) - mercY(cam.lat)) * worldPx];
}

/** 供标签 / 标注使用的视口内包围盒检查。 */
export function featureInView(f: Feature, vb: Bounds, margin = 0): boolean {
  return (
    f.bounds.minLon <= vb.maxLon + margin * (vb.maxLon - vb.minLon) &&
    f.bounds.maxLon >= vb.minLon - margin * (vb.maxLon - vb.minLon) &&
    f.bounds.minLat <= vb.maxLat + margin * (vb.maxLat - vb.minLat) &&
    f.bounds.maxLat >= vb.minLat - margin * (vb.maxLat - vb.minLat)
  );
}
