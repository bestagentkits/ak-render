/**
 * The deck's side of `theme.recipes.skin`: what makes each skin's slides look
 * like its pages. Only the chosen skin is written, and `none` writes nothing.
 *
 * Every rule keeps three promises, so that the text fit stays true and words
 * stay readable:
 * - it never changes what a line measures (no new face, size, weight above 700,
 *   wider tracking or letter case), only colour, ornament and position;
 * - ornament stays in the margins around the 80 to 1200 content column, or
 *   behind it as a faint wash;
 * - it restyles plain slides only. A filled or tinted slide is the author's
 *   choice of colour and keeps the neutral treatment.
 */

export interface DeckSkinCss {
  /** Rules for the 16:9 stage, on screen and on paper. */
  stage: string;
  /** Rules for the reflowed phone column. */
  phone: string;
}

/** A frame whose background is the author's default, not a fill. */
const PLAIN = ':is(.ak-bg-background,.ak-bg-surface)';
const STAGE = `.ak-frame${PLAIN} .ak-stage`;
const DECOR = `${STAGE}>.ak-decor`;

const tint = (amount: number, token = 'accent', over = 'transparent'): string =>
  `color-mix(in srgb,var(--ak-color-${token}) ${amount}%,${over})`;
const ACCENT = 'var(--ak-color-accent)';
const ON_ACCENT = 'var(--ak-color-accent-contrast)';
const TEXT = 'var(--ak-color-text)';
const BG = 'var(--ak-color-background)';
const SURFACE = 'var(--ak-color-surface)';
/** The word colour of accent, mixed toward text so small labels still read. */
const ACCENT_INK = 'var(--ak-deck-accent-text)';

const on = (layout: string, rest = ''): string =>
  `.ak-l-${layout} ${STAGE}${rest === '' ? '' : ` ${rest}`}`;
/** Slides with a title above their content, the only ones with a running head. */
const BODY_LAYOUTS = `.ak-slide:is(.ak-l-agenda,.ak-l-title-content,.ak-l-comparison,.ak-l-kpi,.ak-l-chart,.ak-l-architecture,.ak-l-process,.ak-l-roadmap)`;
const body = (rest: string): string => `${BODY_LAYOUTS} ${STAGE} ${rest}`;
const bodyDecor = (pseudo: string): string => `${BODY_LAYOUTS} ${DECOR}${pseudo}`;
const every = (pseudo: string): string => `.ak-slide:not(.ak-l-image-story) ${DECOR}${pseudo}`;

/*
 * A panel is what a layout draws around a column: comparison cards, roadmap
 * phases and process steps. A skin gives all three one material.
 */
const COMPARE = on('comparison', ':is(.ak-slot-left,.ak-slot-right).ak-obj-text::before');
const COMPARE_LEAD = on('comparison', '.ak-slot-right.ak-obj-text::before');
const STEP = on('process', '.ak-slot-steps.ak-obj-text');
const STEP_NO = `${STEP}::before`;
const PHASE = on('roadmap', '.ak-slot-phases.ak-obj-text');
const METRIC = on('kpi', '.ak-slot-metrics');
const METRIC_RULE = `${METRIC}::after`;
const AGENDA_NO = on('agenda', '.ak-slot-body li::before');
const AGENDA_ROW = on('agenda', '.ak-slot-body li:not(:last-child)');
const TABLE = `${STAGE} .ak-obj-table`;
const TITLE = `${STAGE} .ak-slot-title h2`;
const KICKER = `${STAGE} .ak-slot-kicker p`;

/*
 * A step or phase is the text box itself, so its frame is drawn inside it: a
 * border would take width from words that were measured without one.
 */
const framed = (declarations: string): string =>
  declarations.replace(/(^|;)border:(\d+px) ([^;]+)/gu, '$1outline:$2 $3;outline-offset:-$2');
/** Comparison cards, process steps and roadmap phases in one material. */
const panels = (declarations: string): string =>
  `${COMPARE}{${declarations}}${STEP},${PHASE}{${framed(declarations)}}`;

/*
 * Centring moves words only where the author left the default side, and keeps
 * the total padding, so every line breaks where it was measured to.
 */
const centred = (layouts: readonly string[], slots = ''): string => {
  const at = layouts
    .map((layout) => on(layout, `${slots}.ak-obj-text.ak-at-edge:not(.ak-aligned)`))
    .join(',');
  const words = layouts
    .map((layout) => on(layout, `${slots}.ak-obj-text.ak-at-edge:not(.ak-aligned) :is(p,h2)`))
    .join(',');
  const lists = layouts
    .map((layout) => on(layout, `${slots}.ak-obj-text.ak-at-edge:not(.ak-aligned) ul`))
    .join(',');
  return `${at}{padding-inline:16px}${words}{text-align:center;margin-inline:auto}${lists}{width:fit-content;max-width:100%;margin-inline:auto}`;
};
/** The accent bar above a title, moved to the middle. */
const centredRule = (layouts: readonly string[], width: number): string =>
  `${layouts.map((layout) => on(layout, '.ak-rule')).join(',')}{left:${640 - width / 2}px}`;

/*
 * A filled cover: the accent fills the slide and every colour turns around it.
 * Only a slide of words takes it; a picture, chart or logo keeps the page.
 */
const WORDS_ONLY = ':not(:has(>:is(.ak-obj:not(.ak-obj-text),.ak-brand-logo)))';
const filled = (layout: string): string =>
  `.ak-l-${layout} .ak-frame${PLAIN} .ak-stage${WORDS_ONLY}`;
