import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { ActionsSection } from '../components/ActionsSection';
import { Checkbox } from '../components/Checkbox';
import { FileDropzone } from '../components/FileDropzone';
import { Section } from '../components/Section';
import { Select } from '../components/Select';
import { useJob } from '../hooks/useJob';
import { useSettings } from '../hooks/useSettings';
import type { ToolProps } from '../types';
import { splitFilename } from '../utils/splitFilename';
import {
  createWaveformPng,
  createWaveformSvg,
  decodeAudio,
  getWaveformPath,
  type WaveformStyle,
} from '../utils/waveformImage';

type Settings = WaveformStyle & { format: 'png' | 'svg' };

const DEFAULT_SETTINGS: Settings = {
  format: 'png',
  width: 1600,
  height: 400,
  waveColor: '#818cf8',
  backgroundColor: '#000000',
  backgroundOpacity: 0,
  barWidth: 4,
  barGap: 2,
  amplitude: 1,
  normalize: true,
};

const MIN_SIZE = 16;
const MAX_SIZE = 8000;

const WAVE_COLORS = [
  '#818cf8',
  '#f43f5e',
  '#22c55e',
  '#f59e0b',
  '#06b6d4',
  '#ec4899',
  '#ffffff',
  '#000000',
];
const BACKGROUND_COLORS = [
  '#000000',
  '#1e1b4b',
  '#0f172a',
  '#18181b',
  '#1c1917',
  '#0c4a6e',
  '#4c1d95',
  '#ffffff',
];

const isValidSize = (size: number) => size >= MIN_SIZE && size <= MAX_SIZE;

type ColorPickerProps = {
  label: string;
  value: string;
  presets: string[];
  onChange: (color: string) => void;
};

