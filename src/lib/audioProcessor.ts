import { FFFSType, FFmpeg } from '@ffmpeg/ffmpeg';
import { getCoreURLs } from './ffmpegCore';

export type ProgressCallback = (progress: { percent: number }) => void;

export interface JobOptions {
  onProgress?: ProgressCallback;
  /** Aborting stops FFmpeg and rejects the job with an AbortError. */
  signal?: AbortSignal;
}

export type NoiseType = 'white' | 'pink';

export interface NoiseOptions {
  durationSeconds: number;
  noiseVolume: number;
  noiseType: NoiseType;
  format: OutputFormatChoice;
  bitrate: string;
  prependNoise: boolean;
}

export interface ProcessResult {
  data: Uint8Array;
  filename: string;
  mime: string;
}

let ffmpeg: FFmpeg | null = null;
let loadPromise: Promise<void> | null = null;
let coreURLs: string[] = [];
let jobQueue: Promise<unknown> = Promise.resolve();
let tempFileCounter = 0;

function translateFFmpegLoadError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(
    `FFmpeg failed to load. Its first use needs an internet connection. If you are online, a content or privacy blocker may be blocking blob: scripts. Try disabling blockers for this site or use a different browser. Error: ${message}`,
  );
}

async function ensureFFmpegLoaded(): Promise<FFmpeg> {
  if (ffmpeg?.loaded) return ffmpeg;

  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        // Release the files of a terminated worker, which take about 32 MB.
        for (const url of coreURLs) URL.revokeObjectURL(url);
        ffmpeg = new FFmpeg();
        const { coreURL, wasmURL } = await getCoreURLs();
        // The threads load them again later, so keep them until then.
        coreURLs = [coreURL, wasmURL];
        await ffmpeg.load({ coreURL, wasmURL });
      } catch (error) {
        ffmpeg = null;
        throw translateFFmpegLoadError(error);
      } finally {
        // Cancelling a job or a crash terminates the worker, so the next job
        // has to be able to load FFmpeg again.
        loadPromise = null;
      }
    })();
  }
  await loadPromise;
  if (!ffmpeg) {
    throw new Error('Failed to load FFmpeg.');
  }
  return ffmpeg;
}

/**
 * How many bytes of files a job loads into memory. FFmpeg reads the files after
 * that from the disk, which is slow because it does so in small steps.
 */
const MAX_LOADED_BYTES = 1024 ** 3;

/** Returns a unique path that is deleted when the job ends. */
type TempFile = (extension: string) => string;

/** Makes a file available to FFmpeg until the job ends. Returns its path. */
type AddInput = (file: Blob, filename?: string) => Promise<string>;

/**
 * Run a job with exclusive access to FFmpeg. ffmpeg.wasm has one worker and
 * one in-memory file system, so overlapping jobs would mix up progress events
 * and could delete each other's files. Jobs run one after another instead.
 */
function withFFmpeg<T>(
  signal: AbortSignal | undefined,
  job: (ff: FFmpeg, tempFile: TempFile, addInput: AddInput) => Promise<T>,
): Promise<T> {
  const run = jobQueue.then(async () => {
    signal?.throwIfAborted();
    const ff = await ensureFFmpegLoaded();
    signal?.throwIfAborted();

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
  });
  jobQueue = run.catch(() => {});
  return run;
}

function getExtension(filename: string): string {
  const ext = filename.includes('.')
    ? filename.split('.').pop()?.toLowerCase()
    : undefined;
  return ext && /^[a-z0-9]+$/.test(ext) ? ext : 'bin';
}

function getBaseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '');
}

/**
 * Run FFmpeg and fail when it exits with a non-zero code. Returns the last log
 * lines.
 */
