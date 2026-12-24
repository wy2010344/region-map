import { useEffect, useMemo, useRef, useState } from "react";
import { MagnifyingGlass, X } from "@phosphor-icons/react";
import { isCatalogLoaded, isTownIndexLoaded, searchCatalog, useDataVersion } from "@/lib/data";
import type { Level } from "@/lib/types";
import { cn } from "@/lib/cn";

const LEVEL_SHORT: Record<Level, string> = { 0: "省", 1: "市", 2: "县", 3: "镇" };
const LEVEL_CLS: Record<Level, string> = {
  0: "bg-acc-yellow-bg text-acc-yellow-fg",
  1: "bg-acc-blue-bg text-acc-blue-fg",
  2: "bg-acc-green-bg text-acc-green-fg",
  3: "bg-acc-orange-bg text-acc-orange-fg",
};

export function SearchBox({ onPick }: { onPick: (code: string) => void }) {
  const dataVersion = useDataVersion();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const hits = useMemo(() => {
    void dataVersion;
    return q.trim() ? searchCatalog(q, 10) : [];
  }, [q, dataVersion]);
  const activeIdx = Math.min(active, Math.max(0, hits.length - 1));
  const catalogReady = isCatalogLoaded();
  const townIndexReady = isTownIndexLoaded();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);

  const pick = (code: string) => {
    onPick(code);
    setQ("");
    setOpen(false);
    setActive(0);
    inputRef.current?.blur();
  };

  return (
    <div ref={wrapRef} className="relative">
      <MagnifyingGlass
        size={15}
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
      />
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(hits.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter") {
            e.preventDefault();
            const h = hits[activeIdx] ?? hits[0];
            if (h) pick(h.node.code);
          } else if (e.key === "Escape") {
            setOpen(false);
            inputRef.current?.blur();
          }
        }}
        placeholder="搜省 / 市 / 县 / 乡镇，如 建水、西庄镇"
        aria-label="搜索行政区划"
        autoComplete="off"
        spellCheck={false}
        className="h-9 w-full rounded-md border border-line bg-canvas pl-8 pr-7 text-[13px] text-ink outline-none placeholder:text-faint focus:border-line-strong focus:bg-surface focus:ring-2 focus:ring-ink/10"
      />
      {q && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => {
            setQ("");
            setActive(0);
            inputRef.current?.focus();
          }}
          className="absolute right-2 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-faint transition-colors hover:text-ink"
        >
          <X size={13} />
        </button>
      )}

      {open && (
        <div className="absolute inset-x-0 top-10 z-40 overflow-hidden rounded-lg border border-line bg-surface shadow-[0_16px_40px_-16px_rgba(0,0,0,0.35)]">
          {!q.trim() ? (
            <div className="px-3 py-2 text-[12px] text-faint">输入省 / 市 / 县 / 乡镇名称，如 建水、西庄镇</div>
          ) : hits.length === 0 ? (
            <div className="px-3 py-2 text-[12px] text-faint">
              {catalogReady ? "没有找到匹配的行政区划" : "正在加载行政区划目录…"}
            </div>
          ) : (
            <ul role="listbox" className="thin-scroll max-h-80 overflow-y-auto py-1">
              {hits.map((h, i) => (
                <li key={h.node.code} role="option" aria-selected={i === activeIdx}>
                  <button
                    type="button"
                    onPointerEnter={() => setActive(i)}
                    onClick={() => pick(h.node.code)}
                    className={cn(
                      "flex w-full items-center gap-1.5 px-3 py-1.5 text-left transition-colors",
                      i === activeIdx ? "bg-surface-mute" : "hover:bg-surface-mute",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-medium",
                        LEVEL_CLS[h.node.level],
                      )}
                    >
                      {LEVEL_SHORT[h.node.level]}
                    </span>
                    <span className="shrink-0 text-[13px] text-ink">{h.node.name}</span>
                    <span className="ml-auto truncate pl-2 text-[11px] text-faint">
                      {h.path
                        .slice(0, -1)
                        .map((n) => n.name)
                        .join(" / ") || "全国"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {q.trim() && catalogReady && !townIndexReady && hits.length > 0 && (
            <div className="border-t border-line px-3 py-1.5 text-[11px] text-faint">
              正在加载乡镇索引，稍后也能搜到乡镇…
            </div>
          )}
        </div>
      )}
    </div>
  );
}
