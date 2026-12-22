import {
  type ChangeEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.js';
import {
  FORMAT_CONFIG,
  getTrimFormat,
  isTrimPassthrough,
  type TrimOptions,
  trimAudio,
} from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { Checkbox } from '../components/Checkbox';
import {
  BitrateSelect,
  CoverArtWarning,
  FormatSelect,
} from '../components/EncodingSelects';
import { FileDropzone } from '../components/FileDropzone';
import { Section } from '../components/Section';
import { Select } from '../components/Select';
import { useJob } from '../hooks/useJob';
import { DEFAULT_BITRATE, type ToolProps } from '../types';
import { loadWaveform } from '../utils/loadWaveform';
import { splitFilename } from '../utils/splitFilename';

const DEFAULT_OPTIONS: TrimOptions = {
  startTime: 0,
  endTime: 0,
  format: 'source',
  bitrate: DEFAULT_BITRATE,
  removeSilence: false,
  silenceThreshold: -50,
  silenceDuration: 0.5,
  fadeIn: 0,
  fadeOut: 0,
};

function formatTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 100);
  return `${mins}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
}

function createRegionContent(): HTMLElement {
  const div = document.createElement('div');
  div.style.cssText = `
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    pointer-events: none;
    box-sizing: border-box;
  `;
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
  const [options, setOptions] = useState(DEFAULT_OPTIONS);
  const job = useJob();
  const trimStartId = useId();
  const trimEndId = useId();
  const fadeInId = useId();
  const fadeOutId = useId();
  const volumeId = useId();
  const waveformRef = useRef<HTMLDivElement>(null);
  const wavesurferRef = useRef<WaveSurfer | null>(null);
  const regionsRef = useRef<InstanceType<typeof RegionsPlugin> | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [startTimeInput, setStartTimeInput] = useState('0:00.00');
  const [endTimeInput, setEndTimeInput] = useState('0:00.00');
  const [volume, setVolume] = useState(1.0);

  // Update WaveSurfer volume when volume state changes
  useEffect(() => {
    wavesurferRef.current?.setVolume(volume);
  }, [volume]);

  const updateOptions = useCallback(
    (update: Partial<TrimOptions>) =>
      setOptions((prev) => ({ ...prev, ...update })),
    [],
  );

  // Initialize WaveSurfer when file changes
  useEffect(() => {
    if (!file || !waveformRef.current) return;

    setIsLoading(true);
    setLoadError(null);

    // Create regions plugin
    const regions = RegionsPlugin.create();
    regionsRef.current = regions;

    // Create WaveSurfer instance with visible colors
    const ws = WaveSurfer.create({
      container: waveformRef.current,
      waveColor: '#818cf8',
      progressColor: '#4f46e5',
      cursorColor: '#FFD600',
      cursorWidth: 2,
      height: 128,
      normalize: true,
      barWidth: 2,
      barGap: 1,
      barRadius: 2,
      plugins: [regions],
    });

    wavesurferRef.current = ws;

    ws.on('ready', () => {
      setIsLoading(false);
      const dur = ws.getDuration();
      setDuration(dur);

      // Create initial region spanning the whole file with visible styling
      const region = regions.addRegion({
        start: 0,
        end: dur,
        color: 'rgba(244, 63, 94, 0.25)',
        drag: true,
        resize: true,
        content: createRegionContent(),
      });

      updateOptions({ startTime: 0, endTime: dur });
      setStartTimeInput(formatTime(0));
      setEndTimeInput(formatTime(dur));

      // Listen to region updates
      region.on('update-end', () => {
        updateOptions({ startTime: region.start, endTime: region.end });
        setStartTimeInput(formatTime(region.start));
        setEndTimeInput(formatTime(region.end));
      });
    });

    ws.on('timeupdate', (time) => {
      setCurrentTime(time);
    });

    ws.on('play', () => setIsPlaying(true));
    ws.on('pause', () => setIsPlaying(false));
    ws.on('finish', () => setIsPlaying(false));

    const stopLoading = loadWaveform(ws, file, (message) => {
      setIsLoading(false);
      setLoadError(message);
    });

    return () => {
      stopLoading();
      ws.destroy();
      wavesurferRef.current = null;
      regionsRef.current = null;
    };
  }, [file, updateOptions]);

  // Update region when time inputs change programmatically
  const updateRegion = useCallback((start: number, end: number) => {
    if (!regionsRef.current) return;
    const regions = regionsRef.current.getRegions();
    if (regions.length > 0) {
      regions[0]?.setOptions({ start, end });
    }
  }, []);

  const handleStartTimeChange = (e: ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setStartTimeInput(value);
    const parsed = parseTime(value);
    if (parsed !== null && parsed >= 0 && parsed < options.endTime) {
      updateOptions({ startTime: parsed });
      updateRegion(parsed, options.endTime);
    }
  };

  const handleEndTimeChange = (e: ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setEndTimeInput(value);
    const parsed = parseTime(value);
    if (parsed !== null && parsed > options.startTime && parsed <= duration) {
      updateOptions({ endTime: parsed });
      updateRegion(options.startTime, parsed);
    }
  };

  const handleStartTimeBlur = () => {
    setStartTimeInput(formatTime(options.startTime));
  };

  const handleEndTimeBlur = () => {
    setEndTimeInput(formatTime(options.endTime));
  };

  const togglePlayPause = () => {
    if (!wavesurferRef.current) return;
    wavesurferRef.current.playPause();
  };

  const playSelection = () => {
    regionsRef.current?.getRegions()[0]?.play(true);
  };

  const selectAll = () => {
    updateOptions({ startTime: 0, endTime: duration });
    setStartTimeInput(formatTime(0));
    setEndTimeInput(formatTime(duration));
    updateRegion(0, duration);
  };

  const selectionDuration = options.endTime - options.startTime;

  const inputFilename = file?.name ?? '';
  const isPassthrough = isTrimPassthrough(options, inputFilename);
  const format = getTrimFormat(options, inputFilename);
  const isLossless = format !== undefined && FORMAT_CONFIG[format].lossless;

  const submit = () => {
    if (!file) {
      job.showError('Please choose an audio file to trim.');
      return;
    }
    if (options.startTime >= options.endTime) {
      job.showError('Start time must be before end time.');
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
            setOptions(DEFAULT_OPTIONS);
            job.clear();
          }}
          onReject={job.showError}
        />
      </Section>

      {file && (
        <Section title="Select trim region">
          <div className="waveform-container">
            {isLoading && (
              <div className="waveform-loading">
                <span className="spinner" /> Loading waveform...
              </div>
            )}
            {loadError && (
              <div className="status-message error" role="alert">
                {loadError}
              </div>
            )}
            <div ref={waveformRef} className="waveform" />
          </div>

          <div className="trim-controls">
            <div className="trim-time-inputs">
              <div className="input-group input-group-compact">
                <label htmlFor={trimStartId}>Start</label>
                <input
                  id={trimStartId}
                  type="text"
                  value={startTimeInput}
                  onChange={handleStartTimeChange}
                  onBlur={handleStartTimeBlur}
                  placeholder="0:00.00"
                />
              </div>
              <div className="input-group input-group-compact">
                <label htmlFor={trimEndId}>End</label>
                <input
                  id={trimEndId}
                  type="text"
                  value={endTimeInput}
                  onChange={handleEndTimeChange}
                  onBlur={handleEndTimeBlur}
                  placeholder="0:00.00"
                />
              </div>
              <div className="trim-duration-display">
                <span className="trim-duration-label">Selection:</span>
                <span className="trim-duration-value">
                  {formatTime(selectionDuration)}
                </span>
              </div>
            </div>

            <div className="trim-playback-controls">
              <button
                type="button"
                className="btn btn-icon"
                onClick={togglePlayPause}
                title={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <svg
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    width="20"
                    height="20"
                    aria-hidden="true"
                  >
                    <title>Pause</title>
                    <rect x="6" y="4" width="4" height="16" />
                    <rect x="14" y="4" width="4" height="16" />
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    width="20"
                    height="20"
                    aria-hidden="true"
                  >
                    <title>Play</title>
                    <polygon points="5,3 19,12 5,21" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={playSelection}
              >
                Preview selection
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={selectAll}
              >
                Select all
              </button>
              <div className="slider-group">
                <label htmlFor={volumeId}>
                  Volume: {Math.round(volume * 100)}%
                </label>
                <input
                  type="range"
                  id={volumeId}
                  min="0"
                  max="1"
                  step="0.01"
                  value={volume}
                  onChange={(e) => setVolume(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="trim-current-time">
              <span>{formatTime(currentTime)}</span>
              <span className="trim-time-separator">/</span>
              <span>{formatTime(duration)}</span>
            </div>
          </div>
        </Section>
      )}

      {file && (
        <Section title="Output options">
          <div className="options-grid">
            <FormatSelect
              value={options.format}
              onChange={(format) => updateOptions({ format })}
              original={{
                value: 'source',
                label: isPassthrough
                  ? 'Keep original (no re-encode)'
                  : 'Keep original',
              }}
            />
            <BitrateSelect
              value={options.bitrate}
              onChange={(bitrate) => updateOptions({ bitrate })}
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
                value={options.fadeIn}
                onChange={(e) =>
                  updateOptions({ fadeIn: Number(e.target.value) || 0 })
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
                value={options.fadeOut}
                onChange={(e) =>
                  updateOptions({ fadeOut: Number(e.target.value) || 0 })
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
              onChange={(e) =>
                updateOptions({ removeSilence: e.target.checked })
              }
            >
              <span>Remove silence from selection</span>
            </Checkbox>

            {options.removeSilence && (
              <div className="options-grid silence-options">
                <Select
                  label="Silence threshold"
                  value={options.silenceThreshold}
                  groups={[
                    {
                      options: [
                        { value: -60, label: '-60 dB (very quiet)' },
                        { value: -50, label: '-50 dB (quiet)' },
                        { value: -40, label: '-40 dB (moderate)' },
                        { value: -30, label: '-30 dB (aggressive)' },
                      ],
                    },
                  ]}
                  onChange={(value) =>
                    updateOptions({ silenceThreshold: value })
                  }
                />
                <Select
                  label="Min silence duration"
                  value={options.silenceDuration}
                  groups={[
                    {
                      options: [0.1, 0.25, 0.5, 1, 2].map((seconds) => ({
                        value: seconds,
                        label: `${seconds}s`,
                      })),
                    },
                  ]}
                  onChange={(value) =>
                    updateOptions({ silenceDuration: value })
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
