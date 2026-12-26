# Zooming the waterfall on large traces

When every span is expanded, the row number is the span index. After the first render, zooming and panning should neither build a list of all indices nor scan it for the selected span. Use the same mapping for keyboard navigation.

When a branch is collapsed, its row still stands in for a hidden selection. Expanding it restores the active row. Keep the same bars, row order and keyboard targets throughout.

Check the mounted waterfall with and without a selection on small traces and traces up to 250,000 spans. Compare repeated zoom times and rendered row counts, and test navigation and screen reader focus across collapse and expansion.
