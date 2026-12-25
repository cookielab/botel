#include "progress.h"

int32_t bsqlite_poll_progress(uint64_t ctx) {
    bs_progress *hook = (bs_progress *)(uintptr_t)ctx;
    return hook->poll(hook->context);
}