const TURNED = `--ak-color-text:${ON_ACCENT};--ak-color-text-muted:${ON_ACCENT};--ak-deck-accent-text:${ON_ACCENT};--ak-color-border:${tint(30, 'accent-contrast')};color:${ON_ACCENT}`;
/** Fills the slide and turns the words and ornaments on it. */
const fill = (layouts: readonly string[], background: string): string => {
  const stages = layouts.map(filled).join(',');
  const inside = layouts.map((layout) => `${filled(layout)}>:is(.ak-obj,.ak-decor)`).join(',');
  // The fill keeps the accent; what lies on it takes the accent's ink.
  return `${stages}{background:${background};background-color:${ACCENT};${TURNED}}${inside}{--ak-color-accent:${ON_ACCENT}}`;
};

/** A band across the top of the slide, on the ornament layer. */
const strip = (height: number): string =>
  `content:"";position:absolute;left:0;top:0;width:100%;height:${height}px`;

/* Blueprint: a drawing sheet with a grid, a frame, marks and dimension lines. */
const corners = (colour: string, length: number, weight: number): string =>
  ['left top', 'right top', 'left bottom', 'right bottom']
    .flatMap((corner) => [
      `linear-gradient(${colour},${colour}) ${corner}/${length}px ${weight}px no-repeat`,
      `linear-gradient(${colour},${colour}) ${corner}/${weight}px ${length}px no-repeat`,
    ])
    .join(',');
const grid = (percent: number, size: number): string =>
  `linear-gradient(${tint(percent)} 1px,transparent 1px) 0 0/${size}px ${size}px,linear-gradient(90deg,${tint(percent)} 1px,transparent 1px) 0 0/${size}px ${size}px`;
const DIMENSION = `linear-gradient(${ACCENT},${ACCENT}) left/2px 14px no-repeat,linear-gradient(${ACCENT},${ACCENT}) right/2px 14px no-repeat,linear-gradient(${ACCENT},${ACCENT}) center/100% 2px no-repeat`;
const drafting: DeckSkinCss = {
  stage: [
    `${STAGE}{background:${grid(11, 160)},${grid(6, 32)}}`,
    `${every('::before')}{content:"";position:absolute;inset:16px 16px 12px;border:1px solid ${tint(40)};background:${corners(ACCENT, 28, 3)}}`,
    `.ak-l-cover ${DECOR}{background:linear-gradient(${tint(60)},${tint(60)}) 1124px 56px/1px 88px no-repeat,linear-gradient(${tint(60)},${tint(60)}) 1080px 100px/88px 1px no-repeat,radial-gradient(circle 30px at 1124px 100px,transparent 28px,${tint(70)} 29px 30px,transparent 31px)}`,
    `${STAGE} .ak-rule{height:14px;margin-top:-5px;width:128px;border-radius:0;background:${DIMENSION}}`,
    `${on('cover', '.ak-rule')},${on('section', '.ak-rule')}{width:240px}`,
    `${on('closing', '.ak-rule')}{left:520px;width:240px}`,
    `.ak-l-cover ${DECOR}::after,.ak-l-section ${DECOR}::after{content:"";position:absolute;left:80px;width:1120px;top:443px;border-top:1px dashed ${tint(65)}}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:transparent;-webkit-text-stroke:3px ${tint(60)}}`,
    `${TITLE}{letter-spacing:-.025em}`,
    `${KICKER}{color:${ACCENT_INK}}`,
    panels(
      // A drafting frame: the line, a gap of paper, a second hairline.
      `border-radius:0;border:1px solid ${tint(65)};box-shadow:0 0 0 4px ${BG},0 0 0 5px ${tint(45)};background:${tint(5, 'accent', SURFACE)}`,
    ),
    `${COMPARE_LEAD}{border-width:2px;background:${tint(10, 'accent', SURFACE)}}`,
    `${STEP_NO}{border-radius:0;background:${BG};color:${ACCENT_INK};box-shadow:0 0 0 2px ${ACCENT},0 0 0 8px ${tint(16)}}`,
    `${METRIC_RULE}{background:none;border-left:1px dashed ${tint(60)}}`,
    `${AGENDA_ROW}{border-bottom:1px dashed ${tint(55)}}`,
    `${TABLE} th{border-bottom-color:${ACCENT};color:${ACCENT_INK}}`,
    `${TABLE} :is(th,td)+:is(th,td){border-left:1px solid ${tint(25)}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{background:${grid(8, 24)},${BG};border:1px solid ${tint(55)};border-radius:0}`,
    `.ak-frame${PLAIN} .ak-slot-kicker p{color:${ACCENT_INK}}`,
  ].join('\n'),
};

