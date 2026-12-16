#!/usr/bin/env bash
# Checks for secrets and personal data before a push (docs/WORKING_METHOD.md, step 6).
#
#   scripts/check-secrets.sh            # commits not on the remote branch yet + staged and unstaged changes
#
# Run it after `git add` (untracked files are not scanned).
#   scripts/check-secrets.sh --all      # the whole history
#
# Uses gitleaks (https://github.com/gitleaks/gitleaks, MIT). Install it with
#   go install github.com/zricethezav/gitleaks/v8@v8.30.1
# Exits non-zero when something is found.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

if ! command -v gitleaks >/dev/null; then
  echo "gitleaks is not installed (see the header of this script)." >&2
  exit 2
fi

branch=$(git rev-parse --abbrev-ref HEAD)
if [[ "${1:-}" == "--all" ]] || ! git rev-parse --verify -q "origin/$branch" >/dev/null; then
  range=""
else
  range="origin/$branch..HEAD"
fi

status=0
echo "gitleaks: commits ${range:-(all)}"
gitleaks git --no-banner --redact ${range:+--log-opts="$range"} . || status=1
echo "gitleaks: uncommitted changes"
gitleaks git --no-banner --redact --pre-commit . || status=1
gitleaks git --no-banner --redact --pre-commit --staged . || status=1

# E-mail addresses in added lines (personal data). Commit trailers use noreply addresses.
diff_base=${range%%..*}
emails=$( { [[ -n "$diff_base" ]] && git diff "$diff_base" -- . ':!package-lock.json' ':!native/Cargo.lock' ':!native/crates/libraw-sys/vendor'; git diff HEAD -- . ':!package-lock.json' ':!native/Cargo.lock' ':!native/crates/libraw-sys/vendor'; } \
  | grep -E '^\+' | grep -oE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' \
  | grep -vE '@(anthropic\.com|example\.(com|org)|users\.noreply\.github\.com)$|^noreply@' \
  | grep -vE '@[0-9]x\.(png|jpe?g|webp)$' | sort -u || true)  # not e-mail: retina image names (icon@2x.png)
if [[ -n "$emails" ]]; then
  echo "E-mail addresses in the changes (check they are meant to be public):"
  echo "$emails"
  status=1
fi

if [[ $status -eq 0 ]]; then echo "No secrets or personal data found."; fi
exit $status
