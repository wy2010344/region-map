import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { CornersOut, Minus, Plus, SpinnerGap } from "@phosphor-icons/react";
import {
  BASE,
  WORLD_AT_Z0,
  boundsIntersect,
  clamp,
  fitBoundsCamera,
  invMercX,
  invMercY,
  mercX,
  mercY,
  polysToPath,
  shortProvinceName,
  unionBounds,
  villageKey,
  viewBounds,
  visibleLonSpan,
  zoomCameraAt,
  type Camera,
  type Padding,
} from "@/lib/geo";
import {
  ensureCatalog,
  ensureCounties,
  ensureProvince,
  ensureProvinces,
  ensureTowns,
  getDecor,
  getLoadedFeature,
  getProvinceBundles,
  getProvinces,
  getTownBundles,
  getTownVillages,
  isProvincesLoaded,
  useDataVersion,
} from "@/lib/data";
import type { Bounds, Feature, Level } from "@/lib/types";

const MIN_ZOOM = 2.6;
const MAX_ZOOM = 14.8;
/** 可见经度跨度小于这些值时，逐级显示下一层边界。 */
const CITY_SPAN = 34;
const COUNTY_SPAN = 6.5;
const TOWN_SPAN = 2.4;

function padFor(size: { w: number; h: number }, bottomInset = 0): Padding {
  const base =
    size.w < 520 || size.h < 420
      ? { top: 66, right: 22, bottom: 42, left: 20 }
      : { top: 84, right: 52, bottom: 58, left: 36 };
  if (bottomInset <= 0) return base;
  return { ...base, bottom: Math.max(base.bottom, Math.round(bottomInset) + 24) };
}

function clampCamera(cam: Camera): Camera {
  return {
    lon: clamp(cam.lon, 40, 170),
    lat: clamp(cam.lat, -25, 75),
    zoom: clamp(cam.zoom, MIN_ZOOM, MAX_ZOOM),
  };
}

/** 要素取景：比“刚好铺满”稍远半级，留出周边相邻市县的上下文。 */
function fitFeatureCamera(f: Feature, size: { w: number; h: number }, bottomInset = 0): Camera {
  const cam = fitBoundsCamera(f.bounds, size, padFor(size, bottomInset), MIN_ZOOM, MAX_ZOOM);
  return clampCamera({ ...cam, zoom: cam.zoom - 0.32 });
}

function scaleBarOf(camera: Camera): { label: string; px: number } | null {
  if (!Number.isFinite(camera.zoom)) return null;
  const metersPerPx = (156543.03392 * Math.cos((camera.lat * Math.PI) / 180)) / 2 ** camera.zoom;
  if (metersPerPx <= 0) return null;
  const targetPx = 92;
  const rawKm = (targetPx * metersPerPx) / 1000;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(rawKm, 1e-5))));
  let km = pow;
  for (const m of [1, 2, 5, 10]) {
    const v = m * pow;
    if (v <= rawKm) km = v;
  }
  const px = (km * 1000) / metersPerPx;
  const label = km >= 1 ? `${km >= 10 ? Math.round(km) : km} km` : `${Math.round(km * 1000)} m`;
  return { label, px };
}

export interface MapHandle {
  flyToFeature: (code: string, opts?: { force?: boolean }) => boolean;
  flyToPoint: (lon: number, lat: number) => void;
  resetView: () => void;
  getCamera: () => Camera;
}

interface MapViewProps {
  selectedCode: string | null;
  selectedVillageKey: string | null;
  onSelectFeature: (code: string | null) => void;
  onSelectVillage: (key: string | null) => void;
  /** 深链首屏：等 App 定位到目标前不要先自动缩放到全国。 */
  deferInitialFit?: boolean;
  /** 移动端底部抽屉高度（px）：取景时把这块扣掉，别把目标压在面板底下。 */
  bottomInset?: number;
}

/* ───────────────────────── 几何路径层 ───────────────────────── */

interface GeoPathsProps {
  dataVersion: number;
  view: Bounds;
  showCities: boolean;
  showCounties: boolean;
  showTowns: boolean;
  selectedCode: string | null;
  onFeatureClick: (code: string, feature: Feature, clientX: number, clientY: number) => void;
}

