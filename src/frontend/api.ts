import { downloadZip } from 'client-zip';
import {
  type AudioDetails,
  addNoiseAndConcat,
  analyzeAudio as analyzeAudioLib,
  type ConvertTagging,
  type CoverChange,
  convertAudio as convertAudioLib,
  extractCover as extractCoverLib,
  type GenericConvertOptions,
  type ID3Metadata,
  type JobOptions,
  MAX_PARALLEL_JOBS,
  type MergeOptions,
  mergeAudio as mergeAudioLib,
  type NoiseOptions,
  type ProcessResult,
  type ReplayGainChange,
  readTags as readTagsLib,
  retagAudio as retagAudioLib,
  type Trim,
  type TrimOptions,
  withTrimmer as withTrimmerLib,
} from '../lib/audioProcessor';

export type {
  AudioDetails,
  Channels,
  Chapter,
  CoverChange,
  GenericConvertOptions,
  ID3Metadata,
  JobOptions,
  MergeOptions,
  NoiseOptions,
  NoiseType,
  OutputFormat,
  OutputFormatChoice,
  SampleRate,
  TrimOptions,
} from '../lib/audioProcessor';
export {
  combineLoudness,
  FORMAT_CONFIG,
  findSilences,
  guessOutputFormat,
  guessTrimOutput,
  measureLoudness,
  readChapters,
  TAGGABLE_FORMATS,
  VIDEO_EXTENSIONS,
} from '../lib/audioProcessor';

export interface FileResult {
  blob: Blob;
  filename: string;
}

export interface FileTags {
  tags: ID3Metadata;
  cover: Blob | null;
}

function toBlob(data: Uint8Array, type: string): Blob {
  // FFmpeg output is backed by a regular ArrayBuffer (never shared).
  return new Blob([data as Uint8Array<ArrayBuffer>], { type });
}

function toFileResult({ data, filename, mime }: ProcessResult): FileResult {
  return { blob: toBlob(data, mime), filename };
}

export async function addNoise(
  file: File,
  options: NoiseOptions,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(await addNoiseAndConcat(file, options, job));
}

export async function extractCover(
  file: File,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(await extractCoverLib(file, job));
}

export async function readTags(file: File): Promise<FileTags> {
  const { tags, cover } = await readTagsLib(file);
  return { tags, cover: cover && toBlob(cover, '') };
}

export async function convertAudio(
  file: File,
  options: GenericConvertOptions,
  tagging?: ConvertTagging,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(await convertAudioLib(file, options, tagging, job));
}

/** Convert a file the browser can't decode itself. */
export async function convertToWav(
  file: File,
  job?: JobOptions,
): Promise<Blob> {
  const { blob } = await convertAudio(
    file,
    {
      format: 'wav',
      bitrate: '',
      sampleRate: null,
      channels: 'auto',
      loudness: null,
    },
    undefined,
    job,
  );
  return blob;
}

export async function retagAudio(
  file: File,
  tags: Partial<ID3Metadata>,
  cover: CoverChange<Blob>,
  replayGain: ReplayGainChange,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(await retagAudioLib(file, tags, cover, replayGain, job));
}

/** Load a file once to cut any number of parts out of it. */
export function withTrimmer<T>(
  file: File,
  signal: AbortSignal | undefined,
  run: (trim: Trim<FileResult>) => Promise<T>,
): Promise<T> {
  return withTrimmerLib(file, signal, (trim) =>
    run(async (options, onProgress) => {
      const result = await trim(options, onProgress);
      // Formats the library doesn't know keep their original MIME type.
      const isUnknown = result.mime === 'application/octet-stream';
      return toFileResult({
        ...result,
        mime: (isUnknown && file.type) || result.mime,
      });
    }),
  );
}

export const trimAudio = (
  file: File,
  options: TrimOptions,
  { onProgress, signal }: JobOptions = {},
): Promise<FileResult> =>
  withTrimmer(file, signal, (trim) => trim(options, onProgress));

export async function mergeAudio(
  files: File[],
  options: MergeOptions,
  job?: JobOptions,
): Promise<FileResult & { isJoined: boolean }> {
  const { isJoined, ...result } = await mergeAudioLib(files, options, job);
  return { ...toFileResult(result), isJoined };
}

