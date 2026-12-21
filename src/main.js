import { CapacitorHttp, Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Clipboard } from '@capacitor/clipboard';
import { api } from './backend.js';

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
    try {
      const v = await CapacitorUpdater.download({ url: latest.zipUrl, version: String(latest.web) });
      await CapacitorUpdater.set(v); // herlaadt de app met de nieuwe versie
    } catch (e) { /* volgende keer opnieuw */ }
  }
}
checkUpdates();
App.addListener('resume', () => { checkUpdates(); });
