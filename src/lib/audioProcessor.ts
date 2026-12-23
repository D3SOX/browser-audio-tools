import type { FFmpeg } from '@ffmpeg/ffmpeg';
import {
  exec,
  formatLogDetails,
  getExtension,
  type JobOptions,
  type ProgressCallback,
  readOutput,
  readText,
  type TempFile,
  withFFmpeg,
  withMemory,
} from './ffmpegJobs';
import { readTagContent, writeTags } from './tagClient';
import {
  type CoverChange,
  changeCover,
  detectImageMimeType,
  findCover,
  getMetadata,
  type ID3Metadata,
  IMAGE_EXTENSIONS,
  isFragmentedMP4,
  PICTURE_FORMATS,
  type TagChanges,
  type TagContent,
  toPicture,
} from './tags';

export { type JobOptions, MAX_PARALLEL_JOBS } from './ffmpegJobs';
export {
  type CoverChange,
  detectImageMimeType,
  type ID3Metadata,
} from './tags';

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

function getBaseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '');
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
  /** Names to show */
  /** Tags, by the names that TagLib uses */
  properties: Record<string, string[]>;
  containerName: string;
  codecName: string;
  /** Bits per second */
  bitrate: number | null;
  /** Stream index of the embedded cover art. */
  coverIndex: number | null;
  /** Stream index of the audio */
  index: number;
  /** Tells apart settings that decoders need to know, if the codec has any */
  extradataHash: string | undefined;
}

interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  codec_long_name?: string;
  profile?: string;
  bit_rate?: string;
  sample_fmt?: string;
  sample_rate?: string;
  channels?: number;
  channel_layout?: string;
  bits_per_sample?: number;
  bits_per_raw_sample?: string;
  extradata_hash?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: {
    format_name?: string;
    format_long_name?: string;
    bit_rate?: string;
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

/** FFmpeg's names of the tags the app has fields for, and TagLib's */
const TAG_NAMES = new Map([
  ['title', 'title'],
  ['artist', 'artist'],
  ['album', 'album'],
  ['album_artist', 'albumArtist'],
  ['date', 'date'],
  ['track', 'trackNumber'],
  ['disc', 'discNumber'],
  ['genre', 'genre'],
]);

/** What FFmpeg also lists as tags, but only describes the file */
const TECHNICAL_TAGS =
  /^(encoder|duration|language|creation_time|handler_name|vendor_id|major_brand|minor_version|compatible_brands|bps|number_of_\w+|_statistics_\w+)(-\w+)?$/i;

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
      '-show_data_hash',
      'md5',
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

  const codec = audio.codec_name ?? '';
  const { channels = 2, channel_layout: layout = '' } = audio;
  // A video can be longer than its audio.
  const duration = Number(
    audio.duration ?? (streams.length === 1 ? format?.duration : undefined),
  );
  // Formats such as FLAC only have one for the whole file.
  const isAudioOnly = streams.every(
    (stream) => stream === audio || stream.disposition?.attached_pic,
  );
  const bitrate = audio.bit_rate ?? (isAudioOnly && format?.bit_rate);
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
    properties: Object.fromEntries(
      // In videos, the tags of the audio only describe that track.
      Object.entries({ ...audio.tags, ...format?.tags })
        .filter(([key]) => !TECHNICAL_TAGS.test(key))
        .map(([key, value]) => [
          TAG_NAMES.get(key.toLowerCase()) ?? key.toUpperCase(),
          [value],
        ]),
    ),
    containerName: format?.format_long_name ?? '',
    codecName: [audio.codec_long_name ?? codec, audio.profile]
      .filter(Boolean)
      .join(', '),
    bitrate: Number(bitrate) || null,
    coverIndex: cover?.index ?? null,
    index: audio.index,
    extradataHash: audio.extradata_hash,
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
  return readProgressTime(await readText(ff, reportPath));
}

/** The seconds that FFmpeg has processed, according to its progress report */
function readProgressTime(report: string): number {
  const [, microseconds] =
    [...report.matchAll(/^out_time_us=(\d+)/gm)].at(-1) ?? [];
  return Number(microseconds ?? 0) / 1e6;
}

