import {
  type ChangeEvent,
  type DragEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { OpenedFilesContext } from '../openedFiles';
import { FILE_KINDS, type FileKind } from '../utils/fileKinds';
import { formatSize } from '../utils/formatSize';

const AUDIO_HINT =
  'Supports MP3, WAV, FLAC, M4A, OGG, Opus, AIFF, videos, and more.';

type FileDropzoneProps = {
  label: string;
  files: File[];
  kind?: FileKind;
  multiple?: boolean;
  small?: boolean;
  /** An extra dropzone only takes files dropped right on it. */
  secondary?: boolean;
  cta?: string;
  hint?: string;
  /** Set when a new selection adds to the files. Shown with them. */
  addMoreHint?: string;
  onFiles: (files: File[]) => void;
  /** Called after onFiles when some files have the wrong type. */
  onReject: (message: string) => void;
};

export function FileDropzone({
  label,
  files,
  kind = 'audio',
  multiple = false,
  small = false,
  secondary = false,
  cta = 'Click to browse or drag & drop',
  hint = multiple
    ? `${AUDIO_HINT} Select multiple files for batch processing.`
    : AUDIO_HINT,
  addMoreHint,
  onFiles,
  onReject,
}: FileDropzoneProps) {
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { accept, matches, label: kindLabel } = FILE_KINDS[kind];
  const hasFiles = files.length > 0;

  const addFiles = (newFiles: Iterable<File> | null) => {
    const selected = Array.from(newFiles ?? []).slice(
      0,
      multiple ? undefined : 1,
    );
    const accepted = selected.filter(matches);
    if (accepted.length > 0) onFiles(accepted);

    const rejected = selected.filter((file) => !accepted.includes(file));
    if (rejected.length > 0) {
      onReject(
        rejected.length === 1
          ? `"${rejected[0]?.name}" is not ${kindLabel}.`
          : `Skipped ${rejected.length} files. Each one has to be ${kindLabel}.`,
      );
    }
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    addFiles(event.target.files);
    // Lets the same file be selected again.
    event.target.value = '';
  };

  const openedFiles = useContext(OpenedFilesContext);
  useEffect(() => {
    if (secondary || !openedFiles) return;
    openedFiles.onTake();
    // They would replace files that were chosen in the meantime.
    if (!hasFiles || addMoreHint) addFiles(openedFiles.files);
  });

  // The main dropzone takes files dropped anywhere on the page. Otherwise the
  // browser would open them and leave the page.
  useEffect(() => {
    if (secondary) return;
    const isTarget = (event: globalThis.DragEvent) =>
      event.dataTransfer?.types.includes('Files') &&
      // Tools that aren't open are hidden.
      buttonRef.current?.checkVisibility();

    const handleDragOver = (event: globalThis.DragEvent) => {
      if (!isTarget(event)) return;
      // A secondary dropzone has already handled it.
      setDragOver(!event.defaultPrevented);
      event.preventDefault();
    };
    const handleDragLeave = (event: globalThis.DragEvent) => {
      // Without a related target, the pointer left the window.
      if (!event.relatedTarget) setDragOver(false);
    };
    const handleDrop = (event: globalThis.DragEvent) => {
      setDragOver(false);
      if (!isTarget(event) || event.defaultPrevented) return;
      event.preventDefault();
      addFiles(event.dataTransfer?.files ?? null);
    };

    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);
    return () => {
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
    };
  });

  const secondaryDropProps = {
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setDragOver(false);
      addFiles(event.dataTransfer.files);
    },
    onDragOver: (event: DragEvent) => {
      event.preventDefault();
      setDragOver(true);
    },
    onDragLeave: () => setDragOver(false),
  };

  return (
    <>
      <input
        type="file"
        accept={accept}
        multiple={multiple}
        onChange={handleChange}
        hidden
        ref={inputRef}
      />
      <button
        ref={buttonRef}
        type="button"
        className={`file-dropzone ${small ? 'file-dropzone-small' : ''} ${dragOver ? 'drag-over' : ''} ${hasFiles ? 'has-file' : ''}`}
        aria-label={label}
        onClick={() => inputRef.current?.click()}
        {...(secondary && secondaryDropProps)}
      >
        <div className="file-dropzone-label">
          <div className="file-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              {hasFiles ? (
                <>
                  <path d="M9 12l2 2 4-4" />
                  <circle cx="12" cy="12" r="10" />
                </>
              ) : (
                <>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17,8 12,3 7,8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </>
              )}
            </svg>
          </div>
          <div className="file-text">
            {hasFiles ? (
              <>
                <span className="file-name">
                  {files.length === 1
                    ? files[0]?.name
                    : `${files.length} files selected`}
                </span>
                <span className="file-size">
                  {formatSize(files.reduce((sum, file) => sum + file.size, 0))}
                </span>
                {addMoreHint && (
                  <span className="file-hint">{addMoreHint}</span>
                )}
              </>
            ) : (
              <>
                <span className="file-cta">{cta}</span>
                <span className="file-hint">{hint}</span>
              </>
            )}
          </div>
        </div>
      </button>
    </>
  );
}
