"use client";

import { useEffect, useState } from "react";
import { usePlan } from "@/state/planStore";
import { useSync } from "@/state/syncStore";
import { IconButton } from "../ui/Button";
import { CloudDialog } from "./CloudDialog";

/** Opens cloud sync. Not shown when the build has no cloud project. */
export function CloudButton() {
  const available = useSync((s) => s.available);
  const user = useSync((s) => s.user);
  const syncing = useSync((s) => s.syncing);
  const failed = useSync((s) => s.error !== null || s.mismatch !== null || (s.lastSync?.report.errors.length ?? 0) > 0 || (s.lastSync?.report.previews.errors.length ?? 0) > 0 || (s.lastSync?.report.originals.errors.length ?? 0) > 0);
  const [opened, setOpen] = useState(false);
  // Back from Stripe Checkout: the dialog shows the plan.
  const returned = usePlan((s) => s.notice !== null);
  const open = opened || returned;

  useEffect(() => {
    useSync.getState().init();
    if (useSync.getState().available) usePlan.getState().takeReturn();
  }, []);

  if (!available) return null;
  const state = syncing ? "Syncing…" : !user ? "Not signed in" : failed ? "Last sync had problems" : "Signed in";
  return (
    <>
      <span className="relative">
        <IconButton
          icon="cloud"
          label={`Cloud sync (${state})`}
          active={user !== null}
          className={syncing ? "animate-pulse" : ""}
          onClick={() => setOpen(true)}
          data-testid="open-cloud"
        />
        {failed && <span className="pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true" />}
      </span>
      {open && (
        <CloudDialog
          onClose={() => {
            setOpen(false);
            usePlan.setState({ notice: null });
          }}
        />
      )}
    </>
  );
}
