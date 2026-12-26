/* Compile against the built shim. Each operation must stop in its first step. */
#include "sqlite3.h"
#include <assert.h>
#include <stdio.h>

static int stop(void *arg) {
    return --*(int *)arg == 0;
}

static int interrupt(void *arg) {
    sqlite3_interrupt(arg);
    return 0;
}

static void cancelled(sqlite3 *db, const char *sql, int limit) {
    sqlite3_stmt *st = NULL;
    assert(sqlite3_prepare_v2(db, sql, -1, &st, NULL) == SQLITE_OK);
    if (limit) sqlite3_progress_handler(db, 1, stop, &limit);
    else sqlite3_progress_handler(db, 16, interrupt, db);
    int rc = sqlite3_step(st);
    if (rc != SQLITE_INTERRUPT)
        fprintf(stderr, "%s returned %d (%s), remaining %d\n", sql, rc, sqlite3_errmsg(db), limit);
    assert(rc == SQLITE_INTERRUPT);
    sqlite3_progress_handler(db, 0, NULL, NULL);
    sqlite3_finalize(st);
    assert(sqlite3_exec(db, "SELECT 1", NULL, NULL, NULL) == SQLITE_OK);
}

int main(void) {
    sqlite3 *db = NULL;
    assert(sqlite3_open(":memory:", &db) == SQLITE_OK);
    assert(sqlite3_exec(db, "CREATE TABLE t(x INTEGER);"
        "INSERT INTO t WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<4096) SELECT i FROM n;"
        "CREATE VIRTUAL TABLE f USING fts5(body);"
        "INSERT INTO f(rowid,body) SELECT x,'cookie' FROM t", NULL, NULL, NULL) == SQLITE_OK);
    cancelled(db, "SELECT sum(x) FROM t", 3);
    cancelled(db, "SELECT x FROM t ORDER BY x%7", 4200);
    cancelled(db, "SELECT count(*) FROM f WHERE f MATCH 'cookie'", 64);
    cancelled(db, "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT sum(i) FROM n", 0);
    assert(sqlite3_close(db) == SQLITE_OK);
}
