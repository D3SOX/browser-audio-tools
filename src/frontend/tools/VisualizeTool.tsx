import { useEffect, useId, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import type { FileResult } from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { Checkbox } from '../components/Checkbox';
import { FileDropzone } from '../components/FileDropzone';
import { Section } from '../components/Section';
import { useJob } from '../hooks/useJob';
import type { ToolProps } from '../types';
import { loadWaveform } from '../utils/loadWaveform';
import { splitFilename } from '../utils/splitFilename';

export function VisualizeTool({ onReset }: ToolProps) {
  const [file, setFile] = useState<File | null>(null);
  const job = useJob();
  const waveformRef = useRef<HTMLDivElement>(null);
  const wavesurferRef = useRef<WaveSurfer | null>(null);
  const waveColorId = useId();
  const backgroundColorId = useId();
  const backgroundOpacityId = useId();
  const barWidthId = useId();
  const barGapId = useId();
  const barHeightId = useId();
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Color options
  const [waveColor, setWaveColor] = useState('#818cf8');
  const [backgroundColor, setBackgroundColor] = useState('#000000');
  const [backgroundOpacity, setBackgroundOpacity] = useState(0); // 0 = fully transparent, 100 = fully opaque

  // Predefined color palettes
  const waveColorPresets = [
    '#818cf8',
    '#f43f5e',
    '#22c55e',
    '#f59e0b',
    '#06b6d4',
    '#ec4899',
    '#ffffff',
    '#000000',
  ];
  const bgColorPresets = [
    '#000000',
    '#1e1b4b',
    '#0f172a',
    '#18181b',
    '#1c1917',
    '#0c4a6e',
    '#4c1d95',
    '#ffffff',
  ];

  // Waveform style options
  const [barWidth, setBarWidth] = useState(2);
  const [barGap, setBarGap] = useState(1);
  const [barHeight, setBarHeight] = useState(1); // Amplitude multiplier
  const [normalize, setNormalize] = useState(true);

  // Refs to capture initial values for WaveSurfer creation
  const waveColorRef = useRef(waveColor);
  const normalizeRef = useRef(normalize);
  const barWidthRef = useRef(barWidth);
  const barGapRef = useRef(barGap);
  const barHeightRef = useRef(barHeight);

  // Keep refs in sync with state
  useEffect(() => {
    waveColorRef.current = waveColor;
  }, [waveColor]);
  useEffect(() => {
    normalizeRef.current = normalize;
  }, [normalize]);
  useEffect(() => {
    barWidthRef.current = barWidth;
  }, [barWidth]);
  useEffect(() => {
    barGapRef.current = barGap;
  }, [barGap]);
  useEffect(() => {
    barHeightRef.current = barHeight;
  }, [barHeight]);

  // Initialize WaveSurfer when file changes
  useEffect(() => {
    if (!file || !waveformRef.current) return;

    setIsLoading(true);
    setLoadError(null);

    // Create WaveSurfer instance
    const ws = WaveSurfer.create({
      container: waveformRef.current,
      waveColor: waveColorRef.current,
      progressColor: waveColorRef.current,
      cursorWidth: 0,
      height: 200,
      normalize: normalizeRef.current,
      barWidth: barWidthRef.current,
      barGap: barGapRef.current,
      barRadius: Math.min(barWidthRef.current, 4),
      barHeight: barHeightRef.current,
      interact: false,
    });

    wavesurferRef.current = ws;

    ws.on('ready', () => {
      setIsLoading(false);
    });

    const stopLoading = loadWaveform(ws, file, (message) => {
      setIsLoading(false);
      setLoadError(message);
    });

    return () => {
      stopLoading();
      ws.destroy();
      wavesurferRef.current = null;
    };
  }, [file]);

  // Update WaveSurfer options when style settings change
  useEffect(() => {
    if (!wavesurferRef.current) return;

    wavesurferRef.current.setOptions({
      waveColor,
      progressColor: waveColor,
      normalize,
      barWidth,
      barGap,
      barRadius: Math.min(barWidth, 4),
      barHeight,
    });
  }, [waveColor, normalize, barWidth, barGap, barHeight]);

  const exportToPng = async (): Promise<FileResult> => {
    if (loadError) {
      throw new Error(loadError);
    }
    if (!wavesurferRef.current || isLoading) {
      throw new Error('The waveform is still loading. Try again in a moment.');
    }

    // Use WaveSurfer's built-in exportImage method
    const dataUrls = await wavesurferRef.current.exportImage(
      'image/png',
      1,
      'dataURL',
    );
    const [firstUrl] = dataUrls ?? [];
    if (!firstUrl) {
      throw new Error('Failed to export waveform image');
    }

    // Convert data URL to blob
    const response = await fetch(firstUrl);
    const waveformBlob = await response.blob();
    const waveformImg = await createImageBitmap(waveformBlob);

    // Create canvas
    const canvas = document.createElement('canvas');
    canvas.width = waveformImg.width;
    canvas.height = waveformImg.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not get canvas context');
    }

    // Draw background with opacity
    if (backgroundOpacity > 0) {
      ctx.globalAlpha = backgroundOpacity / 100;
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
    }

    // Draw waveform on top
    ctx.drawImage(waveformImg, 0, 0);

    // Convert to blob
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('Failed to create PNG blob'));
          return;
        }
        const { base } = splitFilename(file?.name ?? 'audio');
        resolve({ blob, filename: `${base}-waveform.png` });
      }, 'image/png');
    });
  };

  const submit = () => {
    if (!file) {
      job.showError('Please choose an audio file to visualize.');
      return;
    }
    job.run(async () => ({
      result: await exportToPng(),
      status: 'Waveform PNG generated. Ready to download.',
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
              <div className="color-picker-group">
                <label htmlFor={waveColorId}>Wave color</label>
                <div className="color-input-wrapper">
                  <input
                    type="color"
                    id={waveColorId}
                    value={waveColor}
                    onChange={(e) => setWaveColor(e.target.value)}
                    className="color-input"
                  />
                  <input
                    type="text"
                    value={waveColor}
                    onChange={(e) => setWaveColor(e.target.value)}
                    className="color-text-input"
                    placeholder="#818cf8"
                  />
                </div>
                <div className="color-presets">
                  {waveColorPresets.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`color-preset-btn ${waveColor === color ? 'active' : ''}`}
                      style={{ backgroundColor: color }}
                      onClick={() => setWaveColor(color)}
                      title={color}
                    />
                  ))}
                </div>
              </div>
              <div className="color-picker-group">
                <label htmlFor={backgroundColorId}>Background color</label>
                <div className="color-input-wrapper">
                  <input
                    type="color"
                    id={backgroundColorId}
                    value={backgroundColor}
                    onChange={(e) => setBackgroundColor(e.target.value)}
                    className="color-input"
                  />
                  <input
                    type="text"
                    value={backgroundColor}
                    onChange={(e) => setBackgroundColor(e.target.value)}
                    className="color-text-input"
                    placeholder="#1e1b4b"
                  />
                </div>
                <div className="color-presets">
                  {bgColorPresets.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`color-preset-btn ${backgroundColor === color ? 'active' : ''}`}
                      style={{ backgroundColor: color }}
                      onClick={() => setBackgroundColor(color)}
                      title={color}
                    />
                  ))}
                </div>
              </div>
              <div className="slider-group opacity-slider">
                <label htmlFor={backgroundOpacityId}>
                  <span>Background opacity</span>
                  <span className="slider-value">{backgroundOpacity}%</span>
                </label>
                <input
                  type="range"
                  id={backgroundOpacityId}
                  min="0"
                  max="100"
                  step="5"
                  value={backgroundOpacity}
                  onChange={(e) => setBackgroundOpacity(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="visualizer-sliders">
              <div className="slider-group">
                <label htmlFor={barWidthId}>Bar width: {barWidth}px</label>
                <input
                  type="range"
                  id={barWidthId}
                  min="1"
                  max="10"
                  step="1"
                  value={barWidth}
                  onChange={(e) => setBarWidth(Number(e.target.value))}
                />
              </div>
              <div className="slider-group">
                <label htmlFor={barGapId}>Bar gap: {barGap}px</label>
                <input
                  type="range"
                  id={barGapId}
                  min="0"
                  max="5"
                  step="1"
                  value={barGap}
                  onChange={(e) => setBarGap(Number(e.target.value))}
                />
              </div>
              <div className="slider-group">
                <label htmlFor={barHeightId}>
                  Amplitude: {barHeight.toFixed(1)}x
                </label>
                <input
                  type="range"
                  id={barHeightId}
                  min="0.5"
                  max="3"
                  step="0.1"
                  value={barHeight}
                  onChange={(e) => setBarHeight(Number(e.target.value))}
                />
              </div>
              <Checkbox
                checked={normalize}
                onChange={(e) => setNormalize(e.target.checked)}
                className="visualizer-checkbox"
              >
                <span>Normalize</span>
              </Checkbox>
            </div>
          </div>

          <div
            className="visualizer-preview-container"
            style={{
              backgroundColor:
                backgroundOpacity === 0
                  ? 'var(--dropzone-bg)'
                  : `color-mix(in srgb, ${backgroundColor} ${backgroundOpacity}%, transparent)`,
            }}
          >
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
            <div ref={waveformRef} className="waveform visualizer-waveform" />
          </div>
        </Section>
      )}

      <ActionsSection
        job={job}
        submitLabel="Generate PNG"
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
