import type { TagLib } from 'taglib-wasm';
import wasmUrl from 'taglib-wasm/taglib-web.wasm?url';

/** Load TagLib, which edits tags without changing the rest of a file. */
export async function loadTagLib(): Promise<TagLib> {
  const { TagLib } = await import('taglib-wasm');
  return TagLib.initialize({ wasmUrl });
}
