import type { ID3Metadata } from '../api';
import { parseTime } from './time';

export type Track = { start: number; title: string; artist: string };

export type Tracklist = {
  tracks: Track[];
  /** Tags that apply to every track */
  album: Partial<ID3Metadata>;
};

const TIME = String.raw`(?:\d{1,3}:)?\d{1,3}:\d{2}(?:\.\d+)?`;
/** Such as "0:00 Title", "1. [0:00] Title", or "0:00 - 4:32 Title" */
const TIME_FIRST = new RegExp(
  String.raw`^(?:#?\d{1,3}[.)]?\s+)?[[(]?(${TIME})(?:\s*[-–—]\s*${TIME})?(?![\d:])[\])]?(.*)$`,
);
/** Such as "Title 0:00" or "1. Title (0:00)" */
const TIME_LAST = new RegExp(String.raw`^(.*?)[[(]?(${TIME})[\])]?$`);

function parseLine(line: string): Track | null {
  const first = line.match(TIME_FIRST);
  const last = line.match(TIME_LAST);
  const [time, name] = first ? [first[1], first[2]] : [last?.[2], last?.[1]];
  const start = parseTime(time ?? '');
  if (start === null) return null;
  const text = (name ?? '')
    .replace(/^[\s\-–—|]+|[\s\-–—|]+$/g, '')
    .replace(/^\d{1,3}[.)]\s+/, '');
  const [, artist = '', title = text] =
    text.match(/^(.+?)\s+[-–—]\s+(.+)$/) ?? [];
  return { start, artist, title };
}

function parseCueSheet(lines: string[]): Tracklist {
  const album = { title: '', artist: '', year: '', genre: '' };
  const tracks: Track[] = [];
  let current: { title: string; artist: string } = album;
  let fileCount = 0;

  for (const line of lines) {
    const [, command = '', value = ''] =
      line.match(/^((?:REM\s+)?\w+)\s+"?(.*?)"?$/i) ?? [];
    switch (command.toUpperCase().replace(/\s+/, ' ')) {
      case 'FILE':
        fileCount += 1;
        break;
      case 'TRACK':
        current = { title: '', artist: album.artist };
        break;
      case 'TITLE':
        current.title = value;
        break;
      case 'PERFORMER':
        current.artist = value;
        break;
      case 'REM DATE':
        album.year = value;
        break;
      case 'REM GENRE':
        album.genre = value;
        break;
      case 'INDEX': {
        // Index 00 is the pause before a track. A second has 75 frames.
        const [, minutes, seconds, frames] =
          value.match(/^0?1\s+(\d+):(\d+):(\d+)$/) ?? [];
        if (!minutes) break;
        if (fileCount > 1) {
          throw new Error('This CUE sheet is for several files, not for one.');
        }
        const start =
          Number(minutes) * 60 + Number(seconds) + Number(frames) / 75;
        tracks.push({ start, ...current });
        break;
      }
    }
  }

  const { title, artist, year, genre } = album;
  const tags = { album: title, albumArtist: artist, year, genre };
  return {
    tracks,
    album: Object.fromEntries(Object.entries(tags).filter(([, tag]) => tag)),
  };
}

/** Read a CUE sheet, or text with a start time in every line of a track. */
export function parseTracklist(text: string): Tracklist {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const isCueSheet = lines.some((line) => /^INDEX\s+\d+\s+\d/i.test(line));
  const tracklist = isCueSheet
    ? parseCueSheet(lines)
    : {
        tracks: lines.map(parseLine).filter((track) => track !== null),
        album: {},
      };

  const { tracks } = tracklist;
  if (tracks.length === 0) {
    throw new Error(
      'No start times found. Write one track per line, such as "4:32 Artist - Title".',
    );
  }
  if (
    tracks.some(({ start }, i) => i > 0 && start <= (tracks[i - 1]?.start ?? 0))
  ) {
    throw new Error(
      'Every track has to start later than the one before. Lengths of tracks do not work.',
    );
  }
  return tracklist;
}

/** Read a text file. Many CUE sheets are older than UTF-8. */
export async function readTextFile(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
