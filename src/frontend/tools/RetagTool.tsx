import { useState } from 'react';
import {
  type BatchJobOptions,
  type CoverChange,
  combineLoudness,
  type FileTags,
  FORMAT_CONFIG,
  type ID3Metadata,
  measureLoudness,
  processFiles,
  retagAudio,
  TAGGABLE_FORMATS,
} from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { CoverArtPicker } from '../components/CoverArtPicker';
import { FileDropzone } from '../components/FileDropzone';
import { MetadataFields } from '../components/MetadataFields';
import { MetadataImportPanel } from '../components/MetadataImportPanel';
import { OutputFilenameSection } from '../components/OutputFilenameSection';
import { Section } from '../components/Section';
import { Select } from '../components/Select';
import { useJob } from '../hooks/useJob';
import { getTagFilename, useOutputFilename } from '../hooks/useOutputFilename';
import { useTagReader } from '../hooks/useTagReader';
import { useTagSource } from '../hooks/useTagSource';
import { ALBUM_FIELDS, EMPTY_TAGS, TAG_FIELDS, type ToolProps } from '../types';
import { splitFilename } from '../utils/splitFilename';

type Track = FileTags & {
  file: File;
  /** The tags in the file, to only save what was changed. */
  originalTags: ID3Metadata;
};

const createTrack = (file: File, content: FileTags | null): Track => {
  const { tags, cover } = content ?? { tags: EMPTY_TAGS, cover: null };
  return { file, tags, cover, originalTags: tags };
};

// Leaves fields alone that weren't edited, also when reading the tags failed.
const getChangedTags = ({ tags, originalTags }: Track): Partial<ID3Metadata> =>
  Object.fromEntries(
    TAG_FIELDS.filter((field) => tags[field] !== originalTags[field]).map(
      (field) => [field, tags[field]],
    ),
  );

type ReplayGain = 'keep' | 'track' | 'album' | 'remove';

const supportsReplayGain = ({ name }: File) => {
  const format = TAGGABLE_FORMATS[splitFilename(name).extension.toLowerCase()];
  return format !== undefined && FORMAT_CONFIG[format].supportsReplayGain;
};

