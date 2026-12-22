import { useState } from 'react';
import type { ID3Metadata } from '../api';

/** "Artist - Title", or null if one of them is missing. */
export function getTagFilename(tags: ID3Metadata): string | null {
  const parts = [tags.artist.trim(), tags.title.trim()];
  if (!parts.every(Boolean)) return null;
  // Replace characters that Windows doesn't allow in filenames.
  return parts.map((part) => part.replace(/[<>:"/\\|?*]/g, '_')).join(' - ');
}

/** Output filename without extension: typed in, from the tags, or a default. */
export function useOutputFilename(tags: ID3Metadata, defaultName: string) {
  const [customName, setCustomName] = useState<string | null>(null);
  const [fromTags, setFromTags] = useState(false);
  const tagName = getTagFilename(tags);
  const value = (fromTags && tagName) || (customName ?? defaultName);

  return {
    value,
    /** The filename to use, also when the field was emptied. */
    name: value.trim() || defaultName,
    /** Whether the tags have an artist and a title */
    hasTagName: tagName !== null,
    fromTags,
    setFromTags,
    setCustomName,
  };
}

export type OutputFilename = ReturnType<typeof useOutputFilename>;
