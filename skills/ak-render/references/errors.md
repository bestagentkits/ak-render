# Common validation mistakes

A diagnostic has a `code`, a JSON `path` and a message. Fix all of them by path
in one edit, then validate again. For an unknown prop, `details.allowed` lists
the valid ones. `repair` applies only the fixes that are safe; with
suggestions on, `validate` also returns the ambiguous ones for you to choose.

| Mistake | Fix |
| --- | --- |
| `theme: editorial` | `theme: { preset: editorial }` |
| `meta.date`, `meta.author` or `meta.subtitle` | `meta` takes `title`, `description`, `locale`, `slug`. Put a date or byline in a block, such as the `hero` eyebrow. |
| A block with `name:`, `kind:` or `component:` for its type | `type:` |
| A guessed block type such as `heroo` or `kpi-card` | Run `search-catalog`, then `describe` the hit. |
| A guessed prop such as `titl` or `chartType` | `describe` the type with `compact`; a chart's type prop is `kind`. |
| A bare number where a string is expected, such as `value: 3` in `kpi` | Quote it: `value: "3"`. Dataset rows keep real numbers. |
| `x: month` on a chart | `x: { field: month }`, the same for `y` and `value`. |
| `columns: [a, b]` on `data-table` | `columns: [{ key: a }, { key: b }]`, with rows from `dataRef` or `data`, not `rows`. |
| `dataRef: sales` with no such dataset | Add top-level `datasets: { sales: [...] }`. |
| `rawHTML`, `script`, `iframe`, `style` or `css` | Delete it. No block accepts markup; choose the block that means what you wanted. |
| A YAML parse error | Check the line and column: list indentation, and quote text that holds `: ` or starts with `{`, `[`, `*`, `&` or a backtick. |
| A warning that the text reads as Vietnamese | Set `meta.locale: vi` (`content.locale` in `compose`). |
| `ui/broken-anchor` on a `#name` link | Point it at a section (`id: name` on a `section`, not another block), or remove the link. |
| A remote image or video shows a fallback | Keep it local, or with the user's consent add `policy: { network: { allow: [images] } }`. |
