import { createContext } from 'react';

type LaunchQueue = {
  setConsumer: (
    consumer: (params: { files: FileSystemFileHandle[] }) => void,
  ) => void;
};

/**
 * Get the files that someone opens with the installed app, for example from the
 * file manager. Only Chromium-based browsers on desktops support this.
 */
export function onFilesOpened(callback: (files: File[]) => void) {
  const { launchQueue } = window as Window & { launchQueue?: LaunchQueue };
  // Starting the app without a file also calls this.
  launchQueue?.setConsumer(async ({ files }) => {
    if (files.length === 0) return;
    callback(await Promise.all(files.map((file) => file.getFile())));
  });
}

/** Opened files for the current tool, until its dropzone takes them. */
export const OpenedFilesContext = createContext<{
  files: File[];
  onTake: () => void;
} | null>(null);