/* Editorial: a magazine. Masthead band, gold ornaments, a centred cover. */
const MASTHEAD = `linear-gradient(${ACCENT},${ACCENT}) top/100% 10px no-repeat,linear-gradient(${ACCENT},${ACCENT}) 0 15px/100% 1px no-repeat`;
const magazine: DeckSkinCss = {
  stage: [
    `${STAGE}{background:none}`,
    `.ak-l-cover ${STAGE},.ak-l-closing ${STAGE},.ak-l-section ${STAGE}{background:radial-gradient(760px 420px at 50% 62%,${tint(10)},transparent 72%)}`,
    `${DECOR}::before{${strip(16)};background:${MASTHEAD}}`,
    // The accent bar becomes a diamond ornament.
    `${STAGE} .ak-rule{width:12px;height:12px;border-radius:0;rotate:45deg}`,
    `${on('cover', '.ak-rule')}{left:634px;top:108px}`,
    `${on('closing', '.ak-rule')}{left:634px;top:144px}`,
    `${on('section', '.ak-rule')}{display:none}`,
    // Turned, the square reaches past its box; its tip stays on the text edge.
    `${body('.ak-decor>.ak-rule')}{left:82.5px}`,
    centred(['cover', 'section']),
    `.ak-l-section ${DECOR}>.ak-section-no{left:0;right:0;top:44px;padding:0;text-align:center;font-size:112px;font-style:italic;letter-spacing:.01em;background:none;color:${tint(62)}}`,
    `.ak-l-cover ${DECOR}::after{content:"";position:absolute;left:560px;width:160px;top:596px;border-top:1px solid ${ACCENT};border-bottom:1px solid ${ACCENT};height:3px}`,
    `${on('cover', '.ak-slot-title h2')}{font-weight:500}`,
    `${on('cover', '.ak-slot-subtitle p')},${on('section', '.ak-slot-subtitle p')},${on('quote', '.ak-slot-quote p')}{font-style:italic}`,
    `${bodyDecor('::after')}{content:"";position:absolute;left:80px;width:1120px;top:180px;border-top:1px solid ${tint(45)}}`,
    panels(
      `border-radius:0;border:0;border-top:3px solid ${ACCENT};box-shadow:none;background:linear-gradient(${tint(7)},transparent 70%)`,
    ),
    `${COMPARE_LEAD}{border-top-width:8px;background:linear-gradient(${tint(13)},${tint(3)})}`,
    `${STEP_NO}{font-style:italic}`,
    `${METRIC} p:first-child{font-style:italic;font-weight:500}`,
    `${TABLE} table{border-top:3px double ${ACCENT};border-bottom:3px double ${ACCENT}}`,
    `${TABLE} th{color:${ACCENT_INK};border-bottom-color:${ACCENT}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{border-top:8px solid ${ACCENT};border-radius:4px}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-obj,.ak-l-section .ak-frame${PLAIN} .ak-obj{text-align:center!important}`,
  ].join('\n'),
};

/* Paper and ink: a risograph zine. Speckled stock, ink outlines, hard shadows. */
const CUT = '22px 6px 24px 8px/8px 24px 6px 22px';
const speckle = (ink: number, colour: number): string =>
  `radial-gradient(${tint(ink, 'text')} 1px,transparent 1.5px) 0 0/11px 11px,radial-gradient(${tint(colour)} 1px,transparent 1.7px) 5px 6px/19px 17px`;
const SPECKLE = speckle(15, 22);
const disc = (token: string, size: number, at: string): string =>
  `content:"";position:absolute;${at};width:${size}px;height:${size}px;border-radius:50%;background:${tint(20, token)}`;
const marker = `linear-gradient(transparent 62%,${tint(28)} 62% 90%,transparent 90%)`;
const riso: DeckSkinCss = {
  stage: [
    `${STAGE}{background:${SPECKLE}}`,
    `.ak-l-cover ${DECOR}::before,.ak-l-closing ${DECOR}::before{${disc('accent', 340, 'right:-90px;top:-190px')}}`,
    `.ak-l-cover ${DECOR}::after,.ak-l-closing ${DECOR}::after{${disc('info', 260, 'right:110px;top:-160px')}}`,
    `.ak-l-section ${DECOR}::before{${disc('accent', 420, 'left:-190px;bottom:-280px')}}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(26)};text-shadow:8px 6px 0 ${tint(22, 'info')};rotate:-4deg}`,
    `${STAGE} .ak-rule{height:12px;margin-top:-4px;width:120px;border-radius:50% 40% 60% 30%;rotate:-1.5deg}`,
    `${on('closing', '.ak-rule')}{left:580px}`,
    // The kicker is an ink stamp, the title is marked with a highlighter.
    `${STAGE} .ak-slot-kicker.ak-at-edge:not(.ak-aligned) p{align-self:flex-start;padding:2px 14px;rotate:-2deg;background:${ACCENT};color:${ON_ACCENT}}`,
    `${on('cover', '.ak-slot-title.ak-at-edge h2')},${on('section', '.ak-slot-title.ak-at-edge h2')},${body('.ak-slot-title.ak-at-edge h2')}{align-self:flex-start;background:${marker}}`,
    panels(
      `border:3px solid ${TEXT};border-radius:${CUT};background:${SURFACE};box-shadow:8px 8px 0 ${TEXT}`,
    ),
    `${COMPARE_LEAD}{border:3px solid ${TEXT};background:${tint(9, 'accent', SURFACE)};box-shadow:8px 8px 0 ${ACCENT}}`,
    `${STEP_NO}{border:3px solid ${TEXT};box-shadow:4px 4px 0 ${TEXT}}`,
    `${METRIC}:nth-of-type(odd) p:first-child{rotate:-2deg}`,
    `${METRIC} p:first-child{text-shadow:3px 3px 0 ${tint(20, 'text')}}`,
    `${METRIC_RULE}{width:3px;background:${TEXT};rotate:4deg}`,
    // Accent alone is too light for a small date over the speckle.
    `${STAGE} .ak-timeline time{color:${ACCENT_INK}}`,
    `${AGENDA_ROW}{border-bottom:2px solid ${TEXT}}`,
    `${TABLE} table{border:3px solid ${TEXT};background:${SURFACE}}`,
    `${TABLE} th{background:${tint(16, 'accent', SURFACE)};color:${TEXT}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{background:${speckle(10, 14)},${BG};border:3px solid ${TEXT};border-radius:${CUT};box-shadow:6px 6px 0 ${TEXT}}`,
    `.ak-frame${PLAIN} .ak-slot-title h2{align-self:flex-start;background:${marker}}`,
    `.ak-frame${PLAIN} .ak-timeline time{color:${ACCENT_INK}}`,
  ].join('\n'),
};

