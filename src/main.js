import { CapacitorHttp, Capacitor, registerPlugin } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Clipboard } from '@capacitor/clipboard';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { api } from './backend.js';
import { dividendPdf } from './pdf.js';

/* De schermen roepen google.script.run.withSuccessHandler(..).functie(..) aan,
   zoals in de Apps Script-versie. Hier sturen we dat naar de lokale api. */
const run = {
  withSuccessHandler(ok) {
    let fail = () => {};
    const p = new Proxy({}, {
      get(_, name) {
        if (name === 'withFailureHandler') return f => { fail = f; return p; };
        return (...args) => {
          const fn = api[name];
          if (!fn) { fail(new Error('Onbekende functie ' + String(name))); return; }
          Promise.resolve().then(() => fn(...args)).then(ok, e => fail(e));
        };
      }
    });
    return p;
  }
};
window.google = { script: { run } };
window.openExternal = url => Browser.open({ url });
window.readClipboard = async () => (await Clipboard.read()).value;

/* PDF bewaren via "Opslaan als": de gebruiker kiest zelf de map. Geeft true als er echt bewaard is. */
const SaveFile = registerPlugin('SaveFile');
window.saveDividendPdf = async (year, rows, made) =>
  (await SaveFile.save({ name: 'Dividenden-aandelen-' + year + '.pdf', data: dividendPdf(year, rows, made) })).saved;

/* PDF maken en het deelvenster van Android openen, bv. om te mailen. */
window.exportDividendPdf = async (year, rows, made) => {
  const path = 'Dividenden-aandelen-' + year + '.pdf';
  const f = await Filesystem.writeFile({ path, data: dividendPdf(year, rows, made), directory: Directory.Cache });
  try { await Share.share({ title: path, files: [f.uri], dialogTitle: 'PDF delen' }); }
  catch (e) { if (!/cancel/i.test(String((e && e.message) || e))) throw e; }
};

/* ---------------- automatische updates ---------------- */
async function checkUpdates() {
  if (!Capacitor.isNativePlatform()) return;
  try { await CapacitorUpdater.notifyAppReady(); } catch (e) { /* geen probleem */ }
  let build;
  try { build = await (await fetch('build.json', { cache: 'no-store' })).json(); } catch (e) { return; }
  if (!build.repo) return;
  let latest;
  try {
    const r = await CapacitorHttp.get({ url: 'https://github.com/' + build.repo + '/releases/latest/download/version.json?t=' + Date.now() });
    latest = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  } catch (e) { return; }
  if (!latest) return;

  // 1. nieuwe versie van de app zelf (APK): vraagt één tik
  try {
    const info = await App.getInfo();
    if (Number(latest.apk) > Number(info.build)) {
      const b = document.getElementById('apkUpd');
      if (b) {
        b.hidden = false;
        b.onclick = () => Browser.open({ url: latest.apkUrl });
      }
      return; // eerst de nieuwe APK, die bevat ook de nieuwste schermen
    }
  } catch (e) { /* verder met schermen */ }

  // 2. nieuwe schermen en berekeningen: volledig automatisch
  if (Number(latest.web) > Number(build.web) && latest.zipUrl) {
    if (updating) return;
    updating = true;
    say('Nieuwe versie ' + latest.web + ' wordt geladen…', 60000);
    try {
      const v = await CapacitorUpdater.download({ url: latest.zipUrl, version: String(latest.web), checksum: latest.sha256 || '' });
      say('Nieuwe versie geïnstalleerd, de app herstart…', 4000);
      await CapacitorUpdater.set(v); // herlaadt de app met de nieuwe versie
    } catch (e) {
      say('Bijwerken mislukt: ' + ((e && (e.message || e.errorMessage)) || e), 8000);
    } finally { updating = false; }
  }
}
let updating = false;
function say(t, ms) { if (typeof window.toast === 'function') window.toast(t, ms); }
window.appVersion = async () => {
  let b = {}; try { b = await (await fetch('build.json', { cache: 'no-store' })).json(); } catch (e) {}
  let a = {}; try { a = await App.getInfo(); } catch (e) {}
  return 'App ' + (a.build || '?') + ' · schermen ' + (b.web || '?');
};
checkUpdates();
App.addListener('resume', () => { checkUpdates(); });
