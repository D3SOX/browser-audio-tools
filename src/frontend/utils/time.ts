/** "1:23.45", or "1:02:03.45" from an hour on */
export function formatTime(seconds: number): string {
  // The small addition makes up for times like 1.15 being stored as 1.1499...
  const total = Math.floor(seconds * 100 + 1e-4);
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(total / 360_000);
  const minutes = Math.floor(total / 6000) % 60;
  const rest = `${pad(Math.floor(total / 100) % 60)}.${pad(total % 100)}`;
  return hours > 0 ? `${hours}:${pad(minutes)}:${rest}` : `${minutes}:${rest}`;
}

/** Seconds of "83.45", "1:23.45", or "1:02:03.45". Null for anything else. */
export function parseTime(text: string): number | null {
  const parts = text.trim().split(':');
  const seconds = parts.pop() ?? '';
  if (parts.length > 2 || !parts.every((part) => /^\d+$/.test(part))) {
    return null;
  }
  if (!/^\d+(\.\d*)?$/.test(seconds)) return null;
  // Only the first number can be 60 or more, such as in "62:03".
  if ([...parts, seconds].slice(1).some((part) => Number(part) >= 60)) {
    return null;
  }
  return [...parts, seconds].reduce(
    (total, part) => total * 60 + Number(part),
    0,
  );
}
