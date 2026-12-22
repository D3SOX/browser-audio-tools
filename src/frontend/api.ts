import { zipSync } from 'fflate';
import {
  addNoiseAndConcat,
  type CoverChange,
  convertAudio as convertAudioLib,
  extractCover as extractCoverLib,
  findSilences as findSilencesLib,
  type GenericConvertOptions,
  type ID3Metadata,
  type JobOptions,
  type MergeOptions,
  mergeAudio as mergeAudioLib,
  type NoiseOptions,
  type ProcessResult,
  readTags as readTagsLib,
  retagAudio as retagAudioLib,
  type TrimOptions,
  trimAudio as trimAudioLib,
} from '../lib/audioProcessor';

export type {
  Channels,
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
  FORMAT_CONFIG,
  guessOutputFormat,
  guessTrimOutput,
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

// The buffer is handed off to the FFmpeg worker, so read a fresh copy for every
// call.
async function readBytes(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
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
  return toFileResult(
    await addNoiseAndConcat(await readBytes(file), file.name, options, job),
  );
}

export async function extractCover(
  file: File,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(
    await extractCoverLib(await readBytes(file), file.name, job),
  );
}

export async function readTags(file: File): Promise<FileTags> {
  const { tags, cover } = await readTagsLib(await readBytes(file), file.name);
  return { tags, cover: cover && toBlob(cover, '') };
}

export interface TagChanges {
  /** Take all tags and the cover art from this file. */
  source: File | null;
  /** Tags to change afterwards */
  tags: Partial<ID3Metadata>;
  cover: Blob | null;
}

export async function convertAudio(
  file: File,
  options: GenericConvertOptions,
  { source, tags, cover }: TagChanges,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(
    await convertAudioLib(
      await readBytes(file),
      file.name,
      options,
      {
        source: source && {
          data: await readBytes(source),
          filename: source.name,
        },
        tags,
        cover: cover && (await readBytes(cover)),
      },
      job,
    ),
  );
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
    { source: null, tags: {}, cover: null },
    job,
  );
  return blob;
}

export async function retagAudio(
  file: File,
  tags: Partial<ID3Metadata>,
  cover: CoverChange<Blob>,
  job?: JobOptions,
): Promise<FileResult> {
  return toFileResult(
    await retagAudioLib(
      await readBytes(file),
      file.name,
      tags,
      cover instanceof Blob ? await readBytes(cover) : cover,
      job,
    ),
  );
}

export async function findSilences(
  file: File,
  options: { threshold: number; duration: number },
  job?: JobOptions,
): Promise<number[]> {
  return findSilencesLib(await readBytes(file), file.name, options, job);
}

export async function trimAudio(
  file: File,
  options: TrimOptions,
  job?: JobOptions,
): Promise<FileResult> {
  const result = await trimAudioLib(
    await readBytes(file),
    file.name,
    options,
    job,
  );
  // Formats the library doesn't know keep their original MIME type.
  const isUnknown = result.mime === 'application/octet-stream';
  return toFileResult({
    ...result,
    mime: (isUnknown && file.type) || result.mime,
  });
}

export async function mergeAudio(
  files: File[],
  options: MergeOptions,
  job?: JobOptions,
): Promise<FileResult> {
  const inputs = [];
  for (const file of files) {
    job?.signal?.throwIfAborted();
    inputs.push({ data: await readBytes(file), filename: file.name });
  }
  return toFileResult(await mergeAudioLib(inputs, options, job));
}

// --- Batch processing ---

export type BatchProgressCallback = (progress: {
  percent: number;
  currentFile?: number;
  totalFiles?: number;
}) => void;

export interface BatchJobOptions {
  onProgress?: BatchProgressCallback;
  signal?: AbortSignal;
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
  const entries: Record<string, Uint8Array> = {};
  for (const { filename, blob } of files) {
    entries[filename] = await readBytes(blob);
    signal?.throwIfAborted();
  }
  // Audio and images are already compressed; skip deflate to keep zipping fast.
  return toBlob(zipSync(entries, { level: 0 }), 'application/zip');
}

/**
 * Process files one by one and bundle several results into a ZIP. Files that
 * fail are skipped and reported, unless nothing is left.
 */
export async function processFiles<T extends { name: string }>(
  files: T[],
  zipFilename: string,
  process: (file: T, job: JobOptions, index: number) => Promise<FileResult>,
  { onProgress, signal }: BatchJobOptions = {},
): Promise<BatchResult> {
  const results: FileResult[] = [];
  const failures: BatchResult['failures'] = [];
  const usedNames = new Set<string>();
  const totalFiles = files.length;

  for (const [i, file] of files.entries()) {
    const reportProgress = ({ percent }: { percent: number }) =>
      onProgress?.({
        percent: Math.round(((i + percent / 100) / totalFiles) * 100),
        currentFile: i + 1,
        totalFiles,
      });
    reportProgress({ percent: 0 });
    try {
      const result = await process(
        file,
        { onProgress: reportProgress, signal },
        i,
      );
      results.push({
        ...result,
        filename: getUniqueFilename(result.filename, usedNames),
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (totalFiles === 1) throw error;
      console.error(`Failed to process ${file.name}:`, error);
      const message = error instanceof Error ? error.message : String(error);
      failures.push({
        name: file.name,
        // FFmpeg's log lines are only useful in the console.
        message: message.split(' Details: ')[0] ?? message,
      });
    }
  }

  const [first] = results;
  if (!first) {
    throw new Error(
      `None of the files could be processed. ${failures[0]?.message ?? ''}`.trim(),
    );
  }
  return {
    download:
      totalFiles === 1
        ? first
        : { blob: await createZip(results, signal), filename: zipFilename },
    files: results,
    failures,
  };
}