async function exec(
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

function formatLogDetails(logs: string[]): string {
  return logs.length > 0 ? ` Details: ${logs.slice(-10).join(' | ')}` : '';
}

async function readText(ff: FFmpeg, path: string): Promise<string> {
  const data = await ff.readFile(path);
  return typeof data === 'string' ? data : new TextDecoder().decode(data);
}

/** Read a finished file and delete it to free its memory. */
async function readOutput(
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

export interface ID3Metadata {
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  year: string;
  track: string;
  disc: string;
  genre: string;
}

export interface Chapter {
  title: string;
  start: number; // seconds
  end: number; // seconds
}

interface AudioInfo {
  codec: string;
  sampleRate: number;
  channels: number;
  /** FFmpeg's name of the channel layout, such as "5.1(side)" */
  layout: string;
  /** Bits per sample, or null for lossy codecs, which don't have a bit depth. */
  bitDepth: number | null;
  isFloat: boolean;
  /** Seconds, or null if the file doesn't say exactly */
  duration: number | null;
  chapters: Chapter[];
  /** FFmpeg's name of the container format */
  container: string;
  /** Stream index of the embedded cover art. */
  coverIndex: number | null;
  tags: ID3Metadata;
}

interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  sample_fmt?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
  bits_per_sample?: number;
  bits_per_raw_sample?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: {
    format_name?: string;
    duration?: string;
    tags?: Record<string, string>;
  };
  chapters?: {
    start_time: string;
    end_time: string;
    tags?: { title?: string };
  }[];
}

/** Layouts that every surround encoder takes, by their number of channels */
const STANDARD_LAYOUTS = [
  'mono',
  'stereo',
  '3.0',
  'quad',
  '5.0',
  '5.1',
  '6.1',
  '7.1',
];

const getStandardLayout = (channels: number) =>
  STANDARD_LAYOUTS[channels - 1] ?? '7.1';

const LOSSLESS_CODECS = /^(pcm_|flac$|alac$|wavpack$|ape$|tta$)/;

async function probe(
  ff: FFmpeg,
  tempFile: TempFile,
  path: string,
): Promise<AudioInfo> {
  const outputPath = tempFile('json');
  let isEstimate = false;
  const logHandler = ({ message }: { message: string }) => {
    isEstimate ||= message.includes('Estimating duration');
  };
  ff.on('log', logHandler);
  const exitCode = await ff
    .ffprobe([
      '-v',
      'warning',
      '-show_streams',
      '-show_format',
      '-show_chapters',
      '-of',
      'json',
      path,
      '-o',
      outputPath,
    ])
    .finally(() => ff.off('log', logHandler));
  if (exitCode !== 0) {
    throw new Error('Could not read this file. It may be damaged.');
  }
  const {
    streams = [],
    format,
    chapters = [],
  }: ProbeOutput = JSON.parse(await readText(ff, outputPath));
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  if (!audio) {
    throw new Error('This file has no audio.');
  }
  const cover = streams.find((stream) => stream.disposition?.attached_pic);

  const tags = new Map(
    Object.entries({ ...format?.tags, ...audio.tags }).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  const codec = audio.codec_name ?? '';
  const { channels = 2, channel_layout: layout = '' } = audio;
  // A video can be longer than its audio.
  const duration = Number(
    audio.duration ?? (streams.length === 1 ? format?.duration : undefined),
  );
  return {
    codec,
    sampleRate: Number(audio.sample_rate),
    channels,
    // Files can have none, or one that filters don't take by its name.
    layout: /^[\w.()]+$/.test(layout) ? layout : getStandardLayout(channels),
    bitDepth: LOSSLESS_CODECS.test(codec)
      ? Number(audio.bits_per_raw_sample) || audio.bits_per_sample || 16
      : null,
    isFloat: /^pcm_f/.test(codec),
    duration: duration > 0 && !isEstimate ? duration : null,
    chapters: chapters.map(({ start_time, end_time, tags }) => ({
      title: tags?.title ?? '',
      start: Number(start_time),
      end: Number(end_time),
    })),
    container: format?.format_name ?? '',
    coverIndex: cover?.index ?? null,
    tags: {
      title: tags.get('title') ?? '',
      artist: tags.get('artist') ?? '',
      album: tags.get('album') ?? '',
      albumArtist: tags.get('album_artist') ?? '',
      year: tags.get('date') ?? tags.get('year') ?? '',
      track: tags.get('track') ?? '',
      disc: tags.get('disc') ?? '',
      genre: tags.get('genre') ?? '',
    },
  };
}

/** Decode a file to find out how long its audio is. */
async function measureDuration(
  ff: FFmpeg,
  tempFile: TempFile,
  path: string,
): Promise<number> {
  const reportPath = tempFile('txt');
  await exec(ff, [
    '-progress',
    reportPath,
    '-i',
    path,
    '-map',
    '0:a:0',
    '-f',
    'null',
    '-',
  ]);
  const report = await readText(ff, reportPath);
  const [, microseconds] =
    [...report.matchAll(/^out_time_us=(\d+)/gm)].at(-1) ?? [];
  return Number(microseconds ?? 0) / 1e6;
}

export type OutputFormat =
  'mp3' | 'ogg' | 'opus' | 'aac' | 'wav' | 'flac' | 'alac' | 'aiff';
/** "source" keeps the format of the input. */
export type OutputFormatChoice = OutputFormat | 'source';
export type SampleRate = 44100 | 48000 | 96000;
export type Channels = 1 | 2 | 'auto';

export interface GenericConvertOptions {
  format: OutputFormat;
  bitrate: string; // e.g., "128k", "192k", "320k" (ignored for lossless)
  sampleRate: SampleRate | null; // null = preserve original
  channels: Channels;
  loudness: number | null; // target in LUFS (e.g., -14), null = keep volume
}

export interface TrimOptions {
  startTime: number; // seconds
  endTime: number; // seconds
  format: OutputFormatChoice;
  bitrate: string;
  removeSilence: boolean;
  silenceThreshold: number; // dB (e.g., -50)
  silenceDuration: number; // seconds (minimum silence duration to remove)
  fadeIn: number; // seconds
  fadeOut: number; // seconds
  /** Tags to change */
  tags?: Partial<ID3Metadata>;
}

export interface MergeOptions {
  format: OutputFormat;
  bitrate: string;
  /** Add a chapter for every file, if the format supports them. */
  chapters: boolean;
}

export const FORMAT_CONFIG: Record<
  OutputFormat,
  {
    label: string;
    codec: string;
    ext: string;
    mime: string;
    lossless: boolean;
    supportsCoverArt: boolean;
    supportsChapters: boolean;
    supportsReplayGain: boolean;
    // Only combinations that are broadly supported in browsers.
    sampleRates: SampleRate[];
  }
> = {
  mp3: {
    label: 'MP3',
    codec: 'libmp3lame',
    ext: 'mp3',
    mime: 'audio/mpeg',
    lossless: false,
    supportsCoverArt: true,
    supportsChapters: true,
    supportsReplayGain: true,
    sampleRates: [44100, 48000],
  },
  aac: {
    label: 'AAC (M4A)',
    codec: 'aac',
    ext: 'm4a',
    mime: 'audio/mp4',
    lossless: false,
    supportsCoverArt: true,
    supportsChapters: true,
    // FFmpeg can't write these tags to MP4 files.
    supportsReplayGain: false,
    sampleRates: [44100, 48000, 96000],
  },
  opus: {
    label: 'Opus',
    codec: 'libopus',
    ext: 'opus',
    mime: 'audio/ogg',
    lossless: false,
    supportsCoverArt: true,
    supportsChapters: true,
    supportsReplayGain: true,
    sampleRates: [48000],
  },
  ogg: {
    label: 'OGG Vorbis',
    codec: 'libvorbis',
    ext: 'ogg',
    mime: 'audio/ogg',
    lossless: false,
    supportsCoverArt: true,
    supportsChapters: true,
    supportsReplayGain: true,
    sampleRates: [44100, 48000, 96000],
  },
  wav: {
    label: 'WAV',
    codec: 'pcm_s16le',
    ext: 'wav',
    mime: 'audio/wav',
    lossless: true,
    supportsCoverArt: false,
    supportsChapters: false,
    supportsReplayGain: false,
    sampleRates: [44100, 48000, 96000],
  },
  flac: {
    label: 'FLAC',
    codec: 'flac',
    ext: 'flac',
    mime: 'audio/flac',
    lossless: true,
    supportsCoverArt: true,
    supportsChapters: false,
    supportsReplayGain: true,
    sampleRates: [44100, 48000, 96000],
  },
  alac: {
    label: 'ALAC (M4A)',
    codec: 'alac',
    ext: 'm4a',
    mime: 'audio/mp4',
    lossless: true,
    supportsCoverArt: true,
    supportsChapters: true,
    supportsReplayGain: false,
    sampleRates: [44100, 48000, 96000],
  },
  aiff: {
    label: 'AIFF',
    codec: 'pcm_s16be',
    ext: 'aiff',
    mime: 'audio/aiff',
    lossless: true,
    supportsCoverArt: true,
    supportsChapters: true,
    supportsReplayGain: true,
    sampleRates: [44100, 48000, 96000],
  },
};

const VORBIS_Q_FOR_BITRATE: Record<string, number> = {
  '96k': 2.7,
  '128k': 4,
  '192k': 5.5,
  '256k': 6.5,
  '320k': 7.5,
};

const isOggFormat = (format: OutputFormat) =>
  format === 'ogg' || format === 'opus';

/** Pick a PCM codec that keeps the bit depth of the source. */
function getAudioCodec(
  format: OutputFormat,
  source: Pick<AudioInfo, 'bitDepth' | 'isFloat'>,
): string {
  if (format !== 'wav' && format !== 'aiff') return FORMAT_CONFIG[format].codec;
  const endian = format === 'wav' ? 'le' : 'be';
  if (source.isFloat) return `pcm_f32${endian}`;
  const bits = source.bitDepth ?? 16;
  return `pcm_s${bits > 24 ? 32 : bits > 16 ? 24 : 16}${endian}`;
}

/** Codec and bitrate arguments. */
function encoderArgs(
  format: OutputFormat,
  source: Pick<AudioInfo, 'bitDepth' | 'isFloat' | 'channels'>,
  bitrate: string,
): string[] {
  const args = ['-c:a', getAudioCodec(format, source)];
  if (!FORMAT_CONFIG[format].lossless) {
    const kbps = Number.parseInt(bitrate, 10);
    if (format === 'ogg') {
      // Vorbis rejects some bitrate and channel combinations, so use its
      // quality scale.
      args.push('-qscale:a', String(VORBIS_Q_FOR_BITRATE[bitrate] ?? 4));
    } else if (format === 'opus') {
      // Opus allows at most 256 kbps per channel.
      args.push('-b:a', `${Math.min(kbps, 256 * source.channels)}k`);
      // It also rejects some surround layouts, such as the one of AC-3.
      if (source.channels > 2) {
        args.push('-channel_layout', getStandardLayout(source.channels));
      }
    } else {
      args.push('-b:a', `${kbps}k`);
    }
  }
  // Without a sample format, these encoders use 24 bits after most filters.
  if (format === 'flac' || format === 'alac') {
    const sampleFormat = (source.bitDepth ?? 16) > 16 ? 's32' : 's16';
    args.push('-sample_fmt', sampleFormat + (format === 'alac' ? 'p' : ''));
  }
  // AIFF stores tags and cover art in an optional ID3v2 chunk.
  if (format === 'aiff') args.push('-write_id3v2', '1');
  return args;
}

/** Copy all tags of an input, including ones the app doesn't show. */
function copyTagsArgs(source: AudioInfo, inputIndex = 0): string[] {
  return [
    '-map_metadata',
    // Ogg files keep their tags in the audio stream instead of the container.
    source.container === 'ogg' ? `${inputIndex}:s:a:0` : String(inputIndex),
  ];
}

/**
 * Ogg stores chapters as tags. FFmpeg can write them too, but puts chapters that
 * start in the second half of a second one second too late.
 */
const getOggChaptersArgs = (chapters: Chapter[]): string[] => [
  '-map_chapters',
  '-1',
  ...chapters.flatMap(({ title, start }, i) => {
    const tag = `CHAPTER${String(i + 1).padStart(3, '0')}`;
    const [hours, minutes, seconds] = [
      start / 3600,
      (start / 60) % 60,
      start % 60,
    ];
    const pad = (value: number) => String(Math.floor(value)).padStart(2, '0');
    const milliseconds = Math.floor((start * 1000) % 1000);
    const time = `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${String(milliseconds).padStart(3, '0')}`;
    return [
      '-metadata:s:a:0',
      `${tag}=${time}`,
      '-metadata:s:a:0',
      `${tag}NAME=${title}`,
    ];
  }),
];

/** Keep the chapters of the first input. */
const keepChaptersArgs = (format: OutputFormat, source: AudioInfo): string[] =>
  isOggFormat(format)
    ? getOggChaptersArgs(source.chapters)
    : ['-map_chapters', '0'];

/**
 * Arguments that replace the chapters of the inputs. Adds the input they need.
 * Without chapters, the output gets none.
 */
async function setChaptersArgs(
  ff: FFmpeg,
  tempFile: TempFile,
  format: OutputFormat | undefined,
  chapters: Chapter[],
  inputArgs: string[],
): Promise<string[]> {
  if (chapters.length === 0) return ['-map_chapters', '-1'];
  if (format && isOggFormat(format)) return getOggChaptersArgs(chapters);
  const toMilliseconds = (seconds: number) => Math.round(seconds * 1000);
  const text = chapters.flatMap(({ title, start, end }) => [
    '[CHAPTER]',
    'TIMEBASE=1/1000',
    `START=${toMilliseconds(start)}`,
    `END=${toMilliseconds(end)}`,
    `title=${title.replace(/[=;#\\\n]/g, '\\$&')}`,
  ]);
  const path = tempFile('txt');
  await ff.writeFile(
    path,
    new TextEncoder().encode([';FFMETADATA1', ...text, ''].join('\n')),
  );
  const index = inputArgs.filter((arg) => arg === '-i').length;
  inputArgs.push('-f', 'ffmetadata', '-i', path);
  return ['-map_chapters', String(index)];
}

/**
 * Embed a cover image. Ogg stores it as a tag, other formats as an extra
 * stream. `streamSpecifier` is the image in FFmpeg's inputs, `path` a file with
 * the same image.
 */
async function embedCoverArgs(
  ff: FFmpeg,
  format: OutputFormat,
  streamSpecifier: string,
  path: string,
): Promise<string[]> {
  if (!FORMAT_CONFIG[format].supportsCoverArt) return [];
  if (isOggFormat(format)) {
    const image = await ff.readFile(path);
    if (!(image instanceof Uint8Array)) return [];
    return [
      '-metadata:s:a:0',
      `METADATA_BLOCK_PICTURE=${buildMetadataBlockPicture(image, detectImageMimeType(image))}`,
    ];
  }
  return [
    '-map',
    streamSpecifier,
    '-c:v',
    'copy',
    '-disposition:v',
    'attached_pic',
    '-metadata:s:v',
    'title=Album cover',
    '-metadata:s:v',
    'comment=Cover (front)',
  ];
}

/** Keep the cover art of an input, if it has one. */
async function keepCoverArgs(
  ff: FFmpeg,
  tempFile: TempFile,
  format: OutputFormat,
  inputPath: string,
  source: AudioInfo,
  inputIndex = 0,
): Promise<string[]> {
  if (source.coverIndex === null) return [];
  return embedCoverArgs(
    ff,
    format,
    `${inputIndex}:${source.coverIndex}`,
    isOggFormat(format)
      ? await extractCoverFile(ff, tempFile, inputPath, source.coverIndex)
      : '',
  );
}

async function extractCoverFile(
  ff: FFmpeg,
  tempFile: TempFile,
  inputPath: string,
  coverIndex: number,
): Promise<string> {
  const path = tempFile('jpg');
  await exec(ff, [
    '-i',
    inputPath,
    '-map',
    `0:${coverIndex}`,
    '-c',
    'copy',
    '-frames:v',
    '1',
    '-update',
    '1',
    '-y',
    path,
  ]);
  return path;
}

/**
 * Build a METADATA_BLOCK_PICTURE base64 string for OGG Vorbis cover art.
 * This follows the FLAC picture block format used in Vorbis comments.
 *
 * Structure (all integers are big-endian):
 * - Picture type (4 bytes): 3 = front cover
 * - MIME type length (4 bytes)
 * - MIME type (ASCII string)
 * - Description length (4 bytes)
 * - Description (UTF-8 string, can be empty)
 * - Width (4 bytes): 0 if unknown
 * - Height (4 bytes): 0 if unknown
 * - Color depth (4 bytes): 0 if unknown
 * - Number of colors (4 bytes): 0 for non-indexed
 * - Picture data length (4 bytes)
 * - Picture data (binary)
 */
function buildMetadataBlockPicture(
  imageData: Uint8Array,
  mimeType: string,
): string {
  const encoder = new TextEncoder();
  const mimeBytes = encoder.encode(mimeType);
  const description = encoder.encode(''); // Empty description

  // Calculate total size
  const totalSize =
    4 +
    4 +
    mimeBytes.length +
    4 +
    description.length +
    4 +
    4 +
    4 +
    4 +
    4 +
    imageData.length;
  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  let offset = 0;

  // Picture type: 3 = front cover
  view.setUint32(offset, 3, false); // big-endian
  offset += 4;

  // MIME type length
  view.setUint32(offset, mimeBytes.length, false);
  offset += 4;

  // MIME type
  bytes.set(mimeBytes, offset);
  offset += mimeBytes.length;

  // Description length
  view.setUint32(offset, description.length, false);
  offset += 4;

  // Description (empty)
  bytes.set(description, offset);
  offset += description.length;

  // Width (0 = unknown)
  view.setUint32(offset, 0, false);
  offset += 4;

  // Height (0 = unknown)
  view.setUint32(offset, 0, false);
  offset += 4;

  // Color depth (0 = unknown)
  view.setUint32(offset, 0, false);
  offset += 4;

  // Number of colors (0 for non-indexed)
  view.setUint32(offset, 0, false);
  offset += 4;

  // Picture data length
  view.setUint32(offset, imageData.length, false);
  offset += 4;

  // Picture data
  bytes.set(imageData, offset);

  // Base64 encode
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

const IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
} as const;

type ImageMimeType = keyof typeof IMAGE_EXTENSIONS;

/**
 * Detect MIME type from image data by checking magic bytes.
 */
export function detectImageMimeType(data: Uint8Array): ImageMimeType {
  if (
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47
  ) {
    return 'image/png';
  }
  // JPEG (FF D8 FF) and anything unknown
  return 'image/jpeg';
}

export function addNoiseAndConcat(
  input: File,
  options: NoiseOptions,
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const source = await probe(ff, tempFile, inputPath);
    const format = resolveFormat(options.format, source, input.name);
    const config = FORMAT_CONFIG[format];
    const outputPath = tempFile(config.ext);

    const noiseDuration = Math.max(1, options.durationSeconds);
    const noise = [
      `anoisesrc=color=${options.noiseType}`,
      `duration=${noiseDuration}`,
      `amplitude=${options.noiseVolume}`,
      `sample_rate=${source.sampleRate}`,
    ].join(':');
    // concat uses the format of its first input, so noise in front would
    // otherwise turn the whole result into mono.
    const noiseFilters = [
      ...(options.noiseType === 'pink'
        ? ['highpass=f=20', 'lowpass=f=4000']
        : []),
      `aformat=channel_layouts=${source.layout}`,
    ].join(',');
    const order = options.prependNoise ? '[n][0:a:0]' : '[0:a:0][n]';

    const args = ['-i', inputPath, '-f', 'lavfi', '-i', noise];
    const offset = options.prependNoise ? noiseDuration : 0;
    const chaptersArgs = await setChaptersArgs(
      ff,
      tempFile,
      format,
      source.chapters.map(({ title, start, end }) => ({
        title,
        start: start + offset,
        end: end + offset,
      })),
      args,
    );

    const logs = await exec(
      ff,
      [
        ...args,
        ...chaptersArgs,
        '-filter_complex',
        `[1:a]${noiseFilters}[n];${order}concat=n=2:v=0:a=1[aout]`,
        '-map',
        '[aout]',
        ...encoderArgs(format, source, options.bitrate),
        ...copyTagsArgs(source),
        ...(await keepCoverArgs(ff, tempFile, format, inputPath, source)),
        ...(format === 'mp3' ? ['-id3v2_version', '3'] : []),
        '-y',
        outputPath,
      ],
      onProgress,
    );
    return {
      data: await readOutput(ff, outputPath, logs),
      filename: `${getBaseName(input.name)}_noise.${config.ext}`,
      mime: config.mime,
    };
  });
}

