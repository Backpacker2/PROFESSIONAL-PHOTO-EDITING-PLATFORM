/**
 * Temporary landing page until the application shell (Phase 1) replaces it.
 * Kept deliberately minimal: it only states what exists so far.
 */
export default function Home() {
  return (
    <main className="flex h-full items-center justify-center p-8">
      <div className="max-w-md space-y-3 text-center">
        <h1 className="text-lg font-semibold tracking-wide">PHOTO EDITING PLATFORM</h1>
        <p className="text-dim">
          The processing engine is in place; the editing interface is being built. See docs/TODO.md for the current
          status.
        </p>
      </div>
    </main>
  );
}
