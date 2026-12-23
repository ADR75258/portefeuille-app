// Bouwt de map www/ (de schermen van de app) uit src/.
import { build } from 'esbuild';
import { mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';

rmSync('www', { recursive: true, force: true });
mkdirSync('www', { recursive: true });
copyFileSync('src/index.html', 'www/index.html');
copyFileSync('src/core.js', 'www/core.js');
copyFileSync('node_modules/chart.js/dist/chart.umd.js', 'www/chart.umd.min.js');
// Lettertype Hanken Grotesk (open licentie), zit mee in de app
const font = 'node_modules/@fontsource-variable/hanken-grotesk/';
copyFileSync(font + 'files/hanken-grotesk-latin-wght-normal.woff2', 'www/font.woff2');
copyFileSync(font + 'LICENSE', 'www/font-licentie.txt');
await build({ entryPoints: ['src/main.js'], bundle: true, format: 'iife', target: 'es2020', minify: true, outfile: 'www/app.js' });
writeFileSync('www/build.json', JSON.stringify({
  web: Number(process.env.WEB_VERSION || 0),
  repo: process.env.GITHUB_REPOSITORY || ''
}));
console.log('www klaar, versie', process.env.WEB_VERSION || 0);
