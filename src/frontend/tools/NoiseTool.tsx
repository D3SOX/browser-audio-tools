import { useId, useState } from 'react';
import {
  addNoise,
  FORMAT_CONFIG,
  guessOutputFormat,
  type NoiseOptions,
  processFiles,
} from '../api';
import { ActionsSection } from '../components/ActionsSection';
import {
  BitrateSelect,
  CoverArtWarning,
  FormatSelect,
} from '../components/EncodingSelects';
import { FileDropzone } from '../components/FileDropzone';
import { FileList } from '../components/FileList';
import { Section } from '../components/Section';
import { Select } from '../components/Select';
import { Switch } from '../components/Switch';
import { useJob } from '../hooks/useJob';
import { useSettings } from '../hooks/useSettings';
import { DEFAULT_BITRATE, type ToolProps } from '../types';

const DEFAULT_OPTIONS: NoiseOptions = {
  durationSeconds: 180,
  noiseVolume: 0.05,
  noiseType: 'pink',
  format: 'source',
  bitrate: DEFAULT_BITRATE,
  prependNoise: false,
};

const ChevronIcon = ({ path }: { path: string }) => (
  <svg
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={path} />
  </svg>
);

export function NoiseTool({ onReset }: ToolProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [options, updateOptions] = useSettings('noise', DEFAULT_OPTIONS);
  const job = useJob();
  const durationId = useId();
  const volumeId = useId();

  const formats = files.map(({ name }) =>
    guessOutputFormat(options.format, name),
  );
  const isLossless =
    formats.length > 0 &&
    formats.every((format) => format && FORMAT_CONFIG[format].lossless);

  const submit = () => {
    if (files.length === 0) {
      job.showError('Please choose an audio file.');
      return;
    }
    job.run(async (batchJob) => {
      const result = await processFiles(
        files,
        'audio_with_noise.zip',
        (file, fileJob) => addNoise(file, options, fileJob),
        batchJob,
      );
      return {
        result,
        status:
          files.length === 1
            ? 'Noise added and concatenated. Ready to download.'
            : `Processed ${result.files.length} of ${files.length} files. Ready to download ZIP.`,
      };
    });
  };

  return (
    <>
      <Section title="Choose audio files">
        <FileDropzone
          label="Select audio files to add noise to"
          files={files}
          multiple
          onFiles={(nextFiles) => {
            setFiles(nextFiles);
            job.clear();
          }}
          onReject={job.showError}
        />
        <FileList files={files} />
      </Section>

      <Section title="Noise options">
        <div className="options-grid">
          <div className="input-group">
            <label htmlFor={durationId}>Noise duration (seconds)</label>
            <input
              id={durationId}
              type="number"
              min={1}
              value={options.durationSeconds}
              onChange={(e) =>
                updateOptions({ durationSeconds: Number(e.target.value) || 0 })
              }
            />
          </div>
          <div className="input-group">
            <label htmlFor={volumeId}>Noise volume (0 - 1.0)</label>
            <input
              id={volumeId}
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={options.noiseVolume}
              onChange={(e) =>
                updateOptions({ noiseVolume: Number(e.target.value) || 0 })
              }
            />
          </div>
          <Select
            label="Noise type"
            value={options.noiseType}
            groups={[
              {
                options: [
                  { value: 'pink', label: 'Pink (filtered)' },
                  { value: 'white', label: 'White' },
                ],
              },
            ]}
            onChange={(noiseType) => updateOptions({ noiseType })}
          />
          <FormatSelect
            value={options.format}
            onChange={(format) => updateOptions({ format })}
            original={{ value: 'source', label: 'Keep original' }}
          />
          <BitrateSelect
            value={options.bitrate}
            onChange={(bitrate) => updateOptions({ bitrate })}
            disabledReason={
              isLossless && 'Bitrate is not applicable for lossless formats.'
            }
          />
          <div className="switch-grid-cell">
            <Switch
              checked={!options.prependNoise}
              onChange={(e) =>
                updateOptions({ prependNoise: !e.target.checked })
              }
              leftIcon={<ChevronIcon path="M7.5 3L4.5 6L7.5 9" />}
              rightIcon={<ChevronIcon path="M4.5 3L7.5 6L4.5 9" />}
            >
              {options.prependNoise ? 'Prepend' : 'Append'} (click to toggle)
            </Switch>
          </div>
        </div>
        {options.format !== 'source' && (
          <CoverArtWarning format={options.format} />
        )}
      </Section>

      <ActionsSection
        job={job}
        submitLabel="Add noise + concat"
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
