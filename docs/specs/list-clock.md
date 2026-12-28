# Relative times in hidden lists

Keep the immediate first tick and one-second updates while AI calls, Errors
and Traces are visible, even offline or after a failed refresh. When a tick
falls due in a hidden tab, wait for visibility. On return, read the current
time once and resume the usual cadence. Release the listener on return or
navigation. Leave polling, formatting and row layout unchanged.

Check repeated switches and cancellation with TestClock. Compare production
Chromium CPU time, DOM mutations and requests on small and full lists at
native speed and 4× slowdown. Check fresh, old and mixed rows, running traces,
reconnection and desktop and mobile screenshots.
