# Refreshing grouped metric charts

Spend less time comparing large series when a chart refreshes. Validate the
whole response and treat each decoded metric as a new snapshot. Keep all
100 candidate groups so changing the view can rank them again locally.

Check manual refreshes with identical points and a moving end time, automatic
polls with a sliding window, and the next poll after new points arrive.
Compare small and large charts, including the first load, on native and
throttled Chromium. Keep labels, colors and values intact through a failed
request and show the next successful answer.
