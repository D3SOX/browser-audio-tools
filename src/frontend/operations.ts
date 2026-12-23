export type Operation =
  | 'convert'
  | 'trim'
  | 'split'
  | 'merge'
  | 'retag'
  | 'noise'
  | 'visualize'
  | 'cover'
  | 'info';

type OperationInfo = {
  /** Name on the picker card */
  label: string;
  /** Title of the tool's own page */
  title: string;
  description: string;
};

/** Every tool, in the order of the picker. Each one has a page at its name. */
export const OPERATIONS: Record<Operation, OperationInfo> = {
  convert: {
    label: 'Convert Audio',
    title: 'Convert audio files',
    description:
      'Convert audio and video files to MP3, M4A, Opus, OGG, WAV, FLAC, ALAC, or AIFF, normalize their loudness, and change their tags.',
  },
  trim: {
    label: 'Trim Audio',
    title: 'Trim audio',
    description:
      'Cut a part out of an audio file, fade it in and out, or remove silence. Can keep the original quality.',
  },
  split: {
    label: 'Split File',
    title: 'Split audio into tracks',
    description:
      'Split a recording, mix, audiobook, or album into separate files, by a tracklist, CUE sheet, chapters, silent parts, or wherever you want.',
  },
  merge: {
    label: 'Merge Files',
    title: 'Merge audio files',
    description:
      'Join audio files into one, in any order, or make an M4B audiobook with chapters. Can keep the original quality.',
  },
  retag: {
    label: 'Edit Tags',
    title: 'Edit audio tags and cover art',
    description:
      'Edit the tags and cover art of MP3, FLAC, M4A, M4B, OGG, and Opus files, one by one or as an album, without re-encoding.',
  },
  noise: {
    label: 'Noise + Track',
    title: 'Add noise to audio',
    description: 'Add white or pink noise before or after a track.',
  },
  visualize: {
    label: 'Visualizer',
    title: 'Create a waveform image',
    description:
      'Turn an audio file into a waveform image, as PNG or SVG in any size and color.',
  },
  cover: {
    label: 'Extract Cover',
    title: 'Extract cover art',
    description: 'Save the cover art embedded in audio files as an image.',
  },
  info: {
    label: 'File Info',
    title: 'Analyze an audio file',
    description:
      'See the codec, bitrate, bit depth, and loudness of an audio file, and its spectrogram, which reveals fake lossless files.',
  },
};

export const OPERATION_NAMES = Object.keys(OPERATIONS) as Operation[];

export const SITE_NAME = 'Browser Audio Tools';

export const getPageTitle = (operation: Operation) =>
  `${OPERATIONS[operation].title} – ${SITE_NAME}`;
