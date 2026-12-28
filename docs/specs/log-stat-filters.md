# Attribute filters on small log selections

When the column filters leave fewer than 1,024 logs, check common attributes
by log ID and key. Keep the existing attribute index search for a single rare
key and for larger selections. Share the selection check with attribute
grouping. These checks choose the query and never limit the count.

Keep all predicates on the same log, including body and time. Preserve exact
and substring matching, resource overrides, ordering and the severity chosen
for ties containing a NUL. Compare HTTP responses around the cutoff and
measure latency, CPU and peak memory for sparse and broad selections.
