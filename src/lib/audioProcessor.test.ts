import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setDefaultTimeout,
  spyOn,
  test,
} from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TagLib } from 'taglib-wasm';
import type {
  ConvertTagging,
  GenericConvertOptions,
  OutputFormat,
  TrimOptions,
} from './audioProcessor';

// Most tests start several processes, which takes a while on a busy machine.
setDefaultTimeout(60_000);

const dir = await mkdtemp(join(tmpdir(), 'browser-audio-tools-'));
const fixtures = await mkdtemp(join(tmpdir(), 'browser-audio-tools-'));
const instances: NativeFFmpeg[] = [];

type LogHandler = (event: { message: string }) => void;

/** Runs the installed ffmpeg with the same interface as ffmpeg.wasm. */
class NativeFFmpeg {
  loaded = false;
  commands: string[][] = [];
  running = 0;
  maxRunning = 0;
  #logHandlers = new Set<LogHandler>();
  #process: Bun.Subprocess | null = null;

  constructor() {
    instances.push(this);
  }

  async load() {
    this.loaded = true;
  }

  terminate() {
    this.loaded = false;
    this.#process?.kill('SIGKILL');
  }

  on(event: string, handler: LogHandler) {
    if (event === 'log') this.#logHandlers.add(handler);
  }

  off(_event: string, handler: LogHandler) {
    this.#logHandlers.delete(handler);
  }

  async writeFile(path: string, data: Uint8Array) {
    // ffmpeg.wasm transfers the buffer to its worker, which detaches it.
    await Bun.write(
      join(dir, path),
      structuredClone(data, { transfer: [data.buffer] }),
    );
  }

  async createDir(path: string) {
    await mkdir(join(dir, path));
  }

  async mount(
    _type: string,
    { blobs }: { blobs: { name: string; data: Blob }[] },
    path: string,
  ) {
    for (const { name, data } of blobs) {
      await Bun.write(join(dir, path, name), data);
    }
  }

  async unmount(path: string) {
    for (const name of await readdir(join(dir, path))) {
      await Bun.file(join(dir, path, name)).delete();
    }
  }

  async deleteDir(path: string) {
    await rmdir(join(dir, path));
  }

  async readFile(path: string) {
    return Bun.file(join(dir, path)).bytes();
  }

  async deleteFile(path: string) {
    await Bun.file(join(dir, path)).delete();
  }

  exec(args: string[]) {
    this.commands.push(args);
    return this.#run(['ffmpeg', '-nostdin', '-y', ...args]);
  }

  ffprobe(args: string[]) {
    return this.#run(['ffprobe', ...args]);
  }

  async #run(command: string[]) {
    this.running += 1;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    const process = Bun.spawn(command, {
      cwd: dir,
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'pipe',
    });
    this.#process = process;
    for (const message of (await new Response(process.stderr).text()).split(
      '\n',
    )) {
      for (const handler of this.#logHandlers) handler({ message });
    }
    const exitCode = await process.exited;
    this.running -= 1;
    if (!this.loaded) throw new Error('called FFmpeg.terminate()');
    return exitCode;
  }
}

mock.module('@ffmpeg/ffmpeg', () => ({
  FFmpeg: NativeFFmpeg,
  FFFSType: { WORKERFS: 'WORKERFS' },
}));
mock.module('./ffmpegCore', () => ({
  getCoreURLs: async () => ({ coreURL: 'core', wasmURL: 'wasm' }),
}));

const tagLib = await TagLib.initialize({
  // Selects the same build that browsers use.
  wasmBinary: await Bun.file(
    Bun.resolveSync('taglib-wasm/taglib-web.wasm', import.meta.dir),
  ).bytes(),
});
mock.module('./taglib', () => ({ loadTagLib: async () => tagLib }));
// Runs the same functions in a worker
mock.module('./tagClient', () => import('./tagFiles'));

const lib = await import('./audioProcessor');
const { readTagContent } = await import('./tagFiles');
const { getMetadata } = await import('./tags');
const { withMemory } = await import('./ffmpegJobs');

// --- Fixtures and inspection ---

const TAGS = {
  title: 'Song; #1 = "best"',
  artist: 'Bänd',
  album: 'Record',
  albumArtist: 'Various',
  year: '2024',
  track: '3/10',
  disc: '1/2',
  genre: 'Rock',
};
const NO_TAGS = {
  title: '',
  artist: '',
  album: '',
  albumArtist: '',
  year: '',
  track: '',
  disc: '',
  genre: '',
};

async function ffmpeg(...args: string[]) {
  const { exitCode, stderr } = Bun.spawnSync(
    ['ffmpeg', '-v', 'error', '-nostdin', '-y', ...args],
    { cwd: fixtures },
  );
  if (exitCode !== 0) throw new Error(stderr.toString());
}

const toFile = (data: Uint8Array | string, name: string) =>
  new File([data as Uint8Array<ArrayBuffer>], name);
const loadBytes = (name: string) => Bun.file(join(fixtures, name)).bytes();
const load = async (name: string) => toFile(await loadBytes(name), name);

type Inspected = {
  codec_name: string;
  bits_per_raw_sample?: string;
  sample_rate: string;
  channels: number;
  channel_layout?: string;
  duration: string;
};

async function inspect(data: Uint8Array): Promise<Inspected> {
  await Bun.write(join(fixtures, 'inspected'), data);
  const { stdout } = Bun.spawnSync(
    'ffprobe -v error -select_streams a -show_streams -show_format -of json inspected'.split(
      ' ',
    ),
    { cwd: fixtures },
  );
  const { streams, format } = JSON.parse(stdout.toString());
  return { duration: format.duration, ...streams[0] };
}

/** Peak level in dB between two times, or -Infinity for silence. */
async function getPeak(data: Uint8Array, start: number, end: number) {
  await Bun.write(join(fixtures, 'measured'), data);
  const { stderr } = Bun.spawnSync(
    [
      'ffmpeg',
      '-i',
      'measured',
      '-af',
      `atrim=${start}:${end},volumedetect`,
      '-f',
      'null',
      '-',
    ],
    { cwd: fixtures },
  );
  return Number(stderr.toString().match(/max_volume: (\S+) dB/)?.[1]);
}

/** Hash of the decoded audio */
async function getAudioHash(data: Uint8Array) {
  await Bun.write(join(fixtures, 'measured'), data);
  const { stdout } = Bun.spawnSync(
    'ffmpeg -v error -i measured -map 0:a -f md5 -'.split(' '),
    { cwd: fixtures },
  );
  return stdout.toString();
}

