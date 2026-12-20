/**
 * Attachment row: a type badge, the file name with its type and size, and a
 * download arrow. Token-driven; emitted only on a page with an attachment.
 */

import { TRANSITION, UNIT } from '../../render/style-units.js';

export const ATTACHMENT_CSS = `.ak-attachment{margin:0;display:flex;flex-direction:column;gap:${UNIT(1)}}
.ak-attachment-link{display:flex;align-items:center;gap:${UNIT(1.75)};padding:${UNIT(1.5)} ${UNIT(2)};min-height:44px;border:var(--ak-border-width) solid var(--ak-color-border);border-radius:var(--ak-radius-medium);background:var(--ak-color-surface);color:var(--ak-color-text);text-decoration:none;box-shadow:var(--ak-elevation-card);${TRANSITION}}
.ak-attachment-link:hover{border-color:color-mix(in srgb,var(--ak-color-accent) 45%,var(--ak-color-border));background:color-mix(in srgb,var(--ak-color-accent) 4%,var(--ak-color-surface))}
.ak-attachment-link:focus-visible{outline:2px solid var(--ak-color-accent);outline-offset:2px}
.ak-attachment-badge{flex:none;display:grid;place-items:center;width:3rem;height:3.4rem;border-radius:var(--ak-radius-small);background:var(--ak-tint);border:var(--ak-border-width) solid color-mix(in srgb,var(--ak-color-accent) 24%,var(--ak-color-border));color:var(--ak-color-accent);font-family:var(--ak-font-mono);font-size:.68rem;font-weight:600;letter-spacing:.06em}
.ak-attachment-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:.2em}
.ak-attachment-name{font-weight:600;overflow-wrap:anywhere}
.ak-attachment-meta{font-family:var(--ak-font-mono);font-size:.75rem;letter-spacing:.03em;color:var(--ak-color-text-muted)}
.ak-attachment-arrow{flex:none;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;color:var(--ak-color-text-muted)}
.ak-attachment-link:hover .ak-attachment-arrow{color:var(--ak-color-accent)}
@media print{.ak-attachment-link{box-shadow:none}.ak-attachment-arrow{display:none}}`;