export type OutputFormat =
  'mp3' | 'ogg' | 'opus' | 'aac' | 'm4b' | 'wav' | 'flac' | 'alac' | 'aiff';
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
  /** "source" and "m4b" join the files without re-encoding, if possible. */
  format: OutputFormatChoice;
  bitrate: string;
  /** Add a chapter for every file, if the format supports them. */
  chapters: boolean;
  tags?: Partial<ID3Metadata>;
  cover?: Blob | null;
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
    sampleRates: [44100, 48000, 96000],
  },
  m4b: {
    label: 'AAC (M4B audiobook)',
    codec: 'aac',
    ext: 'm4b',
    mime: 'audio/mp4',
    lossless: false,
    supportsCoverArt: true,
    supportsChapters: true,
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
  // Otherwise the encoder takes the length of the first piece of audio it gets.
  // That one is often cut, which makes files much larger or fails.
  if (format === 'flac') args.push('-frame_size', '4608');
  // AIFF stores cover art and chapters in an optional ID3v2 chunk.
  if (format === 'aiff') args.push('-write_id3v2', '1');
  return args;
}

/**
 * Arguments for a new file whose tags writeTags() adds afterwards. FFmpeg would
 * copy them too, but not all of them. TagLib can't add cover art to AIFF, so
 * FFmpeg embeds it, which adds the input it needs.
 */
async function newTagsArgs(
  ff: FFmpeg,
  tempFile: TempFile,
  format: OutputFormat | undefined,
  { content, cover = 'keep' }: TagChanges,
  inputArgs: string[],
): Promise<string[]> {
  const args = [
    // Without ":g", the chapters would lose their titles.
    '-map_metadata:g',
    '-1',
    '-map_metadata:s:a:0',
    '-1',
    ...(format === 'mp3' ? ['-id3v2_version', '3'] : []),
  ];
  const picture =
    format === 'aiff' && findCover(changeCover(content?.pictures ?? [], cover));
  if (picture) {
    const path = tempFile('img');
    // Sending it to FFmpeg's worker would take it away from other files.
    await ff.writeFile(path, picture.data.slice());
    const index = inputArgs.filter((arg) => arg === '-i').length;
    inputArgs.push('-i', path);
    args.push(
      '-map',
      `${index}:v`,
      '-c:v',
      'copy',
      '-disposition:v',
      'attached_pic',
      '-metadata:s:v',
      'title=Album cover',
      '-metadata:s:v',
      'comment=Cover (front)',
    );
  }
  return args;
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
 * Read all tags of a file. FFmpeg reads cover art that TagLib can't, and the
 * common tags of other files.
 */
async function readAllTags(
  ff: FFmpeg,
  tempFile: TempFile,
  input: File,
  getPath: () => string | Promise<string>,
): Promise<TagContent> {
  let content = await readTagContent(input);
  if (content?.pictures) return content;
  const path = await getPath();
  const { coverIndex, properties } = await probe(ff, tempFile, path);
  content ??= {
    format: 'unknown',
    properties,
    pictures: null,
    ratings: [],
    lyrics: [],
  };
  try {
    if (coverIndex === null) return content;
    const coverPath = await extractCoverFile(ff, tempFile, path, coverIndex);
    const cover = await readOutput(ff, coverPath, []);
    return { ...content, pictures: [toPicture(cover)] };
  } catch (error) {
    // The other tags are still useful without the cover.
    console.warn('Could not extract the cover art:', error);
    return content;
  }
}

/** Tags to remove when the audio moves, as their times would be wrong */
const CUT_PROPERTIES = { CUESHEET: [] };

export function addNoiseAndConcat(
  input: File,
  options: NoiseOptions,
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const source = await probe(ff, tempFile, inputPath);
    const format = resolveFormat(options.format, source, input.name);
    const config = FORMAT_CONFIG[format];
    const outputPath = tempFile(config.ext);
    const tags: TagChanges = {
      content: await readAllTags(ff, tempFile, input, () => inputPath),
      properties: CUT_PROPERTIES,
    };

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

    const tagsArgs = await newTagsArgs(ff, tempFile, format, tags, args);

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
        ...tagsArgs,
        '-y',
        outputPath,
      ],
      onProgress,
    );
    return {
      data: await writeTags(await readOutput(ff, outputPath, logs), tags),
      filename: `${getBaseName(input.name)}_noise.${config.ext}`,
      mime: config.mime,
    };
  });
}

