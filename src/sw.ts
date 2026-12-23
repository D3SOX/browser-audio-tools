import {
  addRoute,
  getCacheKeyForURL,
  matchPrecache,
  precache,
} from '@vite-pwa/workbox-swkit/precaching';
import { registerRoute } from '@vite-pwa/workbox-swkit/routing';
import { NetworkOnly } from '@vite-pwa/workbox-swkit/strategies';
import { SHARE_PATH, storeSharedFiles } from './frontend/sharedFiles';

declare const self: ServiceWorkerGlobalScope;

precache(self.__WB_MANIFEST);

// An updated service worker waits until all tabs are closed, so open tabs keep
// the assets they still need. Pages come from the network, so opening or
// refreshing the app shows the latest version anyway. The stored copy is for
// offline use. Unknown URLs still return a 404.
registerRoute(
  ({ request, url }) =>
    request.mode === 'navigate' && !!getCacheKeyForURL(url.pathname),
  new NetworkOnly({
    networkTimeoutSeconds: 3,
    plugins: [
      {
        handlerDidError: ({ request }) =>
          matchPrecache(new URL(request.url).pathname),
      },
    ],
  }),
);

registerRoute(
  ({ url }) => url.pathname === SHARE_PATH,
  ({ request }) => storeSharedFiles(request),
  'POST',
);

addRoute();
