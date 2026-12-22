import { TAGGABLE_FORMATS } from '../api';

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
  'aac',
  'wma',
  'webm',
];

const toAccept = (extensions: string[]) =>
  extensions.map((ext) => `.${ext}`).join(',');

export const FILE_KINDS = {
  audio: {
    accept: `audio/*,${toAccept(AUDIO_EXTENSIONS)}`,
    matches: (file) =>
      file.type.startsWith('audio/') ||
      AUDIO_EXTENSIONS.includes(getExtension(file)),
    label: 'an audio file',
  },
  mp3: {
    accept: '.mp3,audio/mpeg',
    matches: (file) =>
      getExtension(file) === 'mp3' || file.type === 'audio/mpeg',
    label: 'an MP3 file',
  },
  wav: {
    accept: '.wav,.wave,audio/wav',
    matches: (file) =>
      ['wav', 'wave'].includes(getExtension(file)) ||
      ['audio/wav', 'audio/x-wav', 'audio/wave'].includes(file.type),
    label: 'a WAV file',
  },
  taggable: {
    accept: toAccept(Object.keys(TAGGABLE_FORMATS)),
    matches: (file) => getExtension(file) in TAGGABLE_FORMATS,
    label: 'an MP3, FLAC, M4A, OGG, or Opus file',
  },
} satisfies Record<string, FileKindConfig>;

export type FileKind = keyof typeof FILE_KINDS;