export interface TagInfo {
  tags: ID3Metadata;
  cover: Uint8Array | null;
}

const getTagInfo = ({ properties, pictures }: TagContent): TagInfo => ({
  tags: getMetadata(properties),
  cover: findCover(pictures ?? [])?.data ?? null,
});

/** Read the tags and, if possible, the cover art of a file. */
export async function readTags(
  input: File,
  { signal }: JobOptions = {},
): Promise<TagInfo> {
  const content = await readTagContent(input);
  signal?.throwIfAborted();
  if (content?.pictures) return getTagInfo(content);
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const content = await readAllTags(ff, tempFile, input, () => inputPath);
    signal?.throwIfAborted();
    return getTagInfo(content);
  });
}

export async function extractCover(
  input: File,
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  const { cover } = await readTags(input, { signal });
  if (!cover) {
    throw new Error('No embedded cover art found.');
  }
  onProgress?.({ percent: 100 });
  const mime = detectImageMimeType(cover);
  return {
    data: cover,
    filename: `${getBaseName(input.name)}_cover.${IMAGE_EXTENSIONS[mime]}`,
    mime,
  };
}

/** File extensions the tag editor can write. */
export const TAGGABLE_FORMATS: Record<string, OutputFormat> = {
  mp3: 'mp3',
  flac: 'flac',
  m4a: 'aac',
  m4b: 'm4b',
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
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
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

const GAIN_PROPERTIES = {
  track: {
    r128: 'r128TrackGain',
    gain: 'replayGainTrackGain',
    peak: 'replayGainTrackPeak',
  },
  album: {
    r128: 'r128AlbumGain',
    gain: 'replayGainAlbumGain',
    peak: 'replayGainAlbumPeak',
  },
};

function getGainProperties(
  isOpus: boolean,
  change: ReplayGainChange,
): Record<string, string[]> {
  if (change === 'keep') return {};
  const properties: Record<string, string[]> = {};
  for (const scope of ['track', 'album'] as const) {
    const names = GAIN_PROPERTIES[scope];
    const loudness = change === 'remove' ? null : change[scope];
    if (change !== 'remove' && !loudness) continue;
    for (const name of Object.values(names)) properties[name] = [];
    if (!loudness) continue;

    const integrated = getIntegratedLoudness(loudness.blocks);
    const getGain = (target: number) =>
      integrated === null ? 0 : target - integrated;
    if (isOpus) {
      // RFC 7845 defines own tags, in 1/256 dB and with another target.
      properties[names.r128] = [String(Math.round(getGain(-23) * 256))];
    } else {
      properties[names.gain] = [`${getGain(-18).toFixed(2)} dB`];
      properties[names.peak] = [loudness.peak.toFixed(6)];
    }
  }
  return properties;
}

/** Change the tags of a copy that FFmpeg writes, with the same audio. */
const retagCopy = (
  input: File,
  format: OutputFormat,
  changes: TagChanges,
  signal?: AbortSignal,
) =>
  withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const source = await probe(ff, tempFile, inputPath);
    const content = await readAllTags(ff, tempFile, input, () => inputPath);
    const tags = { ...changes, content };
    const outputPath = tempFile(getExtension(input.name));
    const args = ['-i', inputPath];
    const tagsArgs = await newTagsArgs(ff, tempFile, format, tags, args);
    args.push('-map', '0:a', '-c:a', 'copy', ...tagsArgs);
    args.push(...keepChaptersArgs(format, source), '-y', outputPath);
    const logs = await exec(ff, args);
    return writeTags(await readOutput(ff, outputPath, logs), tags);
  });

/**
 * Change tags without re-encoding the audio. Everything the app doesn't show,
 * such as ratings, lyrics, or cue points, stays in the file.
 */
