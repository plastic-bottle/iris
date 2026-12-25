import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PdfRect } from "../../../shared/synctex-query.ts";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type PDFDocumentProxy = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;

export interface PdfHighlight {
  key: string;
  rects: PdfRect[];
  className: string;
  title?: string;
  /** Higher layers are drawn on top (issues above Lean links). */
  layer: number;
}

interface PageInfo {
  width: number;
  height: number;
}

interface Props {
  url: string | null;
  highlights: PdfHighlight[];
  scrollTarget: { rects: PdfRect[]; nonce: number } | null;
  onHighlightClick: (h: PdfHighlight, pos: { x: number; y: number }) => void;
  onDoubleClick: (page: number, x: number, y: number) => void;
  onBackgroundClick: () => void;
  toolbarExtra?: ReactNode;
  popover?: ReactNode;
  popoverPos?: { x: number; y: number } | null;
  emptyMessage: ReactNode;
  busy?: boolean;
}

const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export function PdfViewer(props: Props) {
  const { url, highlights, scrollTarget } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | number>("fit");
  const [width, setWidth] = useState(800);
  const [hovered, setHovered] = useState<string | null>(null);
  const [flash, setFlash] = useState<PdfRect[] | null>(null);

  // Load (or reload) the document. The previous one stays on screen until the new one is ready.
  useEffect(() => {
    if (!url) {
      docRef.current?.loadingTask.destroy();
      docRef.current = null;
      setDoc(null);
      setPages([]);
      return;
    }
    let cancelled = false;
    const task = pdfjs.getDocument({ url });
    task.promise
      .then(async (d) => {
        const infos: PageInfo[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const page = await d.getPage(i);
          const vp = page.getViewport({ scale: 1 });
          infos.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) {
          void d.loadingTask.destroy();
          return;
        }
        const old = docRef.current;
        docRef.current = d;
        setDoc(d);
        setPages(infos);
        setError(null);
        // Give the new pages a moment to render before tearing down the old document.
        if (old) window.setTimeout(() => void old.loadingTask.destroy(), 3000);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  useEffect(() => () => void docRef.current?.loadingTask.destroy(), []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // A hidden viewer (another tab shown) has no width; keeping the last one keeps the zoom, and with it the scroll position.
    const measure = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const maxPageWidth = pages.reduce((m, p) => Math.max(m, p.width), 612);
  const zoom = zoomMode === "fit" ? Math.max(0.3, Math.min(4, (width - 40) / maxPageWidth)) : zoomMode;

  const byPage = useMemo(() => {
    const map = new Map<number, Array<{ h: PdfHighlight; r: PdfRect; i: number }>>();
    const sorted = [...highlights].sort((a, b) => a.layer - b.layer);
    for (const h of sorted) {
      h.rects.forEach((r, i) => {
        const list = map.get(r.page) ?? [];
        list.push({ h, r, i });
        map.set(r.page, list);
      });
    }
    return map;
  }, [highlights]);

  // Scroll to a target region and flash it.
  useEffect(() => {
    if (!scrollTarget || !scrollTarget.rects.length || !scrollRef.current) return;
    const r = scrollTarget.rects[0];
    const pageEl = scrollRef.current.querySelector<HTMLDivElement>(`[data-page="${r.page}"]`);
    if (!pageEl) return;
    const top = pageEl.offsetTop + r.y * zoom - scrollRef.current.clientHeight / 3;
    scrollRef.current.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    setFlash(scrollTarget.rects);
    const t = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollTarget?.nonce]);

  const stepZoom = (dir: 1 | -1) => {
    const next =
      dir === 1
        ? (ZOOM_STEPS.find((z) => z > zoom + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1])
        : ([...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.001) ?? ZOOM_STEPS[0]);
    setZoomMode(next);
  };

  // Single clicks open a popover; wait briefly so a double click (jump to source) doesn't also open one.
  const clickTimer = useRef<number | undefined>(undefined);
  const onHighlightClick = useCallback(
    (h: PdfHighlight, e: React.MouseEvent) => {
      e.stopPropagation();
      const root = rootRef.current!.getBoundingClientRect();
      const pos = { x: e.clientX - root.left, y: e.clientY - root.top };
      window.clearTimeout(clickTimer.current);
      if (e.detail > 1) return;
      clickTimer.current = window.setTimeout(() => props.onHighlightClick(h, pos), 230);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.onHighlightClick],
  );
  const onPageDoubleClick = useCallback(
    (page: number, x: number, y: number) => {
      window.clearTimeout(clickTimer.current);
      props.onDoubleClick(page, x, y);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.onDoubleClick],
  );

  return (
    <div className="pdf-viewer" ref={rootRef}>
      <div className="pane-toolbar">
        <button className="btn small ghost icon" title="Zoom out" onClick={() => stepZoom(-1)}>
          −
        </button>
        <span className="zoom-label">{Math.round(zoom * 100)}%</span>
        <button className="btn small ghost icon" title="Zoom in" onClick={() => stepZoom(1)}>
          +
        </button>
        <button className={`btn small ghost ${zoomMode === "fit" ? "active" : ""}`} onClick={() => setZoomMode("fit")}>
          Fit width
        </button>
        {pages.length > 0 && <span className="muted small">{pages.length === 1 ? "1 page" : `${pages.length} pages`}</span>}
        {props.busy && <span className="spinner small" title="Compiling" />}
        <span className="spacer" />
        {props.toolbarExtra}
      </div>
      <div className="pdf-scroll" ref={scrollRef} onClick={props.onBackgroundClick}>
        {!doc && !error && <div className="empty-state">{props.emptyMessage}</div>}
        {error && !doc && <div className="empty-state">Could not display the PDF: {error}</div>}
        {doc &&
          pages.map((info, i) => (
            <PdfPage
              key={i}
              doc={doc}
              index={i}
              info={info}
              zoom={zoom}
              rootRef={scrollRef}
              items={byPage.get(i + 1) ?? []}
              flash={flash?.filter((r) => r.page === i + 1) ?? []}
              hovered={hovered}
              setHovered={setHovered}
              onHighlightClick={onHighlightClick}
              onDoubleClick={onPageDoubleClick}
            />
          ))}
      </div>
      {props.popover && props.popoverPos && (
        <div
          className="pdf-popover"
          style={{
            left: Math.max(8, Math.min(props.popoverPos.x - 40, (rootRef.current?.clientWidth ?? 600) - 440)),
            top: Math.min(props.popoverPos.y + 14, (rootRef.current?.clientHeight ?? 600) - 120),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {props.popover}
        </div>
      )}
    </div>
  );
}

interface PageProps {
  doc: PDFDocumentProxy;
  index: number;
  info: PageInfo;
  zoom: number;
  rootRef: RefObject<HTMLDivElement | null>;
  items: Array<{ h: PdfHighlight; r: PdfRect; i: number }>;
  flash: PdfRect[];
  hovered: string | null;
  setHovered: (key: string | null) => void;
  onHighlightClick: (h: PdfHighlight, e: React.MouseEvent) => void;
  onDoubleClick: (page: number, x: number, y: number) => void;
}

function PdfPage({ doc, index, info, zoom, rootRef, items, flash, hovered, setHovered, onHighlightClick, onDoubleClick }: PageProps) {
  const ref = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(index < 2);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Several changes can arrive at once (fast scrolling); the last one is the page's state now.
    const io = new IntersectionObserver((entries) => setVisible(entries[entries.length - 1].isIntersecting), {
      root: rootRef.current,
      rootMargin: "800px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [rootRef]);

  useEffect(() => {
    if (!visible) {
      holder.current?.replaceChildren();
      return;
    }
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let retry: number | undefined;
    const draw = (attempt: number) =>
      doc
        .getPage(index + 1)
        .then((page) => {
          if (cancelled) return;
          const dpr = window.devicePixelRatio || 1;
          const viewport = page.getViewport({ scale: zoom * dpr });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          task = page.render({ canvas, viewport });
          return task.promise.then(() => {
            if (cancelled || !holder.current) return;
            canvas.className = "pdf-canvas";
            holder.current.replaceChildren(canvas);
          });
        })
        .catch((err: Error) => {
          if (cancelled || err?.name === "RenderingCancelledException") return;
          // Otherwise the page would stay blank, or show an older version, until the next change.
          if (attempt < 2) retry = window.setTimeout(() => void draw(attempt + 1), 300 * (attempt + 1));
          else console.warn(`Could not draw page ${index + 1} of the PDF:`, err);
        });
    void draw(0);
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      task?.cancel();
    };
  }, [doc, index, zoom, visible]);

  return (
    <div
      ref={ref}
      className="pdf-page"
      data-page={index + 1}
      style={{ width: info.width * zoom, height: info.height * zoom }}
      onDoubleClick={(e) => {
        const r = ref.current!.getBoundingClientRect();
        onDoubleClick(index + 1, (e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom);
      }}
    >
      <div className="pdf-canvas-holder" ref={holder} />
      <div className="pdf-overlay">
        {items.map(({ h, r, i }) => (
          <div
            key={`${h.key}:${i}`}
            className={`hl ${h.className}${hovered === h.key ? " hover" : ""}`}
            style={{ left: r.x * zoom, top: r.y * zoom, width: r.w * zoom, height: r.h * zoom }}
            title={h.title}
            onMouseEnter={() => setHovered(h.key)}
            onMouseLeave={() => setHovered(null)}
            onClick={(e) => onHighlightClick(h, e)}
          />
        ))}
        {flash.map((r, i) => (
          <div key={`flash${i}`} className="hl hl-flash" style={{ left: r.x * zoom, top: r.y * zoom, width: r.w * zoom, height: r.h * zoom }} />
        ))}
      </div>
    </div>
  );
}