async function readCover(
  ff: FFmpeg,
  tempFile: TempFile,
  inputPath: string,
  coverIndex: number,
): Promise<Uint8Array> {
  const path = await extractCoverFile(ff, tempFile, inputPath, coverIndex);
  return readOutput(ff, path, []);
}

export interface TagInfo {
  tags: ID3Metadata;
  cover: Uint8Array | null;
}

/** Read the tags and, if possible, the cover art of a file. */
export function readTags(
  input: File,
  { signal }: JobOptions = {},
): Promise<TagInfo> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const { tags, coverIndex } = await probe(ff, tempFile, inputPath);
    if (coverIndex === null) return { tags, cover: null };
    try {
      const cover = await readCover(ff, tempFile, inputPath, coverIndex);
      return { tags, cover };
    } catch (error) {
      signal?.throwIfAborted();
      // The tags are still useful without the cover.
      console.warn('Could not extract the cover art:', error);
      return { tags, cover: null };
    }
  });
}

export function extractCover(
  input: File,
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const { coverIndex } = await probe(ff, tempFile, inputPath);
    if (coverIndex === null) {
      throw new Error('No embedded cover art found.');
    }
    const cover = await readCover(ff, tempFile, inputPath, coverIndex);
    onProgress?.({ percent: 100 });
    const mime = detectImageMimeType(cover);
    return {
      data: cover,
      filename: `${getBaseName(input.name)}_cover.${IMAGE_EXTENSIONS[mime]}`,
      mime,
    };
  });
}

