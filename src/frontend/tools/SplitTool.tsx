import { useEffect, useId, useRef, useState } from 'react';
import {
  findSilences,
  guessTrimOutput,
  type ID3Metadata,
  processFiles,
  readChapters,
  type TrimOptions,
  withTrimmer,
} from '../api';
import { ActionIcon } from '../components/ActionIcon';
import { ActionsSection } from '../components/ActionsSection';
import {
  BitrateSelect,
  CoverArtWarning,
  FormatSelect,
} from '../components/EncodingSelects';
import { FileDropzone } from '../components/FileDropzone';
import { Section } from '../components/Section';
import { SilenceSelects } from '../components/SilenceSelects';
import { WaveformPlayer } from '../components/WaveformPlayer';
import { useJob } from '../hooks/useJob';
import { useSettings } from '../hooks/useSettings';
import { useWaveform } from '../hooks/useWaveform';
import { DEFAULT_BITRATE, type ToolProps } from '../types';
import { sanitizeFilename, splitFilename } from '../utils/splitFilename';
import { formatTime } from '../utils/time';
import { parseTracklist, readTextFile, type Track } from '../utils/tracklist';

const DEFAULT_SETTINGS: Pick<
  TrimOptions,
  'format' | 'bitrate' | 'silenceThreshold' | 'silenceDuration'
> = {
  format: 'source',
  bitrate: DEFAULT_BITRATE,
  silenceThreshold: -50,
  silenceDuration: 1,
};

const NO_EDITS = { removeSilence: false, fadeIn: 0, fadeOut: 0 };

// Shorter parts are most likely mistakes, and too short for some formats.
const MIN_PART_SECONDS = 0.1;

/** Parts are identified by the marker at their start. The first has none. */
const FIRST_PART = 'first';

type Cut = { id: string; start: number };
type Part = Cut & { end: number };
type PartName = Pick<Track, 'title' | 'artist'>;

const NO_NAME: PartName = { title: '', artist: '' };

function getParts(cuts: Cut[], duration: number): Part[] {
  const starts: Cut[] = [{ id: FIRST_PART, start: 0 }];
  for (const cut of cuts.toSorted((a, b) => a.start - b.start)) {
    const isFarEnough =
      cut.start - (starts.at(-1)?.start ?? 0) >= MIN_PART_SECONDS &&
      duration - cut.start >= MIN_PART_SECONDS;
    if (isFarEnough) starts.push(cut);
  }
  return starts.map((cut, i) => ({
    ...cut,
    end: starts[i + 1]?.start ?? duration,
  }));
}

