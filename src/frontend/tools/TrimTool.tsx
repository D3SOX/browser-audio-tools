import { type ChangeEvent, useEffect, useId, useRef, useState } from 'react';
import type { Region } from 'wavesurfer.js/dist/plugins/regions.js';
import { guessTrimOutput, type TrimOptions, trimAudio } from '../api';
import { ActionIcon } from '../components/ActionIcon';
import { ActionsSection } from '../components/ActionsSection';
import { Checkbox } from '../components/Checkbox';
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
import { formatTime } from '../utils/formatTime';
import { splitFilename } from '../utils/splitFilename';

type Settings = Pick<
  TrimOptions,
  'format' | 'bitrate' | 'silenceThreshold' | 'silenceDuration'
>;
/** Options that belong to one file */
type Edit = Omit<TrimOptions, keyof Settings>;

const DEFAULT_SETTINGS: Settings = {
  format: 'source',
  bitrate: DEFAULT_BITRATE,
  silenceThreshold: -50,
  silenceDuration: 0.5,
};

const DEFAULT_EDIT: Edit = {
  startTime: 0,
  endTime: 0,
  removeSilence: false,
  fadeIn: 0,
  fadeOut: 0,
};

const FADE_COLOR = 'rgb(0 0 0 / 55%)';

/** Shades the parts of the selection that fade. */
function getFadeBackground({ startTime, endTime, fadeIn, fadeOut }: Edit) {
  const getWidth = (fade: number) =>
    `${Math.min(100, (fade / (endTime - startTime)) * 100)}%`;
  return [
    `linear-gradient(to right, ${FADE_COLOR}, transparent) left / ${getWidth(fadeIn)} 100% no-repeat`,
    `linear-gradient(to left, ${FADE_COLOR}, transparent) right / ${getWidth(fadeOut)} 100% no-repeat`,
  ].join(', ');
}

function createRegionContent(): HTMLElement {
  const div = document.createElement('div');
  div.style.cssText = 'position: absolute; inset: 0; pointer-events: none;';
  return div;
}

function parseTime(str: string): number | null {
  // Parse formats like "1:23.45" or "83.45" or "83"
  const colonMatch = str.match(/^(\d+):(\d{1,2})(?:\.(\d{1,2}))?$/);
  if (colonMatch) {
    const mins = parseInt(colonMatch[1] ?? '0', 10);
    const secs = parseInt(colonMatch[2] ?? '0', 10);
    const ms = colonMatch[3] ? parseInt(colonMatch[3].padEnd(2, '0'), 10) : 0;
    return mins * 60 + secs + ms / 100;
  }
  const numMatch = str.match(/^(\d+(?:\.\d*)?)$/);
  if (numMatch) {
    return parseFloat(numMatch[1] ?? '');
  }
  return null;
}

