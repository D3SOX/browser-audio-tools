import { describe, expect, test } from 'bun:test';
import { parseTracklist, readTextFile } from './tracklist';

describe('text', () => {
  test.each([
    ['4:32 Artist - Title', 272, 'Artist', 'Title'],
    ['1:04:32 Artist – Some - Title', 3872, 'Artist', 'Some - Title'],
    ['2. [04:32] Title', 272, '', 'Title'],
    ['02 04:32 | Title', 272, '', 'Title'],
    ['4:32 - 8:10 Artist - Title', 272, 'Artist', 'Title'],
    ['(4:32) 2. Title', 272, '', 'Title'],
    ['2. Artist - Title 4:32', 272, 'Artist', 'Title'],
    ['Title (4:32.5)', 272.5, '', 'Title'],
    ['4:32 4:20', 272, '', '4:20'],
    ['4:32', 272, '', ''],
  ])('reads %p', (line, start, artist, title) => {
    expect(parseTracklist(`Tracklist:\r\n\r\n${line}`).tracks).toEqual([
      { start, artist, title },
    ]);
  });

  test('needs start times in order', () => {
    expect(() => parseTracklist('Artist - Title')).toThrow('No start times');
    expect(() => parseTracklist('4:32 A\n3:10 B')).toThrow('start later');
  });
});

describe('CUE sheet', () => {
  const SHEET = `REM GENRE "Drum & Bass"
REM DATE 1999
PERFORMER "Bänd"
TITLE "Record"
FILE "record.wav" WAVE
  TRACK 01 AUDIO
    TITLE "First"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Second"
    PERFORMER "Guest"
    INDEX 00 04:30:00
    INDEX 01 04:32:15
`;

  test('has tracks and album tags', () => {
    expect(parseTracklist(SHEET)).toEqual({
      tracks: [
        { start: 0, artist: 'Bänd', title: 'First' },
        { start: 272.2, artist: 'Guest', title: 'Second' },
      ],
      album: {
        album: 'Record',
        albumArtist: 'Bänd',
        year: '1999',
        genre: 'Drum & Bass',
      },
    });
  });

  test('can be for one file only', () => {
    const second = SHEET.slice(SHEET.indexOf('FILE'));
    expect(() => parseTracklist(SHEET + second)).toThrow('several files');
  });

  test('can use an old encoding', async () => {
    const bytes = Uint8Array.from(SHEET, (char) => char.charCodeAt(0));
    expect(await readTextFile(new File([bytes], 'a.cue'))).toBe(SHEET);
    expect(await readTextFile(new File([SHEET], 'a.cue'))).toBe(SHEET);
  });
});
