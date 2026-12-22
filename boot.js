// Runs before the app: a readable message instead of a broken page on outdated browsers
if (!window.CSS || !CSS.supports('color', 'light-dark(#fff,#000)') || !window.structuredClone) {
  document.addEventListener('DOMContentLoaded', function () {
    document.body.innerHTML = '<div style="padding:40px 24px;font:18px/1.5 sans-serif;max-width:560px;margin:auto"><b style="font-size:24px">Bitte Chrome aktualisieren</b><p>Lernheft braucht eine neuere Version von Chrome (ab 123). \u00d6ffne den Play Store, suche nach \u201eChrome\u201c und tippe auf \u201eAktualisieren\u201c. Danach diese Seite neu laden.</p></div>';
  });
}
