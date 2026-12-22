import { useState } from 'react';
import {
  convertAudio,
  FORMAT_CONFIG,
  type GenericConvertOptions,
  type OutputFormat,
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
import { useJob } from '../hooks/useJob';
import type { ToolProps } from '../types';

const DEFAULT_OPTIONS: GenericConvertOptions = {
  format: 'mp3',
  bitrate: null,
  sampleRate: null,
  channels: 'auto',
  loudness: null,
};

export function ConvertTool({ onReset }: ToolProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const job = useJob();
  const { label, lossless, sampleRates } = FORMAT_CONFIG[options.format];

  const updateOptions = (update: Partial<GenericConvertOptions>) =>
    setOptions((prev) => ({ ...prev, ...update }));

  const changeFormat = (format: OutputFormat) => {
    const isRateSupported =
      options.sampleRate !== null &&
      FORMAT_CONFIG[format].sampleRates.includes(options.sampleRate);
    updateOptions({
      format,
      sampleRate: isRateSupported ? options.sampleRate : null,
    });
  };

  const submit = () => {
    if (files.length === 0) {
      job.showError('Please choose an audio file to convert.');
      return;
    }
    job.run(async (batchJob) => {
      const result = await processFiles(
        files,
        `converted_${options.format}.zip`,
        (file, fileJob) => convertAudio(file, options, fileJob),
        batchJob,
      );
      const quality = lossless
        ? 'lossless'
        : (options.bitrate ?? 'encoder default bitrate');
      return {
        result,
        status:
          files.length === 1
            ? `Converted to ${label} (${quality}). Ready to download.`
            : `Converted ${result.files.length} of ${files.length} files to ${label} (${quality}). Ready to download ZIP.`,
      };
    });
  };

  return (
    <>
      <Section title="Choose audio files">
        <FileDropzone
          label="Select audio files to convert"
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

      <Section title="Conversion options">
        <div className="options-grid">
          <FormatSelect value={options.format} onChange={changeFormat} />
          <BitrateSelect
            value={options.bitrate}
            onChange={(bitrate) => updateOptions({ bitrate })}
            defaultOption={{ value: null, label: 'Encoder default' }}
            disabledReason={
              lossless && 'Bitrate is not applicable for lossless formats.'
            }
          />
          <Select
            label="Sample rate"
            value={options.sampleRate}
            groups={[
              {
                options: [
                  { value: null, label: 'Preserve original' },
                  ...sampleRates.map((rate) => ({
                    value: rate,
                    label: `${rate / 1000} kHz`,
                  })),
                ],
              },
            ]}
            onChange={(sampleRate) => updateOptions({ sampleRate })}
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
            onChange={(channels) => updateOptions({ channels })}
          />
          <Select
            label="Loudness"
            value={options.loudness}
            groups={[
              {
                options: [
                  { value: null, label: 'Keep original' },
                  { value: -14, label: '-14 LUFS (music streaming)' },
                  { value: -16, label: '-16 LUFS (podcasts)' },
                  { value: -23, label: '-23 LUFS (broadcast)' },
                ],
              },
            ]}
            onChange={(loudness) => updateOptions({ loudness })}
          />
        </div>
        <CoverArtWarning format={options.format} />
        {options.loudness !== null && (
          <p className="hint">
            Makes all files equally loud. Each file is analyzed first, so this
            takes about twice as long.
          </p>
        )}
      </Section>

      <ActionsSection
        job={job}
        submitLabel={`Convert to ${label}`}
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
