import { useState } from 'react';
import type { FileTags } from '../api';
import { useTagReader } from './useTagReader';

/** A file whose tags and cover art can be imported. */
export function useTagSource() {
  const [file, setFile] = useState<File | null>(null);
  const [content, setContent] = useState<FileTags | null>(null);
  const { loading, read } = useTagReader();

  const select = async (nextFile: File) => {
    setFile(nextFile);
    setContent(null);
    const results = await read([nextFile]);
    if (results) setContent(results[0] ?? null);
  };

  return { file, content, loading, select };
}

export type TagSource = ReturnType<typeof useTagSource>;
