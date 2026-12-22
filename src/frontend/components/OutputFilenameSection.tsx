import { useId } from 'react';
import type { OutputFilename } from '../hooks/useOutputFilename';
import { Checkbox } from './Checkbox';
import { Section } from './Section';

type OutputFilenameSectionProps = {
  filename: OutputFilename;
  extension: string;
  /** Several files keep their own names, so only offer to use the tags. */
  batch?: boolean;
};

export function OutputFilenameSection({
  filename,
  extension,
  batch = false,
}: OutputFilenameSectionProps) {
  const inputId = useId();
  const suffix = `.${extension}`;
  const canUseTags = batch || filename.hasTagName;
  const usesTags = canUseTags && filename.fromTags;

  return (
    <Section title={batch ? 'Output filenames' : 'Output filename'}>
      {!batch && (
        <div className="options-grid">
          <div className="input-group">
            <label htmlFor={inputId}>Filename</label>
            <div className="input-with-suffix">
              <input
                id={inputId}
                type="text"
                value={filename.value}
                onChange={(e) => {
                  const { value } = e.target;
                  // The extension is shown as a fixed suffix.
                  filename.setCustomName(
                    value.toLowerCase().endsWith(suffix.toLowerCase())
                      ? value.slice(0, -suffix.length)
                      : value,
                  );
                }}
                disabled={usesTags}
                placeholder="output"
              />
              <span className="input-suffix">{suffix}</span>
            </div>
          </div>
        </div>
      )}
      <Checkbox
        checked={usesTags}
        disabled={!canUseTags}
        onChange={(e) => filename.setFromTags(e.target.checked)}
        className={batch ? '' : 'output-filename-checkbox'}
      >
        <span>
          Use <strong>Artist - Title</strong> format
          {!canUseTags && ' (fill in both tags first)'}
        </span>
      </Checkbox>
      {batch && (
        <p className="hint">
          Otherwise the files keep their names. The result is a ZIP file.
        </p>
      )}
    </Section>
  );
}
