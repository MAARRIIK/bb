# Observable review criteria

| Dimension | Inspect | Evidence and possible correction |
| --- | --- | --- |
| Composition | Alignment, grouping, scan path, whitespace, density, clipping and viewport fit | Name the misaligned region or fragmented group; regroup controls or align related edges. Inspect the whole screen. |
| Hierarchy | One clear next action, competing weights, heading order, critical content position | Identify equal-weight competing actions or buried content; make priorities visible. |
| Typography | Readable labels/body, consistent role scale, line length, wrapping, truncation | Cite the role and affected text; adjust a shared type role or available width. Avoid arbitrary size preferences. |
| Contrast | Text, borders, controls, selected/disabled/focus states on their backgrounds | Visual evidence indicates risk. A measured ratio needs actual colors, backdrop and method; no screenshot-only compliance claim. |
| States | Default, hover, focus, selected, disabled, loading, empty, error and success | State which are observed, missing or untested; specify recovery, feedback and keyboard checks where relevant. |
| Consistency | Repeated controls, spacing roles, radii, icons and semantic color | Cite inconsistent instances; use shared roles with explicit product purpose. |

Flag decoration that obscures useful content, nested cards that hide grouping, overlap
between text/icons/counters, unstable control dimensions, or images that fail to show the
product. A gradient or rounded corner alone is not a defect.

Use this finding format:

`ID | artifact + viewport/state + region | observation | inference (if any) | user impact |
severity | proposed correction | verification required`.

Example: "On the settings screenshot at 1280px, Save and Delete have the same emphasis;
this may make the routine next action harder to find. Reduce Delete's default visual
weight, retain its warning/confirmation behavior, then inspect both default and focus states."
