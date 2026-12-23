/** Where other apps on Android send files to. Only the service worker has it. */
export const SHARE_PATH = '/share';

const CACHE_NAME = 'shared-files';

/** Keep shared files until the app has loaded. Runs in the service worker. */
export async function storeSharedFiles(request: Request): Promise<Response> {
  const form = await request.formData();
  await caches.delete(CACHE_NAME);
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    form
      .getAll('files')
      .filter((entry) => entry instanceof File)
      .map((file, i) =>
        cache.put(
          `/shared/${i}/${encodeURIComponent(file.name)}`,
          new Response(file),
        ),
      ),
  );
  return Response.redirect('/?shared', 303);
}

/** Get the files that another app has just shared with this one. */
export async function takeSharedFiles(): Promise<File[]> {
  if (!new URLSearchParams(window.location.search).has('shared')) return [];
  window.history.replaceState(null, '', window.location.pathname);

  const cache = await caches.open(CACHE_NAME);
  const files: File[] = [];
  for (const { url } of await cache.keys()) {
    const blob = await (await cache.match(url))?.blob();
    const name = decodeURIComponent(url.split('/').at(-1) ?? '');
    if (blob) files.push(new File([blob], name, { type: blob.type }));
  }
  await caches.delete(CACHE_NAME);
  return files;
}