/** Arguments that set or, for empty values, remove tags. */
function setTagsArgs(
  metadata: Partial<ID3Metadata>,
  option = '-metadata',
): string[] {
  const fields: [keyof ID3Metadata, string][] = [
    ['title', 'title'],
    ['artist', 'artist'],
    ['album', 'album'],
    ['albumArtist', 'album_artist'],
    ['year', 'date'],
    ['track', 'track'],
    ['disc', 'disc'],
    ['genre', 'genre'],
  ];
  const args: string[] = [];
  for (const [field, tag] of fields) {
    const value = metadata[field];
    if (value !== undefined) {
      args.push(option, `${tag}=${value}`);
      // Some files store the year as "year", which probe() also reads.
      if (field === 'year') args.push(option, 'year=');
    }
  }
  return args;
}

/**
 * Set the tags of a re-encoded or cut file. Ogg files keep them in the audio
 * stream, where FFmpeg also copies the ones of an Ogg input to.
 */
const setOutputTagsArgs = (
  format: OutputFormat | undefined,
  tags: Partial<ID3Metadata> = {},
): string[] => [
  ...setTagsArgs(tags),
  ...(format && isOggFormat(format)
    ? setTagsArgs(tags, '-metadata:s:a:0')
    : []),
];

/** File extensions the tag editor can write. */
export const TAGGABLE_FORMATS: Record<string, OutputFormat> = {
  mp3: 'mp3',
  flac: 'flac',
  m4a: 'aac',
  m4b: 'aac',
  ogg: 'ogg',
  oga: 'ogg',
  opus: 'opus',
};

