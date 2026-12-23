import type {
  AudioFile,
  FileType,
  OpenOptions,
  Picture,
  PropertyMap,
  TagLib,
} from 'taglib-wasm';
import { loadTagLib } from './taglib';
import {
  changeCover,
  PICTURE_FORMATS,
  type TagChanges,
  type TagContent,
  toProperties,
} from './tags';

/** Tags about the file itself, which don't fit another one */
const FILE_PROPERTIES =
  /^(chapter\d+(name|url)?|encoder|encoding|length|applegaplessinfo)$/i;

/** Formats that store images as a text tag, which TagLib can add */
const TEXT_PICTURE_FORMATS: FileType[] = ['OPUS', 'OggFLAC'];

/** TagLib keeps the memory of the largest file, so drop it after large ones. */
const MAX_KEPT_BYTES = 256 * 1024 ** 2;

let tagLib: Promise<TagLib> | null = null;

async function openTags<T>(
  input: File | Uint8Array,
  run: (file: AudioFile) => T,
  options?: OpenOptions,
): Promise<T> {
  tagLib ??= loadTagLib().catch((error) => {
    // Lets the next file try again.
    tagLib = null;
    throw error;
  });
  const size = input instanceof File ? input.size : input.length;
  try {
    const file = await (await tagLib).open(input, options);
    try {
      return run(file);
    } finally {
      file.dispose();
    }
  } catch (error) {
    // It can't be used anymore after a crash, such as when memory runs out.
    if (error instanceof WebAssembly.RuntimeError) tagLib = null;
    throw error;
  } finally {
    if (size > MAX_KEPT_BYTES) tagLib = null;
  }
}

/** For formats TagLib doesn't know, such as AVI, or files that are damaged */
const isUnsupported = (error: unknown) =>
  error instanceof Error && error.name === 'InvalidFormatError';

/** Chunks with the audio, by the format they belong to */
const AUDIO_CHUNKS = new Map([
  ['MP4', 'mdat'],
  ['WAVE', 'data'],
  ['AIFF', 'SSND'],
  ['AIFC', 'SSND'],
]);

/**
 * Leave the audio out of MP4, WAV, and AIFF files. They can have tags behind it,
 * so TagLib would load all of it to read them. Null for other formats.
 */
async function removeAudio(file: File): Promise<File | null> {
  const readHeader = async (offset: number) => {
    const bytes = await file.slice(offset, offset + 16).arrayBuffer();
    const view = new DataView(bytes);
    const getText = (start: number) =>
      new TextDecoder('latin1').decode(bytes.slice(start, start + 4));
    return { view, getText };
  };
  const { getText } = await readHeader(0);
  const isMP4 = getText(4) === 'ftyp';
  const audioChunk = AUDIO_CHUNKS.get(isMP4 ? 'MP4' : getText(8));
  if (!audioChunk) return null;

  const isLittleEndian = getText(0) === 'RIFF';
  const start = isMP4 ? 0 : 12;
  const parts: Blob[] = [];
  let offset = start;
  while (offset + 8 <= file.size) {
    const { view, getText } = await readHeader(offset);
    const type = getText(isMP4 ? 4 : 0);
    let size = view.getUint32(isMP4 ? 0 : 4, isLittleEndian);
    // MP4 counts the header, the others don't and fill up to an even size.
    if (!isMP4) size += 8 + (size % 2);
    if (isMP4 && size === 1 && view.byteLength === 16) {
      size = Number(view.getBigUint64(8));
    }
    // Tags are never after the first fragment, and there can be thousands.
    if (size < 8 || type === 'moof') break;
    if (type !== audioChunk) {
      parts.push(file.slice(offset, offset + size));
    }
    offset += size;
  }
  if (!isMP4) {
    const header = new DataView(await file.slice(0, start).arrayBuffer());
    const size = parts.reduce((sum, part) => sum + part.size, 4);
    header.setUint32(4, size, isLittleEndian);
    parts.unshift(new Blob([header]));
  }
  return new File(parts, file.name);
}