export function SplitTool({ onReset }: ToolProps) {
  const [file, setFile] = useState<File | null>(null);
  const [settings, updateSettings] = useSettings('split', DEFAULT_SETTINGS);
  // The markers on the waveform hold the cuts, this only mirrors them.
  const [cuts, setCuts] = useState<Cut[]>([]);
  // By the id of the part, so they move and disappear with its marker
  const [names, setNames] = useState<Record<string, PartName>>({});
  const [albumTags, setAlbumTags] = useState<Partial<ID3Metadata>>({});
  const [tracklist, setTracklist] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const job = useJob();
  const searchRef = useRef<AbortController | null>(null);
  const [search, setSearch] = useState<'silences' | 'chapters' | null>(null);
  const tracklistId = useId();
  const cueInputRef = useRef<HTMLInputElement>(null);

  const waveform = useWaveform(file, {
    onReady: (regions) => {
      const syncCuts = () =>
        setCuts(regions.getRegions().map(({ id, start }) => ({ id, start })));
      regions.on('region-created', syncCuts);
      regions.on('region-updated', syncCuts);
      regions.on('region-removed', syncCuts);
    },
    shortcuts: { m: () => addCut(waveform.currentTime) },
  });
  const { duration, currentTime, regionsRef } = waveform;
  const parts = getParts(cuts, duration);

  const addMarker = (start: number) =>
    regionsRef.current?.addRegion({ start, drag: true, resize: false });

  const addCut = (start: number) => {
    const isNew =
      getParts([...cuts, { id: '', start }], duration).length > parts.length;
    if (isNew) addMarker(start);
  };

  const removeAllCuts = () => {
    regionsRef.current?.clearRegions();
    setNames({});
    setAlbumTags({});
  };

  /** Replace all cuts. Audio before the first track becomes a part of it. */
  const cutAtTracks = ([first, ...rest]: Track[]) => {
    removeAllCuts();
    const nextNames: Record<string, PartName> = {};
    if (first) nextNames[FIRST_PART] = first;
    for (const track of rest) {
      const marker = addMarker(track.start);
      if (marker) nextNames[marker.id] = track;
    }
    setNames(nextNames);
  };

  const updateName = (id: string, update: Partial<PartName>) =>
    setNames((prev) => ({
      ...prev,
      [id]: { ...NO_NAME, ...prev[id], ...update },
    }));

  /** Join a part with the previous one. */
  const removePart = ({ start, end }: Pick<Part, 'start' | 'end'>) => {
    for (const region of regionsRef.current?.getRegions() ?? []) {
      // Includes markers that are too close to the cut to count themselves.
      if (region.start >= start && region.start < end) region.remove();
    }
  };

  const stopSearch = () => {
    searchRef.current?.abort();
    searchRef.current = null;
    setSearch(null);
  };

  /** Only the latest attempt to replace the cuts may finish. */
  const startSearch = (kind: typeof search) => {
    stopSearch();
    const controller = new AbortController();
    searchRef.current = controller;
    setSearch(kind);
    setHint(null);
    return controller.signal;
  };

  useEffect(() => () => searchRef.current?.abort(), []);

  /** Look for places to cut at. Finding nothing leaves the cuts alone. */
  const cutAtResults = async (
    kind: NonNullable<typeof search>,
    find: (file: File, signal: AbortSignal) => Promise<Track[]>,
    emptyHint: string,
  ) => {
    if (!file) return;
    const signal = startSearch(kind);
    try {
      const tracks = await find(file, signal);
      if (signal.aborted) return;
      if (tracks.length > 1) cutAtTracks(tracks);
      else setHint(emptyHint);
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      setHint(`Could not search this file for ${kind}.`);
    }
    stopSearch();
  };

  const cutAtSilences = () =>
    cutAtResults(
      'silences',
      async (file, signal) => {
        const { silenceThreshold: threshold, silenceDuration: duration } =
          settings;
        const times = await findSilences(
          file,
          { threshold, duration },
          { signal },
        );
        return [0, ...times].map((start) => ({ ...NO_NAME, start }));
      },
      'No silence found. Try a higher threshold or a shorter duration.',
    );

  const cutAtChapters = () =>
    cutAtResults(
      'chapters',
      async (file, signal) => {
        const chapters = await readChapters(file, { signal });
        return chapters.map(({ title, start }) => ({
          start,
          title,
          artist: '',
        }));
      },
      'This file has no chapters to cut at.',
    );

  const cutAtTracklist = (text: string) => {
    stopSearch();
    try {
      const { tracks, album } = parseTracklist(text);
      const inside = tracks.filter(
        ({ start }) => start <= duration - MIN_PART_SECONDS,
      );
      if (inside.length < 2) {
        throw new Error('At least two tracks have to start within this file.');
      }
      cutAtTracks(inside);
      setAlbumTags(album);
      const missing = tracks.length - inside.length;
      setHint(
        missing > 0
          ? `Left out ${missing} of ${tracks.length} tracks, as they start after the end of this file.`
          : `Found ${tracks.length} tracks.`,
      );
    } catch (error) {
      setHint(error instanceof Error ? error.message : String(error));
    }
  };

  const openCueSheet = async (cueSheet: File | undefined) => {
    if (!cueSheet) return;
    const signal = startSearch(null);
    try {
      const text = await readTextFile(cueSheet);
      if (signal.aborted) return;
      setTracklist(text);
      cutAtTracklist(text);
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      setHint(`Could not read ${cueSheet.name}.`);
    }
  };

  const { isPassthrough, isLossless } = guessTrimOutput(
    { ...settings, startTime: 0, endTime: 0, ...NO_EDITS },
    file?.name ?? '',
  );

  const submit = () => {
    if (!file) {
      job.showError('Please choose an audio file to split.');
      return;
    }
    if (parts.length < 2) {
      job.showError('Please add at least one cut.');
      return;
    }
    const { base } = splitFilename(file.name);
    const digits = Math.max(2, String(parts.length).length);
    job.run(async (batchJob) => {
      const result = await withTrimmer(file, batchJob.signal, (trim) =>
        processFiles(
          parts.map((part, i) => ({ ...part, name: `Part ${i + 1}` })),
          `${base}_split.zip`,
          async ({ id, start, end }, partJob, i) => {
            const { title, artist } = names[id] ?? NO_NAME;
            const { blob, filename } = await trim(
              {
                ...settings,
                ...NO_EDITS,
                startTime: start,
                endTime: end,
                tags: {
                  ...albumTags,
                  track: `${i + 1}/${parts.length}`,
                  ...(title && { title }),
                  ...(artist && { artist }),
                },
              },
              partJob.onProgress,
            );
            const number = String(i + 1).padStart(digits, '0');
            const { extension } = splitFilename(filename);
            const name = title
              ? `${number} ${sanitizeFilename(artist ? `${artist} - ${title}` : title)}`
              : `${base}_${number}`;
            return { blob, filename: `${name}.${extension}` };
          },
          batchJob,
          // They share one copy of the file, and most only copy its audio.
          1,
        ),
      );
      return {
        result,
        status:
          result.failures.length > 0
            ? `Saved only ${result.files.length} of ${parts.length} parts. Ready to download ZIP.`
            : `Split into ${parts.length} files. Ready to download ZIP.`,
      };
    });
  };

  return (
    <>
      <Section title="Choose audio file">
        <FileDropzone
          label="Select audio to split"
          files={file ? [file] : []}
          onFiles={([nextFile]) => {
            stopSearch();
            setFile(nextFile ?? null);
            setCuts([]);
            setNames({});
            setAlbumTags({});
            setHint(null);
            job.clear();
          }}
          onReject={job.showError}
        />
      </Section>

      {file && (
        <Section title="Choose where to cut">
          <WaveformPlayer
            waveform={waveform}
            shortcuts={[{ key: 'M', label: 'cut here' }]}
          >
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={!duration}
              onClick={() => addCut(currentTime)}
            >
              Cut at playhead
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={cuts.length === 0}
              onClick={removeAllCuts}
            >
              Remove all cuts
            </button>
          </WaveformPlayer>

          <div className="options-grid silence-options silence-search">
            <SilenceSelects
              threshold={settings.silenceThreshold}
              duration={settings.silenceDuration}
              onThresholdChange={(silenceThreshold) =>
                updateSettings({ silenceThreshold })
              }
              onDurationChange={(silenceDuration) =>
                updateSettings({ silenceDuration })
              }
            />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!duration}
              onClick={search === 'silences' ? stopSearch : cutAtSilences}
            >
              {search === 'silences' ? (
                <>
                  <span className="spinner" /> Cancel search
                </>
              ) : (
                'Cut at silences'
              )}
            </button>
          </div>
          <details className="disclosure tracklist">
            <summary>Tracklist, CUE sheet, or chapters</summary>
            <label htmlFor={tracklistId} className="sr-only">
              Tracklist or CUE sheet
            </label>
            <textarea
              id={tracklistId}
              rows={6}
              placeholder={'0:00 Artist - Title\n4:32 Artist - Title'}
              value={tracklist}
              onChange={(e) => setTracklist(e.target.value)}
            />
            <div className="button-row">
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={!duration || !tracklist.trim()}
                onClick={() => cutAtTracklist(tracklist)}
              >
                Cut at tracks
              </button>
              <input
                type="file"
                accept=".cue,.txt"
                hidden
                ref={cueInputRef}
                onChange={(e) => {
                  openCueSheet(e.target.files?.[0]);
                  // Lets the same file be selected again.
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={!duration}
                onClick={() => cueInputRef.current?.click()}
              >
                Open CUE sheet
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={!duration}
                onClick={search === 'chapters' ? stopSearch : cutAtChapters}
              >
                {search === 'chapters' ? 'Cancel search' : 'Cut at chapters'}
              </button>
            </div>
          </details>
          <p className="hint" role="status">
            {hint ??
              'Cutting at silences, tracks, or chapters replaces your cuts. You can move the markers on the waveform.'}
          </p>

          {parts.length > 1 && (
            <ol className="part-list">
              {parts.map(({ id, start, end }, i) => {
                const { title, artist } = names[id] ?? NO_NAME;
                return (
                  <li key={id} className="part-list-item">
                    <span className="part-time">
                      {i + 1}. {formatTime(start)} – {formatTime(end)}
                    </span>
                    <input
                      type="text"
                      aria-label={`Artist of part ${i + 1}`}
                      placeholder="Artist"
                      value={artist}
                      onChange={(e) =>
                        updateName(id, { artist: e.target.value })
                      }
                    />
                    <input
                      type="text"
                      aria-label={`Title of part ${i + 1}`}
                      placeholder="Title"
                      value={title}
                      onChange={(e) =>
                        updateName(id, { title: e.target.value })
                      }
                    />
                    <span className="file-list-actions">
                      <button
                        type="button"
                        aria-label={`Play part ${i + 1}`}
                        title="Play"
                        onClick={() => waveform.play(start, end)}
                      >
                        <ActionIcon path="M7 4l12 8-12 8z" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Join part ${i + 1} with the previous one`}
                        title="Join with the previous part"
                        disabled={i === 0}
                        onClick={() => removePart({ start, end })}
                      >
                        <ActionIcon path="M18 6L6 18M6 6l12 12" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </Section>
      )}

      {file && (
        <Section title="Output options">
          <div className="options-grid">
            <FormatSelect
              value={settings.format}
              onChange={(format) => updateSettings({ format })}
              original={{
                value: 'source',
                label: isPassthrough
                  ? 'Keep original (no re-encode)'
                  : 'Keep original',
              }}
            />
            <BitrateSelect
              value={settings.bitrate}
              onChange={(bitrate) => updateSettings({ bitrate })}
              disabledReason={
                isPassthrough
                  ? 'Bitrate is preserved when keeping the original format.'
                  : isLossless &&
                    'Bitrate is not applicable for lossless formats.'
              }
            />
          </div>
          {settings.format !== 'source' && (
            <CoverArtWarning format={settings.format} />
          )}
          <p className="hint">
            Every part gets a track number and the names you enter. Other tags
            {Object.keys(albumTags).length > 0
              ? ' come from the CUE sheet and the original.'
              : ' stay as in the original.'}
          </p>
        </Section>
      )}

      <ActionsSection
        job={job}
        submitLabel="Split file"
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
