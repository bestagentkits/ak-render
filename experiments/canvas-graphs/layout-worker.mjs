import { arrange } from './layout.mjs';

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ positions: arrange(data.doc, data.direction) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
