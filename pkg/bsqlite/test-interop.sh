#!/usr/bin/env bash
# Let bsqlite and the original sqlite3 command line take turns on one database.
# Set SQLITE3 to a command line of SQLite 3.55.0 or newer with FTS5.
set -euo pipefail
cd "$(dirname "$0")"
sqlite=${SQLITE3:-sqlite3}
"$sqlite" --version
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
blood build --dev bsqlitecli.main -o "$tmp/bsqlite"
db=$tmp/t.db

check() {
    [ "$("$sqlite" "$db" 'PRAGMA integrity_check')" = ok ]
    "$sqlite" "$db" "INSERT INTO log_fts(log_fts, rank) VALUES('integrity-check', 1)"
    local query
    for query in "SELECT count(*), total(id), group_concat(DISTINCT level) FROM logs" \
        "SELECT count(*), sum(rowid) FROM log_fts WHERE log_fts MATCH 'target'" \
        "SELECT count(*), max(log_id) FROM attributes INDEXED BY attributes_value WHERE key = 'k1' AND substr(value, 1, 8) = 'value 3'" \
        "SELECT count(*), min(time), max(time) FROM logs INDEXED BY logs_errors WHERE level = 'ERROR'"; do
        # One after the other, because the bsqlite command line locks the database.
        "$sqlite" -separator '	' "$db" "$query" >"$tmp/expected"
        "$tmp/bsqlite" "$db" "$query" >"$tmp/actual"
        diff "$tmp/expected" "$tmp/actual" || { echo "$1: $query" >&2; exit 1; }
    done
    echo "ok: $1"
}
turn() { # PROGRAM NAME SQL
    "$1" "$db" "$3" >/dev/null
    check "$2"
}
insert() { # FROM TO
    echo "BEGIN;
        INSERT INTO logs(id, time, level, body) WITH RECURSIVE n(i) AS (VALUES($1) UNION ALL SELECT i + 1 FROM n WHERE i < $2)
            SELECT i, i * 1000, CASE WHEN i % 11 THEN 'INFO' ELSE 'ERROR' END, 'log ' || i || CASE WHEN i % 9 THEN ' plain' ELSE ' target' END || ' word' || (i * 7919 % 5000) FROM n;
        INSERT INTO attributes(log_id, key, value) SELECT id, 'k' || (id % 3), 'value ' || (id % 40) FROM logs WHERE id BETWEEN $1 AND $2;
        INSERT OR IGNORE INTO attributes(log_id, key, value) SELECT id, 'long', printf('%.*c', id % 3000, 'x') FROM logs WHERE id BETWEEN $1 AND $2 AND id % 50 = 0;
        INSERT INTO log_fts(rowid, body) SELECT id, body FROM logs WHERE id BETWEEN $1 AND $2;
        COMMIT;"
}

"$tmp/bsqlite" "$db" "PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL;" >/dev/null
turn "$tmp/bsqlite" "bsqlite creates the schema" "
    CREATE TABLE logs(id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, level TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX logs_time ON logs(time DESC, id DESC);
    CREATE INDEX logs_errors ON logs(time) WHERE level = 'ERROR';
    CREATE TABLE attributes(log_id INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(log_id, key));
    CREATE INDEX attributes_value ON attributes(key, substr(value, 1, 8), octet_length(value), log_id);
    CREATE VIRTUAL TABLE log_fts USING fts5(body, content='logs', content_rowid='id');
    CREATE TRIGGER logs_delete AFTER DELETE ON logs BEGIN INSERT INTO log_fts(log_fts, rowid, body) VALUES('delete', old.id, old.body); END;"
turn "$tmp/bsqlite" "bsqlite inserts" "$(insert 1 6000)"
turn "$sqlite" "sqlite3 inserts" "$(insert 6001 9000)"
retention="DELETE FROM attributes WHERE log_id IN (SELECT id FROM logs WHERE time < 3000000); DELETE FROM logs WHERE time < 3000000;"
turn "$tmp/bsqlite" "bsqlite deletes old rows" "$retention PRAGMA incremental_vacuum(200);"
turn "$tmp/bsqlite" "bsqlite reuses the space" "$(insert 9001 12000)"
turn "$sqlite" "sqlite3 rebuilds everything" "${retention//3000000/5000000} INSERT INTO log_fts(log_fts) VALUES('optimize'); REINDEX; ANALYZE; VACUUM;"
turn "$tmp/bsqlite" "bsqlite goes on" "$(insert 12001 13000) ${retention//3000000/7000000}"
turn "$tmp/bsqlite" "bsqlite merges" "INSERT INTO log_fts(log_fts, rank) VALUES('merge', -500);"
"$sqlite" "$db" .dump | "$sqlite" "$tmp/copy.db"
diff <("$sqlite" "$db" "SELECT * FROM logs; SELECT * FROM attributes") <("$sqlite" "$tmp/copy.db" "SELECT * FROM logs; SELECT * FROM attributes")
echo "ok: dump and load"
