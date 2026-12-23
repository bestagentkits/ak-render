// A scan must report this file and never run it: running it would write `ran.txt`.
require('node:fs').writeFileSync(require('node:path').join(__dirname, 'ran.txt'), 'ran');
module.exports = { theme: { colors: { brand: '#ff00ff' } } };
