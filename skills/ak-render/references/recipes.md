# Which starter for which job

`recipes` lists complete starter specs and `recipe <name>` returns one. Start
from the closest, replace every placeholder and sample row with real data,
delete the blocks you have no data for, then validate.

| Job | Recipe | Its theme |
| --- | --- | --- |
| System design review | `architecture-review` | `blueprint` |
| Baseline against candidate measurements | `benchmark-report` | `data-console` |
| Customer story with measured results | `case-study` | `product-studio` |
| KPI strip, charts and a service table | `dashboard` | `data-console` |
| Recommendation with options and trade-offs | `decision-memo` | `executive-report` |
| Phased plan with tasks and risks | `implementation-plan` | `swiss-clean` |
| Postmortem | `incident-report` | `executive-report` |
| Front page of stories | `newspaper` | `newspaper` |
| Launch or landing page | `product-showcase` | `product-studio` |
| What shipped in a release | `release-recap` | `editorial` |
| Findings, method and references | `research-report` | `research-notebook` |

Two page kinds need no spec at all. `compose` with intent `investment-report`
or `news-digest` takes typed content and builds the page; get the content
schema first (`describe` with the intent, or `compose intents`). Keep the
emitted spec if you will edit the page later.

No recipe fits? Choose blocks with `search-catalog` and `describe` only those.