const GeoPaths = memo(function GeoPaths({
  dataVersion,
  view,
  showCities,
  showCounties,
  showTowns,
  selectedCode,
  onFeatureClick,
}: GeoPathsProps) {
  void dataVersion;
  const provinces = getProvinces();
  const decor = getDecor();
  const bundles = getProvinceBundles();
  const townBundles = getTownBundles();
  const selected = getLoadedFeature(selectedCode);
  const deepestLevel: Level = showTowns ? 3 : showCounties ? 2 : showCities ? 1 : 0;
  const decorPath = useMemo(() => (decor ? polysToPath(decor) : null), [decor]);

  // 当前层级要特殊着色的政府驻地：市级看省会，县级看省府/市府所在区县，镇级看县城所在乡镇
  const seatCodes = new Set<string>();
  if (showTowns) {
    for (const b of townBundles) if (b.seatTown) seatCodes.add(b.seatTown);
  } else if (showCounties) {
    for (const b of bundles) {
      if (b.seatCounty) seatCodes.add(b.seatCounty);
      for (const code of Object.values(b.citySeatCounty)) seatCodes.add(code);
    }
  } else if (showCities) {
    for (const b of bundles) if (b.seatCity) seatCodes.add(b.seatCity);
  }

  const renderPath = (f: Feature, layer: "prov" | "city" | "county" | "town") => (
    <path
      key={f.code}
      d={f.path}
      data-code={f.code}
      data-level={layer}
      data-selected={f.code === selectedCode ? "true" : undefined}
      data-seat={seatCodes.has(f.code) ? "true" : undefined}
      className={`map-path map-${layer}`}
      onClick={(e) => {
        e.stopPropagation();
        onFeatureClick(f.code, f, e.clientX, e.clientY);
      }}
    />
  );

  const visibleCities = showCities
    ? bundles.flatMap((b) => b.cities).filter((f) => boundsIntersect(f.bounds, view))
    : [];
  const visibleCounties = showCounties
    ? bundles.flatMap((b) => b.counties).filter((f) => boundsIntersect(f.bounds, view))
    : [];
  const visibleTowns = showTowns
    ? townBundles.flatMap((b) => b.towns).filter((f) => boundsIntersect(f.bounds, view))
    : [];

  const provinceByCode = new Map(provinces.map((p) => [p.code, p]));
  const loadedProvinces = bundles.filter((b) => {
    const p = provinceByCode.get(b.code);
    return p ? boundsIntersect(p.bounds, view) : false;
  });

  // 最细一级的网格：所有单元用同一种细线颜色；上级边界全部从这套网格推导（以下级为准）
  const gridPaths: string[] = [];
  // 上级边界：xb=县界，cb=市界，pb=省界（含国界/海岸），越高级越粗、颜色越深
  const upper: { d: string; tier: "xb" | "cb" | "pb" }[] = [];
  let selectedOverlay: string | null = selected && selected.level < deepestLevel ? selected.path : null;

  if (deepestLevel === 0) {
    for (const p of provinces) if (boundsIntersect(p.bounds, view)) gridPaths.push(p.path);
  } else if (deepestLevel === 1) {
    for (const f of visibleCities) gridPaths.push(f.path);
    for (const b of loadedProvinces) {
      if (!b.citiesLoaded) {
        const p = provinceByCode.get(b.code);
        if (p) gridPaths.push(p.path);
        continue;
      }
      if (b.pbFromCities) upper.push({ d: b.pbFromCities, tier: "pb" });
    }
    if (selected && selected.level === 0) {
      const b = bundles.find((x) => x.code === selected.code);
      if (b?.pbFromCities) selectedOverlay = b.pbFromCities;
    }
  } else if (deepestLevel === 2) {
    for (const f of visibleCounties) gridPaths.push(f.path);
    for (const b of loadedProvinces) {
      if (!b.countiesLoaded || b.counties.length === 0) {
        const p = provinceByCode.get(b.code);
        if (p) gridPaths.push(p.path);
        if (!b.countiesLoaded) continue;
      }
      for (const d of Object.values(b.cityUpper)) if (d) upper.push({ d, tier: "cb" });
      if (b.pbFromCounties) upper.push({ d: b.pbFromCounties, tier: "pb" });
    }
    if (selected && selected.level === 1) {
      const b = bundles.find((x) => x.code === selected.parent);
      const d = b?.cityUpper[selected.code];
      if (d) selectedOverlay = d;
    } else if (selected && selected.level === 0) {
      const b = bundles.find((x) => x.code === selected.code);
      if (b?.pbFromCounties) selectedOverlay = b.pbFromCounties;
    }
  } else {
    for (const f of visibleTowns) gridPaths.push(f.path);
    const townByCode = new Map(townBundles.map((b) => [b.code, b]));
    const visibleCountyCodes = new Set(visibleCounties.map((c) => c.code));
    for (const b of townBundles) {
      if (!visibleCountyCodes.has(b.code)) continue;
      if (b.xbPath) upper.push({ d: b.xbPath, tier: "xb" });
      if (b.cbPath) upper.push({ d: b.cbPath, tier: "cb" });
      if (b.pbPath) upper.push({ d: b.pbPath, tier: "pb" });
    }
    // 尚未加载 / 没有乡镇数据的县：以县界兜底，避免这块区域完全没有边界
    for (const c of visibleCounties) {
      if (townByCode.has(c.code)) continue;
      upper.push({ d: c.path, tier: "xb" });
    }
    // 区县还没加载完的省：先用省界占位
    for (const b of loadedProvinces) {
      if (!b.countiesLoaded) {
        const p = provinceByCode.get(b.code);
        if (p && boundsIntersect(p.bounds, view)) gridPaths.push(p.path);
      }
    }
    if (selected && selected.level === 2) {
      const b = townByCode.get(selected.code);
      if (b?.xbPath) selectedOverlay = b.xbPath;
    } else if (selected && selected.level === 1) {
      // cb 已包含 pb，直接拼 cb 即可
      let d = "";
      for (const tb of townBundles) {
        const county = getLoadedFeature(tb.code);
        if (county?.parent === selected.code) d += tb.cbPath;
      }
      if (d) selectedOverlay = d;
    }
  }

  return (
    <>
      <g className="map-layer-prov">{provinces.map((f) => renderPath(f, "prov"))}</g>
      {showCities && <g className="map-layer-city">{visibleCities.map((f) => renderPath(f, "city"))}</g>}
      {showCounties && <g className="map-layer-county">{visibleCounties.map((f) => renderPath(f, "county"))}</g>}
      {showTowns && <g className="map-layer-town">{visibleTowns.map((f) => renderPath(f, "town"))}</g>}
      {/* 边界叠加层：必须从粗到细画（省 → 市 → 县 → 最细网格），重叠处外圈露出上级颜色、
          内芯是最细网格，才能看出这条边同时属于哪几级；反过来画会被最粗的线盖住 */}
      <g className={`map-edges depth-${deepestLevel}`}>
        {(["pb", "cb", "xb"] as const).map((tier) =>
          upper
            .filter((u) => u.tier === tier)
            .map((u, i) => (
              <path
                key={`${tier}${i}`}
                d={u.d}
                className={`map-upper map-upper-${tier}`}
                fill="none"
                pointerEvents="none"
              />
            )),
        )}
        {gridPaths.map((d, i) => (
          <path key={`g${i}`} d={d} className="map-grid" fill="none" pointerEvents="none" />
        ))}
      </g>
      {decorPath && <path d={decorPath} className="map-decor" pointerEvents="none" />}
      {selectedOverlay && (
        <path d={selectedOverlay} className="map-selected-outline" pointerEvents="none" fill="none" />
      )}
    </>
  );
});