/** Formats with tags at the very start or end, which TagLib reads on its own */
const hasOuterTags = async (file: File) =>
  /^(ID3|fLaC|OggS|\xff[\xe0-\xff])/.test(
    new TextDecoder('latin1').decode(await file.slice(0, 4).arrayBuffer()),
  );

/** Read all tags of a file, or null if TagLib doesn't support its format. */
export async function readTagContent(input: File): Promise<TagContent | null> {
  const withoutAudio = await removeAudio(input);
  // TagLib would load all of it, which can be gigabytes for videos.
  if (
    !withoutAudio &&
    input.size > MAX_KEPT_BYTES &&
    !(await hasOuterTags(input))
  ) {
    return null;
  }
  try {
    return await openTags(
      withoutAudio ?? input,
      (file) => {
        const format = file.getFormat();
        return {
          format,
          properties: file.properties(),
          pictures: PICTURE_FORMATS.includes(format)
            ? file.getPictures()
            : null,
          ratings: file.getRatings(),
          lyrics: file.getLyrics(),
        };
      },
      // Skips the audio, unless the tags are larger than this.
      { partial: true, maxHeaderSize: 8 * 1024 ** 2 },
    );
  } catch (error) {
    if (isUnsupported(error)) return null;
    throw error;
  }
}

/**
 * The text that Ogg files store an image as. It is a FLAC picture block: the
 * type, the MIME type and description with their lengths, four numbers about
 * the size and colors that can be 0, and the image with its length.
 */
function encodePicture({
  type,
  mimeType,
  description = '',
  data,
}: Picture): string {
  const encoder = new TextEncoder();
  const [mimeBytes, descriptionBytes] = [
    encoder.encode(mimeType),
    encoder.encode(description),
  ];
  const toBytes = (value: number) => {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value);
    return bytes;
  };
  const parts = [
    // The app doesn't show other types, so only tell apart what players do.
    toBytes(type === 'FrontCover' ? 3 : type === 'BackCover' ? 4 : 0),
    toBytes(mimeBytes.length),
    mimeBytes,
    toBytes(descriptionBytes.length),
    descriptionBytes,
    new Uint8Array(16),
    toBytes(data.length),
    data,
  ];
  let binary = '';
  for (const part of parts) {
    for (const byte of part) binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

const startsWith = (data: Uint8Array, text: string, offset = 0) =>
  [...text].every((char, i) => data[offset + i] === char.charCodeAt(0));

/** Change the tags of a file. Everything else in it stays as it is. */
export async function writeTags(
  data: Uint8Array,
  { content, tags = {}, cover = 'keep', properties = {} }: TagChanges,
): Promise<Uint8Array> {
  const write = (file: AudioFile) => {
    const format = file.getFormat();
    const changes: PropertyMap = {
      ...Object.fromEntries(
        Object.entries(content?.properties ?? {}).filter(
          ([name]) => !FILE_PROPERTIES.test(name),
        ),
      ),
      ...toProperties(tags),
      ...properties,
    };
    if (content || cover !== 'keep') {
      const pictures = changeCover(
        content ? (content.pictures ?? []) : file.getPictures(),
        cover,
      );
      if (PICTURE_FORMATS.includes(format)) {
        file.setPictures(pictures);
      } else if (TEXT_PICTURE_FORMATS.includes(format)) {
        changes.METADATA_BLOCK_PICTURE = pictures.map(encodePicture);
      }
    }
    if (content?.lyrics.length) file.setLyrics(content.lyrics);
    if (content?.ratings.length) file.setRatings(content.ratings);
    file.setProperties(changes);

    const isSaved = file.save({
      // Many players only know version 3, so don't change files to 4.
      id3v2Version: startsWith(data, 'ID3\x04') ? 4 : 3,
      id3v1: startsWith(data, 'TAG', data.length - 128) ? 'write' : 'keep',
    });
    if (!isSaved) throw new Error('Could not save the tags.');
    return file.getFileBuffer();
  };
  try {
    return await openTags(data, write);
  } catch (error) {
    // The audio is still useful without tags.
    if (isUnsupported(error)) return data;
    throw error;
  }
}
