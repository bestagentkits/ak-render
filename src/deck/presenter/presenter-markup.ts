/** The presenter console's markup. The runtime fills the words in. */

const button = (name: string, label: string, key: string, extra = ''): string =>
  `<button type="button" data-apv="${name}" title="${label} (${key})"${extra}>${label}<kbd aria-hidden="true">${key}</kbd></button>`;
const toggle = ' aria-pressed="false"';

export const PRESENTER_MARKUP = [
  '<header class="apv-top">',
  '<h1 data-apv-title></h1>',
  '<dl>',
  '<div><dt>Clock</dt><dd data-apv-clock>--:--</dd></div>',
  '<div class="apv-big"><dt>Elapsed</dt><dd data-apv-elapsed>0:00</dd></div>',
  '<div class="apv-big"><dt>Remaining</dt><dd data-apv-remaining>–</dd></div>',
  '<div><dt><label for="apv-length">Talk length (min)</label></dt><dd><input id="apv-length" type="number" min="1" max="600" inputmode="numeric" placeholder="set"></dd></div>',
  '<div><dt>Slide</dt><dd data-apv-count></dd></div>',
  '</dl>',
  '</header>',
  '<ul class="apv-warnings" data-apv-warnings></ul>',
  '<p class="apv-sr" data-apv-announce aria-live="polite"></p>',
  '<main class="apv-main">',
  '<section class="apv-stage" aria-label="Current slide">',
  '<div class="apv-screen" data-apv-screen="current"><iframe title="Current slide" tabindex="-1"></iframe>',
  '<svg class="apv-ink" viewBox="0 0 1280 720" aria-hidden="true"></svg>',
  '<p class="apv-black" hidden>Audience screen is black</p></div>',
  '<div class="apv-tools" role="toolbar" aria-label="Presenter controls">',
  `<span>${button('prev', 'Back', '←')}${button('next', 'Next', '→')}</span>`,
  `<span>${button('timer', 'Start', 'K')}${button('reset', 'Reset', 'R')}${button('save', 'Save timing', 'V')}</span>`,
  `<span>${button('laser', 'Laser', 'L', toggle)}${button('draw', 'Draw', 'D', toggle)}${button('clear', 'Clear ink', 'C')}</span>`,
  `<span>${button('blackout', 'Black screen', 'B', toggle)}${button('solo', 'Slides here', 'S', toggle)}${button('audience', 'Audience window', 'W', ' class="apv-primary"')}</span>`,
  '</div>',
  '<p class="apv-status" data-apv-status role="status"></p>',
  '</section>',
  '<aside class="apv-side">',
  '<section aria-label="Next"><h2>Next</h2>',
  '<div class="apv-screen apv-next" data-apv-screen="next"><iframe title="Next slide" tabindex="-1"></iframe></div>',
  '<p data-apv-cue></p></section>',
  '<section class="apv-notes" aria-label="Speaker notes"><h2>Notes <span data-apv-slide-time></span></h2><div data-apv-notes tabindex="0" dir="auto"></div></section>',
  '<nav class="apv-picker" aria-label="Slides"><h2>Slides</h2><ol data-apv-picker></ol></nav>',
  '</aside>',
  '</main>',
].join('');
