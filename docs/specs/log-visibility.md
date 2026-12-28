# Waiting for a visible Logs page

When a poll comes due in a hidden tab, keep one visibility listener until
the tab returns or the wait is cancelled. Release it in both cases. A
visible poll needs no listener.

Check that each return fetches the latest logs once, even after several
missed polls. Leaving Logs while hidden must cancel the wait. Keep the
existing polling intervals, pagination, stale answers and recovery after
a failed refresh or reconnect. Compare live listeners and Chromium heap
after repeated returns and after navigating away.
