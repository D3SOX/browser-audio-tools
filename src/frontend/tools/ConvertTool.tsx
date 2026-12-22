import { useState } from 'react';
import {
  convertAudio,
  FORMAT_CONFIG,
  type GenericConvertOptions,
  type ID3Metadata,
  type OutputFormat,
  processFiles,
} from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { CoverArtPicker } from '../components/CoverArtPicker';
import {
  BitrateSelect,
  CoverArtWarning,
  FormatSelect,
} from '../components/EncodingSelects';
import { FileDropzone } from '../components/FileDropzone';
import { FileList } from '../components/FileList';
import { MetadataFields } from '../components/MetadataFields';
import { OutputFilenameSection } from '../components/OutputFilenameSection';
import { Section } from '../components/Section';
import { Select } from '../components/Select';
import { useJob } from '../hooks/useJob';
import { useOutputFilename } from '../hooks/useOutputFilename';
import { useSettings } from '../hooks/useSettings';
import { useTagSource } from '../hooks/useTagSource';
import {
  ALBUM_FIELDS,
  DEFAULT_BITRATE,
  EMPTY_TAGS,
  TAG_FIELDS,
  type TagField,
  type ToolProps,
} from '../types';
import { splitFilename } from '../utils/splitFilename';

const DEFAULT_OPTIONS: GenericConvertOptions = {
  format: 'mp3',
  bitrate: DEFAULT_BITRATE,
  sampleRate: null,
  channels: 'auto',
  loudness: null,
};

export function ConvertTool({ onReset }: ToolProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [options, updateOptions] = useSettings('convert', DEFAULT_OPTIONS);
  const job = useJob();
  const { label, lossless, sampleRates, ext } = FORMAT_CONFIG[options.format];

  const isBatch = files.length > 1;
  const tagSource = useTagSource();
  // Only what differs from the tag source, or from the files without one
  const [changedTags, setChangedTags] = useState<Partial<ID3Metadata>>({});
  const [newCover, setNewCover] = useState<Blob | null>(null);
  const sourceTags = tagSource.content?.tags ?? EMPTY_TAGS;
  const tags = { ...sourceTags, ...changedTags };

  const nameSource = tagSource.file ?? files[0];
  const filename = useOutputFilename(
    tags,
    nameSource ? splitFilename(nameSource.name).base : 'output',
  );

  const changeTag = (field: TagField, value: string) =>
    setChangedTags(({ [field]: _, ...rest }) =>
      value === sourceTags[field] ? rest : { ...rest, [field]: value },
    );

  // A single file takes everything from the tag source. Several files have
  // their own titles and numbers, so they only get what the form shows.
  const getTagChanges = () =>
    isBatch
      ? {
          source: null,
          tags: Object.fromEntries(
            ALBUM_FIELDS.filter((field) => tags[field]).map((field) => [
              field,
              tags[field],
            ]),
          ),
          cover: newCover ?? tagSource.content?.cover ?? null,
        }
      : { source: tagSource.file, tags: changedTags, cover: newCover };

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
    const tagChanges = getTagChanges();
    job.run(async (batchJob) => {
      const result = await processFiles(
        files,
        `converted_${options.format}.zip`,
        async (file, fileJob) => {
          const { blob, filename: defaultFilename } = await convertAudio(
            file,
            options,
            tagChanges,
            fileJob,
          );
          return {
            blob,
            filename: isBatch ? defaultFilename : `${filename.name}.${ext}`,
          };
        },
        batchJob,
      );
      const quality = lossless
        ? 'lossless'
        : `${Number.parseInt(options.bitrate, 10)} kbps`;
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
            filename.setCustomName(null);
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

      <Section title="Tags (optional)">
        <details className="disclosure">
          <summary>Change tags or cover art</summary>
          <FileDropzone
            label="Select a file to copy tags from"
            files={tagSource.file ? [tagSource.file] : []}
            small
            secondary
            cta="Tag source (optional)"
            hint="Copy tags & artwork from another file"
            onFiles={([file]) => {
              if (!file) return;
              tagSource.select(file);
              setChangedTags({});
              setNewCover(null);
              filename.setCustomName(null);
            }}
            onReject={job.showError}
          />
          <div className="retag-metadata-layout">
            <CoverArtPicker
              cover={newCover ?? tagSource.content?.cover ?? null}
              emptyLabel="Keep"
              onChange={setNewCover}
              action={
                newCover
                  ? { label: 'Undo', onClick: () => setNewCover(null) }
                  : undefined
              }
            />
            <MetadataFields
              fields={isBatch ? ALBUM_FIELDS : TAG_FIELDS}
              entries={[tags]}
              disabled={tagSource.loading}
              keepEmpty={isBatch || !tagSource.content}
              onChange={changeTag}
            />
          </div>
          <p className="hint">
            {tagSource.file && !tagSource.loading && !tagSource.content
              ? `Could not read the tags of ${tagSource.file.name}.`
              : 'Without changes, the files keep their tags and cover art.'}
          </p>
        </details>
      </Section>

      {files.length === 1 && (
        <OutputFilenameSection filename={filename} extension={ext} />
      )}

      <ActionsSection
        job={job}
        submitLabel={`Convert to ${label}`}
        disabled={tagSource.loading}
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
