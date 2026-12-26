#!/usr/bin/env bash
# Run the unchanged Botel store suite against a temporary copy of the sqlite package.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
BLOOD=$(mise which blood)
export BLOOD
compat=$PWD/bsqlite/pkg/bsqlite/compat
mkdir -p "$tmp/pkg/sqlite/lib"
cp -R workspace.blood package.blood package.lock src bench "$tmp/"
cp pkg/sqlite/*.blood "$tmp/pkg/sqlite/"
# Replace only the native linkage in the temporary package. The vendor
# directory is absent, so a changed manifest cannot silently test SQLite.
sed '/common: Link {/,/^        }/c\
        common: Link { libs: ["botel_sqlite3", "m"], lib_dirs: ["lib"] }
' pkg/sqlite/package.blood > "$tmp/pkg/sqlite/package.blood"

case $(uname -s) in
    Linux)
        lib="$tmp/pkg/sqlite/lib/libbotel_sqlite3.so"
        ln -s "$lib" "$tmp/libsqlite3.so.0"
        export LD_LIBRARY_PATH="$tmp${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
        ;;
    Darwin)
        lib="$tmp/pkg/sqlite/lib/libbotel_sqlite3.dylib"
        ln -s "$lib" "$tmp/libsqlite3.0.dylib"
        export DYLD_LIBRARY_PATH="$tmp${DYLD_LIBRARY_PATH:+:$DYLD_LIBRARY_PATH}"
        ;;
    *) echo 'This test requires Linux or macOS' >&2; exit 1 ;;
esac
sh "$compat/build.sh" "$lib"
clang "$compat/test_progress.c" "$lib" -o "$tmp/progress"
"$tmp/progress"
cd "$tmp"
"$BLOOD" pkg fetch
"$BLOOD" test src/store
