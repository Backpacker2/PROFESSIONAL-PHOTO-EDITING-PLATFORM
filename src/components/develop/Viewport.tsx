"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { computeHistogram } from "@/modules/develop/histogram";
import { buildRenderParams, type RenderParams } from "@/modules/develop/pipeline/params";
import { createPreviewRenderer, previewRendererKind, type PreviewRenderer } from "@/modules/develop/previewRenderer";
import { defaultSettingsFor } from "@/modules/develop/settings";
import { deepEqual } from "@/lib/deepEqual";
import { useDevelop } from "@/state/developStore";
import { previewsAreStale, schedulePreviewSave } from "@/state/thumbnails";
import { useMaskEdit } from "@/state/maskEditStore";
import { useView } from "@/state/viewStore";
import { IconButton } from "../ui/Button";
import { MaskOverlay } from "./MaskOverlay";
import { RetouchOverlay } from "./RetouchOverlay";
import { useRetouchEdit } from "@/state/retouchEditStore";

/** Delay after the last edit before the histogram is recomputed. */
const HISTOGRAM_DELAY_MS = 120;
/** Delay after the last committed edit before thumbnails/previews are regenerated. */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;

/**
 * Develop viewport: renders the open photo with the current settings (WebGL, or CPU fallback),
 * supports zoom (wheel, pinch, double-click), pan (drag) and before/after.
 * Zoom is expressed relative to the rendered preview image.
 */
const noSubscribe = () => () => {};

/**
 * `onSwipe` is called for a quick horizontal one-finger swipe while the photo is shown at fit
 * size (when zoomed in, a drag pans instead). -1 = previous photo, +1 = next photo.
 */
