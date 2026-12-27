// The real compiler serves the preview and all of its WebGL fallbacks.
export function mount({ root, current, element, button, number, select, change, preview }) {
  let active;
  const frame = element('iframe');
  frame.title = 'Scene preview';
  const stage = element('div', undefined, 'stage');
  const panel = element('aside');
  stage.append(
    frame,
    element('p', 'Compiled scene · A labelled plan remains available without WebGL.', 'muted'),
  );
  root.append(stage, panel);
  function render() {
    const { state, preview: url } = current();
    const { scene, sceneLocks } = state;
    if (frame.getAttribute('src') !== url) frame.src = url;
    active ??= scene.objects[0].id;
    const object = scene.objects.find((item) => item.id === active);
    const locked = sceneLocks.includes(scene.id);
    const fixed = locked || sceneLocks.includes(active);
    const property = (name, label, options, fallback) =>
      select(
        label,
        options,
        object[name] ?? fallback,
        (value) =>
          change(() => {
            object[name] = value;
          }),
        fixed,
      );
    const vector = (label, owner, key, readonly) => {
      const fields = element('div', undefined, 'fields');
      for (const [i, axis] of ['X', 'Y', 'Z'].entries())
        fields.append(
          number(
            `${label} ${axis}`,
            owner[key]?.[i] ?? 0,
            (n) =>
              change(() => {
                owner[key] ??= [0, 0, 0];
                owner[key][i] = n;
              }),
            readonly,
          ),
        );
      return fields;
    };
    const paint = element('div', undefined, 'fields');
    paint.append(
      property('material', 'Material', state.materials, 'standard'),
      property('tone', 'Color', state.tones, 'accent'),
      property('shape', 'Primitive', state.shapes, 'box'),
      number(
        'Size',
        object.size ?? 1,
        (n) =>
          change(() => {
            object.size = n;
          }),
        fixed,
      ),
    );
    const run = button('Preview scene', preview);
    run.className = 'primary';
    panel.replaceChildren(
      element('p', 'Scene object', 'tag'),
      select(
        'Object',
        scene.objects.map((item) => [item.id, item.label ?? item.id]),
        active,
        (id) => {
          active = id;
          render();
        },
      ),
      element('p', fixed ? 'Object locked.' : `Stable ID · ${active}`, 'muted'),
      paint,
      vector('Position', object, 'position', fixed),
      vector('Rotation °', object, 'rotation', fixed),
      element('hr'),
      element('h4', 'Camera and light'),
      select(
        'Light rig',
        state.lighting,
        scene.lighting ?? 'studio',
        (value) =>
          change(() => {
            scene.lighting = value;
          }),
        locked,
      ),
      vector('Camera', scene.camera, 'position', locked),
      vector('Target', scene.camera, 'target', locked),
      run,
    );
  }
  return { render };
}