export interface Loudness {
  /** Loudness in LUFS of the last 400 ms, for every 100 ms */
  blocks: number[];
  /** Highest sample, where 1 is full scale */
  peak: number;
}

/** Measure how loud a file is, for its ReplayGain tags. */
export function measureLoudness(
  input: File,
  { onProgress, signal }: JobOptions = {},
): Promise<Loudness> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const print = (key: string, path: string) =>
      `ametadata=mode=print:key=lavfi.r128.${key}:file=${path}`;
    const [blocksPath, peaksPath] = [tempFile('txt'), tempFile('txt')];
    await exec(
      ff,
      [
        '-i',
        inputPath,
        '-map',
        '0:a:0',
        '-af',
        `ebur128=metadata=1:peak=sample,${print('M', blocksPath)},${print('sample_peak', peaksPath)}`,
        '-f',
        'null',
        '-',
      ],
      onProgress,
    );
    const readValues = async (path: string) =>
      [...(await readText(ff, path)).matchAll(/=(\S+)$/gm)].map(([, value]) =>
        Number(value),
      );
    return {
      blocks: await readValues(blocksPath),
      peak: (await readValues(peaksPath)).reduce((a, b) => Math.max(a, b), 0),
    };
  });
}

/** The loudness of files that are played as one, such as an album. */
export const combineLoudness = (files: Loudness[]): Loudness => ({
  blocks: files.flatMap(({ blocks }) => blocks),
  peak: files.reduce((peak, file) => Math.max(peak, file.peak), 0),
});

/**
 * Integrated loudness in LUFS as defined by ITU-R BS.1770, which leaves out
 * silent and very quiet parts. Null for silence.
 */
function getIntegratedLoudness(blocks: number[]): number | null {
  const getAverage = (values: number[]) =>
    10 *
    Math.log10(
      values.reduce((sum, value) => sum + 10 ** (value / 10), 0) /
        values.length,
    );
  const audible = blocks.filter((block) => block > -70);
  if (audible.length === 0) return null;
  const threshold = getAverage(audible) - 10;
  return getAverage(audible.filter((block) => block > threshold));
}

/** New values for the ReplayGain tags, or what to do with the current ones. */
export type ReplayGainChange =
  { track: Loudness; album: Loudness | null } | 'keep' | 'remove';

function getReplayGainTags(
  isOpus: boolean,
  change: ReplayGainChange,
): Record<string, string> {
  if (change === 'keep') return {};
  const tags: Record<string, string> = {};
  for (const scope of ['track', 'album'] as const) {
    const names = {
      r128: `R128_${scope.toUpperCase()}_GAIN`,
      gain: `REPLAYGAIN_${scope.toUpperCase()}_GAIN`,
      peak: `REPLAYGAIN_${scope.toUpperCase()}_PEAK`,
    };
    const loudness = change === 'remove' ? null : change[scope];
    if (change !== 'remove' && !loudness) continue;
    for (const name of Object.values(names)) tags[name] = '';
    if (!loudness) continue;

    const integrated = getIntegratedLoudness(loudness.blocks);
    const getGain = (target: number) =>
      integrated === null ? 0 : target - integrated;
    if (isOpus) {
      // RFC 7845 defines own tags, in 1/256 dB and with another target.
      tags[names.r128] = String(Math.round(getGain(-23) * 256));
    } else {
      tags[names.gain] = `${getGain(-18).toFixed(2)} dB`;
      tags[names.peak] = loudness.peak.toFixed(6);
    }
  }
  return tags;
}

const setReplayGainArgs = (
  format: OutputFormat,
  isOpus: boolean,
  change: ReplayGainChange,
): string[] =>
  Object.entries(getReplayGainTags(isOpus, change)).flatMap(([tag, value]) => [
    isOggFormat(format) ? '-metadata:s:a:0' : '-metadata',
    `${tag}=${value}`,
  ]);

/** A new image, or what to do with the current one. */
export type CoverChange<Image> = Image | 'keep' | 'remove';

