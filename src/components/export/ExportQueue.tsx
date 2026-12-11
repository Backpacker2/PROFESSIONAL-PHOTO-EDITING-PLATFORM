"use client";

import { useExport } from "@/state/exportStore";
import { IconButton } from "../ui/Button";

const STATUS: Record<string, string> = {
  queued: "Waiting",
  running: "Exporting",
  done: "Finished",
  cancelled: "Cancelled",
  failed: "Failed",
};

/** Floating list of export jobs with progress, cancel and per-photo errors. */
export function ExportQueue() {
  const jobs = useExport((s) => s.jobs);
  const cancel = useExport((s) => s.cancel);
  const dismiss = useExport((s) => s.dismiss);
  if (jobs.length === 0) return null;
  return (
    <section
      aria-label="Export queue"
      data-testid="export-queue"
      className="fixed bottom-3 right-3 z-40 w-72 space-y-2 rounded-lg border border-line bg-panel p-3 text-xs shadow-2xl"
    >
      {jobs.map((job) => {
        const total = job.photoIds.length;
        const active = job.status === "queued" || job.status === "running";
        return (
          <div key={job.id} className="space-y-1" data-testid="export-job" data-status={job.status}>
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate">
                {STATUS[job.status]} · {job.done}/{total} → {job.destinationLabel}
              </span>
              {active ? (
                <IconButton icon="close" label="Cancel export" onClick={() => cancel(job.id)} />
              ) : (
                <IconButton icon="check" label="Dismiss" onClick={() => dismiss(job.id)} />
              )}
            </div>
            <div
              role="progressbar"
              aria-label="Export progress"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={job.done}
              className="h-1 overflow-hidden rounded bg-panel-3"
            >
              <div className="h-full bg-accent transition-[width]" style={{ width: `${total ? (job.done / total) * 100 : 0}%` }} />
            </div>
            {job.error && <p className="text-danger">{job.error}</p>}
            {job.failures.length > 0 && (
              <ul className="max-h-24 overflow-auto text-danger">
                {job.failures.map((f) => (
                  <li key={f.photoId} className="break-all">
                    {f.fileName}: {f.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}