/* Terminal: scanlines, a double frame, prompts and a block cursor. */
const SCANLINES = `repeating-linear-gradient(0deg,${tint(6)} 0 1px,transparent 1px 4px),repeating-linear-gradient(180deg,${tint(5)} 0 40px,transparent 40px 80px)`;
/** A prompt in the left margin, which takes no room from the words. */
const prompt = (selector: string, text: string): string =>
  `${selector}{position:relative}${selector}::before{content:"${text}";position:absolute;right:100%;padding-right:.35em;color:${ACCENT}}`;
const phosphor: DeckSkinCss = {
  stage: [
    `${STAGE}{background:${SCANLINES}}`,
    `${every('::before')}{content:"";position:absolute;inset:14px 14px 12px;border:3px double ${tint(55)}}`,
    `${STAGE} .ak-rule{width:28px;height:14px;margin-top:-6px;border-radius:0}`,
    `${on('closing', '.ak-rule')}{left:626px}`,
    prompt(`${STAGE} .ak-slot-kicker.ak-at-edge p`, '$'),
    prompt(`${BODY_LAYOUTS} ${STAGE} .ak-slot-title.ak-at-edge h2`, '#'),
    `${KICKER}{color:${ACCENT_INK}}`,
    `${on('cover', '.ak-slot-title h2')},${on('closing', '.ak-slot-title h2')}{color:${ACCENT};text-shadow:0 0 18px ${tint(35)}}`,
    // The cursor sits after the last letter and adds no width to the line.
    `${on('cover', '.ak-slot-title h2')}::after,${on('closing', '.ak-slot-title h2')}::after{content:"\\2588";display:inline-block;width:0;overflow:visible;position:relative;left:.1em;font-size:.82em;color:${ACCENT}}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(34)};font-size:240px;text-shadow:0 0 24px ${tint(25)}}`,
    panels(
      // A console box, drawn with a double line.
      `border:3px double ${tint(70)};border-radius:0;box-shadow:none;background:${tint(5, 'accent', SURFACE)}`,
    ),
    `${COMPARE_LEAD}{border-style:solid;background:${tint(10, 'accent', SURFACE)}}`,
    `${STEP_NO}{border-radius:0;box-shadow:4px 4px 0 ${tint(35)}}`,
    `${AGENDA_NO}{content:"[" counter(ak-agenda,decimal-leading-zero) "]";font-size:.8em}`,
    `${AGENDA_ROW}{border-bottom:1px dashed ${tint(55)}}`,
    `${TABLE} th{background:${ACCENT};color:${ON_ACCENT};border-bottom-color:${ACCENT}}`,
    `${TABLE} td{border-bottom-style:dashed}`,
    `${METRIC} p:first-child{text-shadow:0 0 14px ${tint(40)}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{background:${SCANLINES},${BG};border:1px dashed ${ACCENT};border-radius:0}`,
    `.ak-frame${PLAIN} .ak-slot-title h2::before{content:"# ";color:${ACCENT}}`,
    `.ak-frame${PLAIN} .ak-slot-kicker p::before{content:"$ ";color:${ACCENT}}`,
  ].join('\n'),
};

/* Swiss: black rules, one red square, no boxes, no rounding. */
const swiss: DeckSkinCss = {
  stage: [
    `${STAGE}{background:none}`,
    `${STAGE} .ak-rule{left:80px;width:1120px;height:10px;top:30px;border-radius:0;background:${TEXT}}`,
    `${on('cover', '.ak-rule')},${on('section', '.ak-rule')},${on('closing', '.ak-rule')}{left:80px;top:64px;height:20px}`,
    `${on('image-story', '.ak-rule')}{width:496px}`,
    `.ak-l-cover ${DECOR}::after{content:"";position:absolute;right:80px;top:560px;width:64px;height:64px;background:${ACCENT}}`,
    `.ak-l-closing ${DECOR}::after{content:"";position:absolute;left:616px;top:112px;width:48px;height:48px;background:${ACCENT}}`,
    `.ak-l-section ${DECOR}>.ak-section-no{top:auto;bottom:24px;right:80px;padding:0;font-size:176px;background:none;color:${ACCENT}}`,
    `${TITLE}{letter-spacing:-.045em}`,
    `${KICKER}{color:${TEXT}}`,
    `${body('.ak-slot-title h2')}{color:${TEXT}}`,
    panels(`border:0;border-top:8px solid ${TEXT};border-radius:0;box-shadow:none;background:none`),
    `${COMPARE_LEAD}{border-top-color:${ACCENT};background:${tint(6)}}`,
    `${STEP_NO}{border-radius:0;box-shadow:none}`,
    `${STEP}.ak-obj-text:has(~.ak-slot-steps)::after{background:${TEXT};top:-6px;height:4px}`,
    `${METRIC}{border-top:6px solid ${TEXT}}`,
    `${METRIC_RULE}{display:none}`,
    `${METRIC} p:first-child{letter-spacing:-.06em}`,
    `${AGENDA_ROW}{border-bottom:3px solid ${TEXT}}`,
    `${TABLE} table{border-top:8px solid ${TEXT}}`,
    `${TABLE} th{color:${TEXT}}`,
    `${TABLE} td{border-bottom-color:${TEXT}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{border-top:12px solid ${TEXT};border-radius:0}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-slot-kicker p::before{content:"";display:inline-block;width:14px;height:14px;margin-right:10px;background:${ACCENT}}`,
  ].join('\n'),
};

