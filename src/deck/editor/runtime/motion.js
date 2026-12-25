/**
 * Animation tracks and the transition of a slide: the controls of the
 * inspector, and a preview on the canvas. The preview runs the same timeline the
 * player runs; every edit is one deck operation, so locks and undo apply.
 */

import { el, field, heading, input, select, textButton } from './dom.js';

const KINDS = ['entrance', 'emphasis', 'exit'];
const TRIGGERS = ['click', 'with', 'after'];
const EASINGS = ['standard', 'enter', 'exit', 'emphasis'];

export function createMotion(app, canvasFrame) {
  const t = app.strings.motion;
  const live = [];

  function stop() {
    for (const animation of live.splice(0)) animation.cancel();
  }

  /**
   * Put the slide's cues on the canvas, one build after the other, paused at
   * `time`; returns the length of the whole slide in milliseconds.
   */
  function load(slideId) {
    stop();
    const { timeline, transition } = app.motion(slideId);
    const page = canvasFrame().contentDocument;
    const node = (id) => page?.getElementById(`ak-o-${id}`);
    let total = transition && transition.kind !== 'none' ? transition.duration : 0;
    const add = (target, frames, options) => {
      if (!target) return;
      const animation = target.animate(frames, options);
      animation.pause();
      live.push(animation);
    };
    const enter = { duration: total, easing: transition?.easing ?? 'linear', fill: 'none' };
    if (total > 0 && page) {
      const matched = new Set();
      for (const pair of transition.pairs) {
        for (const to of pair.to) {
          matched.add(`ak-o-${to.id}`);
          add(
            node(to.id),
            [
              { translate: to.translate, scale: to.scale, rotate: `${to.from}deg` },
              { translate: '0px 0px', scale: '1 1', rotate: `${to.to}deg` },
            ],
            enter,
          );
        }
      }
      const fading =
        transition.kind === 'fade'
          ? page.querySelectorAll('.ak-frame')
          : [...page.querySelectorAll('.ak-obj')].filter((obj) => !matched.has(obj.id));
      for (const target of fading) add(target, [{ opacity: 0 }, { opacity: 1 }], enter);
    }
    const seen = new Set();
    for (let build = 0; build <= timeline.builds; build += 1) {
      let length = 0;
      for (const cue of timeline.cues.filter((entry) => entry.build === build)) {
        const first = cue.kind === 'entrance' && !seen.has(cue.object);
        seen.add(cue.object);
        add(node(cue.object), cue.frames, {
          delay: total + cue.start,
          duration: cue.duration,
          easing: cue.easing,
          fill: first ? 'both' : 'forwards',
        });
        length = Math.max(length, cue.start + cue.duration);
      }
      total += length;
    }
    return total;
  }

  function preview(slideId) {
    const box = el('div', 'ak-de-row');
    const scrub = el('input', 'ak-de-input');
    scrub.type = 'range';
    scrub.min = '0';
    scrub.max = '1000';
    scrub.value = '1000';
    scrub.dataset.key = 'motion-scrub';
    scrub.setAttribute('aria-label', t.scrub);
    scrub.addEventListener('input', () => {
      const total = load(slideId);
      const at = (Number(scrub.value) / 1000) * total;
      for (const animation of live) animation.currentTime = at;
    });
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const play = textButton(
      t.play,
      () => {
        load(slideId);
        for (const animation of live) animation.play();
      },
      'ak-de-outline',
    );
    play.dataset.action = 'motion-play';
    play.disabled = still;
    const end = textButton(t.stop, stop, 'ak-de-outline');
    end.dataset.action = 'motion-stop';
    box.append(play, end);
    return [
      field(t.scrub, scrub, 'motion-scrub'),
      box,
      ...(still ? [el('p', 'ak-ed-panel-help', t.reduced)] : []),
    ];
  }

  const choice = (values, names) => values.map((value) => [value, names?.[value] ?? value]);
  const whole = (value, otherwise) =>
    value === null || value === '' ? otherwise : Math.round(Number(value));

  function number(value, onChange, key) {
    const control = input('number', value, onChange, app.badNumber);
    control.dataset.key = key;
    return control;
  }

  function button(name, label, onClick, key = name) {
    const control = textButton(label, onClick, 'ak-de-mini');
    control.dataset.action = name;
    control.dataset.key = key;
    return control;
  }

  function pathEditor(track, set, key) {
    if (track.path === undefined) return [];
    const nodes = [el('p', 'ak-de-label', t.path)];
    track.path.forEach((point, n) => {
      const row = el('div', 'ak-de-position');
      for (const axis of ['x', 'y']) {
        row.append(
          field(
            `${axis.toUpperCase()}${n + 1}`,
            number(
              point[axis],
              (value) =>
                set({
                  path: track.path.map((entry, i) =>
                    i === n ? { ...entry, [axis]: whole(value, entry[axis]) } : entry,
                  ),
                }),
              `${key}-${axis}${n}`,
            ),
            `${key}-${axis}${n}`,
          ),
        );
      }
      nodes.push(row);
    });
    const last = track.path[track.path.length - 1];
    const row = el('div', 'ak-de-row');
    row.append(
      button(
        'path-add',
        t.addPoint,
        () => set({ path: [...track.path, { x: last.x + 80, y: last.y }] }),
        `${key}-add`,
      ),
      button(
        'path-remove',
        t.removePoint,
        () => set({ path: track.path.length > 2 ? track.path.slice(0, -1) : null }),
        `${key}-remove`,
      ),
    );
    nodes.push(row);
    return nodes;
  }

  /** The tracks of one object. */
  function objectSection(slide, object, frame) {
    const { id } = object;
    const { tracks, presets } = app.motion(slide.id);
    const nodes = [heading(t.title)];
    tracks.forEach(({ object: owner, track }, at) => {
      if (owner !== id) return;
      const key = `track-${track.id}`;
      const set = (changes) =>
        app.apply((ops, deck) => ops.updateTrack(deck, id, track.id, changes));
      const move = (to) => app.apply((ops, deck) => ops.moveTrack(deck, slide.id, track.id, to));
      const group = el('fieldset', 'ak-de-locks');
      group.dataset.track = track.id;
      group.append(el('legend', 'ak-de-label', `${at + 1}. ${t.kinds[track.kind]}`));
      group.append(
        ...(track.path === undefined && track.keyframes === undefined
          ? [
              field(
                t.preset,
                select(
                  choice(presets[track.kind]),
                  track.preset ?? presets[track.kind][0],
                  (preset) => set({ preset }),
                ),
                `${key}-preset`,
              ),
            ]
          : []),
        field(
          t.trigger,
          select(choice(TRIGGERS, t.triggers), track.trigger, (trigger) => set({ trigger })),
          `${key}-trigger`,
        ),
        field(
          t.duration,
          number(
            track.durationMs,
            (value) => set({ durationMs: whole(value, 400) }),
            `${key}-duration`,
          ),
          `${key}-duration`,
        ),
        field(
          t.delay,
          number(track.delayMs, (value) => set({ delayMs: whole(value, 0) }), `${key}-delay`),
          `${key}-delay`,
        ),
        field(
          t.easing,
          select(choice(EASINGS), track.easing, (easing) => set({ easing })),
          `${key}-easing`,
        ),
        field(
          t.group,
          input('text', track.group, (value) => set({ group: value === '' ? null : value })),
          `${key}-group`,
        ),
        ...pathEditor(track, set, key),
      );
      const row = el('div', 'ak-de-row');
      row.append(
        button('track-earlier', t.earlier, () => move(at - 1), `${key}-earlier`),
        button('track-later', t.later, () => move(at + 1), `${key}-later`),
        ...(track.path === undefined
          ? [
              button(
                'path-new',
                t.addPath,
                () =>
                  set({
                    path: [
                      {
                        x: Math.round(frame.x) - (track.kind === 'entrance' ? 200 : 0),
                        y: Math.round(frame.y),
                      },
                      {
                        x: Math.round(frame.x) + (track.kind === 'entrance' ? 0 : 200),
                        y: Math.round(frame.y),
                      },
                    ],
                  }),
                `${key}-path`,
              ),
            ]
          : []),
        button(
          'track-remove',
          t.remove,
          () => app.apply((ops, deck) => ops.removeTrack(deck, id, track.id)),
          `${key}-drop`,
        ),
      );
      group.append(row);
      nodes.push(group);
    });
    const add = el('div', 'ak-de-row');
    for (const kind of KINDS) {
      add.append(
        button(`add-${kind}`, t.add(t.kinds[kind]), () =>
          app.apply((ops, deck) => ops.addTrack(deck, id, { kind })),
        ),
      );
    }
    nodes.push(add, ...preview(slide.id));
    return nodes;
  }

  /** The transition into a slide, what grows out of what, and the story beats. */
  function slideSection(slide, previous) {
    const current = slide.transition;
    const set = (changes) =>
      app.apply((ops, deck) =>
        ops.updateSlide(deck, slide.id, {
          transition:
            changes === null
              ? null
              : { kind: 'fade', durationMs: 500, easing: 'standard', ...current, ...changes },
        }),
      );
    const nodes = [
      heading(t.title),
      field(
        t.transition,
        select(
          [
            ['', t.standardTransition],
            ['none', app.strings.none],
            ['fade', t.fade],
            ['morph', t.morph],
          ],
          current?.kind ?? '',
          (kind) => set(kind === '' ? null : { kind }),
        ),
        'transition',
      ),
    ];
    if (current !== undefined) {
      nodes.push(
        field(
          t.duration,
          number(
            current.durationMs,
            (value) => set({ durationMs: whole(value, 500) }),
            'transition-duration',
          ),
          'transition-duration',
        ),
      );
    }
    if (current?.kind === 'morph' && previous !== undefined) {
      const sources = (previous.objects ?? []).map((object) => [object.id, app.objectName(object)]);
      for (const object of slide.objects ?? []) {
        const from = current.map?.find((pair) => pair.to.includes(object.id))?.from ?? '';
        nodes.push(
          field(
            t.growsFrom(app.objectName(object)),
            select([['', t.fades], ...sources], from, (source) => {
              const pairs = new Map(
                (current.map ?? []).map((pair) => [
                  pair.from,
                  pair.to.filter((id) => id !== object.id),
                ]),
              );
              if (source !== '') pairs.set(source, [...(pairs.get(source) ?? []), object.id]);
              const map = [...pairs]
                .filter(([, to]) => to.length > 0)
                .map(([key, to]) => ({ from: key, to }));
              set({ map: map.length > 0 ? map : undefined });
            }),
            `morph-${object.id}`,
          ),
        );
      }
    }
    const beats = (slide.objects ?? [])
      .filter((object) => object.hidden !== true && object.slot !== 'title')
      .map((object) => ({ objects: [object.id] }));
    if (beats.length > 0) {
      const row = el('div', 'ak-de-row');
      row.append(
        button('choreograph', t.choreograph, () =>
          app.apply((ops, deck) => ops.choreographSlide(deck, slide.id, beats)),
        ),
      );
      nodes.push(row);
    }
    nodes.push(...preview(slide.id));
    return nodes;
  }

  return { objectSection, slideSection, stop };
}
