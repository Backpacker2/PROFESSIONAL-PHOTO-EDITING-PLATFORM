import { WorkerChannel } from "@/lib/workerJob";
import type { FloatImage } from "./pipeline/image";
import { fillRequest, runFillRequest, storeInpaintField, type FillRequest, type InpaintField } from "./pipeline/inpaint";
import { fillJobKey, missingFills, pendingFill, type FillJob } from "./pipeline/retouchOps";
import type { RetouchSpot } from "./retouch";

/**
 * Remove-spot fills computed off the main thread. A fill takes up to a few tenths of a second
 * (see pipeline/inpaint.ts) and a photo can have 40 remove spots, so computing them while
 * rendering would freeze the page for seconds. Instead the fills are computed in a worker (from
 * a window cut out around each spot, one at a time) and remembered for the image; rendering then
 * finds them ready.
 */

function fillChannel(): WorkerChannel<FillRequest, InpaintField | null> {
  return new WorkerChannel(() => new Worker(new URL("./pipeline/fills.worker.ts", import.meta.url), { type: "module" }), runFillRequest);
}

async function computeFill(channel: WorkerChannel<FillRequest, InpaintField | null>, orig: FloatImage, job: FillJob, signal?: AbortSignal) {
  const request = fillRequest(orig, job.cx, job.cy, job.r, job.seed);
  const field = await channel.run(request, [request.window.data.buffer as ArrayBuffer], signal);
  storeInpaintField(orig, job.cx, job.cy, job.r, job.seed, field);
}

/** Computes every fill that rendering `spots` on `orig` needs, so the render itself computes none. */
export async function prepareFills(orig: FloatImage, spots: readonly RetouchSpot[], signal?: AbortSignal): Promise<void> {
  const jobs = missingFills(orig, spots);
  if (jobs.length === 0) return;
  const channel = fillChannel();
  try {
    for (const job of jobs) await computeFill(channel, orig, job, signal);
  } finally {
    channel.close();
  }
}

/**
 * Keeps the Develop view responsive: `ready` returns the spots that can be drawn at once (remove
 * spots whose fill is still being computed are left out) and computes the missing fills in the
 * background, calling `onFill` after each so the view renders again. Only the fills the latest
 * call asked for are computed: while a spot is dragged, its in-between positions are skipped.
 * A fill the worker fails on is left to the render, which then computes it itself.
 */
export class FillPrefetcher {
  private image: FloatImage | null = null;
  private wanted: FillJob[] = [];
  private failed = new Set<string>();
  private running = false;
  private controller = new AbortController();
  private channel = fillChannel();

  constructor(private readonly onFill: () => void) {}

  ready(image: FloatImage, spots: readonly RetouchSpot[]): { spots: readonly RetouchSpot[]; complete: boolean } {
    if (image !== this.image) {
      this.stop();
      this.image = image;
    }
    const pending = new Set<string>();
    this.wanted = [];
    for (const job of missingFills(image, spots)) {
      const key = fillJobKey(job);
      if (this.failed.has(key)) continue;
      pending.add(key);
      this.wanted.push(job);
    }
    if (pending.size === 0) return { spots, complete: true };
    void this.pump();
    const drawable = spots.filter((spot) => {
      const job = pendingFill(image, spot);
      return !job || !pending.has(fillJobKey(job));
    });
    return { spots: drawable, complete: false };
  }

  dispose(): void {
    this.stop();
    this.image = null;
  }

  private stop(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.channel.close();
    this.channel = fillChannel();
    this.wanted = [];
    this.failed.clear();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.wanted.length > 0 && this.image) {
        const image = this.image;
        const job = this.wanted[0];
        const signal = this.controller.signal;
        try {
          await computeFill(this.channel, image, job, signal);
        } catch (error) {
          if (signal.aborted) continue; // another image (or disposed): `wanted` was reset
          console.error("Computing a remove fill in the background failed:", error);
          this.failed.add(fillJobKey(job));
        }
        if (image !== this.image) continue;
        this.wanted = this.wanted.filter((j) => fillJobKey(j) !== fillJobKey(job));
        this.onFill();
      }
    } finally {
      this.running = false;
    }
  }
}
