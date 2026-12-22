import type { ID3Metadata } from './api';

export type Operation =
  | 'convert'
  | 'trim'
  | 'merge'
  | 'retag'
  | 'retag-wav'
  | 'noise'
  | 'visualize'
  | 'cover';

export type Theme = 'light' | 'dark' | 'system';

export type TagField = keyof ID3Metadata;
export type MetadataField = TagField | 'cover';

export const FIELD_LABELS: Record<MetadataField, string> = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  year: 'Year',
  track: 'Track #',
  genre: 'Genre',
  cover: 'Cover Art',
};

export const TAG_FIELDS: TagField[] = [
  'title',
  'artist',
  'album',
  'year',
  'track',
  'genre',
];

export const EMPTY_TAGS: ID3Metadata = {
  title: '',
  artist: '',
  album: '',
  year: '',
  track: '',
  genre: '',
};

export const DEFAULT_BITRATE = '320k';

/** Every tool resets by being mounted again, which the app does in onReset. */
export type ToolProps = {
  onReset: () => void;
};
