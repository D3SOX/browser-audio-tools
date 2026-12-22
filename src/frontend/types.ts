import type { ID3Metadata } from './api';

export type Theme = 'light' | 'dark' | 'system';

export type TagField = keyof ID3Metadata;
export type MetadataField = TagField | 'cover';

export const FIELD_LABELS: Record<MetadataField, string> = {
  title: 'Title',
  artist: 'Artist',
  album: 'Album',
  albumArtist: 'Album Artist',
  year: 'Year',
  track: 'Track #',
  disc: 'Disc #',
  genre: 'Genre',
  cover: 'Cover Art',
};

export const TAG_FIELDS: TagField[] = [
  'title',
  'artist',
  'album',
  'albumArtist',
  'track',
  'disc',
  'year',
  'genre',
];

/** Fields that several files are edited with. Each has its own title and number. */
export const ALBUM_FIELDS: TagField[] = [
  'artist',
  'albumArtist',
  'album',
  'disc',
  'year',
  'genre',
];

export const EMPTY_TAGS: ID3Metadata = {
  title: '',
  artist: '',
  album: '',
  albumArtist: '',
  year: '',
  track: '',
  disc: '',
  genre: '',
};

export const DEFAULT_BITRATE = '320k';

/** Every tool resets by being mounted again, which the app does in onReset. */
export type ToolProps = {
  onReset: () => void;
};
