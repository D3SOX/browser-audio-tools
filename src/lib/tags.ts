import type {
  FileType,
  Picture,
  PropertyMap,
  Rating,
  UnsyncedLyrics,
} from 'taglib-wasm';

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

/** A new image, or what to do with the current one. */
export type CoverChange<Image> = Image | 'keep' | 'remove';

/** Everything that can move from one file to another, whatever its format */
export interface TagContent {
  format: FileType;
  properties: PropertyMap;
  /** Null for formats whose images TagLib can't read */
  pictures: Picture[] | null;
  ratings: Rating[];
  lyrics: UnsyncedLyrics[];
}

export interface TagChanges {
  /** Copy the tags of another file first. */
  content?: TagContent | null;
  tags?: Partial<ID3Metadata>;
  cover?: CoverChange<Uint8Array>;
  /** Other tags to set or, without values, to remove */
  properties?: PropertyMap;
}

const PROPERTIES: Record<keyof ID3Metadata, string> = {
  title: 'title',
  artist: 'artist',
  album: 'album',
  albumArtist: 'albumArtist',
  year: 'date',
  track: 'trackNumber',
  disc: 'discNumber',
  genre: 'genre',
};
const FIELDS = Object.keys(PROPERTIES) as (keyof ID3Metadata)[];

/** Fields that can have several values, which the app separates with ";" */
const LIST_FIELDS: (keyof ID3Metadata)[] = ['artist', 'albumArtist', 'genre'];

/**
 * Formats whose images TagLib can read and replace. For others, FFmpeg has to
 * read them, and write a new file to replace them.
 */
export const PICTURE_FORMATS: FileType[] = ['MP3', 'AAC', 'MP4', 'FLAC', 'OGG'];

/** The tags the app has fields for */
export function getMetadata(properties: PropertyMap): ID3Metadata {
  const getValue = (property: string) => properties[property]?.join('; ') ?? '';
  const metadata = Object.fromEntries(
    FIELDS.map((field) => [field, getValue(PROPERTIES[field])]),
  ) as Record<keyof ID3Metadata, string>;
  // Some files use this tag instead.
  return { ...metadata, year: metadata.year || getValue('YEAR') };
}

export function toProperties(tags: Partial<ID3Metadata>): PropertyMap {
  const properties: PropertyMap = {};
  for (const field of FIELDS) {
    const value = tags[field];
    if (value === undefined) continue;
    const values = LIST_FIELDS.includes(field)
      ? value.split(';').map((part) => part.trim())
      : [value];
    properties[PROPERTIES[field]] = values.filter(Boolean);
    if (field === 'year') properties.YEAR = [];
  }
  return properties;
}

/** The front cover, or the first image if no other says to be one */
export const findCover = (pictures: Picture[]): Picture | undefined =>
  pictures.find(({ type }) => type === 'FrontCover') ?? pictures[0];

/** Replacing the cover keeps other images, such as the back cover. */
export function changeCover(
  pictures: Picture[],
  cover: CoverChange<Uint8Array>,
): Picture[] {
  if (cover === 'keep') return pictures;
  if (cover === 'remove') return [];
  const current = findCover(pictures);
  return [toPicture(cover), ...pictures.filter((other) => other !== current)];
}

export const toPicture = (data: Uint8Array): Picture => ({
  type: 'FrontCover',
  mimeType: detectImageMimeType(data),
  data,
});

export const IMAGE_EXTENSIONS = {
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

/**
 * Whether the audio of an MP4 file is split into fragments, as in downloads
 * from streaming services. Longer tags would move and break them.
 */
export function isFragmentedMP4(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let offset = 0;
  while (offset + 16 <= data.length) {
    const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8));
    if (type === 'moof') return true;
    let size = view.getUint32(offset);
    if (size === 1) size = Number(view.getBigUint64(offset + 8));
    if (size < 8) return false;
    offset += size;
  }
  return false;
}
