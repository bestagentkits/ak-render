# Preview a Canvas prototype

Connect layers in a local [design file](design-files.md) and give someone a single
HTML file they can open offline. This optional P4 command creates a new file. It
does not change the design, launch a server, publish the preview or add a player to
ordinary pages, Studio or frame exports.

## Try the guest flow

Run this from the repository root with the built CLI.

```sh
node dist/cli.js canvas prototype fixtures/canvas/prototype/fieldnotes.akdesign \
  --frame login --out fieldnotes.html
```

Open `fieldnotes.html`. Choose **Log in as guest**, **Log out**, then **Log out**
in the dialog. You return to the first screen. **Stay on the trail** dismisses
the dialog without leaving the route. The [sample](../fixtures/canvas/prototype/fieldnotes.akdesign)
uses native shapes, paths, a shared landscape component and bundled type. There is
no account, form, tracking or data storage.

- Use **Hotspots** to see where you can act. Tab visits the links. Enter and
  Space follow them. Hover responds to mouse movement. A tap or key works too.
- **Back** and Backspace return to the previous screen. Escape, clicking outside or
  **Close overlay** dismisses the dialog and returns focus to its opener. **Restart**
  clears history. The player keeps the last 64 steps in memory.
- System reduced motion disables all transitions. Without JavaScript the screens
  and numbered route links appear in reading order. Printing shows each screen
  and its destinations, including those behind a dialog.
- Pass `--dry-run --json` with the same input and a new output path to see screen
  IDs, action counts, warnings and size without writing. Existing paths are refused.

## Author a route

Put a `links` array on the layer that acts as the button in the native JSON, or
use a design `set` command. For example, the guest screen opens a dialog from its
logout button.

```json
{
  "type": "set",
  "id": "leave",
  "props": {
    "links": [{
      "on": "click",
      "to": "logout",
      "action": "overlay",
      "transition": "dissolve",
      "label": "Log out"
    }]
  }
}
```

| Field | Meaning |
| --- | --- |
| `on` | `click` or `hover`. Both allow keyboard and touch activation. |
| `to` | Required native ID of a visible top-level artboard or frame. It also supplies a static destination for Back and Close. |
| `action` | `navigate` by default, `overlay`, `back` or `close`. Back closes a dialog first. When there is no history or dialog to act on, the link goes to `to`. |
| `transition` | `instant` by default, `dissolve`, `slide-left` or `slide-right`. Moving effects run for 230 ms when allowed. |
| `label` | Public accessible name, up to 96 characters. Omit it for a numbered destination or a Back or Close label. |

Old `on` and `to` pairs still work. The additional fields are optional in version
1. Use a current editor for new fields. Navigation can loop. Only token and
component dependencies participate in the acyclic dependency graph.

A content lock protects the entire route. A motion lock also protects the trigger,
destination, action and transition of a moving route. Labels alone remain content.
Resetting content restores the whole link through the same locks. Motion reset
works on the layer's motion property. Instance overrides cannot set links.
[Agent grants](canvas-agent.md), including task branches, can allow content edits
but never motion. The final expanded scene is checked for indirect changes too.

## Before sharing

The output contains the rendered SVG, fonts, images and public labels on **all
reachable screens**, including destinations used only as fallbacks. Treat those
assets and all visible layers as public. Check permission to distribute the fonts
and images. Overlapping layers and partially clipped artwork can still expose
the entire original content in the SVG. Remove sensitive content before export.
Ordinary text hyperlinks become plain text here. The player uses only local
fragment destinations, a fixed script with a content hash, and no network access.
Keep the source file for edits.

Use one trigger per visible layer and avoid overlapping hotspots. A hotspot
covers the layer's rectangular box, including its rotation. Keep it inside
the screen and any clipping ancestors. Hidden layers do not create hotspots.
A dialog opens centered and replaces any open dialog. The command refuses
missing or hidden screens, ambiguous triggers, clipped hotspots, unsupported
widgets, cropped images and images with metadata. Limits are 24 reachable
screens, 256 actions and 32 MiB. Review any warnings before sharing.

Each layer's paint bounds must have positive area inside the viewport and
all ancestor clips together. Touching an edge does not count. The check
follows rotations and flips through nested frames. A text run's estimated ink
bounds and a hotspot's entire box must fit. Near a rounded corner the check
uses straight segments inside the curve, so it can reject a close fit. Move
the layer inward if needed. These checks use bounds and cannot determine
which pixels are covered by other layers.

The [offline .fig experiment](../experiments/canvas-openpencil/exchange/README.md#prototype-probe)
checks a small subset of interaction records on licensed fixtures. Desktop
playback, clipboard and general .fig exchange remain unverified and unavailable
in the product.
