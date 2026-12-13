"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { aiMasks } from "@/modules/ai";
import { buildRenderParams, DetailRenderer, downscaleImage, FillPrefetcher, STATS_PROXY_SIZE, type DevelopSettings } from "@/modules/develop";
import type { FloatImage, PixelRect } from "@/modules/develop";
import { decodeForDevelop } from "@/modules/import";
import { useDevelop } from "@/state/developStore";
import { loadOriginal } from "@/state/originals";

/** Photos above this many pixels get no full-resolution detail (the decoded source would take too much memory). */
export const MAX_DETAIL_PIXELS = 50_000_000;
/** The detail is rendered this long after the view or the settings stop changing. */
const DETAIL_DELAY_MS = 150;

interface Props {
  /** Where the whole output is drawn in the viewport (CSS pixels). */
  rect: { left: number; top: number; width: number; height: number };
  /** Size of the viewport (CSS pixels). */
  box: [number, number];
  /** Pixel size of the preview frame on screen. */
  previewSize: [number, number];
  /** The settings shown, or null when no detail may be shown (before/after, crop tool, CPU preview…). */
  settings: DevelopSettings | null;
  overlayMaskId: string | null;
}

/**
 * Full-resolution detail over the Develop preview. The preview is rendered from a copy of at
 * most 2560 px; once it is enlarged on screen (zoomed in beyond one preview pixel per device
 * pixel), the visible part is rendered again from the full-resolution original and drawn on top,
 * so what is checked at 100 % and above is the photo's own detail. The detail follows the view
 * as it pans and is rendered anew once the view and the settings rest; after a settings change
 * the stale detail is hidden at once.
 */
export function DetailView({ rect, box, previewSize, settings, overlayMaskId }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<DetailRenderer | null>(null);
  const fills = useRef<FillPrefetcher | null>(null);
  const [fillsDone, setFillsDone] = useState(0);
  const photo = useDevelop((s) => s.photo);
  const previewSource = useDevelop((s) => s.source);
  const [full, setFull] = useState<{ photoId: string; image: FloatImage | null } | null>(null);
  /** What the canvas shows: the output pixels it holds, of an output of `outSize`, for `key`. */
  const [shown, setShown] = useState<{ win: PixelRect; outSize: [number, number]; key: string } | null>(null);

  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const enlarged = previewSize[0] > 0 && (rect.width / previewSize[0]) * dpr > 1.01;
  const wanted = !!settings && !!photo && enlarged;
  const key = settings ? JSON.stringify([settings, overlayMaskId]) : "";
  const fullImage = full && photo && full.photoId === photo.id ? full.image : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      renderer.current = new DetailRenderer(canvas);
    } catch (e) {
      console.warn("No full-resolution detail:", e);
      return;
    }
    const prefetcher = new FillPrefetcher(() => setFillsDone((n) => n + 1));
    fills.current = prefetcher;
    return () => {
      renderer.current?.dispose();
      renderer.current = null;
      prefetcher.dispose();
      fills.current = null;
    };
  }, []);

  // Decode the full-resolution original the first time the detail is wanted for a photo; the
  // previous photo's is let go.
  const photoId = photo?.id ?? null;
  const loading = useRef<string | null>(null);
  useEffect(() => {
    if (!wanted || !photo || (full && full.photoId === photo.id) || loading.current === photo.id) return;
    loading.current = photo.id;
    let cancelled = false;
    void (async () => {
      let image: FloatImage | null = null;
      try {
        if (photo.width * photo.height <= MAX_DETAIL_PIXELS) {
          const original = await loadOriginal(photo);
          if (original && !cancelled) image = (await decodeForDevelop(original, photo.kind, Infinity)).image;
        }
      } catch (e) {
        console.warn("The full-resolution original could not be decoded:", e);
      }
      if (cancelled) return;
      loading.current = null;
      // Not larger than the preview: the preview is the photo's full resolution already.
      const larger = image && previewSource && image.width > previewSource.image.width;
      setFull({ photoId: photo.id, image: larger ? image : null });
    })();
    return () => {
      cancelled = true;
      loading.current = null;
    };
  }, [wanted, photo, full, previewSource]);
  // Another photo: let the previous photo's full-resolution source go at once.
  if (full && full.photoId !== photoId) setFull(null);

  // Image statistics come from the same small copy as the preview's, so both look the same.
  const proxy = useMemo(() => (previewSource ? downscaleImage(previewSource.image, STATS_PROXY_SIZE) : null), [previewSource]);

  // Stale settings must not stay visible (the detail would contradict the preview around it).
  const visible = shown && shown.key === key && wanted && fullImage ? shown : null;

  const left = Math.round(rect.left);
  const top = Math.round(rect.top);
  const width = Math.round(rect.width);
  useEffect(() => {
    const r = renderer.current;
    if (!r || !wanted || !fullImage || !settings || !proxy || !photo) return;
    const timer = setTimeout(() => {
      try {
        const ctx = useDevelop.getState().renderContext(fullImage.width, fullImage.height);
        if (!ctx) return;
        const ai = aiMasks.lookup(photo.id);
        let params = buildRenderParams(settings, overlayMaskId ? { ...ctx, ai, overlayMaskId } : { ...ctx, ai });
        // AI masks still being computed: the preview asks for them and shows when they arrive.
        if (params.aiPending.length > 0) return;
        if (params.retouch.length > 0 && fills.current) {
          const ready = fills.current.ready(fullImage, params.retouch);
          if (!ready.complete) return; // rendered again when the fills arrive (fillsDone)
          params = { ...params, retouch: [...ready.spots] };
        }
        // The visible output pixels of the full-resolution output.
        const s = width / params.outWidth;
        const x0 = Math.max(0, Math.floor(-left / s));
        const y0 = Math.max(0, Math.floor(-top / s));
        const x1 = Math.min(params.outWidth, Math.ceil((box[0] - left) / s));
        const y1 = Math.min(params.outHeight, Math.ceil((box[1] - top) / s));
        if (x1 <= x0 || y1 <= y0) return;
        const win = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
        if (r.render(fullImage, proxy, params, win)) setShown({ win, outSize: [params.outWidth, params.outHeight], key });
      } catch (e) {
        console.warn("The full-resolution detail could not be rendered:", e);
        setShown(null);
      }
    }, DETAIL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted, fullImage, settings, overlayMaskId, proxy, photo, key, left, top, width, box, fillsDone]);

  // Placed on whole device pixels: at 100 % each output pixel then lands on one screen pixel,
  // not blurred across two.
  const s = visible ? rect.width / visible.outSize[0] : 0;
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  return (
    <canvas
      ref={canvasRef}
      data-testid="detail-canvas"
      data-window={visible ? `${visible.win.x},${visible.win.y},${visible.win.width},${visible.win.height}` : undefined}
      data-output={visible ? `${visible.outSize[0]},${visible.outSize[1]}` : undefined}
      className={`pointer-events-none absolute left-0 top-0 origin-top-left ${visible ? "" : "hidden"}`}
      style={
        visible
          ? {
              width: snap(visible.win.width * s),
              height: snap(visible.win.height * s),
              transform: `translate(${snap(rect.left + visible.win.x * s)}px, ${snap(rect.top + visible.win.y * s)}px)`,
              imageRendering: s >= 2 ? "pixelated" : "auto",
            }
          : undefined
      }
    />
  );
}
