import type { ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import { AstroPWAIntegration } from '@vite-pwa/astro';
import { defineConfig, fontProviders } from 'astro/config';
import type { Connect, Plugin, ViteDevServer } from 'vite';

const coiHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  // Safari doesn't support "credentialless".
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

function coiHeadersPlugin(): Plugin {
  return {
    name: 'coi-headers',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(
        (
          _: Connect.IncomingMessage,
          res: ServerResponse,
          next: Connect.NextFunction,
        ) => {
          res.setHeader(
            'Cross-Origin-Opener-Policy',
            coiHeaders['Cross-Origin-Opener-Policy'],
          );
          res.setHeader(
            'Cross-Origin-Embedder-Policy',
            coiHeaders['Cross-Origin-Embedder-Policy'],
          );
          next();
        },
      );
    },
  };
}

export default defineConfig({
  site: 'https://browser-audio-tools.d3sox.me',
  // Creates /trim.html instead of /trim/index.html, which the service worker
  // also finds as /trim.
  build: { format: 'file' },
  trailingSlash: 'never',
  server: { headers: coiHeaders },
  integrations: [
    react(),
    sitemap(),
    AstroPWAIntegration({
      // BaseLayout registers the service worker. An update waits until all tabs
      // are closed, so it never drops loaded files or assets still in use.
      injectRegister: false,
      registerType: 'prompt',
      manifest: {
        id: '/',
        name: 'Browser Audio Tools',
        short_name: 'Audio Tools',
        description:
          'Convert, retag, trim, split, and visualize audio. Works offline, and files never leave your device.',
        lang: 'en',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#0a0a0b',
        theme_color: '#0a0a0b',
        categories: ['music', 'utilities'],
        // Lets the file manager open files with the installed app.
        file_handlers: [
          {
            action: '/',
            accept: {
              'audio/mpeg': ['.mp3'],
              'audio/flac': ['.flac'],
              'audio/mp4': ['.m4a', '.m4b'],
              'audio/aac': ['.aac'],
              'audio/ogg': ['.ogg', '.oga', '.opus'],
              'audio/wav': ['.wav'],
              'audio/aiff': ['.aiff', '.aif'],
            },
          },
        ],
        // A new window keeps the files and results of the ones already open.
        launch_handler: { client_mode: 'navigate-new' },
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      generateSW: {
        globPatterns: ['**/*.{js,css,html,woff2}'],
        // The app stores the core that the browser needs itself.
        globIgnores: ['**/ffmpeg-core*'],
        // Unknown URLs should still return a 404.
        navigateFallback: null,
      },
    }),
  ],
  // Downloaded at build time and self-hosted, so they also work offline.
  fonts: [
    {
      provider: fontProviders.bunny(),
      name: 'Manrope',
      cssVariable: '--font-manrope',
      weights: [400, 500, 600, 700, 800],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'],
      fallbacks: ['system-ui', '-apple-system', 'sans-serif'],
    },
    {
      provider: fontProviders.bunny(),
      name: 'IBM Plex Mono',
      cssVariable: '--font-ibm-plex-mono',
      weights: [400, 500, 600, 700],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'],
      fallbacks: ['SF Mono', 'Monaco', 'monospace'],
    },
  ],
  vite: {
    plugins: [coiHeadersPlugin()],
    resolve: {
      alias: {
        'wavesurfer.js/dist/plugins/regions.js': resolve(
          'node_modules/wavesurfer.js/dist/plugins/regions.js',
        ),
      },
    },
    optimizeDeps: {
      exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
    },
    ssr: {
      external: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
    },
    server: {
      headers: coiHeaders,
    },
  },
});