export function TrimTool({ onReset }: ToolProps) {
  const [file, setFile] = useState<File | null>(null);
  const [settings, updateSettings] = useSettings('trim', DEFAULT_SETTINGS);
  const [edit, setEdit] = useState(DEFAULT_EDIT);
  const options: TrimOptions = { ...settings, ...edit };
  const { startTime, endTime, fadeIn, fadeOut } = edit;
  const selectionDuration = endTime - startTime;
  const job = useJob();
  const trimStartId = useId();
  const trimEndId = useId();
  const fadeInId = useId();
  const fadeOutId = useId();
  const regionRef = useRef<Region | null>(null);
  const isPreviewRef = useRef(false);
  // What is typed into the time fields, while they have the focus
  const [startTimeInput, setStartTimeInput] = useState<string | null>(null);
  const [endTimeInput, setEndTimeInput] = useState<string | null>(null);

  const updateEdit = (update: Partial<Edit>) =>
    setEdit((prev) => ({ ...prev, ...update }));

  const waveform = useWaveform(file, {
    onReady: (regions, duration) => {
      const region = regions.addRegion({
        start: 0,
        end: duration,
        drag: true,
        resize: true,
        // Less than what the time fields can show, so it only prevents empty ones
        minLength: 0.005,
        content: createRegionContent(),
      });
      regionRef.current = region;
      updateEdit({ startTime: 0, endTime: duration });
      region.on('update-end', () =>
        updateEdit({ startTime: region.start, endTime: region.end }),
      );
    },
    // Linear, like FFmpeg's default
    getGain: (time) => {
      if (!isPreviewRef.current) return 1;
      const getLevel = (elapsed: number, fade: number) =>
        fade > 0
          ? Math.max(
              0,
              Math.min(1, elapsed / Math.min(fade, selectionDuration)),
            )
          : 1;
      return (
        getLevel(time - startTime, fadeIn) * getLevel(endTime - time, fadeOut)
      );
    },
    shortcuts: {
      i: () => select(waveform.currentTime, endTime),
      o: () => select(startTime, waveform.currentTime),
      p: () => playSelection(),
    },
  });
  const { duration, currentTime, isPlaying } = waveform;

  const select = (start: number, end: number) => {
    if (start < 0 || start >= end || end > duration) return;
    updateEdit({ startTime: start, endTime: end });
    regionRef.current?.setOptions({ start, end });
  };

  const playSelection = () => {
    isPreviewRef.current = true;
    waveform.play(startTime, endTime);
  };

  useEffect(() => {
    if (!isPlaying) isPreviewRef.current = false;
  }, [isPlaying]);

  useEffect(() => {
    const content = regionRef.current?.content;
    if (content) content.style.background = getFadeBackground(edit);
  }, [edit]);

  const handleStartTimeChange = (e: ChangeEvent<HTMLInputElement>) => {
    setStartTimeInput(e.target.value);
    const time = parseTime(e.target.value);
    if (time !== null) select(time, endTime);
  };

  const handleEndTimeChange = (e: ChangeEvent<HTMLInputElement>) => {
    setEndTimeInput(e.target.value);
    const time = parseTime(e.target.value);
    if (time !== null) select(startTime, time);
  };

  const { isPassthrough, isLossless } = guessTrimOutput(
    options,
    file?.name ?? '',
  );

  const submit = () => {
    if (!file) {
      job.showError('Please choose an audio file to trim.');
      return;
    }
    if (selectionDuration <= 0) {
      job.showError('Please wait until the waveform is loaded.');
      return;
    }
    job.run(async (batchJob) => {
      const result = await trimAudio(file, options, batchJob);
      const format = splitFilename(result.filename).extension.toUpperCase();
      const silenceInfo = options.removeSilence ? ' with silence removed' : '';
      return {
        result,
        status: `Trimmed to ${selectionDuration.toFixed(2)}s${silenceInfo} (${format}). Ready to download.`,
      };
    });
  };

  return (
    <>
      <Section title="Choose audio file">
        <FileDropzone
          label="Select audio to trim"
          files={file ? [file] : []}
          onFiles={([nextFile]) => {
            setFile(nextFile ?? null);
            setEdit(DEFAULT_EDIT);
            job.clear();
          }}
          onReject={job.showError}
        />
      </Section>

      {file && (
        <Section title="Select trim region">
          <WaveformPlayer
            waveform={waveform}
            shortcuts={[
              { key: 'I O', label: 'start/end here' },
              { key: 'P', label: 'preview' },
            ]}
          >
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={!duration}
              onClick={playSelection}
            >
              Preview selection
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={!duration}
              onClick={() => select(0, duration)}
            >
              Select all
            </button>
          </WaveformPlayer>

          <div className="trim-time-inputs">
            <div className="input-group input-group-compact">
              <label htmlFor={trimStartId}>Start</label>
              <div className="input-with-button">
                <input
                  id={trimStartId}
                  type="text"
                  value={startTimeInput ?? formatTime(startTime)}
                  onChange={handleStartTimeChange}
                  onBlur={() => setStartTimeInput(null)}
                />
                <button
                  type="button"
                  aria-label="Start at the playhead"
                  title="Start at the playhead"
                  disabled={currentTime >= endTime}
                  onClick={() => select(currentTime, endTime)}
                >
                  <ActionIcon path="M6 4v16M20 12H10M14 8l-4 4 4 4" />
                </button>
              </div>
            </div>
            <div className="input-group input-group-compact">
              <label htmlFor={trimEndId}>End</label>
              <div className="input-with-button">
                <input
                  id={trimEndId}
                  type="text"
                  value={endTimeInput ?? formatTime(endTime)}
                  onChange={handleEndTimeChange}
                  onBlur={() => setEndTimeInput(null)}
                />
                <button
                  type="button"
                  aria-label="End at the playhead"
                  title="End at the playhead"
                  disabled={currentTime <= startTime}
                  onClick={() => select(startTime, currentTime)}
                >
                  <ActionIcon path="M18 4v16M4 12h10M10 8l4 4-4 4" />
                </button>
              </div>
            </div>
            <div className="trim-duration-display">
              <span className="trim-duration-label">Selection:</span>
              <span className="trim-duration-value">
                {formatTime(selectionDuration)}
              </span>
            </div>
          </div>
        </Section>
      )}

      {file && (
        <Section title="Output options">
          <div className="options-grid">
            <FormatSelect
              value={options.format}
              onChange={(format) => updateSettings({ format })}
              original={{
                value: 'source',
                label: isPassthrough
                  ? 'Keep original (no re-encode)'
                  : 'Keep original',
              }}
            />
            <BitrateSelect
              value={options.bitrate}
              onChange={(bitrate) => updateSettings({ bitrate })}
              disabledReason={
                isPassthrough
                  ? 'Bitrate is preserved when keeping the original format.'
                  : isLossless &&
                    'Bitrate is not applicable for lossless formats.'
              }
            />
            <div className="input-group">
              <label htmlFor={fadeInId}>Fade in (seconds)</label>
              <input
                id={fadeInId}
                type="number"
                min={0}
                step={0.5}
                value={fadeIn}
                onChange={(e) =>
                  updateEdit({ fadeIn: Number(e.target.value) || 0 })
                }
              />
            </div>
            <div className="input-group">
              <label htmlFor={fadeOutId}>Fade out (seconds)</label>
              <input
                id={fadeOutId}
                type="number"
                min={0}
                step={0.5}
                value={fadeOut}
                onChange={(e) =>
                  updateEdit({ fadeOut: Number(e.target.value) || 0 })
                }
              />
            </div>
          </div>

          {options.format !== 'source' && (
            <CoverArtWarning format={options.format} />
          )}

          <div className="silence-removal-section">
            <Checkbox
              checked={options.removeSilence}
              onChange={(e) => updateEdit({ removeSilence: e.target.checked })}
            >
              <span>Remove silence from selection</span>
            </Checkbox>

            {options.removeSilence && (
              <div className="options-grid silence-options">
                <SilenceSelects
                  threshold={options.silenceThreshold}
                  duration={options.silenceDuration}
                  onThresholdChange={(silenceThreshold) =>
                    updateSettings({ silenceThreshold })
                  }
                  onDurationChange={(silenceDuration) =>
                    updateSettings({ silenceDuration })
                  }
                />
              </div>
            )}
            <p className="hint">
              {options.removeSilence
                ? 'Silent segments below the threshold will be removed from the output.'
                : 'Enable to automatically strip silent passages from your selection.'}
            </p>
          </div>
        </Section>
      )}

      <ActionsSection
        job={job}
        submitLabel="Trim audio"
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
