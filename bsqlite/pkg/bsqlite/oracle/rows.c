/* The gap examples use sqlite3's tab-separated output and empty NULL fields. */
#include "../compat/sqlite3.h"
#include <stdio.h>

static int row(void *unused, int count, char **values, char **names) {
    for (int i = 0; i < count; ++i) {
        if (i) putchar('\t');
        if (values[i]) fputs(values[i], stdout);
    }
    putchar('\n');
    return 0;
}

int main(int argc, char **argv) {
    sqlite3 *db = NULL;
    if (argc != 2 || sqlite3_open(":memory:", &db) != SQLITE_OK) return 1;
    int rc = sqlite3_exec(db, argv[1], row, NULL, NULL);
    if (rc != SQLITE_OK) fprintf(stderr, "%s\n%s\n", sqlite3_errmsg(db), argv[1]);
    sqlite3_close(db);
    return rc != SQLITE_OK;
}
