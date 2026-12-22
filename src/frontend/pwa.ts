import { downloadFFmpegCore } from '../lib/audioProcessor';

function prepareOfflineUse() {
  downloadFFmpegCore().catch((error) => {
    console.warn('[pwa] could not download FFmpeg for offline use', error);
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((error) => {
    console.warn('[pwa] service worker registration failed', error);
  });

  // The FFmpeg core is large, so only download it upfront for the installed
  // app. In a browser tab it is stored after its first use.
  if (window.matchMedia('(display-mode: standalone)').matches) {
    prepareOfflineUse();
  } else {
    window.addEventListener('appinstalled', prepareOfflineUse, { once: true });
  }
}
