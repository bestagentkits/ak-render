/** Fixed player. Input is limited to generated fragment IDs and enumerated attributes. */
export const PLAYER = `
(() => {
  const screens = [...document.querySelectorAll('section')];
  const bar = document.querySelector('header');
  const back = document.getElementById('back');
  const restart = document.getElementById('restart');
  const hints = document.getElementById('hints');
  const count = document.getElementById('count');
  const history = [];
  let page = screens[0], overlay, opener;
  const active = () => overlay || page;
  function show(effect, focus) {
    const front = active();
    for (const screen of screens) {
      screen.classList.toggle('current', screen === page);
      screen.classList.toggle('overlay', screen === overlay);
      screen.inert = screen !== front;
      screen.removeAttribute('data-effect');
      if (screen === overlay) {
        screen.setAttribute('role', 'dialog');
        screen.setAttribute('aria-modal', 'true');
      } else {
        screen.removeAttribute('role');
        screen.removeAttribute('aria-modal');
      }
    }
    bar.inert = !!overlay;
    back.disabled = !history.length;
    count.textContent = 'Screen ' + (screens.indexOf(front) + 1) + ' of ' + screens.length;
    front.dataset.effect = effect;
    document.documentElement.classList.add('live');
    (focus && front.contains(focus) ? focus : front).focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  function close(effect = 'instant') {
    overlay = undefined;
    show(effect, opener);
    opener = undefined;
  }
  function previous(effect) {
    if (overlay) return close(effect);
    const entry = history.pop();
    if (!entry) return;
    page = entry.page;
    show(effect, entry.focus);
  }
  function follow(link) {
    if (!active().contains(link)) return;
    const target = document.getElementById(link.hash.slice(1));
    if (!screens.includes(target)) return;
    const { action, transition } = link.dataset;
    if (action === 'close' && overlay) return close(transition);
    if (action === 'back' && (overlay || history.length)) return previous(transition);
    if (action === 'overlay' && target !== page) {
      if (!overlay) opener = link;
      overlay = target;
    } else {
      if (target !== page) {
        history.push({ page, focus: overlay ? opener : link });
        if (history.length > 64) history.shift();
      }
      overlay = opener = undefined;
      page = target;
    }
    show(transition);
  }
  restart.onclick = () => {
    history.length = 0;
    page = screens[0];
    show('instant');
  };
  back.onclick = () => previous('instant');
  hints.onclick = () => {
    const on = document.documentElement.classList.toggle('hints');
    hints.setAttribute('aria-pressed', String(on));
  };
  for (const screen of screens) {
    screen.querySelector('.close').onclick = () => close();
    screen.onclick = (event) => {
      if (event.target === overlay) close();
    };
    for (const link of screen.querySelectorAll('.hit')) {
      link.onclick = (event) => {
        event.preventDefault();
        follow(link);
      };
      link.onkeydown = (event) => {
        if (event.key === ' ' && !event.repeat) {
          event.preventDefault();
          follow(link);
        }
      };
      // Pointer movement, never mere arrival of another screen under a
      // stationary cursor. A touch or keyboard can always activate the link.
      if (link.dataset.on === 'hover') link.onpointermove = (event) => {
        if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) follow(link);
      };
    }
  }
  document.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (event.key === 'Escape' && overlay) close();
    if (event.key === 'Backspace') {
      event.preventDefault();
      previous('instant');
    }
  });
  show('instant');
})();
`;