/* ───────────────────────── 标注 / 连线 / 村点层 ───────────────────────── */

interface AnnotationsProps {
  dataVersion: number;
  view: Bounds;
  zoom: number;
  width: number;
  height: number;
  showCities: boolean;
  showCounties: boolean;
  showTowns: boolean;
  showLabels: boolean;
  selectedCode: string | null;
  selectedVillageKey: string | null;
  onVillageClick: (key: string) => void;
}

interface LabelPlace {
  dx: number;
  dy: number;
  anchor: "middle" | "start" | "end";
}

const Annotations = memo(function Annotations({
  dataVersion,
  view,
  zoom,
  showCities,
  showCounties,
  showTowns,
  showLabels,
  selectedCode,
  selectedVillageKey,
  onVillageClick,
}: AnnotationsProps) {
  void dataVersion;
  const worldPx = WORLD_AT_Z0 * 2 ** zoom;
  const s = worldPx / BASE;
  const invS = BASE / worldPx;
  const selected = getLoadedFeature(selectedCode);
  const provinces = getProvinces();
  const bundles = getProvinceBundles();
  const townBundles = getTownBundles();

  // 只标当前层级的地名：镇级不出现县名，县级不出现省名，市级不出现省名
  const { labelFeatures, labelLevel } = useMemo(() => {
    if (showTowns) {
      return {
        labelFeatures: townBundles.flatMap((b) => b.towns).filter((f) => boundsIntersect(f.bounds, view)),
        labelLevel: 3 as Level,
      };
    }
    if (showCounties) {
      return {
        labelFeatures: bundles.flatMap((b) => b.counties).filter((f) => boundsIntersect(f.bounds, view)),
        labelLevel: 2 as Level,
      };
    }
    if (showCities) {
      return {
        labelFeatures: bundles.flatMap((b) => b.cities).filter((f) => boundsIntersect(f.bounds, view)),
        labelLevel: 1 as Level,
      };
    }
    return {
      labelFeatures: provinces.filter((f) => boundsIntersect(f.bounds, view)),
      labelLevel: 0 as Level,
    };
  }, [dataVersion, view, showTowns, showCounties, showCities, provinces, bundles, townBundles]);

  // 选中的乡镇：显示其下辖村 / 社区点位
  const townVillageData = useMemo(() => {
    if (!selected || selected.level !== 3 || !selected.parent) return null;
    const villages = getTownVillages(selected.parent, selected.name);
    if (!villages.length) return null;
    return { villages, center: selected.center };
  }, [selected, dataVersion]);

  // 村点标签避让：选中村优先，其余按顺序只保留不互相压住的标签（点本身全部保留）
  const villageMarks = useMemo(() => {
    if (!townVillageData) return [];
    const fs = 10;
    const margin = 3 / s;
    const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
    const ordered = [...townVillageData.villages].sort((a, b) => {
      const as = villageKey(a) === selectedVillageKey ? 0 : 1;
      const bs = villageKey(b) === selectedVillageKey ? 0 : 1;
      return as - bs;
    });
    return ordered.map((v) => {
      const key = villageKey(v);
      const bx = mercX(v.lon) * BASE;
      const by = mercY(v.lat) * BASE;
      const w = (v.name.length * fs * 1.03 + 6) / s;
      const rect = {
        x1: bx - w / 2 - margin,
        x2: bx + w / 2 + margin,
        y1: by + 14 / s - fs / s - margin,
        y2: by + 19 / s + margin,
      };
      const isSel = key === selectedVillageKey;
      const hit = placed.some((r) => rect.x1 < r.x2 && rect.x2 > r.x1 && rect.y1 < r.y2 && rect.y2 > r.y1);
      const showLabel = isSel || !hit;
      if (showLabel) placed.push(rect);
      return { v, key, bx, by, isSel, showLabel };
    });
  }, [townVillageData, selectedVillageKey, s]);

  // 标签避让：在“无平移”的屏幕坐标里算碰撞，结果与平移无关
  const labels = useMemo(() => {
    const fontSize = labelLevel === 0 ? 11.5 : labelLevel === 1 ? 11 : labelLevel === 2 ? 10.5 : 10;
    // 村点标签占用的位置先记下，乡镇 / 区县名不要压在村名上
    const placed: { x1: number; y1: number; x2: number; y2: number }[] = villageMarks
      .filter((m) => m.showLabel)
      .map((m) => {
        const cx = m.bx * s;
        const cy = m.by * s;
        const w = m.v.name.length * 10 * 1.03 + 8;
        return { x1: cx - w / 2, y1: cy + 3, x2: cx + w / 2, y2: cy + 20 };
      });
    const out: { f: Feature; text: string; place: LabelPlace; selected: boolean; fs: number }[] = [];
    const tryPlace = (f: Feature, text: string, force: boolean): LabelPlace | null => {
      const sx = mercX(f.center[0]) * BASE * s;
      const sy = mercY(f.center[1]) * BASE * s;
      const sw = ((f.bounds.maxLon - f.bounds.minLon) / 360) * worldPx;
      const sh = (mercY(f.bounds.minLat) - mercY(f.bounds.maxLat)) * worldPx;
      const w = text.length * fontSize * 1.03 + 4;
      const h = fontSize + 3;
      if (!force && (sw < w + 2 || sh < 9)) return null;
      const candidates: { place: LabelPlace; left: number; top: number }[] = [
        { place: { dx: 0, dy: 14, anchor: "middle" }, left: sx - w / 2, top: sy + 14 - fontSize },
        { place: { dx: 0, dy: -9, anchor: "middle" }, left: sx - w / 2, top: sy - 9 - fontSize },
        { place: { dx: 9, dy: 4, anchor: "start" }, left: sx + 9, top: sy + 4 - fontSize },
        { place: { dx: -9, dy: 4, anchor: "end" }, left: sx - 9 - w, top: sy + 4 - fontSize },
      ];
      let fallback: LabelPlace | null = null;
      for (const c of candidates) {
        const rect = { x1: c.left, y1: c.top, x2: c.left + w, y2: c.top + h };
        const hit = placed.some((r) => rect.x1 < r.x2 && rect.x2 > r.x1 && rect.y1 < r.y2 && rect.y2 > r.y1);
        if (hit) {
          // 选中项无论如何都要有标签：先记住第一个候选，四个位置都被占了再退回那里
          if (force && !fallback) fallback = c.place;
          continue;
        }
        placed.push(rect);
        return c.place;
      }
      if (force && fallback) {
        placed.push({ x1: sx - w / 2, y1: sy + 14 - fontSize, x2: sx + w / 2, y2: sy + 14 - fontSize + h });
        return fallback;
      }
      return null;
    };

    // 只固定显示当前层级或更深的选中项：镇级不显示选中的县名，县级不显示选中的市名，市级不显示选中的省名
    if (selected && (labelLevel === 0 || selected.level >= labelLevel)) {
      const text = selected.level === 0 ? shortProvinceName(selected.name) : selected.name;
      const place = tryPlace(selected, text, true);
      if (place) out.push({ f: selected, text, place, selected: true, fs: fontSize });
    }
    if (!showLabels) return out;
    const sorted = [...labelFeatures].sort((a, b) => b.area - a.area);
    for (const f of sorted) {
      if (selected && f.code === selected.code) continue;
      const text = f.level === 0 ? shortProvinceName(f.name) : f.name;
      const place = tryPlace(f, text, false);
      if (place) out.push({ f, text, place, selected: false, fs: fontSize });
    }
    return out;
  }, [labelFeatures, labelLevel, selected, showLabels, s, worldPx, villageMarks]);

  return (
    <>
      {townVillageData && (
        <g>
          {[...villageMarks]
            .sort((a, b) => Number(a.isSel) - Number(b.isSel))
            .map(({ v, key, bx, by, isSel, showLabel }) => (
              <g key={key} transform={`translate(${bx.toFixed(1)} ${by.toFixed(1)}) scale(${invS.toFixed(8)})`}>
                <circle
                  r={11}
                  fill="transparent"
                  className="cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    onVillageClick(key);
                  }}
                />
                <circle
                  r={isSel ? 4.6 : 3}
                  className={isSel ? "village-dot village-dot-selected" : "village-dot"}
                  pointerEvents="none"
                />
                {showLabel && (
                  <text
                    y={14}
                    textAnchor="middle"
                    fontSize={isSel ? 11 : 10}
                    fontWeight={isSel ? 600 : 500}
                    className={isSel ? "village-label village-label-selected" : "village-label"}
                  >
                    {v.name}
                  </text>
                )}
              </g>
            ))}
        </g>
      )}

      {labels.map(({ f, text, place, selected: isSel, fs }) => {
        const bx = mercX(f.center[0]) * BASE;
        const by = mercY(f.center[1]) * BASE;
        return (
          <g
            key={f.code}
            transform={`translate(${bx.toFixed(1)} ${by.toFixed(1)}) scale(${invS.toFixed(8)})`}
            className="pointer-events-none"
          >
            <text
              x={place.dx}
              y={place.dy}
              textAnchor={place.anchor}
              fontSize={fs}
              fontWeight={isSel ? 700 : 500}
              className={isSel ? "map-label map-label-selected" : "map-label"}
            >
              {text}
            </text>
          </g>
        );
      })}
    </>
  );
});