export async function retagAudio(
  input: File,
  metadata: Partial<ID3Metadata>,
  cover: CoverChange<Blob>,
  replayGain: ReplayGainChange = 'keep',
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  const extension = getExtension(input.name);
  const format = TAGGABLE_FORMATS[extension];
  if (!format) {
    throw new Error(`Editing tags of ".${extension}" files is not supported.`);
  }
  const content = await readTagContent(input);
  if (!content) {
    throw new Error('Could not read this file. It may be damaged.');
  }
  const changes: TagChanges = {
    tags: metadata,
    cover:
      cover instanceof Blob ? new Uint8Array(await cover.arrayBuffer()) : cover,
    properties: getGainProperties(content.format === 'OPUS', replayGain),
  };
  const needsCopy =
    cover !== 'keep' && !PICTURE_FORMATS.includes(content.format);
  const edited =
    !needsCopy &&
    (await withMemory([input], signal, async () => {
      const data = new Uint8Array(await input.arrayBuffer());
      if (content.format === 'MP4' && isFragmentedMP4(data)) return null;
      signal?.throwIfAborted();
      return writeTags(data, changes);
    }));
  const result = edited || (await retagCopy(input, format, changes, signal));
  onProgress?.({ percent: 100 });
  return {
    data: result,
    filename: `${getBaseName(input.name)}_retagged.${extension}`,
    mime: FORMAT_CONFIG[format].mime,
  };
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

export function convertAudio(
  input: File,
  options: GenericConvertOptions,
  tagging: ConvertTagging = {},
  { onProgress, signal }: JobOptions = {},
): Promise<ProcessResult> {
  const { format, loudness, channels } = options;
  const config = FORMAT_CONFIG[format];

  const tagSource = tagging.source;
  const inputs = tagSource ? [input, tagSource] : [input];

  return withFFmpeg(inputs, signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const outputPath = tempFile(config.ext);
    const source = await probe(ff, tempFile, inputPath);

    const args = ['-i', inputPath];
    const tags: TagChanges = {
      content: await readAllTags(ff, tempFile, tagSource ?? input, () =>
        tagSource ? addInput(tagSource, tagSource.name) : inputPath,
      ),
      tags: tagging.tags,
      cover: tagging.cover
        ? new Uint8Array(await tagging.cover.arrayBuffer())
        : 'keep',
      // Players would change the volume a second time.
      properties:
        loudness === null
          ? {}
          : { ...getGainProperties(false, 'remove'), appleSoundCheck: [] },
    };
    const tagsArgs = await newTagsArgs(ff, tempFile, format, tags, args);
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
      '-y',
      outputPath,
    );

    const logs = await exec(ff, args, ({ percent }) =>
      onProgress?.({
        percent: loudness === null ? percent : 50 + Math.round(percent / 2),
      }),
    );
    return {
      data: await writeTags(await readOutput(ff, outputPath, logs), tags),
      filename: `${getBaseName(input.name)}.${config.ext}`,
      mime: config.mime,
    };
  });
}

/** The format that stores the same audio data, or undefined for other codecs. */
function getSourceFormat(
  { codec, container }: AudioInfo,
  filename: string,
): OutputFormat | undefined {
  if (codec.startsWith('pcm_')) return container === 'aiff' ? 'aiff' : 'wav';
  const formats: Record<string, OutputFormat> = {
    mp3: 'mp3',
    vorbis: 'ogg',
    opus: 'opus',
    aac: getExtension(filename) === 'm4b' ? 'm4b' : 'aac',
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
  const format =
    choice === 'source' ? getSourceFormat(source, inputFilename) : choice;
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
  m4b: 'm4b',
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
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const source = await probe(ff, tempFile, inputPath);
    const content = await readAllTags(ff, tempFile, input, () => inputPath);
    return run(
      createTrim(ff, tempFile, input.name, inputPath, source, content),
    );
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
  content: TagContent,
): Trim<ProcessResult> {
  return async (options, onProgress) => {
    const duration = options.endTime - options.startTime;
    if (duration <= 0) {
      throw new Error('Trim end time must be after start time.');
    }

    const inputExt = getExtension(inputFilename);
    const isVideo = VIDEO_EXTENSIONS.includes(inputExt);
    const sourceFormat = getSourceFormat(source, inputFilename);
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
    // How the output stores chapters and covers, which also exists for unknown codecs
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
    const tags: TagChanges = {
      content,
      tags: options.tags,
      properties: CUT_PROPERTIES,
    };
    const tagsArgs = await newTagsArgs(ff, tempFile, tagFormat, tags, args);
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
      ...tagsArgs,
    );
    if (isPassthrough || !format) {
      args.push('-c:a', 'copy');
      // They store cover art and chapters in an optional ID3v2 chunk.
      if (['aac', 'aif', 'aiff'].includes(outputExt)) {
        args.push('-write_id3v2', '1');
      }
    } else {
      const filters = getTrimFilters(options, duration);
      if (filters.length > 0) args.push('-af', filters.join(','));
      args.push(...encoderArgs(format, source, options.bitrate));
    }
    args.push('-y', outputPath);

    const logs = await exec(ff, args, onProgress);
    return {
      data: await writeTags(await readOutput(ff, outputPath, logs), tags),
      filename: `${getBaseName(inputFilename)}_trimmed.${outputExt}`,
      mime: config?.mime ?? 'application/octet-stream',
    };
  };
}

