#!/usr/bin/env bash
# Replaces vendor/LibRaw with the LibRaw sources of one upstream commit.
#
#   ./update-libraw.sh <commit>
#
# Keeps only what the build needs: the public and internal headers, the library sources listed
# in upstream's Makefile.am, and the licence files. Prints the SHA-256 of the commit's
# `git archive` tarball; record it with the commit in README.md.
set -euo pipefail
COMMIT="${1:?usage: $0 <commit>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git clone --quiet --filter=blob:none --no-checkout https://github.com/LibRaw/LibRaw.git "$WORK/repo"
git -C "$WORK/repo" archive --format=tar --prefix=LibRaw/ "$COMMIT" > "$WORK/libraw.tar"
echo "commit  $(git -C "$WORK/repo" rev-parse "$COMMIT^{commit}")"
echo "sha256  $(sha256sum "$WORK/libraw.tar" | cut -d' ' -f1)  (git archive --format=tar --prefix=LibRaw/)"
tar -xf "$WORK/libraw.tar" -C "$WORK"
SRC="$WORK/LibRaw"

# Library sources exactly as upstream's autotools build lists them.
SOURCES=$(sed -n '/^lib_libraw_a_SOURCES/,/^$/p' "$SRC/Makefile.am" | tr -s ' \t\\' '\n' | grep '\.cpp$')

DEST="$HERE/vendor/LibRaw"
rm -rf "$DEST"
mkdir -p "$DEST"
cd "$SRC"
cp --parents COPYRIGHT LICENSE.CDDL LICENSE.LGPL libraw/*.h internal/*.h $SOURCES "$DEST/"
echo "vendored $(echo "$SOURCES" | wc -l) sources into $DEST"