/* Warm signal: a sunrise. Solid gradient covers with rings, pills, soft cards. */
const SUNRISE = `linear-gradient(135deg,${ACCENT},${tint(55, 'danger', ACCENT)})`;
const RINGS = `repeating-radial-gradient(circle at 100% 0%,${tint(12, 'accent-contrast')} 0 2px,transparent 2px 72px)`;
const phase = (position: number): string =>
  on('roadmap', `${'.ak-slot-phases~'.repeat(position)}.ak-slot-phases.ak-obj-text`);
const sunrise: DeckSkinCss = {
  stage: [
    `${STAGE}{background:linear-gradient(180deg,${tint(11)},transparent 460px)}`,
    fill(['cover', 'closing'], `${RINGS},${SUNRISE}`),
    `.ak-l-section ${STAGE}{background:radial-gradient(circle 420px at 108% 108%,${tint(22)} 99%,transparent),radial-gradient(circle 250px at 100% 100%,${tint(20, 'warning')} 99%,transparent),linear-gradient(180deg,${tint(11)},transparent 460px)}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(30)}}`,
    `${STAGE} .ak-rule{height:14px;margin-top:-5px;width:64px;border-radius:999px}`,
    `${on('cover', '.ak-rule')},${on('section', '.ak-rule')}{width:96px}`,
    `${on('closing', '.ak-rule')}{left:592px;width:96px}`,
    panels(
      `border:0;border-radius:28px;background:${SURFACE};box-shadow:0 20px 40px -22px ${tint(55)}`,
    ),
    `${COMPARE_LEAD}{background:${tint(14, 'accent', SURFACE)};box-shadow:0 0 0 3px ${tint(60)}}`,
    `${phase(1)}{border-top-color:var(--ak-color-success);background:${tint(10, 'success', SURFACE)}}`,
    `${phase(2)}{border-top-color:var(--ak-color-info);background:${tint(10, 'info', SURFACE)}}`,
    `${STEP_NO}{border-radius:18px}`,
    `${METRIC} p:first-child{align-self:center;padding:0 .4em;border-radius:999px;background:${tint(13)}}`,
    `${METRIC_RULE}{display:none}`,
    `${AGENDA_NO}{translate:0 -50%;padding:0 .35em;border-radius:999px;background:${tint(15)}}`,
    `${TABLE} table{background:${SURFACE};border-radius:20px;box-shadow:0 20px 40px -26px ${tint(55)}}`,
    `${TABLE} th{background:${tint(15, 'accent', SURFACE)};color:${TEXT};border-bottom:0}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{border-radius:28px;box-shadow:0 20px 40px -22px ${tint(70)}}`,
    `.ak-l-cover .ak-frame${PLAIN},.ak-l-closing .ak-frame${PLAIN}{background:${SUNRISE};background-color:${ACCENT}}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-stage,.ak-l-closing .ak-frame${PLAIN} .ak-stage{${TURNED}}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-obj,.ak-l-closing .ak-frame${PLAIN} .ak-obj{--ak-color-accent:${ON_ACCENT}}`,
  ].join('\n'),
};

/* Data console: a dot matrix, a lit edge, segmented marks and readout tiles. */
const dots = (percent: number): string =>
  `radial-gradient(${tint(percent)} 1px,transparent 1.7px) 0 0/22px 22px`;
const DOTS = dots(24);
const SEGMENTS = `repeating-linear-gradient(90deg,${ACCENT} 0 14px,transparent 14px 20px)`;
const LIT = `linear-gradient(${tint(14, 'accent', SURFACE)},${SURFACE} 45%)`;
const readout = `border:1px solid ${tint(38, 'accent', 'var(--ak-color-border)')};border-top:4px solid ${ACCENT};border-radius:4px;background:${LIT};box-shadow:none`;
const consoleSkin: DeckSkinCss = {
  stage: [
    `${STAGE}{background:${DOTS}}`,
    `${every('::before')}{content:"";position:absolute;left:0;top:0;bottom:0;width:12px;background:${ACCENT}}`,
    `${every('::after')}{content:"";position:absolute;right:40px;top:18px;width:154px;height:8px;background:${SEGMENTS}}`,
    `.ak-l-cover ${STAGE},.ak-l-section ${STAGE},.ak-l-closing ${STAGE}{background:linear-gradient(90deg,${tint(18, 'accent', BG)},transparent 72%),${DOTS}}`,
    `.ak-l-cover ${DECOR}::before,.ak-l-section ${DECOR}::before{width:28px}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(36)};top:60px}`,
    `${STAGE} .ak-rule{width:88px;height:8px;margin-top:-2px;border-radius:0;background:${SEGMENTS}}`,
    `${on('closing', '.ak-rule')}{left:596px}`,
    `${KICKER}{color:${ACCENT_INK}}`,
    // Accent alone is too light for a small date over the dot matrix.
    `${STAGE} .ak-timeline time{color:${ACCENT_INK}}`,
    panels(readout),
    `${COMPARE_LEAD}{border-color:${ACCENT};border-top-width:10px}`,
    `${STEP_NO}{border-radius:4px}`,
    `${METRIC}{${framed(readout)}}`,
    `${METRIC_RULE}{display:none}`,
    `${AGENDA_ROW}{border-bottom:1px solid ${tint(38, 'accent', 'var(--ak-color-border)')}}`,
    `${TABLE} table{border:1px solid ${tint(38, 'accent', 'var(--ak-color-border)')};background:${SURFACE}}`,
    `${TABLE} th{background:${tint(16, 'accent', SURFACE)};color:${TEXT};border-bottom-color:${ACCENT}}`,
    `${TABLE} :is(th,td)+:is(th,td){border-left:1px solid var(--ak-color-border)}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{background:${dots(16)},${BG};border:1px solid ${tint(40, 'accent', 'var(--ak-color-border)')};border-left:8px solid ${ACCENT};border-radius:4px}`,
    `.ak-frame${PLAIN} .ak-timeline time{color:${ACCENT_INK}}`,
  ].join('\n'),
};