export function readChapters(
  input: File,
  { signal }: JobOptions = {},
): Promise<Chapter[]> {
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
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
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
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

/** Codecs whose files can be joined without decoding them */
const JOINABLE_CODECS = ['mp3', 'aac', 'opus'];

/** Whether a decoder can play files one after another without starting anew. */
const canJoin = ([first, ...rest]: AudioInfo[]): boolean =>
  first !== undefined &&
  JOINABLE_CODECS.includes(first.codec) &&
  rest.every((other) =>
    (
      ['codec', 'sampleRate', 'channels', 'extradataHash', 'index'] as const
    ).every((key) => other[key] === first[key]),
  );

/**
 * How many seconds a file adds when it is joined. This is a bit more than its
 * duration, as it includes what decoders leave out at the start and end.
 */
async function getJoinedDuration(
  ff: FFmpeg,
  tempFile: TempFile,
  path: string,
): Promise<number> {
  const outputPath = tempFile('txt');
  const exitCode = await ff.ffprobe([
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'packet=duration:stream=time_base',
    '-of',
    'csv=p=0',
    path,
    '-o',
    outputPath,
  ]);
  const report = await readText(ff, outputPath);
  const [, numerator, denominator] = report.match(/^(\d+)\/(\d+)/m) ?? [];
  if (exitCode !== 0 || !denominator) {
    throw new Error('Could not read this file. It may be damaged.');
  }
  let total = 0;
  for (const [, duration] of report.matchAll(/^(\d+),?$/gm)) {
    total += Number(duration);
  }
  return (total * Number(numerator)) / Number(denominator);
}

export interface MergeResult extends ProcessResult {
  /** Whether the audio was kept as it is, instead of encoded again */
  isJoined: boolean;
}

/** Join files in the given order. */
export function mergeAudio(
  inputs: File[],
  options: MergeOptions,
  { onProgress, signal }: JobOptions = {},
): Promise<MergeResult> {
  return withFFmpeg(inputs, signal, async (ff, tempFile, addInput) => {
    const files: { path: string; name: string; source: AudioInfo }[] = [];
    for (const input of inputs) {
      const path = await addInput(input, input.name);
      const source = await probe(ff, tempFile, path);
      files.push({ path, name: input.name, source });
    }
    const [first] = files;
    if (!first) throw new Error('There are no files to merge.');
    const sources = files.map(({ source }) => source);

    const format = resolveFormat(options.format, first.source, first.name);
    if (
      options.format === 'source' &&
      sources.some((source) => getSourceFormat(source, first.name) !== format)
    ) {
      throw new Error(
        'These files have different formats. Pick an output format instead.',
      );
    }
    const isJoined =
      canJoin(sources) &&
      (options.format === 'source' ||
        (format === 'm4b' && first.source.codec === 'aac'));

    const config = FORMAT_CONFIG[format];
    const addsChapters = options.chapters && config.supportsChapters;
    const durations: number[] = [];
    const chapters: Chapter[] = [];
    for (const [i, { path, name, source }] of files.entries()) {
      if (!isJoined && !addsChapters) break;
      const duration = isJoined
        ? await getJoinedDuration(ff, tempFile, path)
        : (source.duration ?? (await measureDuration(ff, tempFile, path)));
      durations.push(duration);
      if (!addsChapters) continue;
      const input = inputs[i];
      const content = input ? await readTagContent(input) : null;
      const start = chapters.at(-1)?.end ?? 0;
      chapters.push({
        title:
          getMetadata(content?.properties ?? {}).title || getBaseName(name),
        start,
        end: start + duration,
      });
    }

    const args: string[] = [];
    const outputArgs: string[] = [];
    if (isJoined) {
      const listPath = tempFile('txt');
      const list = files.flatMap(({ path }, i) => [
        `file '${path}'`,
        `duration ${durations[i]}`,
      ]);
      await ff.writeFile(listPath, new TextEncoder().encode(list.join('\n')));
      args.push('-f', 'concat', '-safe', '0', '-i', listPath);
      outputArgs.push('-map', '0:a:0', '-c:a', 'copy');
    } else {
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
      args.push(...files.flatMap(({ path }) => ['-i', path]));
      outputArgs.push(
        '-filter_complex',
        `${filters.join(';')};${labels}concat=n=${sources.length}:v=0:a=1[aout]`,
        '-map',
        '[aout]',
        ...encoderArgs(format, merged, options.bitrate),
      );
    }

    // The tags of the files describe their tracks, not the result.
    const tags: TagChanges = {
      tags: options.tags,
      cover: options.cover
        ? new Uint8Array(await options.cover.arrayBuffer())
        : 'keep',
    };
    const tagsArgs = await newTagsArgs(ff, tempFile, format, tags, args);
    const chaptersArgs = await setChaptersArgs(
      ff,
      tempFile,
      format,
      chapters,
      args,
    );
    const outputPath = tempFile(config.ext);
    const logs = await exec(
      ff,
      [...args, ...outputArgs, ...tagsArgs, ...chaptersArgs, '-y', outputPath],
      onProgress,
    );
    return {
      data: await writeTags(await readOutput(ff, outputPath, logs), tags),
      filename: `merged.${config.ext}`,
      mime: config.mime,
      isJoined,
    };
  });
}

export interface AudioDetails {
  container: string;
  codec: string;
  /** Bits per second */
  bitrate: number | null;
  sampleRate: number;
  channels: number;
  layout: string;
  /** Null for lossy codecs, which don't have a bit depth */
  bitDepth: number | null;
  duration: number;
  /** In LUFS, or null for silence */
  loudness: number | null;
  /** In LU */
  loudnessRange: number | null;
  /** In dBFS, or null for silence */
  truePeak: number | null;
}

/** Collect technical details of a file and draw its spectrogram. */
export function analyzeAudio(
  input: File,
  { onProgress, signal }: JobOptions = {},
): Promise<{ details: AudioDetails; spectrogram: ProcessResult }> {
  return withFFmpeg([input], signal, async (ff, tempFile, addInput) => {
    const inputPath = await addInput(input, input.name);
    const source = await probe(ff, tempFile, inputPath);
    const outputPath = tempFile('png');
    const reportPath = tempFile('txt');
    const logs = await exec(
      ff,
      [
        '-progress',
        reportPath,
        '-i',
        inputPath,
        '-filter_complex',
        '[0:a:0]asplit=2[a][b];[a]ebur128=peak=true:framelog=quiet[aout];[b]showspectrumpic=size=1024x512:scale=log[vout]',
        '-map',
        '[aout]',
        '-f',
        'null',
        '-',
        '-map',
        '[vout]',
        '-frames:v',
        '1',
        '-update',
        '1',
        '-y',
        outputPath,
      ],
      onProgress,
    );
    const summary = logs.join('\n');
    const getValue = (name: string, unit: string) => {
      const value = Number(
        summary.match(new RegExp(`${name}:\\s+(\\S+) ${unit}`))?.[1],
      );
      return Number.isFinite(value) ? value : null;
    };
    const loudness = getValue('I', 'LUFS');
    // The filter never goes below this.
    const isSilent = loudness === null || loudness <= -70;
    return {
      details: {
        container: source.containerName,
        codec: source.codecName,
        bitrate: source.bitrate,
        sampleRate: source.sampleRate,
        channels: source.channels,
        layout: source.layout,
        bitDepth: source.bitDepth,
        duration:
          source.duration ?? readProgressTime(await readText(ff, reportPath)),
        loudness: isSilent ? null : loudness,
        loudnessRange: isSilent ? null : getValue('LRA', 'LU'),
        truePeak: getValue('Peak', 'dBFS'),
      },
      spectrogram: {
        data: await readOutput(ff, outputPath, logs),
        filename: `${getBaseName(input.name)}_spectrogram.png`,
        mime: 'image/png',
      },
    };
  });
}
