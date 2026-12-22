import { useRef, useState } from 'react';
import { FORMAT_CONFIG, type MergeOptions, mergeAudio } from '../api';
import { ActionIcon } from '../components/ActionIcon';
import { ActionsSection } from '../components/ActionsSection';
import { Checkbox } from '../components/Checkbox';
import { BitrateSelect, FormatSelect } from '../components/EncodingSelects';
import { FileDropzone } from '../components/FileDropzone';
import { Section } from '../components/Section';
import { useJob } from '../hooks/useJob';
import { useSettings } from '../hooks/useSettings';
import { DEFAULT_BITRATE, type ToolProps } from '../types';
import { formatSize } from '../utils/formatSize';

const DEFAULT_OPTIONS: MergeOptions = {
  format: 'mp3',
  bitrate: DEFAULT_BITRATE,
  chapters: false,
};

type Track = { id: number; file: File };

export function MergeTool({ onReset }: ToolProps) {
  // The same file can be added more than once, so tracks need their own ids.
  const [tracks, setTracks] = useState<Track[]>([]);
  const nextIdRef = useRef(0);
  const [options, updateOptions] = useSettings('merge', DEFAULT_OPTIONS);
  const job = useJob();
  const { label, lossless, supportsChapters } = FORMAT_CONFIG[options.format];

  const changeTracks = (nextTracks: Track[]) => {
    setTracks(nextTracks);
    job.clear();
  };

  const swap = (index: number, otherIndex: number) => {
    const track = tracks[index];
    const other = tracks[otherIndex];
    if (track && other) {
      changeTracks(tracks.with(index, other).with(otherIndex, track));
    }
  };

  const submit = () => {
    if (tracks.length < 2) {
      job.showError('Please choose at least two audio files.');
      return;
    }
    job.run(async (batchJob) => ({
      result: await mergeAudio(
        tracks.map(({ file }) => file),
        options,
        batchJob,
      ),
      status: `Merged ${tracks.length} files into one ${label}. Ready to download.`,
    }));
  };

  return (
    <>
      <Section title="Choose audio files">
        <FileDropzone
          label="Add audio files to merge"
          files={tracks.map(({ file }) => file)}
          multiple
          addMoreHint="Click or drop to add more"
          hint="Add at least two files. You can change their order and add more later."
          onFiles={(files) =>
            changeTracks([
              ...tracks,
              ...files.map((file) => {
                nextIdRef.current += 1;
                return { id: nextIdRef.current, file };
              }),
            ])
          }
          onReject={job.showError}
        />
        {tracks.length > 0 && (
          <ol className="file-list">
            {tracks.map(({ id, file }, i) => (
              <li key={id} className="file-list-item">
                <span className="file-list-name">
                  {i + 1}. {file.name}
                </span>
                <span className="file-list-size">{formatSize(file.size)}</span>
                <span className="file-list-actions">
                  <button
                    type="button"
                    aria-label={`Move ${file.name} up`}
                    title="Move up"
                    disabled={i === 0}
                    onClick={() => swap(i, i - 1)}
                  >
                    <ActionIcon path="M6 15l6-6 6 6" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${file.name} down`}
                    title="Move down"
                    disabled={i === tracks.length - 1}
                    onClick={() => swap(i, i + 1)}
                  >
                    <ActionIcon path="M6 9l6 6 6-6" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${file.name}`}
                    title="Remove"
                    onClick={() => changeTracks(tracks.toSpliced(i, 1))}
                  >
                    <ActionIcon path="M18 6L6 18M6 6l12 12" />
                  </button>
                </span>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section title="Output options">
        <div className="options-grid">
          <FormatSelect
            value={options.format}
            onChange={(format) => updateOptions({ format })}
          />
          <BitrateSelect
            value={options.bitrate}
            onChange={(bitrate) => updateOptions({ bitrate })}
            disabledReason={
              lossless && 'Bitrate is not applicable for lossless formats.'
            }
          />
        </div>
        <Checkbox
          checked={options.chapters && supportsChapters}
          disabled={!supportsChapters}
          onChange={(e) => updateOptions({ chapters: e.target.checked })}
          className="output-option"
        >
          <span>
            Add a chapter for every file
            {!supportsChapters && ` (not supported by ${label})`}
          </span>
        </Checkbox>
        <p className="hint">
          {options.chapters &&
            supportsChapters &&
            'Chapters are named after the title in the tags, or the file. '}
          The result has no other tags or cover art. Use Edit Tags to add them.
        </p>
      </Section>

      <ActionsSection
        job={job}
        submitLabel="Merge files"
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
