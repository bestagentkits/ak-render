// Spike controller: slide and step state, keyboard and clicker, touch, hash
// resume, presenter window with inline fallback, and in-place title edit + save.
(() => {
  const root = document.documentElement;
  // Kept before any runtime change, so a saved copy carries no playback state.
  const pristine = `<!doctype html>\n${root.outerHTML}`;
  root.classList.add('js');
  const data = JSON.parse(document.getElementById('deck').textContent);
  const slides = [...document.querySelectorAll('main section')].filter((s) => !s.hasAttribute('data-hidden'));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const isPresenter = location.hash === '#presenter';
  let index = 0;
  let step = 0;
  let peer = isPresenter ? window.opener : null;
  const stepsOf = (i) => Math.max(0, ...[...slides[i].querySelectorAll('[data-step]')].map((e) => Number(e.dataset.step)));
  const notesOf = (id) => data.slides.find((s) => s.id === id)?.notes ?? '';
  const aside = document.querySelector('aside');

  function fit() {
    root.style.setProperty('--fit', String(Math.min(innerWidth / 1280, innerHeight / 720)));
  }
  function show(nextIndex, nextStep, announce = true) {
    index = Math.min(Math.max(nextIndex, 0), slides.length - 1);
    // Reduced motion shows the complete slide: reveals are not replayed.
    step = reduced.matches ? stepsOf(index) : Math.min(Math.max(nextStep, 0), stepsOf(index));
    slides.forEach((s, i) => {
      s.classList.toggle('is-current', i === index);
      s.setAttribute('aria-hidden', String(i !== index));
      for (const e of s.querySelectorAll('[data-step]')) e.classList.toggle('is-shown', i === index && Number(e.dataset.step) <= step);
    });
    const id = slides[index].id;
    if (!isPresenter) history.replaceState(null, '', `#${id}/${step}`);
    try {
      localStorage.setItem(`ak-deck:${data.meta.title}`, `${id}/${step}`);
    } catch {
      /* storage can be unavailable on file:// */
    }
    if (aside && !aside.hidden) aside.textContent = `${index + 1}/${slides.length}\n\n${notesOf(id)}`;
    if (announce) peer?.postMessage({ deck: data.meta.title, id, step }, '*');
  }
  const next = () => (step < stepsOf(index) ? show(index, step + 1) : index < slides.length - 1 && show(index + 1, 0));
  const back = () => (step > 0 && !reduced.matches ? show(index, step - 1) : index > 0 && show(index - 1, stepsOf(index - 1)));

  function present() {
    const popup = window.open(`${location.href.split('#')[0]}#presenter`, 'ak-presenter', 'width=900,height=600');
    if (popup) {
      peer = popup;
      return;
    }
    // Popup blocked: show the notes beside the slide instead.
    aside.hidden = false;
    show(index, step);
  }
  addEventListener('message', (event) => {
    if (event.data?.deck !== data.meta.title || (peer && event.source !== peer)) return;
    peer = event.source;
    if (event.data.hello) return show(index, step);
    show(slides.findIndex((s) => s.id === event.data.id), event.data.step, false);
  });

  const actions = { next, back, present, blackout: () => root.classList.toggle('blackout'), full: () => root.requestFullscreen?.().catch(() => {}), save };
  addEventListener('keydown', (event) => {
    if (event.target.isContentEditable || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.('button') && (event.key === ' ' || event.key === 'Enter')) return;
    const keys = { ArrowRight: next, ArrowDown: next, PageDown: next, ' ': next, ArrowLeft: back, ArrowUp: back, PageUp: back, Home: () => show(0, 0), End: () => show(slides.length - 1, 0), b: actions.blackout, '.': actions.blackout, s: present, f: actions.full, e: edit };
    const action = keys[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  });
  document.querySelector('nav').addEventListener('click', (event) => actions[event.target.closest('button')?.dataset.do]?.());
  let touchX;
  addEventListener('touchstart', (e) => (touchX = e.changedTouches[0].clientX), { passive: true });
  addEventListener('touchend', (e) => {
    const delta = e.changedTouches[0].clientX - touchX;
    if (Math.abs(delta) > 40) (delta < 0 ? next : back)();
  });

  // Editing: the embedded deck JSON is the model; the DOM mirrors it.
  const edits = new Map();
  function edit() {
    if (!data.editable) return;
    const target = slides[index].querySelector('[data-title] p');
    if (!target) return;
    target.contentEditable = 'plaintext-only';
    target.focus();
    target.oninput = () => edits.set(target.closest('[data-title]').id, target.textContent);
  }
  function save() {
    if (!data.editable) return;
    const copy = new DOMParser().parseFromString(pristine, 'text/html');
    const model = JSON.parse(copy.getElementById('deck').textContent);
    for (const [id, text] of edits) {
      for (const slide of model.slides) for (const object of slide.objects ?? []) if (object.id === id) object.text = text;
      copy.querySelector(`#${id} p`).textContent = text;
    }
    copy.getElementById('deck').textContent = JSON.stringify(model).replace(/</g, '\\u003c');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([`<!doctype html>\n${copy.documentElement.outerHTML}`], { type: 'text/html' }));
    link.download = 'deck-copy.html';
    link.click();
  }

  addEventListener('resize', fit);
  addEventListener('hashchange', () => {
    const [id, at] = location.hash.slice(1).split('/');
    const found = slides.findIndex((s) => s.id === id);
    if (found >= 0) show(found, Number(at) || 0);
  });
  fit();
  let saved = location.hash.slice(1);
  try {
    saved ||= localStorage.getItem(`ak-deck:${data.meta.title}`) ?? '';
  } catch {
    /* see above */
  }
  const [id, at] = saved.split('/');
  show(Math.max(0, slides.findIndex((s) => s.id === id)), Number(at) || 0, false);
  if (isPresenter) {
    aside.hidden = false;
    show(index, step, false);
    peer?.postMessage({ deck: data.meta.title, hello: true }, '*');
  }
  window.__ready = performance.now();
})();