function ColorPicker({ label, value, presets, onChange }: ColorPickerProps) {
  const id = useId();
  return (
    <div className="color-picker-group">
      <label htmlFor={id}>{label}</label>
      <div className="color-input-wrapper">
        <input
          type="color"
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="color-input"
        />
        <input
          type="text"
          aria-label={`${label} as text`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="color-text-input"
        />
      </div>
      <div className="color-presets">
        {presets.map((color) => (
          <button
            key={color}
            type="button"
            className={`color-preset-btn ${value === color ? 'active' : ''}`}
            style={{ backgroundColor: color }}
            onClick={() => onChange(color)}
            title={color}
          />
        ))}
      </div>
    </div>
  );
}

type SliderProps = {
  label: ReactNode;
  className?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
};

function Slider({ label, className = '', onChange, ...props }: SliderProps) {
  const id = useId();
  return (
    <div className={`slider-group ${className}`}>
      <label htmlFor={id}>{label}</label>
      <input
        type="range"
        id={id}
        onChange={(e) => onChange(Number(e.target.value))}
        {...props}
      />
    </div>
  );
}

export function VisualizeTool({ onReset }: ToolProps) {
  const [file, setFile] = useState<File | null>(null);
  const [channels, setChannels] = useState<Float32Array[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, updateSettings] = useSettings('visualize', DEFAULT_SETTINGS);
  const job = useJob();
  const widthId = useId();
  const heightId = useId();
  const { width, height, barWidth, barGap, amplitude, normalize } = settings;
  const { backgroundColor, backgroundOpacity, waveColor } = settings;
  const hasValidSize = isValidSize(width) && isValidSize(height);

  useEffect(() => {
    if (!file) return;
    const controller = new AbortController();
    const { signal } = controller;
    setChannels(null);
    setLoadError(null);
    decodeAudio(file, signal).then(
      (audio) => {
        if (signal.aborted) return;
        setChannels(
          Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, i) =>
            audio.getChannelData(i),
          ),
        );
      },
      (error) => {
        if (signal.aborted) return;
        console.error('Failed to load waveform:', error);
        setLoadError(
          'Could not load this file. It may be damaged or have no audio.',
        );
      },
    );
    return () => controller.abort();
  }, [file]);

  const path = useMemo(
    () =>
      channels && hasValidSize
        ? getWaveformPath(channels, {
            width,
            height,
            barWidth,
            barGap,
            amplitude,
            normalize,
          })
        : null,
    [
      channels,
      hasValidSize,
      width,
      height,
      barWidth,
      barGap,
      amplitude,
      normalize,
    ],
  );

  const submit = () => {
    if (!file) {
      job.showError('Please choose an audio file to visualize.');
      return;
    }
    if (!hasValidSize) {
      job.showError(
        `Width and height have to be between ${MIN_SIZE} and ${MAX_SIZE} pixels.`,
      );
      return;
    }
    if (!path) {
      job.showError(
        loadError ?? 'The waveform is still loading. Try again in a moment.',
      );
      return;
    }
    const { format } = settings;
    job.run(async () => ({
      result: {
        blob:
          format === 'svg'
            ? createWaveformSvg(path, settings)
            : await createWaveformPng(path, settings),
        filename: `${splitFilename(file.name).base}-waveform.${format}`,
      },
      status: `Waveform ${format.toUpperCase()} generated. Ready to download.`,
    }));
  };

  return (
    <>
      <Section title="Choose audio file">
        <FileDropzone
          label="Select audio to visualize"
          files={file ? [file] : []}
          onFiles={([nextFile]) => {
            setFile(nextFile ?? null);
            job.clear();
          }}
          onReject={job.showError}
        />
      </Section>

      {file && (
        <Section title="Customize waveform">
          <div className="visualizer-options">
            <div className="color-picker-row">
              <ColorPicker
                label="Wave color"
                value={waveColor}
                presets={WAVE_COLORS}
                onChange={(color) => updateSettings({ waveColor: color })}
              />
              <ColorPicker
                label="Background color"
                value={backgroundColor}
                presets={BACKGROUND_COLORS}
                onChange={(color) => updateSettings({ backgroundColor: color })}
              />
              <Slider
                label={
                  <>
                    <span>Background opacity</span>
                    <span className="slider-value">{backgroundOpacity}%</span>
                  </>
                }
                className="opacity-slider"
                min={0}
                max={100}
                step={5}
                value={backgroundOpacity}
                onChange={(value) =>
                  updateSettings({ backgroundOpacity: value })
                }
              />
            </div>

            <div className="visualizer-sliders">
              <Slider
                label={`Bar width: ${barWidth}px`}
                min={1}
                max={20}
                value={barWidth}
                onChange={(value) => updateSettings({ barWidth: value })}
              />
              <Slider
                label={`Bar gap: ${barGap}px`}
                min={0}
                max={10}
                value={barGap}
                onChange={(value) => updateSettings({ barGap: value })}
              />
              <Slider
                label={`Amplitude: ${amplitude.toFixed(1)}x`}
                min={0.5}
                max={3}
                step={0.1}
                value={amplitude}
                onChange={(value) => updateSettings({ amplitude: value })}
              />
              <Checkbox
                checked={normalize}
                onChange={(e) =>
                  updateSettings({ normalize: e.target.checked })
                }
                className="visualizer-checkbox"
              >
                <span>Normalize</span>
              </Checkbox>
            </div>
          </div>

          <div className="visualizer-preview-container">
            {loadError ? (
              <div className="status-message error" role="alert">
                {loadError}
              </div>
            ) : (
              !channels && (
                <div className="waveform-loading">
                  <span className="spinner" /> Loading waveform...
                </div>
              )
            )}
            {path && (
              <svg
                viewBox={`0 0 ${width} ${height}`}
                role="img"
                aria-label="Preview of the waveform"
              >
                <rect
                  width={width}
                  height={height}
                  fill={backgroundColor}
                  fillOpacity={backgroundOpacity / 100}
                />
                <path d={path} fill={waveColor} />
              </svg>
            )}
          </div>

          <div className="options-grid visualizer-output">
            <Select
              label="Image format"
              value={settings.format}
              groups={[
                {
                  options: [
                    { value: 'png', label: 'PNG' },
                    { value: 'svg', label: 'SVG' },
                  ],
                },
              ]}
              onChange={(format) => updateSettings({ format })}
            />
            <div className="input-group">
              <label htmlFor={widthId}>Width (pixels)</label>
              <input
                id={widthId}
                type="number"
                min={MIN_SIZE}
                max={MAX_SIZE}
                value={width || ''}
                onChange={(e) =>
                  updateSettings({ width: Math.round(Number(e.target.value)) })
                }
              />
            </div>
            <div className="input-group">
              <label htmlFor={heightId}>Height (pixels)</label>
              <input
                id={heightId}
                type="number"
                min={MIN_SIZE}
                max={MAX_SIZE}
                value={height || ''}
                onChange={(e) =>
                  updateSettings({ height: Math.round(Number(e.target.value)) })
                }
              />
            </div>
          </div>
        </Section>
      )}

      <ActionsSection
        job={job}
        submitLabel={`Generate ${settings.format.toUpperCase()}`}
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
