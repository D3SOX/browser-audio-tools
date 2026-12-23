import { useCallback, useEffect, useRef, useState } from 'react';
import type { BatchJobOptions, BatchResult, FileResult } from '../api';

type ResultFile = {
  name: string;
  url: string;
  type: string;
  blob: Blob;
};

type JobState = {
  processing: boolean;
  progress: number;
  status: string | null;
  error: string | null;
  download: ResultFile | null;
  files: ResultFile[];
};

const IDLE: JobState = {
  processing: false,
  progress: 0,
  status: null,
  error: null,
  download: null,
  files: [],
};

type JobOutput = {
  status: string;
  result: FileResult | BatchResult;
};

/** Runs one job at a time and holds its progress and result. */
export function useJob() {
  const [state, setState] = useState(IDLE);
  const controllerRef = useRef<AbortController | null>(null);
  const urlsRef = useRef<string[]>([]);

  const discard = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    for (const url of urlsRef.current) URL.revokeObjectURL(url);
    urlsRef.current = [];
  }, []);

  useEffect(() => discard, [discard]);

  // Closing the tab would stop the job.
  useEffect(() => {
    if (!state.processing) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [state.processing]);

  /** Stop a running job and remove the last result. */
  const clear = useCallback(() => {
    discard();
    setState(IDLE);
  }, [discard]);

  const cancel = useCallback(() => {
    discard();
    setState({ ...IDLE, status: 'Cancelled.' });
  }, [discard]);

  const showError = useCallback((error: string) => {
    setState((prev) => ({ ...prev, status: null, error }));
  }, []);

  const run = async (task: (job: BatchJobOptions) => Promise<JobOutput>) => {
    discard();
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;
    setState({ ...IDLE, processing: true, status: 'Processing...' });

    const toResultFile = ({ blob, filename }: FileResult): ResultFile => {
      const url = URL.createObjectURL(blob);
      urlsRef.current.push(url);
      return { name: filename, url, type: blob.type, blob };
    };

    try {
      const { status, result } = await task({
        signal,
        onProgress: ({ percent, doneFiles, totalFiles = 1 }) => {
          if (signal.aborted) return;
          setState((prev) => ({
            ...prev,
            progress: Math.round(percent),
            status:
              totalFiles > 1
                ? `Processed ${doneFiles} of ${totalFiles} files...`
                : prev.status,
          }));
        },
      });
      if (signal.aborted) return;
      const batch: BatchResult =
        'download' in result
          ? result
          : { download: result, files: [result], failures: [] };
      setState({
        ...IDLE,
        status,
        error:
          batch.failures.length > 0
            ? [
                `Skipped ${batch.failures.length} that failed:`,
                ...batch.failures.map(
                  ({ name, message }) => `${name}: ${message}`,
                ),
              ].join('\n')
            : null,
        download: toResultFile(batch.download),
        files: batch.files.map(toResultFile),
      });
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      setState({
        ...IDLE,
        error: error instanceof Error ? error.message : 'Something went wrong.',
      });
    }
  };

  return { ...state, run, cancel, clear, showError };
}

export type Job = ReturnType<typeof useJob>;