export async function analyzeAudio(
  file: File,
  job?: JobOptions,
): Promise<{ details: AudioDetails; spectrogram: FileResult }> {
  const { details, spectrogram } = await analyzeAudioLib(file, job);
  return { details, spectrogram: toFileResult(spectrogram) };
}

// --- Batch processing ---

export type BatchProgressCallback = (progress: {
  percent: number;
  doneFiles?: number;
  totalFiles?: number;
}) => void;

export interface BatchJobOptions {
  onProgress?: BatchProgressCallback;
  signal?: AbortSignal;
}

/** Combines the progress of files that are processed at the same time. */
export function createBatchProgress(
  totalFiles: number,
  onProgress?: BatchProgressCallback,
) {
  const percents = new Array<number>(totalFiles).fill(0);
  const report = () =>
    onProgress?.({
      percent: percents.reduce((sum, percent) => sum + percent, 0) / totalFiles,
      doneFiles: percents.filter((percent) => percent === 100).length,
      totalFiles,
    });
  report();
  return (index: number, percent: number) => {
    percents[index] = percent;
    report();
  };
}

export interface BatchResult {
  /** The only file, or a ZIP of all of them. */
  download: FileResult;
  files: FileResult[];
  failures: { name: string; message: string }[];
}

function getUniqueFilename(name: string, usedNames: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const base = name.slice(0, name.length - ext.length);
  let uniqueName = name;
  for (let counter = 1; usedNames.has(uniqueName); counter++) {
    uniqueName = `${base}_${counter}${ext}`;
  }
  usedNames.add(uniqueName);
  return uniqueName;
}

async function createZip(
  files: FileResult[],
  signal?: AbortSignal,
): Promise<Blob> {
  function* getEntries() {
    for (const { filename, blob } of files) {
      signal?.throwIfAborted();
      yield { name: filename, input: blob };
    }
  }
  // Stores the files as they are, since audio and images are already compressed.
  const zip = await downloadZip(getEntries()).blob();
  signal?.throwIfAborted();
  return zip;
}

/**
 * Process several files at once and bundle several results into a ZIP. Files
 * that fail are skipped and reported, unless nothing is left.
 */
export async function processFiles<T extends { name: string }>(
  files: T[],
  zipFilename: string,
  process: (file: T, job: JobOptions, index: number) => Promise<FileResult>,
  { onProgress, signal }: BatchJobOptions = {},
  maxParallel = MAX_PARALLEL_JOBS,
): Promise<BatchResult> {
  const outputs: (FileResult | undefined)[] = files.map(() => undefined);
  const errors: (string | undefined)[] = files.map(() => undefined);
  const reportProgress = createBatchProgress(files.length, onProgress);

  // Every worker takes the next file when it is done with one.
  const queue = files.entries();
  const work = async () => {
    for (const [i, file] of queue) {
      signal?.throwIfAborted();
      try {
        outputs[i] = await process(
          file,
          { onProgress: ({ percent }) => reportProgress(i, percent), signal },
          i,
        );
      } catch (error) {
        signal?.throwIfAborted();
        if (files.length === 1) throw error;
        console.error(`Failed to process ${file.name}:`, error);
        const message = error instanceof Error ? error.message : String(error);
        // FFmpeg's log lines are only useful in the console.
        errors[i] = message.split(' Details: ')[0] ?? message;
      }
      reportProgress(i, 100);
    }
  };
  await Promise.all(Array.from({ length: maxParallel }, work));

  const usedNames = new Set<string>();
  const results = outputs
    .filter((output) => output !== undefined)
    .map((output) => ({
      ...output,
      filename: getUniqueFilename(output.filename, usedNames),
    }));
  const failures = files.flatMap(({ name }, i) => {
    const message = errors[i];
    return message === undefined ? [] : [{ name, message }];
  });

  const [first] = results;
  if (!first) {
    throw new Error(
      `None of the files could be processed. ${failures[0]?.message ?? ''}`.trim(),
    );
  }
  return {
    download:
      files.length === 1
        ? first
        : { blob: await createZip(results, signal), filename: zipFilename },
    files: results,
    failures,
  };
}
