"use client";

import { useState } from "react";
import { useSync, type CloudReport } from "@/state/syncStore";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";

/** Cloud account: sign in or create an account, then sync this device's catalog. */
export function CloudDialog({ onClose }: { onClose(): void }) {
  const user = useSync((s) => s.user);
  return (
    <Dialog title="Cloud sync" onClose={onClose}>
      {user ? <Account email={user.email} /> : <SignIn />}
    </Dialog>
  );
}

function SignIn() {
  const error = useSync((s) => s.error);
  const notice = useSync((s) => s.notice);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (action: "signIn" | "signUp") => {
    setBusy(true);
    try {
      await useSync.getState()[action](email.trim(), password);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-3 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        void run("signIn");
      }}
    >
      <p className="text-dim">
        Sign in to keep your catalog, edits, albums and presets in sync between your devices. Previews of your photos are synced too, so
        they show on your other devices; the original image files are not uploaded yet, so a photo can only be developed and exported
        on a device that has its original.
      </p>
      <Field label="Email">
        <input className="input w-full" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
      </Field>
      <Field label="Password">
        <input
          className="input w-full"
          type="password"
          autoComplete="current-password"
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="flex justify-end gap-2">
        <Button disabled={busy || !email || password.length < 6} onClick={() => void run("signUp")}>
          Create account
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !email || password.length < 6}>
          Sign in
        </Button>
      </div>
    </form>
  );
}

function Account({ email }: { email: string }) {
  const syncing = useSync((s) => s.syncing);
  const lastSync = useSync((s) => s.lastSync);
  const error = useSync((s) => s.error);
  const notice = useSync((s) => s.notice);
  const mismatch = useSync((s) => s.mismatch);
  return (
    <div className="space-y-3 text-xs">
      <p>
        Signed in as <strong>{email}</strong>
      </p>
      <div className="flex gap-2">
        <Button variant="primary" icon="cloud" disabled={syncing} onClick={() => void useSync.getState().syncNow()} data-testid="sync-now">
          {syncing ? "Syncing…" : "Sync now"}
        </Button>
        <Button variant="ghost" disabled={syncing} onClick={() => void useSync.getState().signOut()}>
          Sign out
        </Button>
      </div>
      {error && (
        <p className="text-danger" role="alert">
          Sync failed: {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {mismatch && (
        <section className="space-y-2 rounded border border-line p-2" role="alert" aria-label="Another account" data-testid="sync-mismatch">
          <p>
            This catalog syncs with <strong>{mismatch.email}</strong>, so nothing was synced. Sign in with that account to sync it.
          </p>
          <p className="text-dim">
            Or sync it with {email} from now on: this catalog&apos;s photos, edits, albums and presets are added to {email}&apos;s cloud and
            that cloud&apos;s are added here. Nothing is deleted on either side.
          </p>
          <Button disabled={syncing} onClick={() => void useSync.getState().switchToSignedIn()}>
            Sync with {email} from now on
          </Button>
        </section>
      )}
      {lastSync && <Summary at={lastSync.at} report={lastSync.report} />}
    </div>
  );
}

const KIND_NAMES = { photos: "photo", edits: "edit", albums: "album", presets: "preset", settings: "setting" } as const;
const KIND_TITLES = { photos: "Photos", edits: "Edits", albums: "Albums", presets: "Presets", settings: "Settings" } as const;

/** Preview errors listed one by one (a plan limit can refuse many photos alike). */
const MAX_PREVIEW_ERRORS = 5;

function Summary({ at, report }: { at: number; report: CloudReport }) {
  const counts = [
    [report.uploaded, "sent to the cloud"],
    [report.downloaded, "received"],
    [report.merged, "merged"],
    [report.deletedHere, "deleted here (moved to the trash for photos)"],
    [report.deletedThere, "deleted in the cloud"],
    [report.deferred, "left for the next sync (changed meanwhile)"],
  ] as const;
  const images = [
    [report.previews.uploaded, "sent to the cloud"],
    [report.previews.downloaded, "received"],
  ] as const;
  const changed = counts.filter(([n]) => n > 0);
  const imagesChanged = images.filter(([n]) => n > 0);
  // Errors of the transfer as a whole ("*") first: the list of photo errors is cut short.
  const previewErrors = [...report.previews.errors.filter((e) => e.photoId === "*"), ...report.previews.errors.filter((e) => e.photoId !== "*")];
  return (
    <section className="space-y-1.5 rounded border border-line p-2" data-testid="sync-summary" aria-label="Last sync">
      <p className="text-dim">Last sync at {new Date(at).toLocaleTimeString()}</p>
      {changed.length === 0 && imagesChanged.length === 0 ? (
        <p>Everything was already in sync.</p>
      ) : (
        <ul className="list-inside list-disc">
          {changed.map(([n, what]) => (
            <li key={what}>
              {n} {n === 1 ? "record" : "records"} {what}
            </li>
          ))}
          {imagesChanged.map(([n, what]) => (
            <li key={`previews ${what}`}>
              {n} photo {n === 1 ? "preview" : "previews"} {what}
            </li>
          ))}
        </ul>
      )}
      {report.conflicts.length > 0 && (
        <p>
          {report.conflicts.length} changed on two devices: the cloud&apos;s value was kept
          {report.conflicts.some((c) => c.kind === "edits") ? "; for edits this device's version is a snapshot" : ""}.
        </p>
      )}
      {(report.errors.length > 0 || report.previews.errors.length > 0) && (
        <ul className="space-y-0.5 text-danger" role="alert">
          {report.errors.map((e, i) => (
            <li key={i}>
              {e.key === "*" ? KIND_TITLES[e.kind] : `A ${KIND_NAMES[e.kind]}`}: {e.message}
            </li>
          ))}
          {previewErrors.slice(0, MAX_PREVIEW_ERRORS).map((e, i) => (
            <li key={`p${i}`}>{e.photoId === "*" ? "Photo previews" : "A photo preview"}: {e.message}</li>
          ))}
          {report.previews.errors.length > MAX_PREVIEW_ERRORS && (
            <li>…and {report.previews.errors.length - MAX_PREVIEW_ERRORS} more photo previews could not be transferred.</li>
          )}
        </ul>
      )}
    </section>
  );
}