export const STYLE = `
*{box-sizing:border-box}
:root{font:15px/1.4 "AK Geist",system-ui,sans-serif;--bg:#edf1ef;--paper:#fafcfb;--ink:#17362f;--muted:#50685f;--line:#cfdcd6;--dot:#233c3215;--focus:#0969d2;--ak-motion-duration:230ms;color:var(--ink);background:var(--bg)}
@media(prefers-color-scheme:dark){:root{--bg:#121c1b;--paper:#1b2b28;--ink:#effff9;--muted:#aac6bb;--line:#30453e;--dot:#afffe615;--focus:#77c5ff}}
body{margin:0;background-image:radial-gradient(var(--dot) .9px,transparent 1px);background-size:18px 18px}
header,.tools,button,.brand,footer{display:flex;align-items:center;gap:9px}
header{justify-content:space-between;min-height:68px;padding:10px clamp(12px,3.5vw,64px);border-bottom:1px solid var(--line);background:var(--paper)}
.brand{font-weight:650;letter-spacing:-.5px;font-size:18px}
.brand svg{color:#168968}
button{justify-content:center;min-width:40px;min-height:40px;color:inherit;font:inherit;font-size:14px;font-weight:550;background:none;border:1px solid var(--line);border-radius:12px;padding:0 13px;cursor:pointer}
button:disabled{opacity:.42;cursor:default}
button:enabled:hover,button[aria-pressed=true]{background:var(--ink);color:var(--paper)}
button svg{width:18px;height:18px}
:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
section{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px 14px;gap:16px;break-inside:avoid;outline:none}
figure{margin:0;position:relative;width:min(100%,var(--width));background:transparent;box-shadow:0 18px 48px #082e251e,0 2px 5px #11291a18;isolation:isolate}
figure>svg{display:block;width:100%;height:auto}
.hit{position:absolute;display:block;transform-origin:0 0;touch-action:manipulation}
.hit:hover,.hints .hit{background:#3297ff28;outline:2px dashed #2996ff;outline-offset:-2px}
.hit:focus-visible{outline:3px solid #0065dc;outline-offset:1px;box-shadow:0 0 0 6px white}
nav{display:flex;flex-wrap:wrap;gap:12px;justify-content:center;max-width:100%;align-items:baseline}
nav a{color:var(--focus);text-underline-offset:3px;overflow-wrap:anywhere}
footer{justify-content:center;min-height:48px;color:var(--muted);font-size:13px;font-weight:500;font-variant-numeric:tabular-nums}
.tools,footer,.close{display:none}
.live .tools,.live footer,.live .overlay .close{display:flex}
.live section{min-height:calc(100svh - 116px)}
.live section:not(.current,.overlay),.live nav{display:none}
.live figure{width:min(100%,var(--width),calc(max(420px,100svh - 156px) * var(--ratio)))}
.live .overlay{position:fixed;inset:0;z-index:1;min-height:0;overflow:auto;background:#071e1c9e;justify-content:safe center;backdrop-filter:blur(3px)}
.close{background:var(--paper);padding:0 16px}
@media(max-width:600px){.tools span{display:none}.tools{gap:6px}button{padding:0 9px}.brand{font-size:16px;gap:7px}header{min-height:60px}.live section{padding:12px;min-height:calc(100svh - 104px)}.live figure{width:min(100%,var(--width),calc(max(400px,100svh - 132px) * var(--ratio)))}footer{min-height:44px}}
@media (prefers-reduced-motion:no-preference){
  @keyframes proto-fade{from{opacity:.35}}
  @keyframes proto-in-left{from{transform:translateX(20px);opacity:.5}}
  @keyframes proto-in-right{from{transform:translateX(-20px);opacity:.5}}
  [data-effect=dissolve] figure{animation:proto-fade var(--ak-motion-duration) ease-out}
  [data-effect=slide-left] figure{animation:proto-in-left var(--ak-motion-duration) ease-out}
  [data-effect=slide-right] figure{animation:proto-in-right var(--ak-motion-duration) ease-out}
}
@media print{
  :root{color:black;background:white}
  body{background:none}
  header,footer,.close,.live .overlay .close,.live footer,.hit{display:none}
  .live section,.live section:not(.current,.overlay),.live .overlay{display:flex;position:static;min-height:0;background:none;backdrop-filter:none;overflow:visible}
  .live nav{display:flex}
  figure,.live figure{animation:none!important;box-shadow:none;width:min(100%,var(--width),calc(80vh * var(--ratio)))}
  section+section{break-before:page}
}
`;
