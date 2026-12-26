#!/usr/bin/env bash
# Compare the executable examples in the work order with Botel's pinned SQLite.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
clang -DSQLITE_ENABLE_FTS5 -DSQLITE_DQS=0 -DSQLITE_OMIT_LOAD_EXTENSION \
    ../pkg/sqlite/vendor/sqlite3.c pkg/bsqlite/oracle/rows.c -lm -o "$tmp/rows"
blood build --dev bsqlitecli.main -o "$tmp/bsqlite"

awk -v dir="$tmp" '
    /^```sql (fixture|alone|each)$/ { kind = $2; next }
    !kind { next }
    kind == "fixture" && $0 !~ /^```/ { fixture = fixture $0 ORS; next }
    /^```/ || !NF {
        if (sql) {
            file = dir "/" ++n ".sql"
            printf "%s%s", (kind == "each" ? fixture : ""), sql > file
            close(file)
            sql = ""
        }
        if (NF) kind = ""
        next
    }
    { sql = sql $0 ORS }
' ../docs/research/bsqlite-gaps.md
cases=("$tmp"/*.sql)
for sql in "${cases[@]}"; do
    "$tmp/rows" "$(cat "$sql")" >"$tmp/expected"
    "$tmp/bsqlite" :memory: <"$sql" >"$tmp/actual"
    diff -u "$tmp/expected" "$tmp/actual" || { cat "$sql" >&2; exit 1; }
done
echo "Matched SQLite on ${#cases[@]} SQL examples."
