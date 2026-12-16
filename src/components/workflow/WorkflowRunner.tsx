"use client";

import { STEP_TYPES } from "@/modules/workflow";
import { describe, useWorkflows } from "@/state/workflowStore";
import { Button } from "../ui/Button";

/**
 * Panel for the running workflow: current step, Continue / Skip / Cancel, log. It floats over the
 * desktop layout; on a phone it is `docked` under the header, so a slide-up panel never covers it
 * and it never covers the panel (the manual steps are done in those panels).
 */
export function WorkflowRunner({ docked = false }: { docked?: boolean }) {
  const run = useWorkflows((s) => s.run);
  const continueRun = useWorkflows((s) => s.continueRun);
  const skipStep = useWorkflows((s) => s.skipStep);
  const cancelRun = useWorkflows((s) => s.cancelRun);
  const dismissRun = useWorkflows((s) => s.dismissRun);
  if (!run) return null;
  const step = run.workflow.steps[run.index];
  const active = run.status === "running" || run.status === "waiting";
  const total = run.workflow.steps.length;

  return (
    <section
      aria-label="Running workflow"
      data-testid="workflow-runner"
      data-status={run.status}
      className={
        docked
          ? "shrink-0 space-y-2 border-b border-line bg-panel px-3 py-2 text-xs"
          : "fixed bottom-32 left-1/2 z-40 w-80 max-w-[calc(100vw-1.5rem)] -translate-x-1/2 space-y-2 rounded-lg border border-line bg-panel p-3 text-xs shadow-2xl"
      }
    >
      <header className="flex items-center gap-2">
        <span className="flex-1 truncate font-semibold">{run.workflow.name}</span>
        <span className="text-faint">
          {Math.min(run.index + 1, total)}/{total} · {run.photoIds.length} photo{run.photoIds.length === 1 ? "" : "s"}
        </span>
      </header>
      {run.status === "waiting" && step && (
        <div className="space-y-2 rounded bg-panel-2 p-2" role="status">
          <p className="font-medium">{STEP_TYPES[step.type].label}</p>
          <p className="text-dim">{run.waitingFor === "confirm" ? `Run this step now? ${describe(step)}.` : describe(step)}</p>
          <div className="flex gap-1">
            <Button variant="primary" onClick={continueRun} data-testid="workflow-continue">
              {run.waitingFor === "confirm" ? "Run step" : "Continue"}
            </Button>
            <Button onClick={skipStep}>Skip</Button>
          </div>
        </div>
      )}
      {run.status === "running" && step && <p className="text-dim">Running: {describe(step)}…</p>}
      {run.status === "done" && <p className="text-ok">Workflow finished.</p>}
      {run.status === "cancelled" && <p className="text-dim">Workflow cancelled.</p>}
      {run.error && <p className="text-danger">{run.error}</p>}
      {run.log.length > 0 && (
        <ol className={`${docked ? "max-h-16" : "max-h-28"} list-decimal space-y-0.5 overflow-auto pl-5 text-dim`} data-testid="workflow-log">
          {run.log.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      )}
      <div className="flex justify-end">
        {active ? (
          <Button variant="ghost" onClick={cancelRun}>
            Cancel workflow
          </Button>
        ) : (
          <Button variant="ghost" onClick={dismissRun}>
            Close
          </Button>
        )}
      </div>
    </section>
  );
}
