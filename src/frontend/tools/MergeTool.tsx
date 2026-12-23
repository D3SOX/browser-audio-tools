import { useRef, useState } from 'react';
import {
  type CoverChange,
  type FileTags,
  FORMAT_CONFIG,
  guessOutputFormat,
  type ID3Metadata,
  type MergeOptions,
  mergeAudio,
  readTags,
} from '../api';
import { ActionIcon } from '../components/ActionIcon';
import { ActionsSection } from '../components/ActionsSection';
import { Checkbox } from '../components/Checkbox';
import { CoverArtPicker } from '../components/CoverArtPicker';
import {
  BitrateSelect,
  CoverArtWarning,
  FormatSelect,
} from '../components/EncodingSelects';
import { FileDropzone } from '../components/FileDropzone';
import { MetadataFields } from '../components/MetadataFields';
import { OutputFilenameSection } from '../components/OutputFilenameSection';
import { Section } from '../components/Section';
import { useJob } from '../hooks/useJob';
import { useOutputFilename } from '../hooks/useOutputFilename';
import { useSettings } from '../hooks/useSettings';
import {
  DEFAULT_BITRATE,
  EMPTY_TAGS,
  type TagField,
  type ToolProps,
} from '../types';
import { formatSize } from '../utils/formatSize';
import { splitFilename } from '../utils/splitFilename';

const DEFAULT_OPTIONS: Pick<MergeOptions, 'format' | 'bitrate' | 'chapters'> = {
  format: 'source',
  bitrate: DEFAULT_BITRATE,
  chapters: false,
};

const MERGE_FIELDS: TagField[] = [
  'title',
  'artist',
  'album',
  'albumArtist',
  'year',
  'genre',
];

type Track = {
  id: number;
  file: File;
  /** Undefined while reading them, null if that failed */
  content?: FileTags | null;
};

/** Tags that all files have in common, which also describe the result */
function getSharedTags(tracks: Track[]): ID3Metadata {
  const getShared = (field: TagField) => {
    const [first, ...rest] = tracks.map(
      ({ content }) => content?.tags[field] ?? '',
    );
    return first && rest.every((value) => value === first) ? first : '';
  };
  const album = getShared('album');
  return {
    ...EMPTY_TAGS,
    title: album,
    artist: getShared('artist'),
    album,
    albumArtist: getShared('albumArtist'),
    year: getShared('year'),
    genre: getShared('genre'),
  };
}

export function MergeTool({ onReset }: ToolProps) {
  // The same file can be added more than once, so tracks need their own ids.
  const [tracks, setTracks] = useState<Track[]>([]);
  const nextIdRef = useRef(0);
  const [options, updateOptions] = useSettings('merge', DEFAULT_OPTIONS);
  const job = useJob();
  const [changedTags, setChangedTags] = useState<Partial<ID3Metadata>>({});
  const [newCover, setNewCover] = useState<CoverChange<Blob>>('keep');

  const [firstTrack] = tracks;
  const format = guessOutputFormat(options.format, firstTrack?.file.name ?? '');
  const config = format && FORMAT_CONFIG[format];
  const supportsChapters = config?.supportsChapters ?? true;
  const tags = { ...getSharedTags(tracks), ...changedTags };
  const cover = {
    keep: firstTrack?.content?.cover ?? null,
    remove: null,
  };
  const shownCover = newCover instanceof Blob ? newCover : cover[newCover];
  const filename = useOutputFilename(tags, 'merged');

  const changeTracks = (nextTracks: Track[]) => {
    setTracks(nextTracks);
    job.clear();
  };

  const addFiles = (files: File[]) => {
    const newTracks = files.map((file): Track => {
      nextIdRef.current += 1;
      return { id: nextIdRef.current, file };
    });
    changeTracks([...tracks, ...newTracks]);
    for (const { id, file } of newTracks) {
      readTags(file)
        // Merging still works, only without suggesting the tags.
        .catch((error) => {
          console.warn(`Failed to read the tags of ${file.name}:`, error);
          return null;
        })
        .then((content) =>
          setTracks((prev) =>
            prev.map((track) =>
              track.id === id ? { ...track, content } : track,
            ),
          ),
        );
    }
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
    job.run(async (batchJob) => {
      const { isJoined, ...result } = await mergeAudio(
        tracks.map(({ file }) => file),
        { ...options, tags, cover: shownCover },
        batchJob,
      );
      const { extension } = splitFilename(result.filename);
      return {
        result: { ...result, filename: `${filename.name}.${extension}` },
        status: `Merged ${tracks.length} files into one ${extension.toUpperCase()}${isJoined ? ' without re-encoding' : ''}. Ready to download.`,
      };
    });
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
          onFiles={addFiles}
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
            onChange={(format) =>
              updateOptions({
                format,
                ...(format === 'm4b' && { chapters: true }),
              })
            }
            original={{ value: 'source', label: 'Keep original' }}
          />
          <BitrateSelect
            value={options.bitrate}
            onChange={(bitrate) => updateOptions({ bitrate })}
            disabledReason={
              config?.lossless &&
              'Bitrate is not applicable for lossless formats.'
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
            {!supportsChapters && ` (not supported by ${config?.label})`}
          </span>
        </Checkbox>
        {format && <CoverArtWarning format={format} />}
        <p className="hint">
          {options.chapters &&
            supportsChapters &&
            'Chapters are named after the title in the tags, or the file. '}
          {options.format === 'source' &&
            'MP3, AAC, and Opus files with the same settings are joined without re-encoding. That keeps their quality, but can leave tiny gaps between them.'}
          {options.format === 'm4b' &&
            'AAC files with the same settings are joined without re-encoding.'}
        </p>
      </Section>

      <Section title="Tags (optional)">
        <div className="retag-metadata-layout">
          <CoverArtPicker
            cover={shownCover}
            onChange={setNewCover}
            action={
              newCover !== 'keep'
                ? { label: 'Undo', onClick: () => setNewCover('keep') }
                : shownCover
                  ? { label: 'Remove', onClick: () => setNewCover('remove') }
                  : undefined
            }
          />
          <MetadataFields
            fields={MERGE_FIELDS}
            entries={[tags]}
            onChange={(field, value) =>
              setChangedTags((prev) => ({ ...prev, [field]: value }))
            }
          />
        </div>
        <p className="hint">
          Starts with the cover art of the first file and the tags that all
          files have in common.
        </p>
      </Section>

      <OutputFilenameSection
        filename={filename}
        extension={
          options.format === 'source'
            ? splitFilename(firstTrack?.file.name ?? '').extension || 'mp3'
            : FORMAT_CONFIG[options.format].ext
        }
      />

      <ActionsSection
        job={job}
        submitLabel="Merge files"
        disabled={tracks.some(({ content }) => content === undefined)}
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
