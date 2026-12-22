import singleWasmURL from '@ffmpeg/core/wasm?url';
import singleCoreURL from '@ffmpeg/core?url';
import multiWasmURL from '@ffmpeg/core-mt/wasm?url';
import multiCoreURL from '@ffmpeg/core-mt?url';

const CORE_CACHE_PREFIX = 'ffmpeg-core-';

function selectCore() {
  // Threads need SharedArrayBuffer, which needs the COOP and COEP headers.
  const isMultiThreaded = globalThis.crossOriginIsolated === true;
  console.info(
    `[ffmpeg] using the ${isMultiThreaded ? 'multi' : 'single'}-threaded core`,
  );
  return isMultiThreaded
    ? { js: multiCoreURL, wasm: multiWasmURL }
    : { js: singleCoreURL, wasm: singleWasmURL };
}

type Core = ReturnType<typeof selectCore>;

/** Open the cache for the core files and delete those of older versions. */
async function openCoreCache(core: Core): Promise<Cache | null> {
  // The build adds a content hash to the URL.
  const cacheName = CORE_CACHE_PREFIX + core.wasm;
  try {
    const names = await caches.keys();
    await Promise.all(
      names
        .filter(
          (name) => name.startsWith(CORE_CACHE_PREFIX) && name !== cacheName,
        )
        .map((name) => caches.delete(name)),
    );
    return await caches.open(cacheName);
  } catch (error) {
    // Unavailable in insecure contexts and some private browsing modes.
    console.warn('[ffmpeg] offline storage is unavailable', error);
    return null;
  }
}

/**
 * Fetch the core files, keeping a copy so FFmpeg also loads offline. The
 * browser's HTTP cache isn't enough because it can evict files at any time.
 */
async function fetchCore(): Promise<{ js: Response; wasm: Response }> {
  const core = selectCore();
  const cache = await openCoreCache(core);

  const fetchFile = async (url: string): Promise<Response> => {
    const cached = await cache?.match(url).catch(() => undefined);
    if (cached) return cached;

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
    }
    // Processing still works without the copy, e.g. when storage is full.
    await cache?.put(url, response.clone()).catch((error) => {
      console.warn('[ffmpeg] could not store core for offline use', error);
    });
    return response;
  };

  const [js, wasm] = await Promise.all([
    fetchFile(core.js),
    fetchFile(core.wasm),
  ]);
  return { js, wasm };
}

/** Download the FFmpeg core ahead of its first use, so it works offline. */
export async function downloadFFmpegCore(): Promise<void> {
  await fetchCore();
}

/** Object URLs of the core files. Revoke them when the worker is gone. */
export async function getCoreURLs(): Promise<{
  coreURL: string;
  wasmURL: string;
}> {
  const { js, wasm } = await fetchCore();
  const toURL = async (response: Response, type: string) =>
    URL.createObjectURL(new Blob([await response.arrayBuffer()], { type }));
  const [coreURL, wasmURL] = await Promise.all([
    toURL(js, 'text/javascript'),
    toURL(wasm, 'application/wasm'),
  ]);
  return { coreURL, wasmURL };
}
