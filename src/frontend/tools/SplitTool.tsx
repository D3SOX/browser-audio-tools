import { useEffect, useRef, useState } from 'react';
import {
  findSilences,
  guessTrimOutput,
  processFiles,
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
import { type Regions, useWaveform } from '../hooks/useWaveform';
import { DEFAULT_BITRATE, type ToolProps } from '../types';
import { splitFilename } from '../utils/splitFilename';
import { formatTime } from '../utils/time';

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

type Part = { start: number; end: number };

function getParts(cuts: number[], duration: number): Part[] {
  const starts = [0];
  for (const cut of cuts.toSorted((a, b) => a - b)) {
    const isFarEnough =
      cut - (starts.at(-1) ?? 0) >= MIN_PART_SECONDS &&
      duration - cut >= MIN_PART_SECONDS;
    if (isFarEnough) starts.push(cut);
  }
  return starts.map((start, i) => ({ start, end: starts[i + 1] ?? duration }));
}

export function SplitTool({ onReset }: ToolProps) {
  const [file, setFile] = useState<File | null>(null);
  const [settings, updateSettings] = useSettings('split', DEFAULT_SETTINGS);
  // The markers on the waveform hold the cuts, this only mirrors them.
  const [cuts, setCuts] = useState<number[]>([]);
  const [silenceHint, setSilenceHint] = useState<string | null>(null);
  const job = useJob();
  const silenceSearch = useRef<AbortController | null>(null);
  const [isSearching, setIsSearching] = useState(false);

  const waveform = useWaveform(file, {
    onReady: (regions) => {
      const syncCuts = () =>
        setCuts(regions.getRegions().map(({ start }) => start));
      regions.on('region-created', syncCuts);
      regions.on('region-updated', syncCuts);
      regions.on('region-removed', syncCuts);
    },
    shortcuts: { m: () => addCut(waveform.currentTime) },
  });
  const { duration, currentTime, regionsRef } = waveform;
  const parts = getParts(cuts, duration);

  const addCut = (time: number) => {
    const isNew = getParts([...cuts, time], duration).length > parts.length;
    if (isNew) addMarkers(regionsRef.current, [time]);
  };

  const addMarkers = (regions: Regions | null, times: number[]) => {
    for (const start of times) {
      regions?.addRegion({ start, drag: true, resize: false });
    }
  };

  /** Join a part with the previous one. */
  const removePart = ({ start, end }: Part) => {
    for (const region of regionsRef.current?.getRegions() ?? []) {
      // Includes markers that are too close to the cut to count themselves.
      if (region.start >= start && region.start < end) region.remove();
    }
  };

  const stopSearch = () => {
    silenceSearch.current?.abort();
    silenceSearch.current = null;
    setIsSearching(false);
  };

  useEffect(() => () => silenceSearch.current?.abort(), []);

  const splitAtSilences = async () => {
    if (!file) return;
    const controller = new AbortController();
    silenceSearch.current = controller;
    const { signal } = controller;
    setIsSearching(true);
    setSilenceHint(null);
    try {
      const times = await findSilences(
        file,
        {
          threshold: settings.silenceThreshold,
          duration: settings.silenceDuration,
        },
        { signal },
      );
      if (signal.aborted) return;
      if (times.length > 0) {
        regionsRef.current?.clearRegions();
        addMarkers(regionsRef.current, times);
      } else {
        setSilenceHint(
          'No silence found. Try a higher threshold or a shorter duration.',
        );
      }
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      setSilenceHint('Could not search this file for silence.');
    }
    stopSearch();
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
          async ({ start, end }, partJob, i) => {
            const { blob, filename } = await trim(
              { ...settings, ...NO_EDITS, startTime: start, endTime: end },
              partJob.onProgress,
            );
            const number = String(i + 1).padStart(digits, '0');
            const { extension } = splitFilename(filename);
            return { blob, filename: `${base}_${number}.${extension}` };
          },
          batchJob,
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
            setSilenceHint(null);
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
              onClick={() => regionsRef.current?.clearRegions()}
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
              onClick={isSearching ? stopSearch : splitAtSilences}
            >
              {isSearching ? (
                <>
                  <span className="spinner" /> Cancel search
                </>
              ) : (
                'Cut at silences'
              )}
            </button>
          </div>
          <p className="hint" role="status">
            {silenceHint ??
              'Cutting at silences replaces your cuts. You can move the markers on the waveform.'}
          </p>

          {parts.length > 1 && (
            <ol className="file-list">
              {parts.map(({ start, end }, i) => (
                <li key={start} className="file-list-item">
                  <span className="file-list-name">
                    {i + 1}. {formatTime(start)} – {formatTime(end)}
                  </span>
                  <span className="file-list-size">
                    {formatTime(end - start)}
                  </span>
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
              ))}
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
            Every part keeps the tags of the original. Use Edit Tags to add
            titles and track numbers.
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
