# Charts

One `chart` block, chosen by `kind`. `describe` with `type: chart` lists every
prop.

## Inline numbers

`labels` names the categories and `series` is a list of `{label, values}`, one
value per label. It is `label`, not `name`, and `values` holds numbers, not
quoted text.

```yaml
version: 1
meta: { title: Pipeline }
blocks:
  - type: chart
    kind: funnel
    title: Trial funnel
    labels: [Visit, Trial, Paid]
    series: [{ label: Users, values: [1000, 240, 60] }]
  - type: chart
    kind: waterfall
    title: Revenue bridge
    labels: [Start, Churn, Upsell]
    series: [{ label: USD thousands, values: [100, -12, 20] }]
```

## Which kind

| The question | `kind` | Note |
| --- | --- | --- |
| Compare categories | `bar` | |
| Change over time | `line`, `area`, `sparkline` | |
| Parts of each category | `stacked-bar`, `stacked-bar-100` | several series |
| Parts of one whole | `pie`, `donut`, `treemap` | treemap: at most 40 cells, none negative |
| Steps up and down to a total | `waterfall` | values are changes; a Total bar is added |
| Drop-off between stages | `funnel` | list stages in order |
| One value on a scale | `gauge` | exactly one value, 0 to 100 unless `value.min`/`value.max`; takes `target` |
| Completion per item | `progress` | |
| Two measures against each other | `scatter` | bound rows only |
| Intensity over two categories | `heatmap` | bound rows only |
| Spread of one measure | `histogram` | takes `bins` |

`pie`, `donut`, `progress`, `waterfall`, `funnel`, `gauge`, `treemap` and
`histogram` draw one series; extra ones are ignored with a warning.

## Bound rows

Put rows in `datasets`, name them with `dataRef`, and say which field goes
where. Don't write `labels` or inline `series` then.

```yaml
version: 1
meta: { title: Deals }
datasets:
  deals:
    - { month: Jan, team: North, size: 3, won: 2 }
    - { month: Jan, team: South, size: 5, won: 3 }
    - { month: Feb, team: North, size: 4, won: 1 }
    - { month: Feb, team: South, size: 8, won: 5 }
blocks:
  - type: chart
    kind: bar
    dataRef: deals
    x: { field: month }
    y: { field: won, label: Deals won }
    series: { field: team }
  - type: chart
    kind: scatter
    dataRef: deals
    x: { field: size }
    y: { field: won }
  - type: chart
    kind: heatmap
    dataRef: deals
    x: { field: month }
    y: { field: team }
    value: { field: won }
```

`pie`, `donut`, `progress`, `funnel`, `gauge` and `treemap` take their size
from `value.field`. `x`, `y` and `value` also take `format` (`percent` reads 87
as 87%), `unit`, `currency` and `decimals`.

## In a slide deck

A deck does not take the page `chart` block. It has its own chart object with
different names: see [decks](decks.md).
