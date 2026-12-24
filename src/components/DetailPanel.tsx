import { useMemo, useState } from "react";
import { CaretRight, X } from "@phosphor-icons/react";
import {
  bearingDeg,
  bearingLabel,
  distanceKm,
  formatDistance,
  villageKey,
} from "@/lib/geo";
import {
  catalogPath,
  getCatalogChildren,
  getCatalogNode,
  getLoadedFeature,
  getTownVillages,
  isTownIndexLoaded,
  isVillagesLoaded,
  useDataVersion,
} from "@/lib/data";
import type { CatalogNode, Level } from "@/lib/types";
import { cn } from "@/lib/cn";

const LEVEL_NAMES: Record<Level, string> = { 0: "省级", 1: "地市", 2: "区县", 3: "乡镇" };
const CHILD_UNIT: Record<Level, string> = { 0: "省级", 1: "地市", 2: "区县", 3: "乡镇" };
const LEVEL_BADGE: Record<Level, string> = {
  0: "bg-acc-yellow-bg text-acc-yellow-fg",
  1: "bg-acc-blue-bg text-acc-blue-fg",
  2: "bg-acc-green-bg text-acc-green-fg",
  3: "bg-acc-orange-bg text-acc-orange-fg",
};

function formatArea(area: number): string {
  return `${(area >= 100 ? Math.round(area).toLocaleString("zh-CN") : area.toFixed(1))} km²`;
}

function formatCoord([lon, lat]: [number, number]): string {
  const ew = lon >= 0 ? "E" : "W";
  const ns = lat >= 0 ? "N" : "S";
  return `${Math.abs(lon).toFixed(2)}°${ew} ${Math.abs(lat).toFixed(2)}°${ns}`;
}

export interface DetailPanelProps {
  selectedCode: string | null;
  selectedVillageKey: string | null;
  onSelectCode: (code: string) => void;
  onClose: () => void;
  onSelectVillage: (key: string | null) => void;
}

function FilterInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
      className="mt-2 h-8 w-full rounded-md border border-line bg-canvas px-2.5 text-[12px] text-ink outline-none placeholder:text-faint focus:border-line-strong focus:bg-surface focus:ring-2 focus:ring-ink/10"
    />
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0 rounded-md border border-line bg-surface px-2.5 py-1.5">
      <dt className="text-[10.5px] text-faint">{label}</dt>
      <dd className="mt-0.5 truncate text-[12.5px] font-medium leading-tight text-ink">{value}</dd>
      {sub && <dd className="mt-0.5 truncate text-[10.5px] text-faint">{sub}</dd>}
    </div>
  );
}

/* ───────────────────────── 全国总览 ───────────────────────── */