export function RetagTool({ onReset }: ToolProps) {
  const [tracks, setTracks] = useState<Track[]>([]);
  // Applies to all tracks
  const [newCover, setNewCover] = useState<CoverChange<Blob>>('keep');
  const [replayGain, setReplayGain] = useState<ReplayGain>('keep');
  const reader = useTagReader();
  const donor = useTagSource();
  const job = useJob();

  const [firstTrack] = tracks;
  const isBatch = tracks.length > 1;
  const fields = isBatch ? ALBUM_FIELDS : TAG_FIELDS;
  const { base = 'output', extension = 'mp3' } = firstTrack
    ? splitFilename(firstTrack.file.name)
    : {};
  const filename = useOutputFilename(
    firstTrack?.tags ?? EMPTY_TAGS,
    `${base}_retagged`,
  );

  const selectFiles = async (files: File[]) => {
    job.clear();
    setNewCover('keep');
    setReplayGain('keep');
    filename.setCustomName(null);
    setTracks(files.map((file) => createTrack(file, null)));
    const results = await reader.read(files);
    if (!results) return;
    setTracks(files.map((file, i) => createTrack(file, results[i] ?? null)));
    const unread = files.filter((_, i) => !results[i]);
    if (unread.length > 0) {
      job.showError(
        `Could not read the tags of ${unread.map(({ name }) => name).join(', ')}. Fields you leave empty keep their value.`,
      );
    }
  };

  const shownCover = {
    keep: isBatch ? null : (firstTrack?.cover ?? null),
    remove: null,
  };
  const cover = newCover instanceof Blob ? newCover : shownCover[newCover];
  const emptyCoverLabel =
    newCover === 'remove' ? 'Removed' : isBatch ? 'Keep' : undefined;

  const updateAllTags = (update: Partial<ID3Metadata>) =>
    setTracks((prev) =>
      prev.map((track) => ({ ...track, tags: { ...track.tags, ...update } })),
    );

  const updateTags = (index: number, update: Partial<ID3Metadata>) =>
    setTracks((prev) =>
      prev.map((track, i) =>
        i === index ? { ...track, tags: { ...track.tags, ...update } } : track,
      ),
    );

  const numberTracks = () =>
    setTracks((prev) =>
      prev.map((track, i) => ({
        ...track,
        tags: { ...track.tags, track: String(i + 1) },
      })),
    );

  const allFiles = tracks.map(({ file }) => file);
  const gainFiles = allFiles.filter(supportsReplayGain);

  /** Measure the files first, as the album gain is needed to save any of them. */
  const measureFiles = async ({ signal, onProgress }: BatchJobOptions) => {
    // Files that can't store the album gain are still a part of the album.
    const measuredFiles = replayGain === 'album' ? allFiles : gainFiles;
    // They run one after another.
    const files = measuredFiles.map((file, i) => ({
      file,
      loudness: measureLoudness(file, {
        signal,
        onProgress: ({ percent }) =>
          onProgress?.({
            percent: Math.round(
              ((i + percent / 100) / measuredFiles.length) * 100,
            ),
            currentFile: i + 1,
            totalFiles: measuredFiles.length,
          }),
      }),
    }));
    const results = await Promise.allSettled(
      files.map(({ loudness }) => loudness),
    );
    signal?.throwIfAborted();
    if (replayGain !== 'album') return { files, album: null };

    const failed = measuredFiles.filter(
      (_, i) => results[i]?.status === 'rejected',
    );
    if (failed.length > 0) {
      throw new Error(
        `Could not measure ${failed.map(({ name }) => name).join(', ')}, so the album gain would be wrong. Leave out these files or only add the track gain.`,
      );
    }
    const album = combineLoudness(
      results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      ),
    );
    return { files, album };
  };

  const submit = () => {
    if (!firstTrack) {
      job.showError('Please choose a file to edit.');
      return;
    }
    const getOutputFilename = ({ file, tags }: Track) => {
      if (!isBatch) return `${filename.name}.${extension}`;
      const tagFilename = filename.fromTags ? getTagFilename(tags) : null;
      return tagFilename
        ? `${tagFilename}.${splitFilename(file.name).extension}`
        : file.name;
    };
    job.run(async ({ signal, onProgress }) => {
      const isMeasuring = replayGain === 'track' || replayGain === 'album';
      // Saving takes almost no time compared to measuring.
      const measured = isMeasuring
        ? await measureFiles({
            signal,
            onProgress: (progress) =>
              onProgress?.({ ...progress, percent: progress.percent * 0.9 }),
          })
        : null;

      const getReplayGain = async (file: File) => {
        if (!supportsReplayGain(file) || replayGain === 'keep') return 'keep';
        const loudness = measured?.files.find(
          (entry) => entry.file === file,
        )?.loudness;
        // Fails if measuring did, so the file is reported.
        return loudness
          ? { track: await loudness, album: measured?.album ?? null }
          : 'remove';
      };

      const result = await processFiles(
        allFiles,
        'retagged.zip',
        async (file, fileJob, i) => {
          const track = tracks[i] ?? firstTrack;
          const { blob } = await retagAudio(
            file,
            getChangedTags(track),
            newCover,
            await getReplayGain(file),
            fileJob,
          );
          return { blob, filename: getOutputFilename(track) };
        },
        {
          signal,
          onProgress: (progress) =>
            onProgress?.({
              ...progress,
              percent: measured
                ? 90 + progress.percent * 0.1
                : progress.percent,
            }),
        },
      );
      return {
        result,
        status: isBatch
          ? `Saved new tags for ${result.files.length} of ${tracks.length} files. Ready to download ZIP.`
          : 'New tags saved. Ready to download.',
      };
    });
  };

  return (
    <>
      <Section title="Choose audio files">
        <p className="hint">
          Pick one file or a whole album. Optionally pull tags and cover art
          from another file.
        </p>
        <div className="convert-files-grid">
          <FileDropzone
            label="Select files to edit"
            files={allFiles}
            kind="taggable"
            multiple
            small
            cta="Files to edit"
            hint="MP3, FLAC, M4A, M4B, OGG, or Opus"
            onFiles={selectFiles}
            onReject={job.showError}
          />
          <FileDropzone
            label="Select a file to import tags from"
            files={donor.file ? [donor.file] : []}
            small
            secondary
            cta="Tag source (optional)"
            hint="Import tags & artwork from"
            onFiles={([file]) => file && donor.select(file)}
            onReject={job.showError}
          />
        </div>
        <MetadataImportPanel
          title="From tag source"
          fields={[...fields, 'cover']}
          source={donor}
          disabled={reader.loading}
          onImport={(tags, importedCover) => {
            updateAllTags(tags);
            if (importedCover) setNewCover(importedCover);
          }}
        />
      </Section>

      <Section
        title={
          <>
            {isBatch ? 'Edit all files' : 'Edit metadata'}
            {reader.loading && (
              <span className="loading-text"> (loading...)</span>
            )}
          </>
        }
      >
        <div className="retag-metadata-layout">
          <CoverArtPicker
            cover={cover}
            emptyLabel={emptyCoverLabel}
            onChange={setNewCover}
            action={
              newCover !== 'keep'
                ? { label: 'Undo', onClick: () => setNewCover('keep') }
                : cover || isBatch
                  ? { label: 'Remove', onClick: () => setNewCover('remove') }
                  : undefined
            }
          />
          <MetadataFields
            fields={fields}
            entries={tracks.map(({ tags }) => tags)}
            disabled={!firstTrack || reader.loading}
            onChange={(field, value) => updateAllTags({ [field]: value })}
          />
        </div>
        <p className="hint">
          {isBatch
            ? 'Changes apply to every file. Fields with different values stay as they are until you edit them.'
            : 'Existing metadata is prefilled from the file. The audio is not re-encoded.'}
        </p>
        <div className="options-grid replay-gain">
          <Select<ReplayGain>
            label="ReplayGain"
            value={replayGain}
            groups={[
              {
                options: [
                  { value: 'keep', label: 'Keep existing' },
                  { value: 'track', label: 'Add track gain' },
                  ...(isBatch
                    ? [
                        {
                          value: 'album' as const,
                          label: 'Add track and album gain',
                        },
                      ]
                    : []),
                  { value: 'remove', label: 'Remove' },
                ],
              },
            ]}
            onChange={setReplayGain}
            disabled={gainFiles.length === 0}
          />
        </div>
        <p className="hint">
          Lets players play all files, or albums, equally loud without changing
          the audio.
          {gainFiles.length < tracks.length &&
            ' Not available for M4A and M4B files.'}
        </p>
      </Section>

      {isBatch && (
        <Section title="Titles and track numbers">
          <ol className="track-list">
            {tracks.map(({ file, tags }, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: files can repeat and keep their order
              <li key={i} className="track-list-item">
                <span className="file-list-name">{file.name}</span>
                <input
                  type="text"
                  aria-label={`Track number of ${file.name}`}
                  placeholder="#"
                  value={tags.track}
                  disabled={reader.loading}
                  onChange={(e) => updateTags(i, { track: e.target.value })}
                />
                <input
                  type="text"
                  aria-label={`Title of ${file.name}`}
                  placeholder="Track title"
                  value={tags.title}
                  disabled={reader.loading}
                  onChange={(e) => updateTags(i, { title: e.target.value })}
                />
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={reader.loading}
            onClick={numberTracks}
          >
            Number tracks 1–{tracks.length}
          </button>
        </Section>
      )}

      <OutputFilenameSection
        filename={filename}
        extension={extension}
        batch={isBatch}
      />

      <ActionsSection
        job={job}
        submitLabel="Save tags"
        disabled={reader.loading}
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