async function getLoudness(data: Uint8Array) {
  await Bun.write(join(fixtures, 'measured'), data);
  const { stderr } = Bun.spawnSync(
    ['ffmpeg', '-i', 'measured', '-af', 'ebur128', '-f', 'null', '-'],
    { cwd: fixtures },
  );
  return Number(
    stderr.toString().match(/Summary:[\s\S]*?I:\s+(\S+) LUFS/)?.[1],
  );
}

const readTags = async (data: Uint8Array, filename: string) => {
  const { tags, cover } = await lib.readTags(toFile(data, filename));
  return { tags, cover: cover && [...cover] };
};

const encodeStereo = async (output: string, ...args: string[]) =>
  ffmpeg('-i', 'stereo.flac', '-i', 'cover.jpg', ...args, output);
const metadataArgs = Object.entries({
  ...TAGS,
  date: TAGS.year,
  album_artist: TAGS.albumArtist,
  composer: 'Writer',
}).flatMap(([key, value]) =>
  key === 'year' || key === 'albumArtist'
    ? []
    : ['-metadata', `${key}=${value}`],
);
const embedCover =
  '-map 0:a -map 1:v -c:v copy -disposition:v attached_pic'.split(' ');

await ffmpeg(
  ...'-f lavfi -i color=red:s=32x32 -frames:v 1 cover.jpg'.split(' '),
);
await ffmpeg(
  ...'-f lavfi -i color=blue:s=32x32 -frames:v 1 cover2.png'.split(' '),
);
// 4 s of tone that differs between the channels, silence in the third second
await ffmpeg(
  '-f',
  'lavfi',
  '-i',
  "aevalsrc='0.2*sin(880*PI*t)*not(between(t,2,3))|0.2*sin(1320*PI*t)*not(between(t,2,3))':s=44100:d=4",
  '-sample_fmt',
  's16',
  'stereo.flac',
);
await encodeStereo('tagged.mp3', ...embedCover, ...metadataArgs);
await encodeStereo('tagged.flac', ...embedCover, ...metadataArgs);
await encodeStereo('tagged.m4a', ...embedCover, ...metadataArgs);
await ffmpeg(
  ...'-i stereo.flac -ar 96000 -sample_fmt s32 -bits_per_raw_sample 24 hires.flac'.split(
    ' ',
  ),
);
await ffmpeg(...'-i stereo.flac -c:a pcm_f32le float.wav'.split(' '));
await ffmpeg(...'-i stereo.flac -ac 1 -t 1 mono.wav'.split(' '));
// AC-3 calls its layout "5.1(side)", which some encoders don't take.
await ffmpeg(
  ...'-i stereo.flac -af pan=5.1(side)|FL=c0|FR=c1|FC=c0|LFE=c0|SL=c0|SR=c1 surround.ac3'.split(
    ' ',
  ),
);

const cover = [...(await loadBytes('cover.jpg'))];
const VIDEO = '-f lavfi -i testsrc=d=4:s=64x64 -i stereo.flac -c:v mpeg4';