/* ───────────────────────── 地图容器 ───────────────────────── */

export const MapView = forwardRef<MapHandle, MapViewProps>(function MapView(
  { selectedCode, selectedVillageKey, onSelectFeature, onSelectVillage, deferInitialFit = false, bottomInset = 0 },
  ref,
) {
  const dataVersion = useDataVersion();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  const [camera, setCameraState] = useState<Camera>({ lon: 104.5, lat: 35.5, zoom: 4 });
  const cameraRef = useRef(camera);
  const [bootError, setBootError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const initedRef = useRef(false);
  const rafRef = useRef(0);

  const setCamera = useCallback((cam: Camera) => {
    cameraRef.current = cam;
    setCameraState(cam);
  }, []);

  const cancelAnim = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
  }, []);

  const animateTo = useCallback(
    (target: Camera, duration = 520) => {
      cancelAnim();
      const start = cameraRef.current;
      const smx = mercX(start.lon);
      const smy = mercY(start.lat);
      const emx = mercX(target.lon);
      const emy = mercY(target.lat);
      if (
        Math.abs(smx - emx) < 1e-10 &&
        Math.abs(smy - emy) < 1e-10 &&
        Math.abs(start.zoom - target.zoom) < 1e-4
      ) {
        setCamera(target);
        return;
      }
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / duration);
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        const cam: Camera = {
          lon: invMercX(smx + (emx - smx) * e),
          lat: invMercY(smy + (emy - smy) * e),
          zoom: start.zoom + (target.zoom - start.zoom) * e,
        };
        cameraRef.current = cam;
        setCameraState(cam);
        if (t < 1) rafRef.current = requestAnimationFrame(step);
        else rafRef.current = 0;
      };
      rafRef.current = requestAnimationFrame(step);
    },
    [cancelAnim, setCamera],
  );

  // 容器尺寸
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      const next = { w: Math.round(r.width), h: Math.round(r.height) };
      sizeRef.current = next;
      setSize(next);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 启动加载
  useEffect(() => {
    let alive = true;
    setBootError(null);
    ensureProvinces()
      .then(() => {
        if (alive) setBootError(null);
      })
      .catch((err: unknown) => {
        if (alive) setBootError(err instanceof Error ? err.message : "边界数据加载失败");
      });
    ensureCatalog().catch(() => {});
    return () => {
      alive = false;
    };
  }, [retryTick]);

  // 首次：自动把全国放进视野
  useEffect(() => {
    if (initedRef.current || deferInitialFit) return;
    if (!isProvincesLoaded() || size.w < 20 || size.h < 20) return;
    const b = unionBounds(getProvinces().map((p) => p.bounds));
    if (!b) return;
    initedRef.current = true;
    const cam = fitBoundsCamera(b, size, padFor(size), MIN_ZOOM, MAX_ZOOM);
    cameraRef.current = cam;
    setCameraState(cam);
  }, [dataVersion, size, deferInitialFit]);

  // 按视野与层级加载分片；相机停稳一小会儿后再拉，避免飞行动画途经的省份被顺手加载
  useEffect(() => {
    if (size.w < 20 || size.h < 20 || !isProvincesLoaded()) return;
    const timer = window.setTimeout(() => {
      const cam = cameraRef.current;
      const sz = sizeRef.current;
      if (sz.w < 20 || sz.h < 20) return;
      const span = visibleLonSpan(cam, sz.w);
      const vb = viewBounds(cam, sz);
      const padX = (vb.maxLon - vb.minLon) * 0.2;
      const padY = (vb.maxLat - vb.minLat) * 0.2;
      const loadBox = {
        minLon: vb.minLon - padX,
        maxLon: vb.maxLon + padX,
        minLat: vb.minLat - padY,
        maxLat: vb.maxLat + padY,
      };
      if (span <= CITY_SPAN) {
        for (const p of getProvinces()) {
          if (boundsIntersect(p.bounds, loadBox)) {
            void ensureProvince(p.code).catch(() => {});
          }
        }
      }
      if (span <= COUNTY_SPAN) {
        for (const p of getProvinces()) {
          if (boundsIntersect(p.bounds, loadBox)) {
            void ensureCounties(p.code).catch(() => {});
          }
        }
      }
      if (span <= TOWN_SPAN) {
        for (const b of getProvinceBundles()) {
          for (const county of b.counties) {
            if (boundsIntersect(county.bounds, loadBox)) {
              void ensureTowns(county.code).catch(() => {});
            }
          }
        }
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [camera.lon, camera.lat, camera.zoom, size.w, size.h, dataVersion]);

  /* ───────────── 相机操作 ───────────── */

  const fitAllCamera = useCallback((): Camera | null => {
    const sz = sizeRef.current;
    const b = unionBounds(getProvinces().map((p) => p.bounds));
    if (!b || sz.w < 20) return null;
    return fitBoundsCamera(b, sz, padFor(sz), MIN_ZOOM, MAX_ZOOM);
  }, []);

  const flyToFeature = useCallback(
    (code: string, opts?: { force?: boolean }): boolean => {
      const sz = sizeRef.current;
      const f = getLoadedFeature(code);
      if (!f || sz.w < 20) return false;
      const target = fitFeatureCamera(f, sz, bottomInset);
      initedRef.current = true;
      if (!opts?.force && target.zoom <= cameraRef.current.zoom + 0.12) {
        const cur = cameraRef.current;
        const targetZoom = clamp(cur.zoom + 0.9, MIN_ZOOM, MAX_ZOOM);
        animateTo(clampCamera(zoomCameraAt(cur, sz.w / 2, sz.h / 2, targetZoom, sz)));
      } else {
        animateTo(target);
      }
      return true;
    },
    [animateTo, bottomInset],
  );

  const focusFeatureAt = useCallback(
    (f: Feature, px: number, py: number) => {
      const sz = sizeRef.current;
      if (sz.w < 20) return;
      initedRef.current = true;
      const fit = fitFeatureCamera(f, sz, bottomInset);
      const cur = cameraRef.current;
      if (fit.zoom > cur.zoom + 0.12) {
        animateTo(fit);
      } else {
        const targetZoom = clamp(cur.zoom + 0.85, MIN_ZOOM, MAX_ZOOM);
        const cam = clampCamera(zoomCameraAt(cur, px, py, targetZoom, sz));
        animateTo(cam);
      }
    },
    [animateTo, bottomInset],
  );

  const resetView = useCallback(() => {
    cancelAnim();
    const cam = fitAllCamera();
    if (!cam) return;
    initedRef.current = true;
    animateTo(cam);
  }, [animateTo, cancelAnim, fitAllCamera]);

  const flyToPoint = useCallback(
    (lon: number, lat: number) => {
      const target = clampCamera({ ...cameraRef.current, lon, lat });
      animateTo(target, 360);
    },
    [animateTo],
  );

  useImperativeHandle(
    ref,
    () => ({
      flyToFeature,
      flyToPoint,
      resetView,
      getCamera: () => cameraRef.current,
    }),
    [flyToFeature, flyToPoint, resetView],
  );

  /* ───────────── 鼠标 / 触控交互 ───────────── */

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{ x: number; y: number; cam: Camera } | null>(null);
  const pinchRef = useRef<{ dist: number; cam: Camera; midX: number; midY: number } | null>(null);
  const movedRef = useRef(false);

  const localPoint = (clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const svg = svgRef.current;
    if (!svg) return;
    const p = localPoint(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, p);
    movedRef.current = false;
    cancelAnim();
    if (pointers.current.size === 1) {
      dragRef.current = { x: p.x, y: p.y, cam: cameraRef.current };
      pinchRef.current = null;
    } else if (pointers.current.size === 2) {
      for (const id of pointers.current.keys()) {
        try {
          svg.setPointerCapture(id);
        } catch {
          /* ignore */
        }
      }
      const [a, b] = [...pointers.current.values()];
      pinchRef.current = {
        dist: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1,
        cam: cameraRef.current,
        midX: (a!.x + b!.x) / 2,
        midY: (a!.y + b!.y) / 2,
      };
      dragRef.current = null;
      movedRef.current = true;
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    const p = localPoint(e.clientX, e.clientY);
    pointers.current.set(e.pointerId, p);

    if (pointers.current.size >= 2 && pinchRef.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1;
      const st = pinchRef.current;
      const sz = sizeRef.current;
      const newZoom = clamp(st.cam.zoom + Math.log2(dist / st.dist), MIN_ZOOM, MAX_ZOOM);
      const midX = (a!.x + b!.x) / 2;
      const midY = (a!.y + b!.y) / 2;
      const anchored = zoomCameraAt(st.cam, st.midX, st.midY, newZoom, sz);
      const worldPx = WORLD_AT_Z0 * 2 ** anchored.zoom;
      const cam = clampCamera({
        lon: invMercX(mercX(anchored.lon) - (midX - st.midX) / worldPx),
        lat: invMercY(mercY(anchored.lat) - (midY - st.midY) / worldPx),
        zoom: anchored.zoom,
      });
      setCamera(cam);
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    const dx = p.x - drag.x;
    const dy = p.y - drag.y;
    if (!movedRef.current) {
      if (Math.hypot(dx, dy) <= 4) return;
      movedRef.current = true;
      try {
        svgRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    }
    const worldPx = WORLD_AT_Z0 * 2 ** drag.cam.zoom;
    const cam = clampCamera({
      lon: invMercX(mercX(drag.cam.lon) - dx / worldPx),
      lat: invMercY(mercY(drag.cam.lat) - dy / worldPx),
      zoom: drag.cam.zoom,
    });
    setCamera(cam);
  };

  const endPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      dragRef.current = null;
      pinchRef.current = null;
    } else if (pointers.current.size === 1) {
      pinchRef.current = null;
      const [only] = [...pointers.current.values()];
      dragRef.current = { x: only!.x, y: only!.y, cam: cameraRef.current };
      movedRef.current = true;
    }
  };

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      cancelAnim();
      const rect = svg.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const cur = cameraRef.current;
      const sz = sizeRef.current;
      const deltaZoom = Math.log2(Math.exp(-ev.deltaY * 0.0014));
      const next = clampCamera(zoomCameraAt(cur, px, py, cur.zoom + deltaZoom, sz));
      cameraRef.current = next;
      setCameraState(next);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [cancelAnim]);

  /* ───────────── 回调传给标注层 ───────────── */

  const handleFeatureClick = useCallback(
    (code: string, feature: Feature, clientX: number, clientY: number) => {
      if (movedRef.current) return;
      onSelectFeature(code);
      const rect = wrapRef.current?.getBoundingClientRect();
      focusFeatureAt(feature, clientX - (rect?.left ?? 0), clientY - (rect?.top ?? 0));
    },
    [focusFeatureAt, onSelectFeature],
  );

  const handleVillageClick = useCallback(
    (key: string) => {
      if (movedRef.current) return;
      onSelectVillage(key);
    },
    [onSelectVillage],
  );

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.target === e.currentTarget && !movedRef.current) {
      onSelectFeature(null);
      onSelectVillage(null);
    }
  };

  /* ───────────── 渲染 ───────────── */

  const worldPx = WORLD_AT_Z0 * 2 ** camera.zoom;
  const s = worldPx / BASE;
  const tx = size.w / 2 - mercX(camera.lon) * BASE * s;
  const ty = size.h / 2 - mercY(camera.lat) * BASE * s;
  const span = size.w > 0 ? visibleLonSpan(camera, size.w) : 999;
  const rawView = size.w > 0 ? viewBounds(camera, size) : null;
  const view: Bounds = rawView
    ? {
        minLon: rawView.minLon - (rawView.maxLon - rawView.minLon) * 0.08,
        maxLon: rawView.maxLon + (rawView.maxLon - rawView.minLon) * 0.08,
        minLat: rawView.minLat - (rawView.maxLat - rawView.minLat) * 0.08,
        maxLat: rawView.maxLat + (rawView.maxLat - rawView.minLat) * 0.08,
      }
    : { minLon: 70, maxLon: 140, minLat: 0, maxLat: 60 };
  const showCities = span <= CITY_SPAN;
  const showCounties = span <= COUNTY_SPAN;
  const showTowns = span <= TOWN_SPAN;

  const provinces = getProvinces();
  const bundles = getProvinceBundles();
  const townBundles = getTownBundles();
  const cityCount = bundles.reduce((n, b) => n + b.cities.length, 0);
  const countyCount = bundles.reduce((n, b) => n + b.counties.length, 0);
  const townCount = townBundles.reduce((n, b) => n + b.towns.length, 0);

  let loadingText: string | null = null;
  if (!isProvincesLoaded()) loadingText = "正在加载全国省级边界…";
  else if (showTowns && townCount === 0) loadingText = "正在加载乡镇边界…";
  else if (showCounties && countyCount === 0) loadingText = "正在加载区县边界…";
  else if (showCities && cityCount === 0) loadingText = "正在加载地市边界…";

  const scale = scaleBarOf(camera);

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden bg-canvas">
      <svg
        ref={svgRef}
        width={Math.max(1, size.w)}
        height={Math.max(1, size.h)}
        viewBox={`0 0 ${Math.max(1, size.w)} ${Math.max(1, size.h)}`}
        className="block h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
        role="img"
        aria-label="全国行政区划地图：点击区域放大，拖动平移查看相邻区域"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onPointerLeave={(e) => {
          if (pointers.current.has(e.pointerId) && !movedRef.current) endPointer(e);
        }}
        onClick={handleSvgClick}
      >
        {size.w > 0 && size.h > 0 && (
          <g transform={`translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${s.toFixed(8)})`}>
            <GeoPaths
              dataVersion={dataVersion}
              view={view}
              showCities={showCities}
              showCounties={showCounties}
              showTowns={showTowns}
              selectedCode={selectedCode}
              onFeatureClick={handleFeatureClick}
            />
            <Annotations
              dataVersion={dataVersion}
              view={view}
              zoom={camera.zoom}
              width={size.w}
              height={size.h}
              showCities={showCities}
              showCounties={showCounties}
              showTowns={showTowns}
              showLabels
              selectedCode={selectedCode}
              selectedVillageKey={selectedVillageKey}
              onVillageClick={handleVillageClick}
            />
          </g>
        )}
      </svg>

      {/* 启动错误 */}
      {bootError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-canvas px-6 text-center">
          <div className="max-w-md rounded-lg border border-line bg-surface px-4 py-3 text-[12.5px] leading-relaxed text-muted">
            边界数据加载失败：{bootError}
          </div>
          <button
            type="button"
            onClick={() => setRetryTick((n) => n + 1)}
            className="h-8 rounded-md border border-line-strong bg-surface px-3 text-[12.5px] text-ink transition-colors hover:bg-surface-mute"
          >
            重试
          </button>
        </div>
      )}

      {/* 分层加载提示 */}
      {!bootError && loadingText && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-surface/95 px-2.5 py-1 text-[11px] text-muted shadow-sm">
          <SpinnerGap size={13} className="animate-spin" />
          {loadingText}
        </div>
      )}

      {/* 缩放控件 */}
      <div className="absolute right-3 top-3 z-10 flex flex-col gap-1">
        <button
          type="button"
          onClick={() => {
            const sz = sizeRef.current;
            const cur = cameraRef.current;
            const next = clampCamera(
              zoomCameraAt(cur, sz.w / 2, sz.h / 2, cur.zoom + 0.85, sz),
            );
            cancelAnim();
            animateTo(next, 220);
          }}
          disabled={camera.zoom >= MAX_ZOOM - 0.01}
          aria-label="放大"
          title="放大"
          className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-ink shadow-sm transition-colors hover:bg-surface-mute disabled:opacity-40"
        >
          <Plus size={15} weight="bold" />
        </button>
        <button
          type="button"
          onClick={() => {
            const sz = sizeRef.current;
            const cur = cameraRef.current;
            const next = clampCamera(
              zoomCameraAt(cur, sz.w / 2, sz.h / 2, cur.zoom - 0.85, sz),
            );
            cancelAnim();
            animateTo(next, 220);
          }}
          disabled={camera.zoom <= MIN_ZOOM + 0.01}
          aria-label="缩小"
          title="缩小"
          className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-ink shadow-sm transition-colors hover:bg-surface-mute disabled:opacity-40"
        >
          <Minus size={15} weight="bold" />
        </button>
        <button
          type="button"
          onClick={() => {
            onSelectFeature(null);
            onSelectVillage(null);
            resetView();
          }}
          aria-label="回到全国"
          title="回到全国"
          className="flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-muted shadow-sm transition-colors hover:bg-surface-mute hover:text-ink"
        >
          <CornersOut size={15} />
        </button>
      </div>

      {/* 驻地着色图例 + 边界层级图例 + 比例尺 */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex flex-col items-start gap-1.5">
        {showCities && (
          <div className="flex items-center gap-1.5 rounded-md border border-line bg-surface/90 px-2 py-1 text-[10.5px] text-muted shadow-sm">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] border border-line-strong bg-[var(--map-fill-seat)]" />
            {showTowns ? "县府驻地" : showCounties ? "政府驻地" : "省会"}
          </div>
        )}
        {showCities && (
          <div className="flex items-center gap-2 rounded-md border border-line bg-surface/90 px-2 py-1 text-[10px] text-muted shadow-sm">
            <span className="flex items-center gap-1">
              <i className="inline-block h-[3px] w-3.5 rounded-full bg-[var(--map-upper-prov)]" />
              省界
            </span>
            {showCounties && (
              <span className="flex items-center gap-1">
                <i className="inline-block h-[3px] w-3.5 rounded-full bg-[var(--map-upper-city)]" />
                市界
              </span>
            )}
            {showTowns && (
              <span className="flex items-center gap-1">
                <i className="inline-block h-[3px] w-3.5 rounded-full bg-[var(--map-upper-county)]" />
                县界
              </span>
            )}
            <span className="flex items-center gap-1">
              <i className="inline-block h-[2.5px] w-3 rounded-full bg-[var(--map-grid)]" />
              {showTowns ? "镇网格" : showCounties ? "县网格" : "市网格"}
            </span>
          </div>
        )}
        {scale && (
          <div className="rounded-md border border-line bg-surface/90 px-2 py-1 shadow-sm">
            <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px] text-muted">
              <span>0</span>
              <span>{scale.label}</span>
            </div>
            <div className="h-[3px] border-x border-b border-ink/70" style={{ width: Math.round(scale.px) }} />
          </div>
        )}
      </div>

      <div className="pointer-events-none absolute bottom-3 right-3 z-10 hidden rounded-md bg-surface/85 px-2 py-1 text-[10.5px] text-faint sm:block">
        拖动平移 · 滚轮 / 双指缩放 · 点击区域放大
      </div>
    </div>
  );
});
