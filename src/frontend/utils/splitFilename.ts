/** Replace characters that Windows doesn't allow in filenames. */
export const sanitizeFilename = (name: string) =>
  name.replace(/[<>:"/\\|?*]/g, '_');

/** Split "a.b.mp3" into "a.b" and "mp3". */
export function splitFilename(name: string): {
  base: string;
  extension: string;
} {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { base: name, extension: '' };
  return { base: name.slice(0, dot), extension: name.slice(dot + 1) };
}