/**
 * Change tags without re-encoding the audio. Tags the app doesn't show, such as
 * composer or lyrics, stay in the file.
 */
export function retagAudio(
  input: File,
  metadata: Partial<ID3Metadata>,
  cover: CoverChange<Blob>,
  replayGain: ReplayGainChange = 'keep',
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  const extension = getExtension(input.name);
  const format = TAGGABLE_FORMATS[extension];
  if (!format) {
    return Promise.reject(
      new Error(`Editing tags of ".${extension}" files is not supported.`),
    );
  }
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const outputPath = tempFile(extension);
    const source = await probe(ff, tempFile, inputPath);

    const args = ['-i', inputPath];
    let coverArgs: string[] = [];
    if (cover === 'keep') {
      coverArgs = await keepCoverArgs(ff, tempFile, format, inputPath, source);
    } else if (cover !== 'remove') {
      const coverPath = await addInput(cover);
      // Ogg gets the image as a tag instead of a stream.
      if (!isOggFormat(format)) args.push('-i', coverPath);
      coverArgs = await embedCoverArgs(ff, format, '1:v', coverPath);
    }

    args.push(
      '-map',
      '0:a',
      '-c:a',
      'copy',
      ...coverArgs,
      ...keepChaptersArgs(format, source),
      ...setTagsArgs(
        metadata,
        isOggFormat(format) ? '-metadata:s:a:0' : '-metadata',
      ),
      // An .ogg file can also contain Opus.
      ...setReplayGainArgs(format, source.codec === 'opus', replayGain),
    );
    if (format === 'mp3') args.push('-id3v2_version', '3');
    args.push('-y', outputPath);

    const logs = await exec(ff, args, onProgress);
    return {
      data: await readOutput(ff, outputPath, logs),
      filename: `${getBaseName(input.name)}_retagged.${extension}`,
      mime: FORMAT_CONFIG[format].mime,
    };
  });
}

/** loudnorm outputs 192 kHz, so go back to a rate the format can store. */
function getOutputSampleRate(format: OutputFormat, sourceRate: number): number {
  const { lossless, sampleRates } = FORMAT_CONFIG[format];
  if (format === 'opus') return 48000;
  return lossless ? sourceRate : Math.min(sourceRate, Math.max(...sampleRates));
}

/**
 * Measure the loudness and return a filter that moves it to the target. The
 * second pass only changes the volume, as long as the peaks don't clip. Returns
 * null for silence, which has no loudness.
 */
async function getLoudnessFilter(
  ff: FFmpeg,
  inputPath: string,
  preFilter: string,
  target: number,
  onProgress?: ProgressCallback,
): Promise<string | null> {
  const limits = `I=${target}:TP=-1`;
  const logs = await exec(
    ff,
    [
      '-i',
      inputPath,
      '-map',
      '0:a:0',
      '-af',
      `${preFilter}loudnorm=${limits}:print_format=json`,
      '-f',
      'null',
      '-',
    ],
    onProgress,
  );
  const json = logs.join('\n').match(/\{[^{}]*"input_i"[^{}]*\}/)?.[0];
  if (!json) {
    throw new Error(`Could not measure the loudness.${formatLogDetails(logs)}`);
  }
  const measured: Record<string, string> = JSON.parse(json);
  const [loudness, peak, range, threshold, offset] = [
    'input_i',
    'input_tp',
    'input_lra',
    'input_thresh',
    'target_offset',
  ].map((key) => Number(measured[key]));
  if (!Number.isFinite(loudness) || !Number.isFinite(peak)) return null;
  return [
    `loudnorm=${limits}`,
    // Only changing the volume needs a target of at least the measured range.
    `LRA=${Math.min(50, Math.max(7, Math.ceil(range ?? 7)))}`,
    `measured_I=${Math.min(0, loudness ?? 0)}`,
    `measured_TP=${peak}`,
    `measured_LRA=${range}`,
    `measured_thresh=${Math.min(0, threshold ?? 0)}`,
    `offset=${offset}`,
    'linear=true',
  ].join(':');
}

export interface ConvertTagging {
  /** Take all tags and the cover art from this file instead of the input. */
  source?: File | null;
  /** Tags to change afterwards */
  tags?: Partial<ID3Metadata>;
  cover?: Blob | null;
}

/** Tag and cover arguments for a conversion. Adds the inputs they need. */
async function convertTagsArgs(
  ff: FFmpeg,
  tempFile: TempFile,
  addInput: AddInput,
  format: OutputFormat,
  input: { path: string; info: AudioInfo },
  tagging: ConvertTagging,
  inputArgs: string[],
): Promise<string[]> {
  let { path, info } = input;
  let inputIndex = 0;
  if (tagging.source) {
    path = await addInput(tagging.source, tagging.source.name);
    info = await probe(ff, tempFile, path);
    inputArgs.push('-i', path);
    inputIndex = 1;
  }

  let coverArgs: string[];
  if (tagging.cover) {
    const coverPath = await addInput(tagging.cover);
    // Ogg gets the image as a tag instead of a stream.
    if (!isOggFormat(format)) inputArgs.push('-i', coverPath);
    coverArgs = await embedCoverArgs(
      ff,
      format,
      `${inputIndex + 1}:v`,
      coverPath,
    );
  } else {
    coverArgs = await keepCoverArgs(
      ff,
      tempFile,
      format,
      path,
      info,
      inputIndex,
    );
  }

  return [
    ...copyTagsArgs(info, inputIndex),
    // FFmpeg would also copy the stream's own tags, which Ogg inputs have.
    ...(tagging.source ? ['-map_metadata:s:a:0', '-1'] : []),
    ...coverArgs,
    ...setOutputTagsArgs(format, tagging.tags),
  ];
}

