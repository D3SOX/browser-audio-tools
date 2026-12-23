import { FFFSType, FFmpeg } from '@ffmpeg/ffmpeg';
import { getCoreURLs } from './ffmpegCore';

export type ProgressCallback = (progress: { percent: number }) => void;

export interface JobOptions {
  onProgress?: ProgressCallback;
  /** Aborting stops FFmpeg and rejects the job with an AbortError. */
  signal?: AbortSignal;
}

function getMaxParallelJobs(): number {
  // Phones and tablets have less memory, and some of their cores are slow.
  const isMobile = globalThis.matchMedia?.('(pointer: coarse)').matches;
  const cores = navigator.hardwareConcurrency || 2;
  return Math.max(1, Math.min(isMobile ? 2 : 8, Math.floor(cores / 2)));
}

/**
 * How many files to process at the same time. FFmpeg encodes audio with a
 * single thread, so this is what makes use of several cores.
 */
export const MAX_PARALLEL_JOBS = getMaxParallelJobs();

/**
 * How many bytes of files all running jobs load into memory. FFmpeg reads the
 * files of a job after that from the disk, which is slow because it does so in
 * small steps.
 */
const MAX_LOADED_BYTES = 1024 ** 3;

const idleInstances: FFmpeg[] = [];
const waitingJobs: { bytes: number; start: () => void }[] = [];
let runningJobs = 0;
let runningBytes = 0;
let tempFileCounter = 0;

/** Start waiting jobs in their order, as long as there is room for them. */
function startJobs() {
  for (;;) {
    const [next] = waitingJobs;
    if (!next) return;
    const hasRoom =
      runningJobs === 0 ||
      (runningJobs < MAX_PARALLEL_JOBS &&
        runningBytes + next.bytes <= MAX_LOADED_BYTES);
    if (!hasRoom) return;
    waitingJobs.shift();
    runningJobs += 1;
    runningBytes += next.bytes;
    next.start();
  }
}

async function loadFFmpeg(): Promise<FFmpeg> {
  try {
    const ff = new FFmpeg();
    await ff.load(await getCoreURLs());
    return ff;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `FFmpeg failed to load. Its first use needs an internet connection. If you are online, a content or privacy blocker may be blocking blob: scripts. Try disabling blockers for this site or use a different browser. Error: ${message}`,
    );
  }
}

/** Returns a unique path that is deleted when the job ends. */
export type TempFile = (extension: string) => string;

/** Makes a file available to FFmpeg until the job ends. Returns its path. */
type AddInput = (file: Blob, filename?: string) => Promise<string>;

/**
 * Run a job that loads files into memory once there is room for them. It must
 * not wait for another one, which could be waiting for it.
 */
export async function withMemory<T>(
  inputs: File[],
  signal: AbortSignal | undefined,
  job: () => Promise<T>,
): Promise<T> {
  const bytes = inputs.reduce((sum, { size }) => sum + size, 0);
  await new Promise<void>((resolve) => {
    waitingJobs.push({ bytes, start: resolve });
    startJobs();
  });
  try {
    signal?.throwIfAborted();
    return await job();
  } finally {
    runningJobs -= 1;
    runningBytes -= bytes;
    startJobs();
  }
}

/**
 * Run a job with exclusive access to an FFmpeg instance. Each one has a single
 * worker and file system, so overlapping jobs would mix up progress events and
 * could delete each other's files. Other jobs use other instances or wait.
 */
export function withFFmpeg<T>(
  inputs: File[],
  signal: AbortSignal | undefined,
  job: (ff: FFmpeg, tempFile: TempFile, addInput: AddInput) => Promise<T>,
): Promise<T> {
  return withMemory(inputs, signal, async () => {
    const ff = idleInstances.pop() ?? (await loadFFmpeg());
    try {
      signal?.throwIfAborted();
      return await runJob(ff, signal, job);
    } finally {
      // Keep one for the next job, and more only while they are needed, as they
      // never give back their memory. Cancelling a job terminates its instance.
      if (ff.loaded) {
        if (waitingJobs.length > 0 || idleInstances.length === 0) {
          idleInstances.push(ff);
        } else {
          ff.terminate();
        }
      }
    }
  });
}

