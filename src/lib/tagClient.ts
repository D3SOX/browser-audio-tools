import type { TagFunctions, TagRequest, TagResponse } from './tagWorker';

type Call = {
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
};

let worker: Worker | null = null;
let callCounter = 0;
const calls = new Map<number, Call>();

/** Large files take seconds, so TagLib runs in a worker to not block the page. */
function startWorker(): Worker {
  const newWorker = new Worker(new URL('./tagWorker.ts', import.meta.url), {
    type: 'module',
  });
  newWorker.addEventListener(
    'message',
    ({ data: { id, result, error } }: MessageEvent<TagResponse>) => {
      const call = calls.get(id);
      calls.delete(id);
      if (error === undefined) call?.resolve(result);
      else call?.reject(error);
    },
  );
  newWorker.addEventListener('error', ({ message }) => {
    // It could not load or has crashed, so let the next call start a new one.
    worker = null;
    for (const { reject } of calls.values()) {
      reject(new Error(`The tag editor has failed. ${message ?? ''}`.trim()));
    }
    calls.clear();
  });
  return newWorker;
}

const call =
  <Name extends keyof TagFunctions>(
    name: Name,
    getTransfer: (...args: Parameters<TagFunctions[Name]>) => Transferable[],
  ) =>
  (...args: Parameters<TagFunctions[Name]>) => {
    worker ??= startWorker();
    callCounter += 1;
    const request: TagRequest = { id: callCounter, name, args };
    const result = new Promise((resolve, reject) => {
      calls.set(request.id, { resolve, reject });
    });
    worker.postMessage(request, getTransfer(...args));
    return result as ReturnType<TagFunctions[Name]>;
  };

export const readTagContent = call('readTagContent', () => []);

/** Takes the data away from the caller, as copying it would need more memory. */
export const writeTags = call('writeTags', (data) => [data.buffer]);
