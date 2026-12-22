import type { ChangeEvent, DragEvent, KeyboardEvent } from 'react';
import { useId, useRef } from 'react';
import type { GenericConvertOptions, SampleRate } from '../api';
import { formatSupportsCoverArt } from '../api';
import { BITRATE_SELECT_OPTIONS, FORMAT_SELECT_GROUPS } from '../types';
import { formatSize } from '../utils/formatSize';
import { Select } from './Select';

type ConvertSectionProps = {
  files: File[];
  dragOver: boolean;
  options: GenericConvertOptions;
  isLosslessFormat: boolean;
  sampleRateOptions: SampleRate[];
  onDrop: (e: DragEvent) => void;
  onDragOver: (e: DragEvent) => void;
  onDragLeave: (e: DragEvent) => void;
  onFilesChange: (files: File[]) => void;
  onOptionChange: <K extends keyof GenericConvertOptions>(
    key: K,
    value: GenericConvertOptions[K],
  ) => void;
};

export function ConvertSection({
  files,
  dragOver,
  options,
  isLosslessFormat,
  sampleRateOptions,
  onDrop,
  onDragOver,
  onDragLeave,
  onFilesChange,
  onOptionChange,
}: ConvertSectionProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files ?? []);
    onFilesChange(selectedFiles);
  };
  const openFileDialog = () => fileInputRef.current?.click();
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openFileDialog();
    }
  };

  const hasFiles = files.length > 0;
  const totalSize = files.reduce((sum, f) => sum + f.size, 0);

  return (
    <>
      <section className="section">
        <h2 className="section-title">
          <span className="step-number">2</span>
          Choose audio files
        </h2>
        <button
          className={`file-dropzone ${dragOver ? 'drag-over' : ''} ${hasFiles ? 'has-file' : ''}`}
          onDrop={onDrop}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          type="button"
          aria-label="Audio file dropzone"
          onClick={openFileDialog}
          onKeyDown={handleKeyDown}
        >
          <input
            type="file"
            accept="audio/*,.wav,.flac,.aiff,.aif,.mp3,.ogg,.m4a"
            multiple
            onChange={handleFileChange}
            className="file-input-hidden"
            id={inputId}
            ref={fileInputRef}
          />
          <div className="file-dropzone-label">
            <div className="file-icon">
              {hasFiles ? (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <title>Files selected</title>
                  <path d="M9 12l2 2 4-4" />
                  <circle cx="12" cy="12" r="10" />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <title>Select files</title>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17,8 12,3 7,8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
              )}
            </div>
            <div className="file-text">
              {hasFiles ? (
                <>
                  <span className="file-name">
                    {files.length === 1
                      ? files[0]?.name
                      : `${files.length} files selected`}
                  </span>
                  <span className="file-size">{formatSize(totalSize)}</span>
                </>
              ) : (
                <>
                  <span className="file-cta">
                    Click to browse or drag & drop
                  </span>
                  <span className="file-hint">
                    Supports WAV, FLAC, AIFF, MP3, OGG, AAC (m4a), and more.
                    Select multiple files for batch processing.
                  </span>
                </>
              )}
            </div>
          </div>
        </button>
        {files.length > 1 && (
          <ul className="file-list">
            {files.map((f) => (
              <li
                key={`${f.name}-${f.size}-${f.lastModified}`}
                className="file-list-item"
              >
                <span className="file-list-name">{f.name}</span>
                <span className="file-list-size">{formatSize(f.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section">
        <h2 className="section-title">
          <span className="step-number">3</span>
          Conversion options
        </h2>
        <div className="options-grid">
          <Select
            label="Output format"
            value={options.format}
            groups={FORMAT_SELECT_GROUPS}
            onChange={(value) => onOptionChange('format', value)}
          />
          <Select
            label={
              <>
                <span>Bitrate</span>
                <span
                  className={`tooltip-icon ${isLosslessFormat ? 'tooltip-icon-active' : ''}`}
                  data-tooltip="Bitrate is not applicable for lossless formats."
                  aria-label="Bitrate is not applicable for lossless formats."
                  role="tooltip"
                  aria-hidden={!isLosslessFormat}
                >
                  i
                </span>
              </>
            }
            value={options.bitrate}
            groups={[
              {
                options: [
                  { value: null, label: 'Encoder default' },
                  ...BITRATE_SELECT_OPTIONS,
                ],
              },
            ]}
            onChange={(value) => onOptionChange('bitrate', value)}
            disabled={isLosslessFormat}
          />
          <Select
            label="Sample rate"
            value={options.sampleRate}
            groups={[
              {
                options: [
                  { value: null, label: 'Preserve original' },
                  ...sampleRateOptions.map((rate) => ({
                    value: rate,
                    label: `${rate / 1000} kHz`,
                  })),
                ],
              },
            ]}
            onChange={(value) => onOptionChange('sampleRate', value)}
          />
          <Select
            label="Channels"
            value={options.channels}
            groups={[
              {
                options: [
                  { value: 'auto', label: 'Auto (match source)' },
                  { value: 2, label: 'Stereo' },
                  { value: 1, label: 'Mono' },
                ],
              },
            ]}
            onChange={(value) => onOptionChange('channels', value)}
          />
        </div>
        {!formatSupportsCoverArt(options.format) && (
          <p className="format-warning">⚠️ WAV does not support cover art.</p>
        )}
      </section>
    </>
  );
}
