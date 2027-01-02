window.__hepzibaDeferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault();
  window.__hepzibaDeferredInstallPrompt = e;
  window.dispatchEvent(new CustomEvent('hepziba:beforeinstallprompt'));
});
window.addEventListener('appinstalled', function () {
  window.__hepzibaDeferredInstallPrompt = null;
});