// Three chapters of a second or two
await Bun.write(
  join(fixtures, 'chapters.txt'),
  `;FFMETADATA1
${[
  [0, 1, 'One'],
  [1, 2, 'Two; #2 = "b"'],
  [2, 4, 'Three'],
]
  .map(
    ([start, end, title]) =>
      `[CHAPTER]\nTIMEBASE=1/1\nSTART=${start}\nEND=${end}\ntitle=${String(title).replace(/[=;#]/g, '\\$&')}\n`,
  )
  .join('')}`,
);
await ffmpeg(
  ...'-i tagged.m4a -i chapters.txt -map 0 -map_chapters 1 -c copy -disposition:v attached_pic book.m4b'.split(
    ' ',
  ),
);

/** The chapters as "start-end title", rounded to tenths of a second */
const getChapters = async (data: Uint8Array, name: string) =>
  (await lib.readChapters(toFile(data, name))).map(
    ({ title, start, end }) =>
      `${Number(start.toFixed(1))}-${Number(end.toFixed(1))} ${title}`,
  );

const convert = async (
  name: string,
  format: OutputFormat,
  options: Partial<GenericConvertOptions> = {},
  tagging?: ConvertTagging,
) =>
  lib.convertAudio(
    await load(name),
    {
      format,
      bitrate: '320k',
      sampleRate: null,
      channels: 'auto',
      loudness: null,
      ...options,
    },
    tagging,
  );

const TRIM_OPTIONS: TrimOptions = {
  startTime: 0,
  endTime: 4,
  format: 'source',
  bitrate: '192k',
  removeSilence: false,
  silenceThreshold: -50,
  silenceDuration: 0.5,
  fadeIn: 0,
  fadeOut: 0,
};

const trim = async (name: string, options: Partial<TrimOptions>) =>
  lib.trimAudio(await load(name), { ...TRIM_OPTIONS, ...options });

// Ogg covers are embedded by the library, as ffmpeg has no option for it.
await Bun.write(
  join(fixtures, 'tagged.ogg'),
  (await convert('tagged.flac', 'ogg')).data,
);
await Bun.write(
  join(fixtures, 'tagged.opus'),
  (await convert('tagged.flac', 'opus')).data,
);
await Bun.write(
  join(fixtures, 'tagged.aiff'),
  (await convert('tagged.flac', 'aiff')).data,
);

beforeEach(() => {
  for (const instance of instances) instance.commands = [];
});

afterEach(async () => {
  // Every job must clean up after itself.
  expect(await readdir(dir)).toEqual([]);
});

afterAll(async () => {
  await rm(dir, { recursive: true });
  await rm(fixtures, { recursive: true });
});

// --- Tests ---

describe('convert', () => {
  test.each(['mp3', 'flac', 'alac', 'aac', 'ogg', 'opus', 'aiff'] as const)(
    'keeps tags and cover art in %s',
    async (format) => {
      for (const source of ['tagged.mp3', 'tagged.ogg']) {
        const { data, filename } = await convert(source, format);
        expect(await readTags(data, filename)).toEqual({ tags: TAGS, cover });
      }
    },
  );

  test('keeps tags in wav', async () => {
    const { data, filename } = await convert('tagged.mp3', 'wav');
    expect(await readTags(data, filename)).toEqual({ tags: TAGS, cover: null });
  });

  test.each([
    ['hires.flac', 'wav', 'pcm_s24le'],
    ['hires.flac', 'aiff', 'pcm_s24be'],
    ['float.wav', 'wav', 'pcm_f32le'],
    ['stereo.flac', 'wav', 'pcm_s16le'],
    ['tagged.mp3', 'wav', 'pcm_s16le'],
  ] as const)('%s to %s uses %s', async (source, format, codec) => {
    const { data } = await convert(source, format);
    expect((await inspect(data)).codec_name).toBe(codec);
  });

  test.each(['mp3', 'aac', 'opus', 'ogg'] as const)(
    'encodes low-quality recordings to %s at 320 kbps',
    async (format) => {
      await ffmpeg(...'-i mono.wav -ar 8000 voice.wav'.split(' '));
      const { data } = await convert('voice.wav', format, { bitrate: '320k' });
      expect((await inspect(data)).channels).toBe(1);
    },
  );

  test.each(['flac', 'alac'] as const)(
    '%s keeps the bit depth when normalizing the loudness',
    async (format) => {
      for (const [source, bits] of [
        ['stereo.flac', '16'],
        ['tagged.mp3', '16'],
        ['hires.flac', '24'],
      ] as const) {
        const { data } = await convert(source, format, { loudness: -16 });
        expect((await inspect(data)).bits_per_raw_sample).toBe(bits);
      }
    },
  );

  test.each(['mp3', 'aac', 'ogg', 'opus', 'flac'] as const)(
    'takes the tags of another file for %s and changes some',
    async (format) => {
      for (const source of ['tagged.mp3', 'tagged.ogg']) {
        const { data, filename } = await convert(
          'mono.wav',
          format,
          {},
          {
            source: await load(source),
            tags: { title: 'New', genre: '' },
          },
        );
        expect(await readTags(data, filename)).toEqual({
          tags: { ...TAGS, title: 'New', genre: '' },
          cover,
        });
      }
    },
  );

  test.each(['mp3', 'aac', 'ogg', 'opus', 'flac'] as const)(
    'changes tags and cover art while converting to %s',
    async (format) => {
      for (const source of ['tagged.flac', 'tagged.ogg']) {
        const { data, filename } = await convert(
          source,
          format,
          {},
          { tags: { artist: 'Other' }, cover: await load('cover2.png') },
        );
        expect(await readTags(data, filename)).toEqual({
          tags: { ...TAGS, artist: 'Other' },
          cover: [...(await loadBytes('cover2.png'))],
        });
      }
    },
  );

  test('uses normal FLAC blocks, however short the first piece of audio is', async () => {
    const { data } = await convert('tagged.mp3', 'flac');
    const header = new DataView(data.buffer, data.byteOffset + 8);
    expect([header.getUint16(0), header.getUint16(2)]).toEqual([4608, 4608]);
  });

  test('extracts the audio of a video', async () => {
    await ffmpeg(...`${VIDEO} video.mp4`.split(' '));
    const { data } = await convert('video.mp4', 'mp3');
    expect((await inspect(data)).codec_name).toBe('mp3');
  });

  test.each([
    ['opus', 6],
    ['ogg', 6],
    ['aac', 6],
    ['flac', 6],
    ['mp3', 2],
  ] as const)('converts surround to %s', async (format, channels) => {
    for (const loudness of [null, -23]) {
      const { data } = await convert('surround.ac3', format, { loudness });
      expect((await inspect(data)).channels).toBe(channels);
    }
  });

  test('normalizes the loudness without changing the sample rate', async () => {
    const { data } = await convert('stereo.flac', 'flac', { loudness: -23 });
    expect(await getLoudness(data)).toBeCloseTo(-23, 0);
    expect((await inspect(data)).sample_rate).toBe('44100');
  });

  test('normalizes for formats with a limited sample rate', async () => {
    for (const format of ['mp3', 'opus'] as const) {
      const { data } = await convert('hires.flac', format, { loudness: -16 });
      expect((await inspect(data)).sample_rate).toBe('48000');
    }
  });

  test('normalizing silence leaves it as it is', async () => {
    await ffmpeg(...'-f lavfi -i anullsrc=d=1 silence.wav'.split(' '));
    const { data } = await convert('silence.wav', 'wav', { loudness: -14 });
    expect(Number((await inspect(data)).duration)).toBeCloseTo(1, 1);
  });
});

describe('noise', () => {
  test.each([
    [true, 'pink'],
    [true, 'white'],
    [false, 'pink'],
  ] as const)(
    'keeps the format, tags, and cover (prepend: %p, %s)',
    async (prependNoise, noiseType) => {
      const { data, filename } = await lib.addNoiseAndConcat(
        await load('tagged.mp3'),
        {
          durationSeconds: 1,
          noiseVolume: 0.05,
          noiseType,
          format: 'source',
          bitrate: '192k',
          prependNoise,
        },
      );
      const info = await inspect(data);
      expect(info).toMatchObject({
        codec_name: 'mp3',
        sample_rate: '44100',
        channels: 2,
      });
      expect(Number(info.duration)).toBeCloseTo(5, 0);
      expect(await readTags(data, filename)).toEqual({ tags: TAGS, cover });
    },
  );

  test.each([
    ['hires.flac', 'source', 'flac', 2],
    ['surround.ac3', 'flac', 'flac', 6],
    ['surround.ac3', 'opus', 'opus', 6],
  ] as const)('writes %s as %s', async (name, format, codec, channels) => {
    for (const prependNoise of [true, false]) {
      const { data, filename } = await lib.addNoiseAndConcat(await load(name), {
        durationSeconds: 1,
        noiseVolume: 0.05,
        noiseType: 'pink',
        format,
        bitrate: '192k',
        prependNoise,
      });
      expect(filename).toEndWith(`_noise.${codec}`);
      expect(await inspect(data)).toMatchObject({
        codec_name: codec,
        channels,
        ...(name === 'hires.flac' && { bits_per_raw_sample: '24' }),
      });
    }
  });
});

describe('trim', () => {
  test.each([
    'tagged.mp3',
    'tagged.m4a',
    'tagged.ogg',
    'tagged.opus',
    'tagged.aiff',
  ])('copies the audio of %s with its tags and cover', async (name) => {
    const { data, filename } = await trim(name, { startTime: 1, endTime: 2 });
    expect(Number((await inspect(data)).duration)).toBeCloseTo(1, 0);
    expect(await readTags(data, filename)).toEqual({ tags: TAGS, cover });
    expect(
      instances
        .flatMap((instance) => instance.commands)
        .some((args) => args.join(' ').includes('-c:a copy')),
    ).toBe(true);
  });

  test.each([
    'tagged.mp3',
    'tagged.m4a',
    'tagged.ogg',
    'tagged.opus',
    'tagged.flac',
  ])('changes tags of %s', async (name) => {
    const tags = { title: 'Part', track: '2/3' };
    const { data, filename } = await trim(name, { endTime: 2, tags });
    expect(await readTags(data, filename)).toEqual({
      tags: { ...TAGS, ...tags },
      cover,
    });
  });

  test.each(['voice.wma', 'voice.aac'])('adds tags to %s', async (name) => {
    await ffmpeg('-i', 'stereo.flac', name);
    const tags = { title: 'Part', artist: 'Artist', track: '2/3' };
    const { data, filename } = await trim(name, { endTime: 2, tags });
    expect((await readTags(data, filename)).tags).toMatchObject(tags);
  });

  test('cuts FLAC files right before one of their blocks ends', async () => {
    for (const samples of [1, 15]) {
      const startTime = (4608 * 10 - samples) / 44100;
      const { data } = await trim('stereo.flac', { startTime, endTime: 2 });
      expect(Number((await inspect(data)).duration)).toBeCloseTo(
        2 - startTime,
        2,
      );
    }
  });

  test('writes the new length to FLAC files', async () => {
    const { data } = await trim('tagged.flac', { startTime: 1, endTime: 2 });
    expect(Number((await inspect(data)).duration)).toBeCloseTo(1, 1);
    expect(await readTags(data, 'a.flac')).toEqual({ tags: TAGS, cover });
  });

  test('removes silence only from the selection', async () => {
    const { data } = await trim('stereo.flac', {
      startTime: 1,
      endTime: 4,
      removeSilence: true,
    });
    const duration = Number((await inspect(data)).duration);
    expect(duration).toBeGreaterThan(1.9);
    expect(duration).toBeLessThan(2.6);
  });

  test.each([false, true])(
    'fades in and out (remove silence: %p)',
    async (removeSilence) => {
      const { data } = await trim('stereo.flac', {
        endTime: 2,
        fadeIn: 1,
        fadeOut: 0.5,
        removeSilence,
      });
      const middle = await getPeak(data, 1.1, 1.4);
      expect(await getPeak(data, 0, 0.1)).toBeLessThan(middle - 15);
      expect(await getPeak(data, 1.95, 2)).toBeLessThan(middle - 15);
    },
  );

  test('keeps the codec, whatever the extension suggests', async () => {
    await ffmpeg(...'-i stereo.flac -c:a alac alac.m4a'.split(' '));
    await ffmpeg(...'-i stereo.flac -c:a libopus opus.ogg'.split(' '));
    await ffmpeg(...'-i stereo.flac -c:a flac flac.oga'.split(' '));
    for (const [name, codec] of [
      ['alac.m4a', 'alac'],
      ['opus.ogg', 'opus'],
      ['flac.oga', 'flac'],
    ] as const) {
      for (const fadeIn of [0, 1]) {
        const { data } = await trim(name, { endTime: 2, fadeIn });
        const info = await inspect(data);
        expect(info.codec_name).toBe(codec);
        expect(Number(info.duration)).toBeCloseTo(2, 1);
      }
    }
  });

  test.each([
    ['mp4', 'aac', 'm4a'],
    ['mkv', 'libopus', 'opus'],
    ['mov', 'pcm_s16be', 'wav'],
    ['mkv', 'ac3', 'mkv'],
  ])('takes the audio out of %s with %s', async (container, codec, ext) => {
    const name = `video.${container}`;
    await ffmpeg(...`${VIDEO} -c:a ${codec} ${name}`.split(' '));
    const { data, filename } = await trim(name, { endTime: 2 });
    expect(filename).toBe(`video_trimmed.${ext}`);
    expect(Number((await inspect(data)).duration)).toBeCloseTo(2, 1);
  });

  test('needs an output format to edit unknown formats', async () => {
    await ffmpeg(...'-i stereo.flac voice.wma'.split(' '));
    await expect(trim('voice.wma', { fadeIn: 1 })).rejects.toThrow(
      'not supported for ".wma"',
    );
  });
});

test('analyzes a file and draws its spectrogram', async () => {
  const { details, spectrogram } = await lib.analyzeAudio(
    await load('hires.flac'),
  );
  expect(details).toMatchObject({
    container: 'raw FLAC',
    codec: 'FLAC (Free Lossless Audio Codec)',
    sampleRate: 96000,
    channels: 2,
    layout: 'stereo',
    bitDepth: 24,
    duration: 4,
  });
  expect(details.bitrate).toBeGreaterThan(100_000);
  expect(details.loudness).toBeCloseTo(
    await getLoudness(await loadBytes('hires.flac')),
    0,
  );
  expect(details.truePeak).toBeCloseTo(-14, 0);
  expect(spectrogram.filename).toBe('hires_spectrogram.png');
  expect(lib.detectImageMimeType(spectrogram.data)).toBe('image/png');

  await ffmpeg(...'-f lavfi -i anullsrc=d=1 silence.wav'.split(' '));
  const silence = await lib.analyzeAudio(await load('silence.wav'));
  expect(silence.details).toMatchObject({ loudness: null, truePeak: null });
});

test('finds silence between audio, but not at the start or end', async () => {
  // Silent from 0 to 1, 3 to 4, and 6 to 7 seconds
  await ffmpeg(
    '-f',
    'lavfi',
    '-i',
    "aevalsrc='0.2*sin(880*PI*t)*between(mod(t,3),1,3)':d=7",
    'pauses.wav',
  );
  const middles = await lib.findSilences(await load('pauses.wav'), {
    threshold: -50,
    duration: 0.5,
  });
  expect(middles).toHaveLength(1);
  expect(middles[0]).toBeCloseTo(3.5, 1);
});

describe('merge', () => {
  test('keeps surround', async () => {
    const { data } = await lib.mergeAudio(
      [await load('mono.wav'), await load('surround.ac3')],
      { format: 'flac', bitrate: '320k', chapters: false },
    );
    expect((await inspect(data)).channel_layout).toBe('5.1(side)');
  });

  test('uses the best format of all files', async () => {
    const { data } = await lib.mergeAudio(
      [
        await load('mono.wav'),
        await load('hires.flac'),
        await load('tagged.mp3'),
      ],
      { format: 'wav', bitrate: '320k', chapters: false },
    );
    const info = await inspect(data);
    expect(info).toMatchObject({
      codec_name: 'pcm_s24le',
      sample_rate: '96000',
      channels: 2,
    });
    expect(Number(info.duration)).toBeCloseTo(9, 0);
    expect(await readTags(data, 'merged.wav')).toEqual({
      tags: NO_TAGS,
      cover: null,
    });
  });

  const SOURCE = {
    format: 'source',
    bitrate: '128k',
    chapters: false,
  } as const;

  test.each([
    ['tagged.mp3', 'source', 'mp3', 'mp3', true],
    ['tagged.m4a', 'source', 'aac', 'm4a', true],
    ['tagged.opus', 'source', 'opus', 'opus', true],
    ['book.m4b', 'source', 'aac', 'm4b', true],
    ['tagged.m4a', 'm4b', 'aac', 'm4b', true],
    // Every Vorbis file has its own decoder settings.
    ['tagged.ogg', 'source', 'vorbis', 'ogg', false],
    ['tagged.flac', 'source', 'flac', 'flac', false],
    ['tagged.mp3', 'aac', 'aac', 'm4a', false],
    ['tagged.mp3', 'm4b', 'aac', 'm4b', false],
  ] as const)(
    'joins %s as %s',
    async (name, format, codec, extension, isJoined) => {
      const input = await load(name);
      const result = await lib.mergeAudio([input, input, input], {
        ...SOURCE,
        format,
        tags: { title: 'Book', artist: 'A; B' },
        cover: await load('cover.jpg'),
      });
      expect(result).toMatchObject({
        filename: `merged.${extension}`,
        isJoined,
      });
      const info = await inspect(result.data);
      expect(info.codec_name).toBe(codec);
      expect(Math.abs(Number(info.duration) - 12)).toBeLessThan(0.2);
      expect(await readTags(result.data, result.filename)).toEqual({
        tags: { ...NO_TAGS, title: 'Book', artist: 'A; B' },
        cover,
      });
    },
  );

  test.each(['mp3', 'm4a', 'opus'])(
    'puts chapters of joined %s files where their audio starts',
    async (extension) => {
      // Silence, then a tone from the start of the last file on
      const names = [];
      for (let i = 0; i < 12; i++) {
        const name = `part${i}.${extension}`;
        const volume = i === 11 ? 1 : 0;
        await ffmpeg(
          ...`-i stereo.flac -t ${1 + i / 100} -af volume=${volume} -ar 48000 ${name}`.split(
            ' ',
          ),
        );
        names.push(name);
      }
      const { data, isJoined } = await lib.mergeAudio(
        await Promise.all(names.map(load)),
        { ...SOURCE, chapters: true },
      );
      expect(isJoined).toBe(true);
      const chapters = await lib.readChapters(toFile(data, `a.${extension}`));
      const start = chapters.at(-1)?.start ?? 0;
      expect(await getPeak(data, 0, start - 0.05)).toBeLessThan(-50);
      expect(await getPeak(data, start, start + 0.1)).toBeGreaterThan(-20);
    },
  );

  test('encodes files again that decoders could not play in one go', async () => {
    await ffmpeg(...'-i stereo.flac -ac 1 mono.mp3'.split(' '));
    const files = [await load('tagged.mp3'), await load('mono.mp3')];
    const { data, isJoined } = await lib.mergeAudio(files, SOURCE);
    expect(isJoined).toBe(false);
    expect(await inspect(data)).toMatchObject({
      codec_name: 'mp3',
      channels: 2,
    });
  });

  test('needs an output format for files with different ones', async () => {
    const files = [await load('tagged.mp3'), await load('tagged.m4a')];
    await expect(lib.mergeAudio(files, SOURCE)).rejects.toThrow(
      'different formats',
    );
  });
});

describe('chapters', () => {
  const BOOK = ['0-1 One', '1-2 Two; #2 = "b"', '2-4 Three'];

  test('stay when editing tags', async () => {
    const { data, filename } = await lib.retagAudio(
      await load('book.m4b'),
      { title: 'New' },
      'keep',
    );
    expect(filename).toBe('book_retagged.m4b');
    expect(await getChapters(data, filename)).toEqual(BOOK);
    expect(await readTags(data, filename)).toEqual({
      tags: { ...TAGS, title: 'New' },
      cover,
    });
  });

  test('stay when converting, unlike the ones of the tag source', async () => {
    for (const format of ['mp3', 'opus'] as const) {
      const { data } = await convert('book.m4b', format);
      expect(await getChapters(data, `a.${format}`)).toEqual(BOOK);
    }
    const { data: other } = await convert('stereo.flac', 'mp3', undefined, {
      source: await load('book.m4b'),
    });
    expect(await getChapters(other, 'a.mp3')).toEqual([]);
  });

  // FFmpeg would move the second one to 1.5 seconds.
  test('stay in place when editing tags of Ogg files', async () => {
    const name = 'part.opus';
    const { data } = await trim('book.m4b', { startTime: 1.5, format: 'opus' });
    const { data: edited } = await lib.retagAudio(
      toFile(data, name),
      {},
      'keep',
    );
    expect(await getChapters(edited, name)).toEqual([
      '0-0.5 Two; #2 = "b"',
      '0.5-2.5 Three',
    ]);
  });

  test.each([
    [0, 2, ['0-1 One', '1-2 Two; #2 = "b"']],
    [1.5, 3, ['0-0.5 Two; #2 = "b"', '0.5-1.5 Three']],
    // A single chapter is as long as the file.
    [2, 4, []],
  ])(
    'move with the audio from %d to %d',
    async (startTime, endTime, chapters) => {
      for (const format of ['source', 'opus'] as const) {
        const { data, filename } = await trim('book.m4b', {
          startTime,
          endTime,
          format,
        });
        expect(await getChapters(data, filename)).toEqual(chapters);
        expect(Number((await inspect(data)).duration)).toBeCloseTo(
          endTime - startTime,
          1,
        );
      }
    },
  );

  test('start after noise in front', async () => {
    const { data } = await lib.addNoiseAndConcat(await load('book.m4b'), {
      durationSeconds: 1,
      noiseVolume: 0.05,
      noiseType: 'white',
      format: 'source',
      bitrate: '192k',
      prependNoise: true,
    });
    expect((await getChapters(data, 'a.m4a')).at(-1)).toBe('3-5 Three');
  });

  test.each(['mp3', 'aac', 'm4b', 'opus', 'ogg', 'alac', 'aiff'] as const)(
    'are added for every merged file to %s',
    async (format) => {
      // The headers of these two don't contain their exact length.
      await ffmpeg(...'-i stereo.flac -b:a 96k raw.aac'.split(' '));
      await ffmpeg(...'-i stereo.flac -q:a 4 -write_xing 0 raw.mp3'.split(' '));
      const { data } = await lib.mergeAudio(
        await Promise.all(['raw.aac', 'tagged.mp3', 'raw.mp3'].map(load)),
        { format, bitrate: '128k', chapters: true },
      );
      const { ext } = lib.FORMAT_CONFIG[format];
      expect(await getChapters(data, `a.${ext}`)).toEqual([
        '0-4 raw',
        `4-8 ${TAGS.title}`,
        '8-12.1 raw',
      ]);
    },
  );
});

describe('retag', () => {
  const extensions = ['mp3', 'flac', 'm4a', 'ogg', 'opus'];

  test.each(extensions)('changes and removes tags of %s', async (ext) => {
    const name = `tagged.${ext}`;
    const { data } = await lib.retagAudio(
      await load(name),
      { ...NO_TAGS, title: 'New', artist: 'Someone' },
      'keep',
    );
    expect(await readTags(data, name)).toEqual({
      tags: { ...NO_TAGS, title: 'New', artist: 'Someone' },
      cover,
    });
    const { stdout } = Bun.spawnSync(
      'ffprobe -v error -show_streams -show_format -of json inspected'.split(
        ' ',
      ),
      { cwd: (await inspect(data)) && fixtures },
    );
    // A tag the form doesn't show
    expect(stdout.toString()).toContain('Writer');
  });

  test.each(extensions)('replaces the cover art of %s', async (ext) => {
    const name = `tagged.${ext}`;
    const { data } = await lib.retagAudio(
      await load(name),
      TAGS,
      await load('cover2.png'),
    );
    expect(await readTags(data, name)).toEqual({
      tags: TAGS,
      cover: [...(await loadBytes('cover2.png'))],
    });
  });

  test.each(extensions)('removes the cover art of %s', async (ext) => {
    const name = `tagged.${ext}`;
    const { data } = await lib.retagAudio(await load(name), {}, 'remove');
    expect(await readTags(data, name)).toEqual({ tags: TAGS, cover: null });
  });
});

/** Everything TagLib finds, with pictures as their type and first bytes */
async function readEverything(data: Uint8Array) {
  using file = await tagLib.open(data);
  return {
    properties: file.properties(),
    pictures: file.getPictures().map(({ type, data }) => [type, data.length]),
    lyrics: file.getLyrics().map(({ text }) => text),
    ratings: file.getRatings().map(({ rating }) => rating.toFixed(1)),
    frames: file.isFormat('MP3')
      ? ['GEOB', 'PRIV', 'UFID', 'CHAP'].map(
          (id) => file.getId3v2Frames(id).length,
        )
      : [],
  };
}

/** A tagged file with much that the app has no fields for */
async function loadRichFile(name: string) {
  using file = await tagLib.open(await loadBytes(name));
  file.setProperties({
    artist: ['One', 'Two'],
    bpm: ['128'],
    initialKey: ['Am'],
    musicbrainzReleaseId: ['a-b-c'],
    CUSTOM: ['value'],
  });
  file.setLyrics([{ text: 'La la\nla' }]);
  const type = name.endsWith('.m4a') ? 'FrontCover' : 'BackCover';
  const data = await loadBytes('cover2.png');
  file.addPicture({ type, mimeType: 'image/png', data });
  if (file.isFormat('MP3')) {
    file.setRatings([{ rating: 0.8, email: 'a@b' }]);
    file.setId3v2Frames('GEOB', [new Uint8Array([0, 97, 0, 98, 0, 99, 0, 1])]);
    file.setId3v2Frames('PRIV', [new Uint8Array([97, 0, 1])]);
  }
  file.save();
  return toFile(file.getFileBuffer(), name);
}

test.each(['tagged.m4a', 'tagged.aiff', 'tagged.wav'])(
  'reads the tags behind the audio of %s without loading it',
  async (name) => {
    if (name === 'tagged.wav') {
      const { data } = await convert('tagged.mp3', 'wav');
      await Bun.write(join(fixtures, name), data);
    }
    const open = spyOn(tagLib, 'open');
    const content = await readTagContent(await load(name));
    const [file] = open.mock.calls.at(-1) as [File];
    open.mockRestore();
    expect(file.size).toBeLessThan(5000);
    expect(content && getMetadata(content.properties)).toEqual(TAGS);
  },
);

test('reads the tags of large videos without loading them', async () => {
  const tags = { title: 'Video', albumArtist: 'Various', track: '3/10' };
  await ffmpeg(
    ...`${VIDEO} -metadata title=Video -metadata album_artist=Various -metadata track=3/10 -metadata BPM=128 -metadata:s:a:0 title=Stereo large.mkv`.split(
      ' ',
    ),
  );
  const file = await load('large.mkv');
  expect(await readTagContent(file)).not.toBeNull();
  Object.defineProperty(file, 'size', { value: 1024 ** 3 });
  expect(await readTagContent(file)).toBeNull();

  expect((await lib.readTags(file)).tags).toEqual({ ...NO_TAGS, ...tags });
  const { data, filename } = await lib.convertAudio(file, {
    format: 'mp3',
    bitrate: '128k',
    sampleRate: null,
    channels: 'auto',
    loudness: null,
  });
  expect((await readTags(data, filename)).tags).toEqual({
    ...NO_TAGS,
    ...tags,
  });
  const { properties } = await readEverything(data);
  expect(Object.keys(properties).sort()).toEqual(
    ['albumArtist', 'bpm', 'encoding', 'title', 'trackNumber'].sort(),
  );
});

describe('data without a field', () => {
  test.each(['tagged.mp3', 'tagged.flac', 'tagged.m4a', 'tagged.ogg'])(
    'stays when editing a tag of %s',
    async (name) => {
      const input = await loadRichFile(name);
      const before = await readEverything(
        new Uint8Array(await input.arrayBuffer()),
      );
      expect(before.pictures).toHaveLength(2);
      const { data } = await lib.retagAudio(input, { title: 'New' }, 'keep');
      expect(await readEverything(data)).toEqual({
        ...before,
        properties: { ...before.properties, title: ['New'] },
      });

      const { data: newCover } = await lib.retagAudio(
        input,
        {},
        await load('cover2.png'),
      );
      const { pictures } = await readEverything(newCover);
      expect(pictures).toEqual([
        ['FrontCover', (await loadBytes('cover2.png')).length],
        ...before.pictures.slice(1),
      ]);
    },
  );

  test.each(['mp3', 'aac', 'ogg', 'flac'] as const)(
    'moves to converted %s files',
    async (format) => {
      const input = await loadRichFile('tagged.flac');
      const { data } = await lib.convertAudio(input, {
        format,
        bitrate: '128k',
        sampleRate: null,
        channels: 'auto',
        loudness: null,
      });
      const { properties, pictures, lyrics } = await readEverything(data);
      expect(properties).toMatchObject({
        artist: ['One', 'Two'],
        bpm: ['128'],
        musicbrainzReleaseId: ['a-b-c'],
        CUSTOM: ['value'],
      });
      expect(pictures).toHaveLength(2);
      expect(lyrics).toEqual(['La la\nla']);
    },
  );

  test('Opus files keep the types of images', async () => {
    using file = await tagLib.open(await loadBytes('tagged.flac'));
    const data = await loadBytes('cover2.png');
    file.addPicture({ type: 'LeafletPage', mimeType: 'image/png', data });
    file.save();
    const input = toFile(file.getFileBuffer(), 'leaflet.flac');
    const { data: opus } = await lib.convertAudio(input, {
      format: 'opus',
      bitrate: '128k',
      sampleRate: null,
      channels: 'auto',
      loudness: null,
    });
    await Bun.write(join(fixtures, 'inspected'), opus);
    const { stdout } = Bun.spawnSync(
      'ffprobe -v error -select_streams v -show_entries stream_tags=comment -of csv=p=0 inspected'.split(
        ' ',
      ),
      { cwd: fixtures },
    );
    expect(stdout.toString().trim().split('\n')).toEqual([
      // FFmpeg has not set a type in this file.
      'Other',
      'Leaflet page',
    ]);
  });

  test('keeps the version of ID3 tags', async () => {
    for (const version of [3, 4] as const) {
      await ffmpeg(
        ...`-i tagged.mp3 -c copy -id3v2_version ${version} version.mp3`.split(
          ' ',
        ),
      );
      const input = await load('version.mp3');
      const { data } = await lib.retagAudio(input, { title: 'New' }, 'keep');
      expect(data[3]).toBe(version);
      // No old ID3v1 tag at the end, which this file doesn't have
      expect(new TextDecoder().decode(data.slice(-128, -125))).not.toBe('TAG');
    }
  });
});

test('editing tags of fragmented M4A files keeps their audio', async () => {
  await ffmpeg(
    ...'-i tagged.m4a -map 0:a -c copy -movflags frag_keyframe+empty_moov -frag_duration 500000 fragments.m4a'.split(
      ' ',
    ),
  );
  const input = await load('fragments.m4a');
  const title = 'Long '.repeat(500);
  const { data } = await lib.retagAudio(
    input,
    { title },
    await load('cover.jpg'),
  );
  expect(await getAudioHash(data)).toBe(
    await getAudioHash(await loadBytes('fragments.m4a')),
  );
  expect(await readTags(data, 'a.m4a')).toEqual({
    tags: { ...TAGS, title },
    cover,
  });
});

describe('ReplayGain', () => {
  const getGains = async (data: Uint8Array) => {
    await Bun.write(join(fixtures, 'inspected'), data);
    const { stdout } = Bun.spawnSync(
      'ffprobe -v error -show_entries format_tags:stream_tags -of json inspected'.split(
        ' ',
      ),
      { cwd: fixtures },
    );
    const { format, streams } = JSON.parse(stdout.toString());
    return Object.fromEntries(
      Object.entries({ ...format.tags, ...streams[0].tags })
        .map(([key, value]) => [key.toUpperCase(), value] as const)
        .filter(([key]) => /^(REPLAYGAIN|R128)_/.test(key)),
    ) as Record<string, string>;
  };

  test.each(['mp3', 'flac', 'm4a', 'ogg', 'opus'])(
    'is added to %s and removed again',
    async (ext) => {
      // Twice as loud as the tagged files, without their silence
      await ffmpeg(...'-i stereo.flac -t 2 -af volume=2 loud.flac'.split(' '));
      await ffmpeg(
        ...'-i stereo.flac -i loud.flac -filter_complex concat=v=0:a=1 album.flac'.split(
          ' ',
        ),
      );
      const input = await load(`tagged.${ext}`);
      const track = await lib.measureLoudness(input);
      const album = lib.combineLoudness([
        track,
        await lib.measureLoudness(await load('loud.flac')),
      ]);
      const { data } = await lib.retagAudio(input, {}, 'keep', {
        track,
        album,
      });
      expect(await readTags(data, input.name)).toEqual({ tags: TAGS, cover });

      const gains = await getGains(data);
      const [trackLoudness, albumLoudness] = [
        await getLoudness(await loadBytes('stereo.flac')),
        await getLoudness(await loadBytes('album.flac')),
      ];
      expect(albumLoudness).toBeGreaterThan(trackLoudness + 2);
      if (ext === 'opus') {
        const { R128_TRACK_GAIN, R128_ALBUM_GAIN, ...rest } = gains;
        expect(Number(R128_TRACK_GAIN) / 256).toBeCloseTo(
          -23 - trackLoudness,
          0,
        );
        expect(Number(R128_ALBUM_GAIN) / 256).toBeCloseTo(
          -23 - albumLoudness,
          0,
        );
        expect(rest).toEqual({});
      } else {
        const getNumber = (tag: string) => Number.parseFloat(gains[tag] ?? '');
        expect(gains.REPLAYGAIN_TRACK_GAIN).toMatch(/^-?\d+\.\d\d dB$/);
        expect(getNumber('REPLAYGAIN_TRACK_GAIN')).toBeCloseTo(
          -18 - trackLoudness,
          0,
        );
        expect(getNumber('REPLAYGAIN_ALBUM_GAIN')).toBeCloseTo(
          -18 - albumLoudness,
          0,
        );
        // Encoders can exceed the peak of the source.
        const peak = 10 ** ((await getPeak(data, 0, 4)) / 20);
        expect(getNumber('REPLAYGAIN_TRACK_PEAK')).toBeCloseTo(peak, 2);
        expect(getNumber('REPLAYGAIN_ALBUM_PEAK')).toBeCloseTo(
          Math.max(peak, 0.4),
          2,
        );
      }

      const file = toFile(data, input.name);
      const removed = await lib.retagAudio(file, {}, 'keep', 'remove');
      expect(await getGains(removed.data)).toEqual({});
      const louder = await lib.convertAudio(file, {
        format: 'flac',
        bitrate: '',
        sampleRate: null,
        channels: 'auto',
        loudness: -14,
      });
      expect(await getGains(louder.data)).toEqual({});
    },
  );

  test('uses the tags of Opus in .ogg files', async () => {
    await ffmpeg(...'-i stereo.flac -c:a libopus opus.ogg'.split(' '));
    const input = await load('opus.ogg');
    const change = { track: await lib.measureLoudness(input), album: null };
    const { data } = await lib.retagAudio(input, {}, 'keep', change);
    expect(Object.keys(await getGains(data))).toEqual(['R128_TRACK_GAIN']);
  });

  test('leaves the volume of silence alone', async () => {
    await ffmpeg(...'-f lavfi -i anullsrc=d=1 -c:a flac none.flac'.split(' '));
    const input = await load('none.flac');
    const track = await lib.measureLoudness(input);
    const change = { track, album: null };
    const { data } = await lib.retagAudio(input, {}, 'keep', change);
    expect(await getGains(data)).toEqual({
      REPLAYGAIN_TRACK_GAIN: '0.00 dB',
      REPLAYGAIN_TRACK_PEAK: '0.000000',
    });
  });
});

describe('cover', () => {
  test('names the extracted file after its type', async () => {
    const tagged = await lib.retagAudio(
      await load('tagged.mp3'),
      TAGS,
      await load('cover2.png'),
    );
    const { filename, mime } = await lib.extractCover(
      toFile(tagged.data, 'a.mp3'),
    );
    expect({ filename, mime }).toEqual({
      filename: 'a_cover.png',
      mime: 'image/png',
    });
  });

  test('reads the tags of files with unreadable cover art', async () => {
    const input = await load('tagged.opus');
    using exec = spyOn(NativeFFmpeg.prototype, 'exec');
    exec.mockResolvedValueOnce(1);
    expect(await lib.readTags(input)).toEqual({ tags: TAGS, cover: null });
  });

  test('cancelling while reading the cover art is not a missing cover', async () => {
    const controller = new AbortController();
    using exec = spyOn(NativeFFmpeg.prototype, 'exec');
    exec.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('called FFmpeg.terminate()');
    });
    await expect(
      lib.readTags(await load('tagged.opus'), {
        signal: controller.signal,
      }),
    ).rejects.toThrow('aborted');
  });

  test('reports missing cover art', async () => {
    await expect(lib.extractCover(await load('mono.wav'))).rejects.toThrow(
      'No embedded cover art found.',
    );
  });
});

describe('jobs', () => {
  test('read files from the disk that are too large for the memory', async () => {
    const file = await load('mono.wav');
    using mount = spyOn(NativeFFmpeg.prototype, 'mount');
    await lib.readChapters(file);
    expect(mount).not.toHaveBeenCalled();
    Object.defineProperty(file, 'size', { value: 2 * 1024 ** 3 });
    await lib.readChapters(file);
    expect(mount).toHaveBeenCalledTimes(1);
  });

  const countRunning = (jobs: Promise<unknown>[]) => {
    const running = () =>
      instances.filter((instance) => instance.running > 0).length;
    let most = 0;
    const timer = setInterval(() => {
      most = Math.max(most, running());
    }, 1);
    return Promise.all(jobs).then(() => {
      clearInterval(timer);
      return most;
    });
  };

  test('run in parallel, but not in the same instance', async () => {
    const count = lib.MAX_PARALLEL_JOBS + 3;
    const jobs = Array.from({ length: count }, () =>
      convert('stereo.flac', 'mp3'),
    );
    const most = await countRunning(jobs);
    expect(most).toBeLessThanOrEqual(lib.MAX_PARALLEL_JOBS);
    if (lib.MAX_PARALLEL_JOBS > 1) expect(most).toBeGreaterThan(1);
    expect(Math.max(...instances.map(({ maxRunning }) => maxRunning))).toBe(1);
    // Others would keep their memory.
    expect(instances.filter(({ loaded }) => loaded)).toHaveLength(1);
  });

  test('wait for each other when they need too much memory together', async () => {
    const jobs = await Promise.all(
      [1, 2, 3].map(async () => {
        const file = await load('stereo.flac');
        Object.defineProperty(file, 'size', { value: 600 * 1024 ** 2 });
        return file;
      }),
    );
    const most = await countRunning(
      jobs.map((file) => lib.measureLoudness(file)),
    );
    expect(most).toBe(1);

    // What loads files without FFmpeg, such as editing tags, counts too.
    let [loaded, mostLoaded] = [0, 0];
    await Promise.all(
      jobs.map((file) =>
        withMemory([file], undefined, async () => {
          loaded += 1;
          mostLoaded = Math.max(mostLoaded, loaded);
          await Bun.sleep(5);
          loaded -= 1;
        }),
      ),
    );
    expect(mostLoaded).toBe(1);
  });

  test('a failed job does not block the next one', async () => {
    const failing = lib.convertAudio(toFile('broken', 'broken.mp3'), {
      format: 'wav',
      bitrate: '320k',
      sampleRate: null,
      channels: 'auto',
      loudness: null,
    });
    await expect(failing).rejects.toThrow('Could not read this file');
    await convert('mono.wav', 'flac');
  });

  test('cancelling stops FFmpeg, and the next job loads it again', async () => {
    const controller = new AbortController();
    await convert('mono.wav', 'flac');
    const count = instances.length;
    const running = lib.addNoiseAndConcat(
      await load('stereo.flac'),
      {
        // Would take minutes
        durationSeconds: 1_000_000,
        noiseVolume: 0.05,
        noiseType: 'pink',
        format: 'mp3',
        bitrate: '320k',
        prependNoise: false,
      },
      { signal: controller.signal },
    );
    while (
      !instances.some(({ commands }) =>
        commands.some((args) => args.join().includes('anoisesrc')),
      )
    ) {
      await Bun.sleep(5);
    }
    controller.abort();
    await expect(running).rejects.toThrow('aborted');
    expect(instances.some(({ loaded }) => loaded)).toBe(false);
    await convert('mono.wav', 'flac');
    expect(instances).toHaveLength(count + 1);
  });

  test('cancelling a waiting job leaves the running ones alone', async () => {
    const controller = new AbortController();
    const running = Array.from({ length: lib.MAX_PARALLEL_JOBS }, () =>
      convert('stereo.flac', 'mp3'),
    );
    const waiting = lib.measureLoudness(await load('mono.wav'), {
      signal: controller.signal,
    });
    controller.abort();
    await expect(waiting).rejects.toThrow('aborted');
    await Promise.all(running);
  });
});
