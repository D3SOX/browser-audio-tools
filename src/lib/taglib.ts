import { TagLib } from 'taglib-wasm';
import wasmUrl from 'taglib-wasm/taglib-web.wasm?url';

/** Load TagLib, which edits tags without changing the rest of a file. */
export const loadTagLib = () => TagLib.initialize({ wasmUrl });
