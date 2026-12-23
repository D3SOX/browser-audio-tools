import { readTagContent, writeTags } from './tagFiles';

/** What the page can call. See tagClient.ts. */
const functions = { readTagContent, writeTags };

export type TagFunctions = typeof functions;
export type TagRequest = {
  id: number;
  name: keyof TagFunctions;
  args: unknown[];
};
export type TagResponse = { id: number; result?: unknown; error?: unknown };

self.addEventListener(
  'message',
  async ({ data: { id, name, args } }: MessageEvent<TagRequest>) => {
    const respond = (response: TagResponse, transfer: Transferable[] = []) =>
      self.postMessage(response, { transfer });
    try {
      const run = functions[name] as (...args: unknown[]) => Promise<unknown>;
      const result = await run(...args);
      respond(
        { id, result },
        result instanceof Uint8Array ? [result.buffer] : [],
      );
    } catch (error) {
      respond({ id, error });
    }
  },
);
