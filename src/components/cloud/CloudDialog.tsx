"use client";

import { useEffect, useState } from "react";
import { ENDED, IN_FORCE, usePlan, type PlanInfo } from "@/state/planStore";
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
        they show on your other devices. On plans with cloud storage the original files are uploaded as well, and another device
        downloads one when you open the photo there; otherwise a photo can only be developed and exported on a device that has its
        original.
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
  const uploadOriginals = useSync((s) => s.uploadOriginals);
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
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={uploadOriginals} onChange={(e) => useSync.getState().setUploadOriginals(e.target.checked)} />
        Upload original files when syncing (uses your plan&apos;s cloud storage)
      </label>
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
      <Plan />
    </div>
  );
}

const gigabytes = (bytes: number) => (bytes >= 1024 ** 4 ? `${bytes / 1024 ** 4} TB` : `${Math.round(bytes / 1024 ** 3)} GB`);

/** What a plan includes, in a few words. */
function describe(plan: PlanInfo): string {
  const photos = plan.max_photos === null ? "unlimited photos" : `${plan.max_photos} photos`;
  const originals = plan.storage_bytes === 0 ? "no original files" : plan.storage_bytes === null ? "unlimited original files" : `${gigabytes(plan.storage_bytes)} of original files`;
  return `${photos} in the cloud, ${originals}${plan.cloud_ai ? ", cloud AI" : ""}`;
}

/** The account's plan, and buying or managing a subscription (Stripe). */
function Plan() {
  const { plans, current, subscription, busy, loadError, error, notice } = usePlan();
  const lastSync = useSync((s) => s.lastSync);
  useEffect(() => {
    void usePlan.getState().load();
  }, [lastSync]);
  if (!current) {
    return loadError ? (
      <p className="text-danger" role="alert">
        {loadError}
      </p>
    ) : null;
  }
  // A subscription that is not over (also one whose payment failed) is managed, not bought again.
  const subscribed = subscription !== null && subscription.stripe_subscription_id !== null && !ENDED.has(subscription.status);
  const inForce = subscribed && IN_FORCE.has(subscription.status);
  const forSale = plans.filter((p) => p.stripe_price_id !== null && p.id !== current.id);
  const renews = inForce && subscription.current_period_end ? new Date(subscription.current_period_end).toLocaleDateString() : null;
  return (
    <section className="space-y-2 rounded border border-line p-2" aria-label="Plan" data-testid="plan">
      <p>
        Plan: <strong>{current.name}</strong> — {describe(current)}
        {renews && <span className="text-dim"> (current period until {renews})</span>}
      </p>
      {notice && <p role="status">{notice}</p>}
      {subscribed && !inForce && (
        <p className="text-danger" role="alert">
          {subscription.status === "incomplete"
            ? "The payment for your subscription is not complete yet."
            : "The last payment for your subscription failed: update your payment method under Manage subscription."}{" "}
          Until then your plan is {current.name}.
        </p>
      )}
      {subscribed ? (
        <Button disabled={busy} onClick={() => void usePlan.getState().manage()}>
          Manage subscription
        </Button>
      ) : (
        forSale.length > 0 && (
          <ul className="space-y-1.5">
            {forSale.map((plan) => (
              <li key={plan.id} className="flex items-center justify-between gap-2">
                <span className="text-dim">
                  {plan.name}: {describe(plan)}
                </span>
                <Button variant="primary" disabled={busy} onClick={() => void usePlan.getState().upgrade(plan.id)}>
                  Upgrade to {plan.name}
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const KIND_NAMES = { photos: "photo", edits: "edit", albums: "album", presets: "preset", settings: "setting" } as const;
const KIND_TITLES = { photos: "Photos", edits: "Edits", albums: "Albums", presets: "Presets", settings: "Settings" } as const;

/** File errors listed one by one per kind (a plan limit can refuse many photos alike). */
const MAX_FILE_ERRORS = 5;

const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

/** Per-photo errors of a file transfer, those of the transfer as a whole ("*") first, cut short. */
function FileErrors({ errors, whole, one, many }: { errors: Array<{ photoId: string; message: string }>; whole: string; one: string; many: string }) {
  const sorted = [...errors.filter((e) => e.photoId === "*"), ...errors.filter((e) => e.photoId !== "*")];
  return (
    <>
      {sorted.slice(0, MAX_FILE_ERRORS).map((e, i) => (
        <li key={`${one}${i}`}>
          {e.photoId === "*" ? whole : one}: {e.message}
        </li>
      ))}
      {errors.length > MAX_FILE_ERRORS && (
        <li>
          …and {errors.length - MAX_FILE_ERRORS} more {many} could not be transferred.
        </li>
      )}
    </>
  );
}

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
  const { originals } = report;
  const files = [
    ...images.filter(([n]) => n > 0).map(([n, what]) => `${n} photo ${n === 1 ? "preview" : "previews"} ${what}`),
    ...(originals.uploaded > 0 ? [`${originals.uploaded} original ${originals.uploaded === 1 ? "file" : "files"} sent to the cloud (${megabytes(originals.bytes)})`] : []),
    ...(originals.removed > 0 ? [`${originals.removed} original ${originals.removed === 1 ? "file" : "files"} of photos deleted in the cloud deleted there`] : []),
  ];
  const changed = counts.filter(([n]) => n > 0);
  const errors = report.errors.length + report.previews.errors.length + originals.errors.length;
  return (
    <section className="space-y-1.5 rounded border border-line p-2" data-testid="sync-summary" aria-label="Last sync">
      <p className="text-dim">Last sync at {new Date(at).toLocaleTimeString()}</p>
      {changed.length === 0 && files.length === 0 ? (
        <p>Everything was already in sync.</p>
      ) : (
        <ul className="list-inside list-disc">
          {changed.map(([n, what]) => (
            <li key={what}>
              {n} {n === 1 ? "record" : "records"} {what}
            </li>
          ))}
          {files.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {report.conflicts.length > 0 && (
        <p>
          {report.conflicts.length} changed on two devices: the cloud&apos;s value was kept
          {report.conflicts.some((c) => c.kind === "edits") ? "; for edits this device's version is a snapshot" : ""}.
        </p>
      )}
      {originals.notUploaded > 0 && (
        <p>
          {originals.notUploaded} original {originals.notUploaded === 1 ? "file does" : "files do"} not fit your plan&apos;s cloud storage
          and stayed on this device only.
        </p>
      )}
      {originals.planStoresNone && <p className="text-dim">Your plan does not store original files in the cloud: they stay on this device.</p>}
      {errors > 0 && (
        <ul className="space-y-0.5 text-danger" role="alert">
          {report.errors.map((e, i) => (
            <li key={i}>
              {e.key === "*" ? KIND_TITLES[e.kind] : `A ${KIND_NAMES[e.kind]}`}: {e.message}
            </li>
          ))}
          <FileErrors errors={report.previews.errors} whole="Photo previews" one="A photo preview" many="photo previews" />
          <FileErrors errors={originals.errors} whole="Original files" one="An original file" many="original files" />
        </ul>
      )}
    </section>
  );
}
