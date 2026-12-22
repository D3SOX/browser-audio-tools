import { useCallback, useEffect, useRef, useState } from 'react';
import { type FileTags, readTags } from '../api';
import { EMPTY_TAGS } from '../types';

/**
 * Reads the tags of files. A new call replaces the running one, whose result is
 * then null.
 */
export function useTagReader() {
  const [loading, setLoading] = useState(false);
  const requestRef = useRef(0);

  const read = useCallback(
    async (files: File[]): Promise<FileTags[] | null> => {
      requestRef.current += 1;
      const request = requestRef.current;
      const isCurrent = () => request === requestRef.current;
      setLoading(true);

      const results: FileTags[] = [];
      for (const file of files) {
        try {
          results.push(await readTags(file));
        } catch (error) {
          console.error(`Failed to read the tags of ${file.name}:`, error);
          results.push({ tags: EMPTY_TAGS, cover: null });
        }
        if (!isCurrent()) return null;
      }
      setLoading(false);
      return results;
    },
    [],
  );

  // Ignore results that arrive after unmounting.
  useEffect(
    () => () => {
      requestRef.current += 1;
    },
    [],
  );

  return { loading, read };
}
