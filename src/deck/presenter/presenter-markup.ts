/** The presenter console's markup. The runtime fills the words in. */

import type { Chrome, ChromeKey } from '../../render/chrome-strings.js';

const button = (name: string, label: string, key: string, extra = ''): string =>
  `<button type="button" data-apv="${name}" title="${label} (${key})"${extra}>${label}<kbd aria-hidden="true">${key}</kbd></button>`;
const toggle = ' aria-pressed="false"';

export function presenterMarkup(chrome: Chrome): string {
  const term = (word: ChromeKey, mark: string, value = '', big = false): string =>
    `<div${big ? ' class="apv-big"' : ''}><dt>${chrome(word)}</dt><dd ${mark}>${value}</dd></div>`;
  return [
    '<header class="apv-top">',
    '<h1 data-apv-title></h1>',
    '<dl>',
    term('Clock', 'data-apv-clock', '--:--'),
    term('Elapsed', 'data-apv-elapsed', '0:00', true),
    term('Remaining', 'data-apv-remaining', '–', true),
    `<div><dt><label for="apv-length">${chrome('Talk length (min)')}</label></dt><dd><input id="apv-length" type="number" min="1" max="600" inputmode="numeric" placeholder="${chrome('set')}"></dd></div>`,
    term('Slide', 'data-apv-count'),
    '</dl>',
    '</header>',
    '<ul class="apv-warnings" data-apv-warnings></ul>',
    '<p class="apv-sr" data-apv-announce aria-live="polite"></p>',
    '<main class="apv-main">',
    `<section class="apv-stage" aria-label="${chrome('Current slide')}">`,
    `<div class="apv-screen" data-apv-screen="current"><iframe title="${chrome('Current slide')}" tabindex="-1"></iframe>`,
    '<svg class="apv-ink" viewBox="0 0 1280 720" aria-hidden="true"></svg>',
    `<p class="apv-black" hidden>${chrome('Audience screen is black')}</p></div>`,
    `<div class="apv-tools" role="toolbar" aria-label="${chrome('Presenter controls')}">`,
    `<span>${button('prev', chrome('Back'), '←')}${button('next', chrome('Next'), '→')}</span>`,
    `<span>${button('timer', chrome('Start'), 'K')}${button('reset', chrome('Reset'), 'R')}${button('save', chrome('Save timing'), 'V')}</span>`,
    `<span>${button('laser', chrome('Laser'), 'L', toggle)}${button('draw', chrome('Draw'), 'D', toggle)}${button('clear', chrome('Clear ink'), 'C')}</span>`,
    `<span>${button('blackout', chrome('Black screen'), 'B', toggle)}${button('solo', chrome('Slides here'), 'S', toggle)}${button('audience', chrome('Audience window'), 'W', ' class="apv-primary"')}</span>`,
    '</div>',
    '<p class="apv-status" data-apv-status role="status"></p>',
    '</section>',
    '<aside class="apv-side">',
    `<section aria-label="${chrome('Next')}"><h2>${chrome('Next')}</h2>`,
    `<div class="apv-screen apv-next" data-apv-screen="next"><iframe title="${chrome('Next slide')}" tabindex="-1"></iframe></div>`,
    '<p data-apv-cue></p></section>',
    `<section class="apv-notes" aria-label="${chrome('Speaker notes')}"><h2>${chrome('Notes')} <span data-apv-slide-time></span></h2><div data-apv-notes tabindex="0" dir="auto"></div></section>`,
    `<nav class="apv-picker" aria-label="${chrome('Slides')}"><h2>${chrome('Slides')}</h2><ol data-apv-picker></ol></nav>`,
    '</aside>',
    '</main>',
  ].join('');
}
