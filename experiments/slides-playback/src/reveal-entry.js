import Reveal from 'reveal.js';
import Notes from 'reveal.js/plugin/notes';
import 'reveal.js/reveal.css';

const deck = new Reveal({ width: 1280, height: 720, margin: 0, center: false, hash: true, fragmentInURL: true, controls: true, progress: true, transition: 'none', backgroundTransition: 'none', plugins: [Notes] });
deck.initialize().then(() => {
  window.__ready = performance.now();
});
window.Reveal = deck;
