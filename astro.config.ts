import { resolve } from 'node:path';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import { AstroPWAIntegration } from '@vite-pwa/astro';
import { defineConfig, fontProviders } from 'astro/config';
import { SHARE_PATH } from './src/frontend/sharedFiles';

const AUDIO_FILE_TYPES = {
  'audio/mpeg': ['.mp3'],
  'audio/flac': ['.flac'],
  'audio/mp4': ['.m4a', '.m4b'],
  'audio/aac': ['.aac'],
  'audio/ogg': ['.ogg', '.oga', '.opus'],
  'audio/wav': ['.wav'],
  'audio/aiff': ['.aiff', '.aif'],
};

export default defineConfig({
  site: 'https://browser-audio-tools.d3sox.me',
  // Creates /trim.html instead of /trim/index.html, which the service worker
  // also finds as /trim.
  build: { format: 'file' },
  trailingSlash: 'never',
  integrations: [
    react(),
    sitemap(),
    AstroPWAIntegration({
      // BaseLayout registers the service worker.
      injectRegister: false,
      strategies: 'buildSW',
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
            accept: AUDIO_FILE_TYPES,
          },
        ],
        // Lets other apps on Android share files with the installed app.
        share_target: {
          action: SHARE_PATH,
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            files: [
              {
                name: 'files',
                accept: [
                  'audio/*',
                  'video/*',
                  ...Object.values(AUDIO_FILE_TYPES).flat(),
                ],
              },
            ],
          },
        },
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
      buildSW: {
        swSrc: 'src/sw.ts',
        globPatterns: ['**/*.{js,css,html,woff2,wasm}'],
        // The app stores the core that the browser needs itself.
        globIgnores: ['**/ffmpeg-core*'],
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
    // Lets workers load modules on demand.
    worker: { format: 'es' },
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
  },
});
