import wasmFileURL from '@ffmpeg/core/wasm?url';
import coreFileURL from '@ffmpeg/core?url';

const CORE_CACHE_PREFIX = 'ffmpeg-core-';

/** Open the cache for the core files and delete those of older versions. */
async function openCoreCache(): Promise<Cache | null> {
  // The build adds a content hash to the URL.
  const cacheName = CORE_CACHE_PREFIX + wasmFileURL;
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
  const cache = await openCoreCache();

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
    fetchFile(coreFileURL),
    fetchFile(wasmFileURL),
  ]);
  return { js, wasm };
}

/** Download the FFmpeg core ahead of its first use, so it works offline. */
export async function downloadFFmpegCore(): Promise<void> {
  await fetchCore();
}

type CoreURLs = { coreURL: string; wasmURL: string };

async function createCoreURLs(): Promise<CoreURLs> {
  const { js, wasm } = await fetchCore();
  const toURL = async (response: Response, type: string) =>
    URL.createObjectURL(new Blob([await response.arrayBuffer()], { type }));
  const [coreURL, wasmURL] = await Promise.all([
    toURL(js, 'text/javascript'),
    toURL(wasm, 'application/wasm'),
  ]);
  return { coreURL, wasmURL };
}

let coreURLs: Promise<CoreURLs> | null = null;

/** Object URLs of the core files, which all instances share. */
export function getCoreURLs(): Promise<CoreURLs> {
  coreURLs ??= createCoreURLs().catch((error) => {
    // Lets the next job try again.
    coreURLs = null;
    throw error;
  });
  return coreURLs;
}