async function runJob<T>(
  ff: FFmpeg,
  signal: AbortSignal | undefined,
  job: (ff: FFmpeg, tempFile: TempFile, addInput: AddInput) => Promise<T>,
): Promise<T> {
  // The worker can't receive messages while FFmpeg runs, so stop it.
  const stop = () => ff.terminate();
  signal?.addEventListener('abort', stop, { once: true });

  const files: string[] = [];
  const tempFile: TempFile = (extension) => {
    tempFileCounter += 1;
    const name = `file_${tempFileCounter}.${extension}`;
    files.push(name);
    return name;
  };
  const mounts: string[] = [];
  let loadedBytes = 0;
  const addInput: AddInput = async (file, filename = '') => {
    if (loadedBytes + file.size <= MAX_LOADED_BYTES) {
      loadedBytes += file.size;
      const path = tempFile(getExtension(filename));
      await ff.writeFile(path, new Uint8Array(await file.arrayBuffer()));
      return path;
    }
    tempFileCounter += 1;
    const directory = `input_${tempFileCounter}`;
    const name = `file.${getExtension(filename)}`;
    await ff.createDir(directory);
    mounts.push(directory);
    const blobs = [{ name, data: file }];
    await ff.mount(FFFSType.WORKERFS, { blobs }, directory);
    return `${directory}/${name}`;
  };
  try {
    return await job(ff, tempFile, addInput);
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
    // Some files never got created (e.g. output of a failed run) or are
    // already deleted.
    await Promise.allSettled([
      ...files.map((name) => ff.deleteFile(name)),
      ...mounts.map(async (directory) => {
        await ff.unmount(directory);
        await ff.deleteDir(directory);
      }),
    ]);
  }
}

export function getExtension(filename: string): string {
  const ext = filename.includes('.')
    ? filename.split('.').pop()?.toLowerCase()
    : undefined;
  return ext && /^[a-z0-9]+$/.test(ext) ? ext : 'bin';
}

/**
 * Run FFmpeg and fail when it exits with a non-zero code. Returns the last log
 * lines.
 */
export async function exec(
  ff: FFmpeg,
  args: string[],
  onProgress?: ProgressCallback,
): Promise<string[]> {
  let lastPercent = -1;
  const logs: string[] = [];

  const logHandler = ({ message }: { message: string }) => {
    if (logs.length >= 50) {
      logs.shift();
    }
    logs.push(message);
  };

  const progressHandler = ({ progress }: { progress: number }) => {
    // Clamp to 0-99 (we'll set 100 on completion)
    const percent = Math.max(0, Math.min(99, Math.round(progress * 100)));
    // Only emit if changed to reduce re-renders
    if (percent !== lastPercent) {
      lastPercent = percent;
      onProgress?.({ percent });
    }
  };

  ff.on('log', logHandler);
  ff.on('progress', progressHandler);
  try {
    const exitCode = await ff.exec(args);
    if (exitCode !== 0) {
      throw new Error(
        `FFmpeg failed with exit code ${exitCode}.${formatLogDetails(logs)}`,
      );
    }
    onProgress?.({ percent: 100 });
    return logs;
  } finally {
    ff.off('log', logHandler);
    ff.off('progress', progressHandler);
  }
}

export function formatLogDetails(logs: string[]): string {
  return logs.length > 0 ? ` Details: ${logs.slice(-10).join(' | ')}` : '';
}

export async function readText(ff: FFmpeg, path: string): Promise<string> {
  const data = await ff.readFile(path);
  return typeof data === 'string' ? data : new TextDecoder().decode(data);
}

/** Read a finished file and delete it to free its memory. */
export async function readOutput(
  ff: FFmpeg,
  path: string,
  logs: string[],
): Promise<Uint8Array> {
  const data = await ff.readFile(path);
  if (!(data instanceof Uint8Array) || data.length === 0) {
    throw new Error(`FFmpeg produced an empty file.${formatLogDetails(logs)}`);
  }
  await ff.deleteFile(path);
  return data;
}
