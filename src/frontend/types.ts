import type { OutputFormat } from './api';
import type { SelectGroup } from './components/Select';

export type Operation =
  'noise' | 'cover' | 'retag-wav' | 'convert' | 'retag' | 'trim' | 'visualize';

export type Theme = 'light' | 'dark' | 'system';

export type MetadataField =
  'title' | 'artist' | 'album' | 'year' | 'track' | 'genre' | 'cover';

export const FIELD_LABELS: Record<MetadataField, string> = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  year: 'Year',
  track: 'Track #',
  genre: 'Genre',
  cover: 'Cover Art',
};

export const BITRATE_OPTIONS = ['96k', '128k', '192k', '256k', '320k'] as const;
export type Bitrate = (typeof BITRATE_OPTIONS)[number];

export const BITRATE_SELECT_OPTIONS = BITRATE_OPTIONS.map((bitrate) => ({
  value: bitrate as string,
  label: `${bitrate.replace('k', '')} kbps`,
}));

export const FORMAT_SELECT_GROUPS: SelectGroup<OutputFormat>[] = [
  {
    label: 'Lossy',
    options: [
      { value: 'mp3', label: 'MP3' },
      { value: 'ogg', label: 'OGG Vorbis' },
      { value: 'aac', label: 'AAC (M4A)' },
    ],
  },
  {
    label: 'Lossless',
    options: [
      { value: 'wav', label: 'WAV' },
      { value: 'flac', label: 'FLAC' },
      { value: 'aiff', label: 'AIFF' },
    ],
  },
];