export function convertAudio(
  input: File,
  options: GenericConvertOptions,
  tagging: ConvertTagging = {},
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  const { format, loudness, channels } = options;
  const config = FORMAT_CONFIG[format];

  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const outputPath = tempFile(config.ext);
    const source = await probe(ff, tempFile, inputPath);

    const args = ['-i', inputPath];
    const tagsArgs = await convertTagsArgs(
      ff,
      tempFile,
      addInput,
      format,
      { path: inputPath, info: source },
      tagging,
      args,
    );
    args.push('-map', '0:a:0');
    let sampleRate: number | null = options.sampleRate;
    if (loudness !== null) {
      // Down- or upmixing changes the loudness, so do it before measuring.
      const preFilter =
        channels === 'auto'
          ? ''
          : `aformat=channel_layouts=${getStandardLayout(channels)},`;
      const filter = await getLoudnessFilter(
        ff,
        inputPath,
        preFilter,
        loudness,
        ({ percent }) => onProgress?.({ percent: Math.round(percent / 2) }),
      );
      if (filter) {
        args.push('-af', preFilter + filter);
        sampleRate ??= getOutputSampleRate(format, source.sampleRate);
      }
    }
    if (sampleRate !== null) args.push('-ar', String(sampleRate));
    if (channels !== 'auto') args.push('-ac', String(channels));

    args.push(
      ...encoderArgs(
        format,
        channels === 'auto' ? source : { ...source, channels },
        options.bitrate,
      ),
      ...tagsArgs,
      ...keepChaptersArgs(format, source),
      // Players would change the volume a second time.
      ...(loudness === null
        ? []
        : setReplayGainArgs(format, format === 'opus', 'remove')),
      ...(format === 'mp3' ? ['-id3v2_version', '3'] : []),
      '-y',
      outputPath,
    );

    const logs = await exec(ff, args, ({ percent }) =>
      onProgress?.({
        percent: loudness === null ? percent : 50 + Math.round(percent / 2),
      }),
    );
    return {
      data: await readOutput(ff, outputPath, logs),
      filename: `${getBaseName(input.name)}.${config.ext}`,
      mime: config.mime,
    };
  });
}

/** The format that stores the same audio data, or undefined for other codecs. */
function getSourceFormat({
  codec,
  container,
}: AudioInfo): OutputFormat | undefined {
  if (codec.startsWith('pcm_')) return container === 'aiff' ? 'aiff' : 'wav';
  const formats: Record<string, OutputFormat> = {
    mp3: 'mp3',
    vorbis: 'ogg',
    opus: 'opus',
    aac: 'aac',
    flac: 'flac',
    alac: 'alac',
  };
  return formats[codec];
}

/** The format to encode to */
function resolveFormat(
  choice: OutputFormatChoice,
  source: AudioInfo,
  inputFilename: string,
): OutputFormat {
  const format = choice === 'source' ? getSourceFormat(source) : choice;
  if (!format) {
    throw new Error(
      `Re-encoding to the original format is not supported for ".${getExtension(inputFilename)}" files. Pick an output format instead.`,
    );
  }
  return format;
}

/** What an extension usually contains. The codec is only known after probing. */
const EXTENSION_FORMATS: Record<string, OutputFormat> = {
  mp3: 'mp3',
  mpeg: 'mp3',
  ogg: 'ogg',
  oga: 'ogg',
  opus: 'opus',
  aac: 'aac',
  m4a: 'aac',
  m4b: 'aac',
  wav: 'wav',
  wave: 'wav',
  flac: 'flac',
  aiff: 'aiff',
  aif: 'aiff',
};

const PASSTHROUGH_EXT_ALIASES: Record<string, string> = {
  wave: 'wav',
  mpeg: 'mp3',
};

/** Containers that audio is taken out of, even when keeping its format. */
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi'];

function getTrimFilters(options: TrimOptions, duration: number): string[] {
  const filters: string[] = [];
  if (options.removeSilence) {
    // stop_periods=-1 removes every silent part, not only the first one.
    const threshold = 10 ** (options.silenceThreshold / 20); // dB to amplitude
    filters.push(
      `silenceremove=stop_periods=-1:stop_duration=${options.silenceDuration}:stop_threshold=${threshold}`,
    );
  }
  if (options.fadeIn > 0) {
    filters.push(`afade=t=in:d=${Math.min(options.fadeIn, duration)}`);
  }
  if (options.fadeOut > 0) {
    const length = Math.min(options.fadeOut, duration);
    filters.push(
      options.removeSilence
        ? // The new end is unknown, so fade in the reversed audio.
          `areverse,afade=t=in:d=${length},areverse`
        : `afade=t=out:st=${duration - length}:d=${length}`,
    );
  }
  return filters;
}

const changesAudio = ({ removeSilence, fadeIn, fadeOut }: TrimOptions) =>
  removeSilence || fadeIn > 0 || fadeOut > 0;

/**
 * The format a file will have, judging by its name. This is only for the form,
 * as a file can contain other codecs than its extension suggests.
 */
export const guessOutputFormat = (
  choice: OutputFormatChoice,
  inputFilename: string,
): OutputFormat | undefined =>
  choice === 'source' ? EXTENSION_FORMATS[getExtension(inputFilename)] : choice;

/** What trimming a file will do, judging by its name. */
export function guessTrimOutput(
  options: TrimOptions,
  inputFilename: string,
): { isPassthrough: boolean; isLossless: boolean } {
  const format = guessOutputFormat(options.format, inputFilename);
  return {
    isPassthrough:
      options.format === 'source' &&
      format !== 'flac' &&
      !changesAudio(options),
    isLossless: format !== undefined && FORMAT_CONFIG[format].lossless,
  };
}

/** The chapters of a part, or none if it only has one. */
function getChaptersBetween(
  chapters: Chapter[],
  { startTime, endTime }: Pick<TrimOptions, 'startTime' | 'endTime'>,
): Chapter[] {
  const inside = chapters
    .map(({ title, start, end }) => ({
      title,
      start: Math.max(start, startTime) - startTime,
      end: Math.min(end, endTime) - startTime,
    }))
    // Cutting next to the end of a chapter shouldn't leave a tiny one.
    .filter(({ start, end }) => end - start > 0.1);
  return inside.length > 1 ? inside : [];
}

export type Trim<Result> = (
  options: TrimOptions,
  onProgress?: ProgressCallback,
) => Promise<Result>;

/** Load a file once to cut any number of parts out of it. */
export function withTrimmer<T>(
  input: File,
  signal: AbortSignal | undefined,
  run: (trim: Trim<ProcessResult>) => Promise<T>,
): Promise<T> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const source = await probe(ff, tempFile, inputPath);
    return run(createTrim(ff, tempFile, input.name, inputPath, source));
  });
}

