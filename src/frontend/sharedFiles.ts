/** Where other apps on Android send files to. Only the service worker has it. */
export const SHARE_PATH = '/share';

/** Every share has its own cache, named after the time it arrived. */
const CACHE_PREFIX = 'shared-files-';

/** Files that nobody has opened by then never will be. */
const MAX_AGE = 60 * 60 * 1000;

async function deleteOldShares(now: number) {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter(
        (name) =>
          name.startsWith(CACHE_PREFIX) &&
          now - Number(name.slice(CACHE_PREFIX.length)) > MAX_AGE,
      )
      .map((name) => caches.delete(name)),
  );
}

/** Keep shared files until the app has loaded. Runs in the service worker. */
export async function storeSharedFiles(request: Request): Promise<Response> {
  const form = await request.formData();
  const id = Date.now();
  await deleteOldShares(id);
  const cache = await caches.open(CACHE_PREFIX + id);
  try {
    // One after another, as the cache returns them in the order they were added.
    for (const [i, file] of form.getAll('files').entries()) {
      if (file instanceof File) {
        const url = `/shared/${i}/${encodeURIComponent(file.name)}`;
        await cache.put(url, new Response(file));
      }
    }
  } catch (error) {
    // Most likely the storage is full, so don't keep the first files.
    await caches.delete(CACHE_PREFIX + id);
    throw error;
  }
  return Response.redirect(`/?shared=${id}`, 303);
}

/** Get the files that another app has just shared with this window. */
export async function takeSharedFiles(): Promise<File[]> {
  const id = new URLSearchParams(window.location.search).get('shared');
  if (!id) return [];
  const cache = await caches.open(CACHE_PREFIX + id);
  const files: File[] = [];
  for (const { url } of await cache.keys()) {
    const blob = await (await cache.match(url))?.blob();
    const name = decodeURIComponent(url.split('/').at(-1) ?? '');
    if (blob) files.push(new File([blob], name, { type: blob.type }));
  }
  // Until here, reloading the page would try again.
  await caches.delete(CACHE_PREFIX + id);
  window.history.replaceState(null, '', window.location.pathname);
  return files;
}
