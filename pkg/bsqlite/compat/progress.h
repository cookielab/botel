#ifndef BSQLITE_PROGRESS_H
#define BSQLITE_PROGRESS_H
#include <stdint.h>

typedef struct {
    int (*poll)(void *);
    void *context;
} bs_progress;

int32_t bsqlite_poll_progress(uint64_t ctx);
#endif
