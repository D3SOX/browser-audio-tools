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

const lib = await import('./audioProcessor');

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

  test.each(['mp3', 'aac', 'opus', 'ogg', 'alac', 'aiff'] as const)(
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
      Object.entries({ ...format.tags, ...streams[0].tags }).filter(([key]) =>
        /^(REPLAYGAIN|R128)_/.test(key),
      ),
    ) as Record<string, string>;
  };

  test.each(['mp3', 'flac', 'ogg', 'opus'])(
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
        expect(getNumber('REPLAYGAIN_TRACK_PEAK')).toBeCloseTo(0.2, 1);
        expect(getNumber('REPLAYGAIN_ALBUM_PEAK')).toBeCloseTo(0.4, 1);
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

  test('unreadable cover art only matters when extracting it', async () => {
    using exec = spyOn(instances.at(-1) as NativeFFmpeg, 'exec');
    const input = await load('tagged.mp3');

    exec.mockResolvedValueOnce(1);
    expect(await lib.readTags(input)).toEqual({ tags: TAGS, cover: null });

    exec.mockResolvedValueOnce(1);
    await expect(lib.extractCover(input)).rejects.toThrow(
      'FFmpeg failed with exit code 1',
    );
  });

  test('cancelling while reading the cover art is not a missing cover', async () => {
    const controller = new AbortController();
    using exec = spyOn(instances.at(-1) as NativeFFmpeg, 'exec');
    exec.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error('called FFmpeg.terminate()');
    });
    await expect(
      lib.readTags(await load('tagged.mp3'), {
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
    const file = await load('tagged.mp3');
    const mount = spyOn(NativeFFmpeg.prototype, 'mount');
    await lib.readTags(file);
    expect(mount).not.toHaveBeenCalled();
    Object.defineProperty(file, 'size', { value: 2 * 1024 ** 3 });
    expect((await lib.readTags(file)).tags).toEqual(TAGS);
    expect(mount).toHaveBeenCalledTimes(1);
    mount.mockRestore();
  });

  test('run one at a time', async () => {
    await Promise.all([1, 2, 3].map(() => convert('mono.wav', 'flac')));
    expect(Math.max(...instances.map(({ maxRunning }) => maxRunning))).toBe(1);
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
    const queued = convert('mono.wav', 'flac');
    while (!instances.at(-1)?.commands.length) await Bun.sleep(5);
    controller.abort();
    await expect(running).rejects.toThrow('aborted');
    await queued;
    expect(instances).toHaveLength(count + 1);
  });

  test('cancelling a waiting job leaves the running one alone', async () => {
    const controller = new AbortController();
    const count = instances.length;
    const running = convert('stereo.flac', 'mp3');
    const waiting = lib.readTags(await load('mono.wav'), {
      signal: controller.signal,
    });
    controller.abort();
    await expect(waiting).rejects.toThrow('aborted');
    await running;
    expect(instances).toHaveLength(count);
  });
});
