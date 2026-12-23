import { useState } from 'react';
import type { Job } from '../hooks/useJob';
import { Section } from './Section';

type ActionsSectionProps = {
  job: Job;
  submitLabel: string;
  disabled?: boolean;
  onSubmit: () => void;
  onReset: () => void;
};

const CAPTIONS_PLACEHOLDER =
  'data:text/vtt,WEBVTT%0A%0A00:00.000 --> 00:00.500%0AAudio%20preview';

function Preview({ file }: { file: Job['files'][number] }) {
  const [isPlayable, setIsPlayable] = useState(true);
  if (file.type.startsWith('image/')) {
    return <img src={file.url} alt={file.name} />;
  }
  // For example, most browsers can't play AIFF and ALAC.
  if (!isPlayable) {
    return (
      <p className="preview-note">
        Your browser can't play this format. Download the file to listen.
      </p>
    );
  }
  return (
    <audio controls src={file.url} onError={() => setIsPlayable(false)}>
      <track
        kind="captions"
        label="Captions for audio preview"
        src={CAPTIONS_PLACEHOLDER}
      />
    </audio>
  );
}

/** Sends the results to other apps, in browsers that support it. */
function ShareButton({ job }: { job: Job }) {
  const files = job.files.map(
    ({ blob, name, type }) => new File([blob], name, { type }),
  );
  if (!navigator.canShare?.({ files })) return null;

  const share = async () => {
    try {
      await navigator.share({ files });
    } catch (error) {
      // Closing the dialog is not a failure.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error(error);
      job.showError(
        'Your browser could not share this. The files may be too many, too large, or of a type it does not allow. Download them instead.',
      );
    }
  };
  return (
    <button
      type="button"
      className="btn btn-secondary btn-small"
      onClick={share}
    >
      Share
    </button>
  );
}

export function ActionsSection({
  job,
  submitLabel,
  disabled = false,
  onSubmit,
  onReset,
}: ActionsSectionProps) {
  const { processing, progress, status, error, download, files } = job;

  return (
    <Section title="Run">
      <div className="actions">
        <button
          className="btn btn-primary"
          onClick={onSubmit}
          disabled={processing || disabled}
          type="button"
        >
          {processing ? (
            <>
              <span className="spinner" />
              Working...
            </>
          ) : (
            submitLabel
          )}
        </button>
        <button
          className="btn btn-secondary"
          onClick={processing ? job.cancel : onReset}
          type="button"
        >
          {processing ? 'Cancel' : 'Reset'}
        </button>
        {processing && (
          <div className="progress-inline">
            <div
              className="progress-bar"
              role="progressbar"
              aria-label="Progress"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="progress-fill"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="progress-text">{progress}%</span>
          </div>
        )}
      </div>

      <div role="status">
        {status && <div className="status-message success">{status}</div>}
      </div>
      <div role="alert">
        {error && <div className="status-message error">{error}</div>}
      </div>

      {download && (
        <div className="result-card">
          <div className="result-header">
            <span className="result-label">Result ready</span>
            <a
              href={download.url}
              download={download.name}
              className="download-link"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <title>Download result</title>
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7,10 12,15 17,10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              {download.name}
            </a>
            <ShareButton job={job} />
          </div>
          {download.type === 'application/zip' ? (
            <div className="result-preview batch-preview">
              {files.map((file) => (
                <div key={file.url} className="preview-item">
                  <Preview file={file} />
                  <a
                    href={file.url}
                    download={file.name}
                    className="preview-name"
                  >
                    {file.name}
                  </a>
                </div>
              ))}
            </div>
          ) : (
            <div className="result-preview">
              <Preview key={download.url} file={download} />
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
