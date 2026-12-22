import { useEffect, useState } from 'react';

/** Object URL of a blob, revoked when the blob changes or on unmount. */
export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!blob) return;
    const nextUrl = URL.createObjectURL(blob);
    setUrl(nextUrl);
    return () => {
      setUrl(null);
      URL.revokeObjectURL(nextUrl);
    };
  }, [blob]);

  return url;
}
