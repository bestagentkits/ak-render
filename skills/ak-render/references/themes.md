# Choosing a theme

Pick by the page's job and reader, not by colour taste. Set it with
`theme: { preset: <name> }`, or override it for one compile with the theme
option. `themes` lists what this compiler has; use only a name it lists.

| The page is | Preset |
| --- | --- |
| A plan, explainer, essay or recap (the default) | `editorial` |
| A report or decision memo for leadership | `executive-report` |
| A dashboard, monitoring view or test results | `data-console` |
| An incident, log or CLI-heavy write-up | `terminal-mono` |
| Architecture, system design or a spec | `blueprint` |
| Research, benchmarks or an evidence report | `research-notebook` |
| A proposal, comparison or documentation | `swiss-clean` |
| A status update or roadmap | `warm-signal` |
| A product page or launch | `product-studio` |
| Personal notes, a retrospective or a guide | `paper-ink` |
| A news digest or newsletter | `newspaper` |
| An announcement or opinion piece with a print feel | `crimson-press` |

- Every preset has a light and a dark scheme. The reader's system picks one,
  so don't choose a preset for its dark look alone.
- `newspaper` has no motion.
- `terminal-mono` is monospace throughout, which tires on long prose.
- A project or user preset in the listing was written by the owner. Prefer it
  when the user names their brand or team style.
- Don't try to restyle a page. There is no field for CSS; a different preset
  is the only change of look.
