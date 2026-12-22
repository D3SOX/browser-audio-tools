import { expect, test } from 'bun:test';
import { formatTime, parseTime } from './time';

test.each([
  ['83.45', 83.45],
  ['1:23.45', 83.45],
  ['62:03', 3723],
  ['1:02:03', 3723],
  ['1:02:03.5', 3723.5],
  ['1:99', null],
  ['1:60:00', null],
  ['1:', null],
  ['', null],
  ['abc', null],
])('parses %p', (text, seconds) => {
  expect(parseTime(text)).toBe(seconds);
});

test.each([
  [0, '0:00.00'],
  [1.15, '0:01.15'],
  [83.45, '1:23.45'],
  [3599.999, '59:59.99'],
  [3723.5, '1:02:03.50'],
])('formats %p', (seconds, text) => {
  expect(formatTime(seconds)).toBe(text);
});
