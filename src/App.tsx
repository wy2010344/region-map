import { useCallback, useEffect, useRef, useState } from "react";
import { MapPinArea, Moon, Sun } from "@phosphor-icons/react";
import { MapView, type MapHandle } from "@/components/RegionMap";
import { DetailPanel } from "@/components/DetailPanel";
import { SearchBox } from "@/components/SearchBox";
import {
  ensureCatalog,
  ensureFeatureLoaded,
  ensureProvinces,
  ensureTownIndex,
  ensureTowns,
  ensureVillages,
  getCatalogNode,
  useDataVersion,
} from "@/lib/data";

function readCodeFromUrl(): string | null {
  const v = new URLSearchParams(window.location.search).get("code");
  return v && /^\d{6,12}$/.test(v) ? v : null;
}

function urlWithCode(code: string | null): string {
  const url = new URL(window.location.href);
  if (code) url.searchParams.set("code", code);
  else url.searchParams.delete("code");
  return `${url.pathname}${url.search}${url.hash}`;
}

function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  return (
    <button
      type="button"
      aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
      title={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
      onClick={() => {
        const next = theme === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        document
          .querySelector('meta[name="theme-color"]')
          ?.setAttribute("content", next === "dark" ? "#171614" : "#f5f3ee");
        try {
          localStorage.setItem("region-map-theme", next);
        } catch {
          /* ignore */
        }
        setTheme(next);
      }}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-muted transition-colors hover:bg-surface-mute hover:text-ink"
    >
      {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}

export default function App() {
  const dataVersion = useDataVersion();
  const mapRef = useRef<MapHandle | null>(null);
  const initialCodeRef = useRef<string | null>(readCodeFromUrl());
  const [selectedCode, setSelectedCode] = useState<string | null>(initialCodeRef.current);
  const [selectedVillage, setSelectedVillage] = useState<string | null>(null);
  /** 深链首屏：等定位到目标之后，才允许地图自己做“全国入画”。 */
  const [pendingInitial, setPendingInitial] = useState(initialCodeRef.current !== null);
  const [notice, setNotice] = useState<string | null>(null);
  const tokenRef = useRef(0);

  // 窄屏（<1024px）时详情面板是底部抽屉，取景时要把抽屉高度让出来
  const [isNarrow, setIsNarrow] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
  const [viewportH, setViewportH] = useState(() => window.innerHeight);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const onMq = () => setIsNarrow(mq.matches);
    const onResize = () => setViewportH(window.innerHeight);
    mq.addEventListener("change", onMq);
    window.addEventListener("resize", onResize);
    return () => {
      mq.removeEventListener("change", onMq);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  const bottomInset = isNarrow ? Math.round(Math.min(viewportH * 0.54, viewportH - 160)) : 0;

  // 启动即并行拉目录与省级边界；乡镇索引稍晚一点再后台加载，别跟首屏抢带宽
  useEffect(() => {
    void ensureCatalog().catch(() => {});
    void ensureProvinces().catch(() => {});
    const timer = window.setTimeout(() => {
      void ensureTownIndex().catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, []);

  // 深链 ?code=xxxxxx：目录与目标边界就绪后直接飞到该区域
  useEffect(() => {
    const code = initialCodeRef.current;
    if (!code) return;
    let cancelled = false;
    (async () => {
      try {
        await Promise.all([ensureProvinces(), ensureCatalog()]);
        if (cancelled) return;
        if (!getCatalogNode(code) && /^\d{12}$/.test(code)) {
          await ensureTownIndex();
          if (cancelled) return;
        }
        if (!getCatalogNode(code)) {
          setNotice(`链接里的编码 ${code} 不在行政区划目录中，已回到全国视图。`);
          setSelectedCode(null);
          window.history.replaceState(null, "", urlWithCode(null));
          setPendingInitial(false);
          return;
        }
        await ensureFeatureLoaded(code);
        if (cancelled) return;
        // 等地图容器完成尺寸测量
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
        if (cancelled) return;
        mapRef.current?.flyToFeature(code, { force: true });
        setPendingInitial(false);
      } catch (err) {
        if (cancelled) return;
        setNotice(err instanceof Error ? `链接定位失败：${err.message}` : "链接定位失败");
        setPendingInitial(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 选中区县时拉乡镇边界与村点数（面板用）；选中乡镇时才拉该县村点位（地图与村点列表用）
  useEffect(() => {
    if (!selectedCode) return;
    const node = getCatalogNode(selectedCode);
    if (!node) return;
    if (node.level === 2) void ensureTowns(node.code).catch(() => {});
    else if (node.level === 3 && node.parent) {
      void ensureTowns(node.parent).catch(() => {});
      void ensureVillages(node.parent).catch(() => {});
    }
  }, [selectedCode, dataVersion]);

  /** 从搜索 / 面板 / 面包屑选择：更新 URL、选中、并飞到该区域。 */
  const selectCode = useCallback(async (code: string | null) => {
    const token = ++tokenRef.current;
    setNotice(null);
    setSelectedVillage(null);
    setSelectedCode(code);
    window.history.pushState(null, "", urlWithCode(code));
    if (!code) return;
    try {
      const f = await ensureFeatureLoaded(code);
      if (token !== tokenRef.current) return;
      if (!f) {
        setNotice("没有找到该行政区的边界数据。");
        return;
      }
      const fly = () => mapRef.current?.flyToFeature(code, { force: true });
      if (!fly()) requestAnimationFrame(fly);
    } catch (err) {
      if (token !== tokenRef.current) return;
      setNotice(err instanceof Error ? err.message : "加载边界数据失败");
    }
  }, []);

  /** 地图上直接点选：相机放大由地图自己完成，这里只同步选中与 URL。 */
  const handleMapSelect = useCallback((code: string | null) => {
    ++tokenRef.current;
    setNotice(null);
    setSelectedVillage(null);
    setSelectedCode(code);
    window.history.pushState(null, "", urlWithCode(code));
  }, []);

  const deselect = useCallback(() => {
    void selectCode(null);
  }, [selectCode]);

  // 浏览器前进 / 后退
  useEffect(() => {
    const onPop = () => {
      const code = readCodeFromUrl();
      const token = ++tokenRef.current;
      setNotice(null);
      setSelectedVillage(null);
      setSelectedCode(code);
      if (!code) return;
      void (async () => {
        try {
          const f = await ensureFeatureLoaded(code);
          if (token !== tokenRef.current) return;
          if (!f) {
            setSelectedCode(null);
            return;
          }
          mapRef.current?.flyToFeature(code, { force: false });
        } catch {
          if (token === tokenRef.current) setSelectedCode(null);
        }
      })();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-canvas text-ink">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line bg-surface px-3 sm:gap-3 sm:px-4">
        <div className="flex shrink-0 items-center gap-2">
          <MapPinArea size={19} className="text-ink" />
          <h1 className="hidden text-[14.5px] font-semibold tracking-tight text-ink min-[400px]:inline">
            行政区划图册
          </h1>
        </div>
        <div className="min-w-0 flex-1 sm:max-w-md">
          <SearchBox onPick={(code) => void selectCode(code)} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="hidden text-[11px] text-faint xl:inline">省 · 市 · 县 · 乡 · 村</span>
          <ThemeToggle />
        </div>
      </header>

      <main className="relative flex min-h-0 flex-1">
        <section aria-label="行政区划地图" className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <MapView
            ref={mapRef}
            selectedCode={selectedCode}
            selectedVillageKey={selectedVillage}
            onSelectFeature={handleMapSelect}
            onSelectVillage={setSelectedVillage}
            deferInitialFit={pendingInitial}
            bottomInset={bottomInset}
          />
        </section>

        <DetailPanel
          selectedCode={selectedCode}
          selectedVillageKey={selectedVillage}
          onSelectCode={(code) => void selectCode(code)}
          onClose={deselect}
          onSelectVillage={setSelectedVillage}
        />

        {notice && (
          <div
            role="status"
            className="pointer-events-none absolute left-1/2 top-12 z-40 max-w-[92%] -translate-x-1/2 rounded-md border border-line bg-surface/95 px-3 py-1.5 text-[12px] text-ink shadow-md"
          >
            {notice}
          </div>
        )}
      </main>
    </div>
  );
}