/* Executive report: navy letterhead covers, ruled ledgers, square corners. */
const boardroom: DeckSkinCss = {
  stage: [
    `${STAGE}{background:none}`,
    fill(['cover', 'section', 'closing'], ACCENT),
    `.ak-l-cover ${DECOR}::after,.ak-l-section ${DECOR}::after,.ak-l-closing ${DECOR}::after{content:"";position:absolute;left:0;bottom:0;width:100%;height:18px;background:${tint(22, 'accent-contrast')}}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(24, 'accent')}}`,
    `${every(' .ak-rule')}{border-radius:0}`,
    `${body('.ak-decor>.ak-rule')}{top:0;width:176px;height:12px}`,
    `${body('.ak-slot-title h2')}{color:${ACCENT_INK}}`,
    `${bodyDecor('::after')}{content:"";position:absolute;left:80px;width:1120px;top:179px;height:3px;background:${ACCENT}}`,
    panels(
      `border:1px solid var(--ak-color-border);border-top:6px solid ${ACCENT};border-radius:0;box-shadow:none;background:${SURFACE}`,
    ),
    `${COMPARE_LEAD}{border:2px solid ${ACCENT};border-top-width:12px;background:${tint(7, 'accent', SURFACE)}}`,
    `${STEP_NO}{border-radius:0;box-shadow:none}`,
    `${METRIC}{border-top:6px solid ${ACCENT};border-bottom:1px solid ${ACCENT}}`,
    `${AGENDA_NO}{color:${ACCENT_INK}}`,
    `${TABLE} th{background:${ACCENT};color:${ON_ACCENT};border-bottom:0}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{border-top:10px solid ${ACCENT};border-radius:2px}`,
    `.ak-l-cover .ak-frame${PLAIN},.ak-l-section .ak-frame${PLAIN},.ak-l-closing .ak-frame${PLAIN}{background:${ACCENT}}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-stage,.ak-l-section .ak-frame${PLAIN} .ak-stage,.ak-l-closing .ak-frame${PLAIN} .ak-stage{${TURNED}}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-obj,.ak-l-section .ak-frame${PLAIN} .ak-obj,.ak-l-closing .ak-frame${PLAIN} .ak-obj{--ak-color-accent:${ON_ACCENT}}`,
  ].join('\n'),
};

/* Product studio: a colour mesh under floating glass, pills, a centred cover. */
const MESH = `radial-gradient(620px 460px at 0% 0%,${tint(22)},transparent 70%),radial-gradient(560px 440px at 100% 8%,${tint(14, 'danger')},transparent 70%),radial-gradient(700px 480px at 72% 112%,${tint(18, 'info')},transparent 70%),radial-gradient(520px 420px at 0% 100%,${tint(12, 'success')},transparent 70%)`;
const GLASS = `border:1px solid ${tint(22)};border-radius:32px;background:${tint(72, 'surface')};box-shadow:0 26px 50px -30px ${tint(65)}`;
const studio: DeckSkinCss = {
  stage: [
    `${STAGE}{background:${MESH}}`,
    `${STAGE} .ak-rule{height:10px;margin-top:-3px;width:56px;border-radius:999px;background:linear-gradient(90deg,${ACCENT},var(--ak-color-danger))}`,
    centred(['cover', 'section']),
    centredRule(['cover', 'section', 'closing'], 56),
    `.ak-l-cover ${DECOR}::after{content:"";position:absolute;left:320px;width:640px;top:594px;height:2px;background:linear-gradient(90deg,transparent,${tint(55)},transparent)}`,
    `.ak-l-section ${DECOR}>.ak-section-no{left:590px;right:auto;top:52px;width:100px;height:100px;padding:0;border-radius:32px;font-size:44px;line-height:100px;letter-spacing:.01em;text-align:center;background:${tint(70, 'surface')};color:${ACCENT_INK};box-shadow:0 18px 36px -20px ${tint(70)}}`,
    `${on('section', '.ak-rule')}{display:none}`,
    panels(`${GLASS}`),
    `${COMPARE_LEAD}{background:${tint(12, 'accent', SURFACE)};border-color:${tint(55)}}`,
    `${PHASE}{border-top:6px solid ${ACCENT}}`,
    `${STEP_NO}{background-color:${ACCENT};background-image:linear-gradient(135deg,${ACCENT},${tint(70, 'info', ACCENT)})}`,
    `${METRIC}{${framed(GLASS)}}`,
    `${METRIC_RULE}{display:none}`,
    `${TABLE} table{background:${tint(72, 'surface')};border-radius:24px}`,
    `${TABLE} th{border-bottom-color:${tint(45)};color:${ACCENT_INK}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{background:${MESH},${BG};border:1px solid ${tint(30)};border-radius:28px;box-shadow:0 24px 44px -26px ${tint(70)}}`,
    `.ak-l-cover .ak-frame${PLAIN} .ak-obj,.ak-l-section .ak-frame${PLAIN} .ak-obj{text-align:center!important}`,
  ].join('\n'),
};