export const trimAudio = (
  input: File,
  options: TrimOptions,
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> =>
  withTrimmer(input, signal, (trim) => trim(options, onProgress));

function createTrim(
  ff: FFmpeg,
  tempFile: TempFile,
  inputFilename: string,
  inputPath: string,
  source: AudioInfo,
): Trim<ProcessResult> {
  return async (options, onProgress) => {
    const duration = options.endTime - options.startTime;
    if (duration <= 0) {
      throw new Error('Trim end time must be after start time.');
    }

    const inputExt = getExtension(inputFilename);
    const isVideo = VIDEO_EXTENSIONS.includes(inputExt);
    const sourceFormat = getSourceFormat(source);
    const isPassthrough =
      options.format === 'source' &&
      !changesAudio(options) &&
      // A copied FLAC stream would still claim the original length in its
      // header. Encoding it again is lossless.
      sourceFormat !== 'flac' &&
      // WAV can't store every kind of PCM that videos can.
      !(isVideo && sourceFormat === 'wav');
    // Stream copy works for any container; re-encoding needs a known format.
    const format = isPassthrough
      ? sourceFormat
      : resolveFormat(options.format, source, inputFilename);
    const config = format ? FORMAT_CONFIG[format] : null;
    // Use an extension FFmpeg maps to the right muxer (".wave" isn't one).
    const outputExt =
      config && (isVideo || !isPassthrough)
        ? config.ext
        : (PASSTHROUGH_EXT_ALIASES[inputExt] ?? inputExt);
    const outputPath = tempFile(outputExt);
    // How the output stores tags, which also exists for unknown codecs
    const tagFormat = EXTENSION_FORMATS[outputExt];

    // Seek and limit the input, so filters such as silence removal only
    // ever see the selected range.
    const args = [
      '-ss',
      String(options.startTime),
      '-t',
      String(duration),
      '-i',
      inputPath,
    ];
    const chapters = getChaptersBetween(source.chapters, options);
    args.push(
      // Removing silence moves the audio, so they would no longer fit.
      ...(await setChaptersArgs(
        ff,
        tempFile,
        tagFormat,
        options.removeSilence ? [] : chapters,
        args,
      )),
      '-map',
      '0:a:0',
      ...copyTagsArgs(source),
    );
    if (isPassthrough || !format) {
      args.push('-c:a', 'copy');
      // They store tags in an optional ID3v2 chunk.
      if (['aac', 'aif', 'aiff'].includes(outputExt)) {
        args.push('-write_id3v2', '1');
      }
    } else {
      const filters = getTrimFilters(options, duration);
      if (filters.length > 0) args.push('-af', filters.join(','));
      args.push(...encoderArgs(format, source, options.bitrate));
    }
    // Unlike M4A, plain AAC can't store a cover.
    if (tagFormat && outputExt !== 'aac') {
      args.push(
        ...(await keepCoverArgs(ff, tempFile, tagFormat, inputPath, source)),
      );
    }
    args.push(...setOutputTagsArgs(tagFormat, options.tags), '-y', outputPath);

    const logs = await exec(ff, args, onProgress);
    return {
      data: await readOutput(ff, outputPath, logs),
      filename: `${getBaseName(inputFilename)}_trimmed.${outputExt}`,
      mime: config?.mime ?? 'application/octet-stream',
    };
  };
}

export function readChapters(
  input: File,
  { signal }: JobOptions = {},
): Promise<Chapter[]> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    return (await probe(ff, tempFile, inputPath)).chapters;
  });
}

/**
 * Find the middle of every silent part, to split a file there. Silence at the
 * start or end is left out, as nothing would be on its other side.
 */
export function findSilences(
  input: File,
  { threshold, duration }: { threshold: number; duration: number },
  { onProgress, signal }: JobOptions = {},
): Promise<number[]> {
  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const reportPath = tempFile('txt');
    await exec(
      ff,
      [
        '-i',
        inputPath,
        '-map',
        '0:a:0',
        '-af',
        `silencedetect=noise=${threshold}dB:d=${duration},ametadata=mode=print:file=${reportPath}`,
        '-f',
        'null',
        '-',
      ],
      onProgress,
    );
    const report = await readText(ff, reportPath);
    const silences = report.matchAll(
      /silence_start=(\S+)[\s\S]*?silence_end=(\S+)/g,
    );
    return [...silences]
      .map(([, start, end]) => ({ start: Number(start), end: Number(end) }))
      .filter(({ start }) => start > 0)
      .map(({ start, end }) => (start + end) / 2);
  });
}

/** Join files in the given order. Tags are dropped, as they describe one track. */
export function mergeAudio(
  inputs: File[],
  options: MergeOptions,
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  const config = FORMAT_CONFIG[options.format];

  return withFFmpeg(signal, async (ff, tempFile, addInput) => {
    const outputPath = tempFile(config.ext);
    const args: string[] = [];
    const sources: AudioInfo[] = [];
    const chapters: Chapter[] = [];
    for (const input of inputs) {
      const path = await addInput(input, input.name);
      const source = await probe(ff, tempFile, path);
      sources.push(source);
      args.push('-i', path);
      if (options.chapters && config.supportsChapters) {
        const start = chapters.at(-1)?.end ?? 0;
        const duration =
          source.duration ?? (await measureDuration(ff, tempFile, path));
        chapters.push({
          title: source.tags.title || getBaseName(input.name),
          start,
          end: start + duration,
        });
      }
    }

    // concat needs the same format everywhere, so use the best one.
    const { channels, layout } = sources.reduce((most, source) =>
      source.channels > most.channels ? source : most,
    );
    const merged = {
      sampleRate: Math.max(...sources.map((source) => source.sampleRate)),
      channels,
      bitDepth: Math.max(...sources.map((source) => source.bitDepth ?? 16)),
      isFloat: sources.some((source) => source.isFloat),
    };
    const filters = sources.map(
      (_, i) =>
        `[${i}:a:0]aformat=sample_rates=${merged.sampleRate}:channel_layouts=${layout}[a${i}]`,
    );
    const labels = sources.map((_, i) => `[a${i}]`).join('');
    args.push(
      '-filter_complex',
      `${filters.join(';')};${labels}concat=n=${sources.length}:v=0:a=1[aout]`,
      '-map',
      '[aout]',
      // Without ":g", the chapters would lose their titles.
      '-map_metadata:g',
      '-1',
      ...(await setChaptersArgs(ff, tempFile, options.format, chapters, args)),
      ...encoderArgs(options.format, merged, options.bitrate),
      '-y',
      outputPath,
    );

    const logs = await exec(ff, args, onProgress);
    return {
      data: await readOutput(ff, outputPath, logs),
      filename: `merged.${config.ext}`,
      mime: config.mime,
    };
  });
}
