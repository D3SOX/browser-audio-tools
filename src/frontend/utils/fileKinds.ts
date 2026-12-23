import { TAGGABLE_FORMATS, VIDEO_EXTENSIONS } from '../api';

type FileKindConfig = {
  accept: string;
  matches: (file: File) => boolean;
  /** Completes "This is not ..." */
  label: string;
};

const getExtension = (file: File) =>
  file.name.split('.').pop()?.toLowerCase() ?? '';

const AUDIO_EXTENSIONS = [
  'mp3',
  'mpeg',
  'wav',
  'wave',
  'flac',
  'aiff',
  'aif',
  'ogg',
  'oga',
  'opus',
  'm4a',
  'm4b',
  'aac',
  'wma',
];
const MEDIA_EXTENSIONS = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS];

const toAccept = (extensions: string[]) =>
  extensions.map((ext) => `.${ext}`).join(',');

export const FILE_KINDS = {
  // Videos work everywhere too, as FFmpeg only reads their audio.
  audio: {
    accept: `audio/*,video/*,${toAccept(MEDIA_EXTENSIONS)}`,
    matches: (file) =>
      /^(audio|video)\//.test(file.type) ||
      MEDIA_EXTENSIONS.includes(getExtension(file)),
    label: 'an audio or video file',
  },
  taggable: {
    accept: toAccept(Object.keys(TAGGABLE_FORMATS)),
    matches: (file) => getExtension(file) in TAGGABLE_FORMATS,
    label: 'an MP3, FLAC, M4A, M4B, OGG, or Opus file',
  },
} satisfies Record<string, FileKindConfig>;

export type FileKind = keyof typeof FILE_KINDS;