/* Research notebook: ruled paper, a margin line, taped cards, italic heads. */
const RULED = `repeating-linear-gradient(180deg,transparent 0 39px,${tint(16, 'info')} 39px 40px)`;
const TAPE = `linear-gradient(${tint(30, 'warning')},${tint(30, 'warning')}) top/96px 16px no-repeat`;
const card = `border:1px solid var(--ak-color-border);border-radius:2px;background:${TAPE},${SURFACE};box-shadow:0 1px 3px ${tint(14, 'text')},0 18px 28px -20px ${tint(55, 'text')}`;
const notebook: DeckSkinCss = {
  stage: [
    `${STAGE}{background:${RULED}}`,
    // The margin line.
    `${DECOR}::before{content:"";position:absolute;left:46px;top:0;bottom:0;width:2px;background:${tint(50)}}`,
    `${STAGE} .ak-rule{width:40px;height:2px;border-radius:0}`,
    `${body('.ak-decor>.ak-rule')},${on('cover', '.ak-rule')},${on('section', '.ak-rule')}{display:none}`,
    `${on('closing', '.ak-rule')}{left:620px}`,
    prompt(`${STAGE} .ak-slot-kicker.ak-at-edge p`, '\\A7'),
    `${TITLE}{font-style:italic}`,
    `${body('.ak-slot-title h2')},${on('cover', '.ak-slot-title h2')}{text-decoration:underline wavy ${tint(60)};text-decoration-thickness:2px;text-underline-offset:.2em;text-decoration-skip-ink:auto}`,
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(26)};font-style:italic}`,
    panels(card),
    // Tape holds a card with no number on it; a step or phase has one.
    `${STEP},${PHASE}{background:${SURFACE}}`,
    `${COMPARE_LEAD}{background:${TAPE},${tint(8, 'accent', SURFACE)};rotate:.6deg}`,
    `${STEP_NO}{background:${BG};color:${ACCENT_INK};box-shadow:0 0 0 2px ${ACCENT}}`,
    `${METRIC} p:first-child{font-style:italic}`,
    `${METRIC_RULE}{background:none;border-left:2px dashed ${tint(45)}}`,
    `${AGENDA_ROW}{border-bottom:1px solid ${tint(30, 'info')}}`,
    `${TABLE} table{background:${SURFACE};box-shadow:0 18px 28px -22px ${tint(55, 'text')}}`,
    `${TABLE} th{font-style:italic;color:${ACCENT_INK}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{background:repeating-linear-gradient(180deg,transparent 0 31px,${tint(14, 'info')} 31px 32px),${BG};box-shadow:inset 8px 0 0 ${BG},inset 10px 0 0 ${tint(50)};border-radius:2px}`,
    `.ak-frame${PLAIN} .ak-slot-title h2{font-style:italic}`,
  ].join('\n'),
};

/* Crimson press: a letterpress poster. Masthead bar, heavy rules, ink blocks. */
const PRESS_BAR = `linear-gradient(${ACCENT},${ACCENT}) top/100% 24px no-repeat,linear-gradient(${TEXT},${TEXT}) 0 24px/100% 6px no-repeat`;
const press: DeckSkinCss = {
  stage: [
    `${STAGE}{background:none}`,
    `.ak-slide:not(.ak-l-section) ${DECOR}::before{${strip(30)};background:${PRESS_BAR}}`,
    fill(['section'], ACCENT),
    `.ak-l-section ${DECOR}>.ak-section-no{background:none;color:${tint(30, 'accent')}}`,
    `${every(' .ak-rule')}{border-radius:0}`,
    `${body('.ak-decor>.ak-rule')},${on('cover', '.ak-rule')},${on('closing', '.ak-rule')}{display:none}`,
    `${on('image-story', '.ak-rule')}{width:120px;height:10px;top:56px}`,
    `.ak-slide.ak-l-cover ${DECOR}::before{height:449px;background:${PRESS_BAR},linear-gradient(${TEXT},${TEXT}) 80px 438px/1120px 11px no-repeat}`,
    `.ak-l-cover ${DECOR}::after,.ak-l-closing ${DECOR}::after{content:"";position:absolute;left:0;bottom:0;width:100%;height:28px;background:${ACCENT}}`,
    `${on('cover', '.ak-slot-title h2')},${on('closing', '.ak-slot-title h2')}{letter-spacing:-.045em}`,
    `.ak-slide:not(.ak-l-section) ${STAGE} .ak-slot-kicker.ak-at-edge:not(.ak-aligned) p{align-self:flex-start;padding:2px 16px;background:${ACCENT};color:${ON_ACCENT}}`,
    `${on('section', '.ak-slot-kicker.ak-at-edge p')}{align-self:flex-start;padding:2px 16px;border:2px solid currentColor}`,
    `${bodyDecor('::after')}{content:"";position:absolute;left:80px;width:1120px;top:177px;height:7px;background:${TEXT}}`,
    panels(
      `border:0;border-top:10px solid ${TEXT};border-radius:0;box-shadow:none;background:${SURFACE}`,
    ),
    `${COMPARE_LEAD}{border-top-color:${ACCENT};border-bottom:10px solid ${ACCENT};background:${tint(8, 'accent', SURFACE)}}`,
    `${STEP_NO}{border-radius:0;box-shadow:none}`,
    `${METRIC}{border-top:8px solid ${TEXT}}`,
    `${METRIC}:not(${'.ak-slot-metrics~'}.ak-slot-metrics){border-top-color:${ACCENT};background:${tint(10)}}`,
    `${METRIC_RULE}{display:none}`,
    `${AGENDA_NO}{translate:0 -50%;padding:0 .35em;background:${ACCENT};color:${ON_ACCENT}}`,
    `${AGENDA_ROW}{border-bottom:3px solid ${TEXT}}`,
    `${TABLE} table{border-bottom:7px solid ${TEXT}}`,
    `${TABLE} th{background:${TEXT};color:${BG};border-bottom:0}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{border-top:14px solid ${ACCENT};border-bottom:6px solid ${TEXT};border-radius:0}`,
    `.ak-l-section .ak-frame${PLAIN}{background:${ACCENT}}`,
    `.ak-l-section .ak-frame${PLAIN} .ak-stage{${TURNED}}`,
  ].join('\n'),
};

/* Newspaper: a front page. Masthead rules, centred heads, ruled columns. */
const double = (top: number): string =>
  `content:"";position:absolute;left:80px;width:1120px;top:${top}px;height:5px;border-top:3px solid ${TEXT};border-bottom:1px solid ${TEXT}`;
const broadsheet: DeckSkinCss = {
  stage: [
    `${STAGE}{background:none}`,
    `${every(' .ak-rule')}{display:none}`,
    `${every('::before')}{${double(20)}}`,
    `.ak-l-cover ${DECOR}::after{${double(600)}}`,
    `.ak-l-section ${DECOR}::after,.ak-l-closing ${DECOR}::after{${double(656)}}`,
    `${bodyDecor('::after')}{content:"";position:absolute;left:80px;width:1120px;top:180px;border-top:1px solid ${TEXT}}`,
    centred(['cover', 'section']),
    centred(
      [
        'agenda',
        'title-content',
        'comparison',
        'kpi',
        'chart',
        'architecture',
        'process',
        'roadmap',
      ],
      '.ak-slot-title',
    ),
    `.ak-l-section ${DECOR}>.ak-section-no{left:0;right:0;top:52px;padding:0;text-align:center;font-size:112px;letter-spacing:.01em;background:none;color:${tint(70, 'text')}}`,
    `${KICKER}{color:${TEXT}}`,
    `${on('cover', '.ak-slot-subtitle p')},${on('section', '.ak-slot-subtitle p')},${on('quote', '.ak-slot-quote p')}{font-style:italic}`,
    // Columns are ruled, not boxed.
    `${COMPARE}{border:0;border-radius:0;box-shadow:none;background:none;border-top:1px solid ${TEXT};border-bottom:1px solid ${TEXT}}`,
    `${COMPARE_LEAD}{border-left:1px solid ${TEXT};background:${tint(5, 'text')}}`,
    `${STEP},${PHASE}{border:0;border-radius:0;box-shadow:none;background:none;border-top:1px solid ${TEXT}}`,
    `${STEP}~.ak-slot-steps,${PHASE}~.ak-slot-phases{box-shadow:inset 1px 0 0 ${TEXT}}`,
    `${STEP_NO}{background:${BG};color:${TEXT};box-shadow:0 0 0 2px ${TEXT}}`,
    `${METRIC} p:first-child{color:${TEXT}}`,
    `${METRIC_RULE}{background:${TEXT}}`,
    `${AGENDA_NO}{color:${TEXT}}`,
    `${AGENDA_ROW}{border-bottom:1px solid ${TEXT}}`,
    `${TABLE} table{border-top:4px double ${TEXT};border-bottom:4px double ${TEXT}}`,
    `${TABLE} th{color:${TEXT}}`,
  ].join('\n'),
  phone: [
    `.ak-frame${PLAIN}{border-top:6px solid ${TEXT};border-bottom:4px double ${TEXT};border-radius:0}`,
    `.ak-frame${PLAIN} .ak-slot-title h2{text-align:center}`,
    // The cover and section are set on the page's axis, as they are on the stage.
    `.ak-slide:is(.ak-l-cover,.ak-l-section) .ak-frame${PLAIN} .ak-obj-text:not(.ak-aligned){text-align:center!important}`,
    `.ak-slide:is(.ak-l-cover,.ak-l-section) .ak-frame${PLAIN} .ak-obj-text:not(.ak-aligned) p{margin-inline:auto}`,
  ].join('\n'),
};

const SKINS: Readonly<Record<string, DeckSkinCss>> = {
  drafting,
  magazine,
  riso,
  phosphor,
  swiss,
  sunrise,
  console: consoleSkin,
  boardroom,
  studio,
  notebook,
  press,
  broadsheet,
};

/*
 * Forced colours keep background images while they repaint the words, so a
 * filled cover or a drawn band must give way to the system's own colours.
 */
const FORCED = `@media (forced-colors:active){${STAGE}{background-image:none!important}${DECOR}::before,${DECOR}::after{display:none!important}}`;

/** Whether a skin dresses a slide of this background, in place of the stock ring. */
export const skinDresses = (value: string | undefined, background: string): boolean =>
  deckSkin(value) !== undefined && (background === 'background' || background === 'surface');

/** The stylesheet of one skin, or nothing for `none` and any other value. */
export function deckSkin(value: string | undefined): DeckSkinCss | undefined {
  if (value === undefined || !Object.hasOwn(SKINS, value)) return undefined;
  const skin = SKINS[value] as DeckSkinCss;
  return { stage: `${skin.stage}\n${FORCED}`, phone: skin.phone };
}