export function Viewport({ onSwipe }: { onSwipe?: (direction: -1 | 1) => void } = {}) {
  const container = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<PreviewRenderer | null>(null);
  /** The image currently uploaded to the renderer. */
  const uploaded = useRef<unknown>(null);
  const rendererKind = useSyncExternalStore(noSubscribe, previewRendererKind, () => null);
  const [error, setError] = useState<string | null>(null);
  const [outSize, setOutSize] = useState<[number, number]>([0, 0]);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const [box, setBox] = useState<[number, number]>([0, 0]);

  const status = useDevelop((s) => s.status);
  const loadError = useDevelop((s) => s.error);
  const source = useDevelop((s) => s.source);
  const settings = useDevelop((s) => s.settings);
  const preview = useDevelop((s) => s.preview);
  const saveError = useDevelop((s) => s.saveError);
  const docVersion = useDevelop((s) => s.doc?.updatedAt ?? 0);
  const photoId = useDevelop((s) => s.photo?.id ?? null);
  const setHistogram = useDevelop((s) => s.setHistogram);
  /** The mask drawn as a red overlay (the selected one, while "show overlay" is on). */
  const overlayMaskId = useMaskEdit((s) => (s.overlay ? s.maskId : null));
  /** Parameters of the frame on screen (mask handles are drawn in its coordinates). */
  const [frame, setFrame] = useState<{ params: RenderParams; srcSize: [number, number] } | null>(null);
  const spotTool = useRetouchEdit((s) => s.active);
  const showBefore = useView((s) => s.showBefore);
  const setShowBefore = useView((s) => s.setShowBefore);

  // Create the renderer for the canvas React owns.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const r = createPreviewRenderer(canvas);
    renderer.current = r;
    const onLost = (e: Event) => {
      e.preventDefault();
      setError("The graphics processor reset. Reload the page to continue editing.");
    };
    canvas.addEventListener("webglcontextlost", onLost);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      r.dispose();
      renderer.current = null;
      uploaded.current = null;
    };
  }, []);

  // Track the viewport size for "fit" zoom.
  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setBox([el.clientWidth, el.clientHeight]));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A newly opened photo starts fitted to the window (state reset during render, React's pattern
  // for "reset state when a prop changes").
  const [zoomSource, setZoomSource] = useState(source);
  if (zoomSource !== source) {
    setZoomSource(source);
    setZoom("fit");
    setPan([0, 0]);
  }

  /**
   * The frame on screen. While a mask overlay is shown, `clean` builds the same frame without
   * the overlay: the histogram, thumbnails and the colour picker must see the photo itself.
   */
  const shownFrame = useRef<{ params: RenderParams; clean: (() => RenderParams) | null } | null>(null);
  /** Pixels of the frame on screen without the mask overlay (re-renders twice when one is shown). */
  const readCleanPixels = useCallback((r: PreviewRenderer) => {
    const f = shownFrame.current;
    if (!f?.clean) return r.readPixels();
    r.render(f.clean());
    const pixels = r.readPixels();
    r.render(f.params);
    return pixels;
  }, []);

  // Render whenever settings or before/after change, at most once per animation frame.
  const histogramTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Photo id whose committed edit still has to be captured for its thumbnail. */
  const pendingCapture = useRef<string | null>(null);
  /** Bumped to render (and so capture) again when a capture is requested without a settings change. */
  const [captureRequest, setCaptureRequest] = useState(0);
  useEffect(() => {
    const r = renderer.current;
    if (!r || !source || !settings) return;
    const frame = requestAnimationFrame(() => {
      if (uploaded.current !== source.image) {
        try {
          r.setSource(source.image);
          uploaded.current = source.image;
          setError(null);
        } catch (e) {
          setError((e as Error).message);
          return;
        }
      }
      const ctx = useDevelop.getState().renderContext(r.sourceSize[0], r.sourceSize[1]);
      if (!ctx) return;
      try {
        const shown = showBefore ? defaultSettingsFor(source.isRaw) : (preview?.settings ?? settings);
        const editing = shown === settings;
        const params = buildRenderParams(shown, editing && overlayMaskId ? { ...ctx, overlayMaskId } : ctx);
        r.render(params);
        shownFrame.current = { params, clean: params.masks.some((m) => m.overlay) ? () => buildRenderParams(shown, ctx) : null };
        setOutSize([params.outWidth, params.outHeight]);
        setFrame(editing ? { params, srcSize: [r.sourceSize[0], r.sourceSize[1]] } : null);
        const state = useDevelop.getState();
        if (
          pendingCapture.current &&
          pendingCapture.current === state.photo?.id &&
          state.source?.image === uploaded.current &&
          state.doc &&
          shown === settings &&
          deepEqual(settings, state.doc.settings)
        ) {
          const pixels = readCleanPixels(r);
          if (pixels) schedulePreviewSave(state.photo.id, pixels, state.doc.updatedAt);
          pendingCapture.current = null;
        }
      } catch (e) {
        setError((e as Error).message);
        return;
      }
      if (histogramTimer.current) clearTimeout(histogramTimer.current);
      histogramTimer.current = setTimeout(() => {
        const pixels = readCleanPixels(r);
        if (pixels) setHistogram(computeHistogram(pixels.data, Math.max(1, Math.floor((pixels.width * pixels.height) / 250_000))));
      }, HISTOGRAM_DELAY_MS);
    });
    return () => cancelAnimationFrame(frame);
  }, [source, settings, preview, showBefore, setHistogram, captureRequest, overlayMaskId, readCleanPixels]);

  // After a committed edit, the next frame that shows exactly the committed settings of this
  // photo is captured for its catalog thumbnail and preview. Opening a photo is not an edit, but
  // its stored previews may be out of date (settings pasted from another photo): then capture too.
  const seenDoc = useRef<{ photoId: string | null; version: number }>({ photoId: null, version: 0 });
  useEffect(() => {
    const previous = seenDoc.current;
    seenDoc.current = { photoId, version: docVersion };
    if (previous.photoId !== photoId) pendingCapture.current = null;
    if (!photoId || docVersion === 0) return;
    if (previous.photoId === photoId && previous.version !== 0) {
      if (docVersion !== previous.version) pendingCapture.current = photoId;
      return;
    }
    // The edit document of a newly opened photo just loaded.
    const { doc, photo } = useDevelop.getState();
    if (!doc || doc.photoId !== photoId) return;
    void previewsAreStale(doc, photo?.kind === "raw")
      .then((stale) => {
        if (!stale || seenDoc.current.photoId !== photoId || seenDoc.current.version !== docVersion) return;
        pendingCapture.current = photoId;
        setCaptureRequest((n) => n + 1);
      })
      .catch(() => undefined);
  }, [docVersion, photoId]);

  const fitScale = outSize[0] && box[0] ? Math.min(box[0] / outSize[0], box[1] / outSize[1]) * 0.96 : 1;
  const scale = zoom === "fit" ? fitScale : zoom;
  const width = outSize[0] * scale;
  const height = outSize[1] * scale;
  const left = (box[0] - width) / 2 + (zoom === "fit" ? 0 : pan[0]);
  const top = (box[1] - height) / 2 + (zoom === "fit" ? 0 : pan[1]);

  /** Zooms by `factor`, keeping the image point under (cx, cy) fixed. */
  const zoomAt = useCallback(
    (factor: number, cx: number, cy: number) => {
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale * factor));
      const ix = (cx - left) / scale;
      const iy = (cy - top) / scale;
      const newLeft = cx - ix * next;
      const newTop = cy - iy * next;
      setPan([newLeft - (box[0] - outSize[0] * next) / 2, newTop - (box[1] - outSize[1] * next) / 2]);
      setZoom(next);
    },
    [scale, left, top, box, outSize],
  );

  // Pointer handling: one pointer pans, two pointers pinch-zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number } | null>(null);
  const swipe = useRef<{ x: number; y: number; time: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    swipe.current = pointers.current.size === 1 && e.pointerType === "touch" ? { x: e.clientX, y: e.clientY, time: e.timeStamp } : null;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const point = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, point);
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = container.current!.getBoundingClientRect();
      zoomAt(distance / pinch.current.distance, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
      pinch.current.distance = distance;
    } else if (pointers.current.size === 1 && zoom !== "fit") {
      setPan(([x, y]) => [x + point.x - prev.x, y + point.y - prev.y]);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const start = swipe.current;
    if (start && e.type === "pointerup" && pointers.current.size === 1 && zoom === "fit" && onSwipe) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (Math.abs(dx) > 60 && Math.abs(dy) < Math.abs(dx) / 2 && e.timeStamp - start.time < 600) onSwipe(dx < 0 ? 1 : -1);
    }
    if (pointers.current.size > 1) swipe.current = null;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const message = error ?? (status === "error" ? loadError : null);
  return (
    <div className="relative flex h-full flex-col">
      <div
        ref={container}
        className="relative min-h-0 flex-1 touch-none overflow-hidden bg-app"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          if (zoom === "fit") {
            const rect = container.current!.getBoundingClientRect();
            zoomAt(1 / scale, e.clientX - rect.left, e.clientY - rect.top);
          } else {
            setZoom("fit");
            setPan([0, 0]);
          }
        }}
        data-testid="viewport"
      >
        <canvas
          ref={canvasRef}
          data-testid="develop-canvas"
          className={`absolute left-0 top-0 origin-top-left ${status === "ready" && !message ? "" : "invisible"}`}
          style={{
            width,
            height,
            transform: `translate(${left}px, ${top}px)`,
            imageRendering: scale >= 2 ? "pixelated" : "auto",
          }}
        />
        {status === "ready" && !message && frame && spotTool && (
          <RetouchOverlay params={frame.params} srcSize={frame.srcSize} rect={{ left, top, width, height }} />
        )}
        {status === "ready" && !message && frame && !spotTool && (
          <MaskOverlay
            params={frame.params}
            srcSize={frame.srcSize}
            rect={{ left, top, width, height }}
            samplePixel={(ox, oy) => {
              const pixels = renderer.current ? readCleanPixels(renderer.current) : null;
              if (!pixels || ox < 0 || oy < 0 || ox >= pixels.width || oy >= pixels.height) return null;
              const i = (oy * pixels.width + ox) * 4;
              return [pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]];
            }}
          />
        )}
        {status === "loading" && <Centered>Decoding photo…</Centered>}
        {message && (
          <Centered>
            <span className="text-danger" role="alert">
              {message}
            </span>
          </Centered>
        )}
        {showBefore && status === "ready" && <span className="absolute left-3 top-3 rounded bg-black/60 px-2 py-0.5 text-xs">Before</span>}
        {saveError && (
          <div className="absolute inset-x-3 bottom-3 rounded border border-danger/50 bg-black/80 px-3 py-2 text-xs text-danger" role="alert">
            Your latest edit could not be saved to the catalog: {saveError}. It is shown here but will be lost when you
            leave this photo.
          </div>
        )}
        {!showBefore && preview && status === "ready" && (
          <span className="absolute left-3 top-3 rounded bg-black/60 px-2 py-0.5 text-xs" data-testid="preview-label">
            Preview: {preview.label}
          </span>
        )}
      </div>
      <div className="flex h-9 shrink-0 items-center gap-1 border-t border-line bg-panel px-2 text-xs text-dim">
        <IconButton icon="beforeAfter" label="Before / after (\\)" active={showBefore} onClick={() => setShowBefore(!showBefore)} />
        <span className="mx-1 h-4 w-px bg-line" />
        <IconButton icon="fit" label="Fit to window" active={zoom === "fit"} onClick={() => (setZoom("fit"), setPan([0, 0]))} />
        <IconButton icon="zoomOut" label="Zoom out" onClick={() => zoomAt(1 / 1.25, box[0] / 2, box[1] / 2)} />
        <IconButton icon="zoomIn" label="Zoom in" onClick={() => zoomAt(1.25, box[0] / 2, box[1] / 2)} />
        <span className="w-12 tabular-nums" data-testid="zoom-level">
          {zoom === "fit" ? "Fit" : `${Math.round(scale * 100)} %`}
        </span>
        <span className="ml-auto text-faint" title="Rendering engine">
          {rendererKind === "cpu" ? "CPU rendering (no WebGL2 float support)" : rendererKind === "webgl" ? "GPU" : ""}
          {outSize[0] > 0 && ` · ${outSize[0]}×${outSize[1]} preview`}
        </span>
      </div>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-dim">{children}</div>;
}