function Overview({ onSelectCode }: { onSelectCode: (code: string) => void }) {
  const dataVersion = useDataVersion();
  void dataVersion;
  const provinces = getCatalogChildren(null);
  return (
    <div className="px-4 pt-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-semibold tracking-tight text-ink">全国</h2>
        {provinces.length > 0 && <span className="text-[11px] text-faint">{provinces.length} 个省级行政区</span>}
      </div>
      <p className="mt-2 text-[12px] leading-relaxed text-muted">
        这是一张连续的行政区划地图：拖动平移，滚轮或双指缩放；点击任一区域会以它为锚放大，并保留周边相邻的市、县、乡镇。放大到一定程度会自动显示区县、乡镇边界。
      </p>

      <section className="mt-3 border-t border-line pt-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">按省份浏览</h3>
          <span className="text-[11px] text-faint">点击定位并放大</span>
        </div>
        {provinces.length === 0 ? (
          <p className="mt-2 text-[12px] text-faint">正在加载行政区划目录…</p>
        ) : (
          <ul className="thin-scroll mt-1.5 grid grid-cols-1 gap-0.5 sm:grid-cols-2 lg:grid-cols-1">
            {provinces.map((p) => {
              const kids = getCatalogChildren(p.code);
              return (
                <li key={p.code}>
                  <button
                    type="button"
                    onClick={() => onSelectCode(p.code)}
                    className="group flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-surface-mute"
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{p.name}</span>
                    {kids.length > 0 && (
                      <span className="shrink-0 text-[10.5px] text-faint">{kids.length} 个下级</span>
                    )}
                    <CaretRight size={11} className="shrink-0 text-faint transition-colors group-hover:text-ink" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ───────────────────────── 选中单位详情 ───────────────────────── */

function ChildRow({
  child,
  parent,
  onSelectCode,
}: {
  child: CatalogNode;
  parent: CatalogNode;
  onSelectCode: (code: string) => void;
}) {
  const feature = getLoadedFeature(child.code);
  // 乡镇节点在索引里不带坐标，中心点取自已加载的边界要素
  const center = feature?.center ?? (child.level === 3 ? null : child.center);
  const dist = center ? distanceKm(parent.center, center) : null;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelectCode(child.code)}
        className="group flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-surface-mute"
      >
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{child.name}</span>
        {feature?.villageCount != null && feature.villageCount > 0 && (
          <span className="shrink-0 text-[10.5px] text-faint">{feature.villageCount} 个村点</span>
        )}
        {dist != null && (
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-faint">{formatDistance(dist)}</span>
        )}
        <CaretRight size={11} className="shrink-0 text-faint transition-colors group-hover:text-ink" />
      </button>
    </li>
  );
}

function SelectedBody({
  node,
  selectedVillageKey,
  onSelectCode,
  onClose,
  onSelectVillage,
}: {
  node: CatalogNode;
  selectedVillageKey: string | null;
  onSelectCode: (code: string) => void;
  onClose: () => void;
  onSelectVillage: (key: string | null) => void;
}) {
  const dataVersion = useDataVersion();
  void dataVersion;
  const [filter, setFilter] = useState("");

  const feature = getLoadedFeature(node.code);
  const path = catalogPath(node.code);
  const children = getCatalogChildren(node.code);
  const parent = node.parent ? getCatalogNode(node.parent) : undefined;
  // 乡镇索引不带坐标：中心点用边界要素（加载后）或上级中心兜底；未加载时先留空
  const center = feature?.center ?? (node.level === 3 ? null : node.center);
  const parentRel =
    parent && center
      ? {
          dist: distanceKm(parent.center, center),
          dir: bearingLabel(bearingDeg(parent.center, center)),
        }
      : null;

  const villagesReady = node.level !== 3 || (!!node.parent && isVillagesLoaded(node.parent));
  const villages = useMemo(
    () => (node.level === 3 && node.parent ? getTownVillages(node.parent, node.name) : []),
    [node.level, node.parent, node.name, dataVersion],
  );
  const q = filter.trim();
  const filteredVillages = q ? villages.filter((v) => v.name.includes(q) || v.town.includes(q)) : villages;
  const filteredChildren = q ? children.filter((c) => c.name.includes(q)) : children;

  const townIndexReady = isTownIndexLoaded();
  const subValue =
    node.level === 3
      ? villagesReady
        ? `${villages.length} 个`
        : "…"
      : children.length
        ? `${children.length} 个${CHILD_UNIT[children[0]!.level]}`
        : node.level === 2 && !townIndexReady
          ? "…"
          : "—";

  return (
    <div className="px-4 pt-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "inline-flex h-4 items-center rounded px-1.5 text-[10.5px] font-medium",
                LEVEL_BADGE[node.level],
              )}
            >
              {LEVEL_NAMES[node.level]}
            </span>
            <h2 className="min-w-0 break-words text-[16px] font-semibold leading-snug tracking-tight text-ink">
              {node.name}
            </h2>
          </div>
          <div className="mt-1 font-mono text-[11px] text-faint">编码 {node.code}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭详情，回到全国总览"
          title="关闭详情"
          className="-mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-faint transition-colors hover:bg-surface-mute hover:text-ink"
        >
          <X size={15} />
        </button>
      </div>

      <nav aria-label="行政层级" className="mt-2 flex flex-wrap items-center gap-0.5 text-[11.5px] leading-5 text-muted">
        <button type="button" onClick={onClose} className="transition-colors hover:text-ink">
          全国
        </button>
        {path.map((n, i) => {
          const last = i === path.length - 1;
          return (
            <span key={n.code} className="flex items-center gap-0.5">
              <CaretRight size={9} className="text-faint" />
              {last ? (
                <span className="font-medium text-ink">{n.name}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => onSelectCode(n.code)}
                  className="transition-colors hover:text-ink"
                >
                  {n.name}
                </button>
              )}
            </span>
          );
        })}
      </nav>

      <dl className="mt-3 grid grid-cols-2 gap-1.5">
        <Stat label="面积" value={feature ? formatArea(feature.area) : "加载中…"} />
        <Stat
          label="距上级中心"
          value={parentRel ? formatDistance(parentRel.dist) : "—"}
          sub={parentRel ? `${parentRel.dir} · 直线` : undefined}
        />
        <Stat label={node.level === 3 ? "下辖村点" : "下级单位"} value={subValue} />
        <Stat label="中心坐标" value={center ? formatCoord(center) : "—"} />
      </dl>

      {node.level === 3 ? (
        <section className="mt-3 border-t border-line pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">村 / 社区点位</h3>
            <span className="text-[11px] text-faint">
              {q
                ? `${filteredVillages.length} / ${villages.length}`
                : villagesReady
                  ? `共 ${villages.length} 个`
                  : "…"}
            </span>
          </div>
          {villages.length > 6 && (
            <FilterInput value={filter} onChange={setFilter} placeholder="筛选村名" />
          )}
          {villages.length === 0 ? (
            <p className="mt-2 text-[12px] text-faint">
              {villagesReady ? "该乡镇暂无村点位数据。" : "正在加载村点…"}
            </p>
          ) : filteredVillages.length === 0 ? (
            <p className="mt-2 text-[12px] text-faint">没有匹配的村。</p>
          ) : (
            <ul className="mt-1.5 space-y-0.5 pb-1">
              {filteredVillages.map((v) => {
                const key = villageKey(v);
                const isSel = key === selectedVillageKey;
                return (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => onSelectVillage(isSel ? null : key)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors",
                        isSel ? "bg-acc-orange-bg" : "hover:bg-surface-mute",
                      )}
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 shrink-0 rounded-full",
                          isSel ? "bg-acc-orange-fg" : "bg-[var(--map-village)]",
                        )}
                      />
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-[12.5px]",
                          isSel ? "font-medium text-acc-orange-fg" : "text-ink",
                        )}
                      >
                        {v.name}
                      </span>
                      {center && (
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-faint">
                          {formatDistance(distanceKm(center, [v.lon, v.lat]))}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <section className="mt-3 border-t border-line pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">
              下级{children.length ? CHILD_UNIT[children[0]!.level] : "单位"}
            </h3>
            <span className="text-[11px] text-faint">
              {children.length > 0 && (q ? `${filteredChildren.length} / ${children.length}` : `共 ${children.length} 个`)}
            </span>
          </div>
          {children.length > 8 && (
            <FilterInput value={filter} onChange={setFilter} placeholder="筛选下级名称" />
          )}
          {children.length === 0 ? (
            <p className="mt-2 text-[12px] text-faint">
              {node.level === 2 && !townIndexReady ? "正在加载乡镇列表…" : "暂无下级边界数据。"}
            </p>
          ) : filteredChildren.length === 0 ? (
            <p className="mt-2 text-[12px] text-faint">没有匹配的下级单位。</p>
          ) : (
            <ul className="mt-1.5 space-y-0.5 pb-1">
              {filteredChildren.map((c) => (
                <ChildRow key={c.code} child={c} parent={node} onSelectCode={onSelectCode} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/* ───────────────────────── 面板容器 ───────────────────────── */

export function DetailPanel({
  selectedCode,
  selectedVillageKey,
  onSelectCode,
  onClose,
  onSelectVillage,
}: DetailPanelProps) {
  const dataVersion = useDataVersion();
  void dataVersion;
  const node = selectedCode ? getCatalogNode(selectedCode) : undefined;

  return (
    <aside
      aria-label="行政区划详情"
      className={cn(
        "flex flex-col overflow-hidden border-line bg-surface",
        // 移动端：底部抽屉，仅在选中时出现
        "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-30 max-lg:max-h-[54dvh] max-lg:rounded-t-2xl max-lg:border-t max-lg:shadow-[0_-14px_40px_-14px_rgba(0,0,0,0.4)]",
        !selectedCode && "max-lg:hidden",
        // 桌面端：固定右侧栏
        "lg:relative lg:z-auto lg:w-[328px] lg:shrink-0 lg:border-l lg:shadow-none",
      )}
    >
      <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-line-strong lg:hidden" />
      <div className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto pb-3">
        {node ? (
          <SelectedBody
            key={node.code}
            node={node}
            selectedVillageKey={selectedVillageKey}
            onSelectCode={onSelectCode}
            onClose={onClose}
            onSelectVillage={onSelectVillage}
          />
        ) : (
          <Overview onSelectCode={onSelectCode} />
        )}
        <p className="mt-auto px-4 pt-4 text-[10.5px] leading-relaxed text-faint">
          省级、地市、区县边界与中心来自阿里云 DataV.GeoAtlas；乡镇边界与村点位来自锐多宝县级批量包，村级只有点位、没有村界。所有边界与点位仅供日常参考，不作为行政区划、权属或测绘依据。
        </p>
      </div>
    </aside>
  );
}
