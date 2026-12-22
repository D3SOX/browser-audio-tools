import { type ReactNode, useId } from 'react';
import type { Waveform } from '../hooks/useWaveform';
import { formatTime } from '../utils/formatTime';

type WaveformPlayerProps = {
  waveform: Waveform;
  /** Extra buttons next to play */
  children?: ReactNode;
  /** Keys the tool adds to the ones for playback and zoom */
  shortcuts: { key: string; label: string }[];
};

const PLAYBACK_SHORTCUTS = [
  { key: 'Space', label: 'play' },
  { key: '← →', label: 'seek (Shift: finer)' },
  { key: '+ −', label: 'zoom' },
];

export function WaveformPlayer({
  waveform,
  children,
  shortcuts,
}: WaveformPlayerProps) {
  const { isPlaying, isLoading, loadError, zoom, volume } = waveform;
  const zoomId = useId();
  const volumeId = useId();
  const isReady = waveform.duration > 0;

  return (
    <>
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
        <div ref={waveform.containerRef} className="waveform" />
      </div>

      <div className="waveform-controls">
        <div className="waveform-buttons">
          <button
            type="button"
            className="btn btn-icon"
            onClick={waveform.playPause}
            disabled={!isReady}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              {isPlaying ? (
                <path d="M6 4h4v16H6zM14 4h4v16h-4z" />
              ) : (
                <path d="M5 3l14 9-14 9z" />
              )}
            </svg>
          </button>
          <span className="waveform-time">
            {formatTime(waveform.currentTime)}
            <span className="waveform-duration">
              {' / '}
              {formatTime(waveform.duration)}
            </span>
          </span>
          {children}
        </div>
        <div className="waveform-sliders">
          <div className="slider-group">
            <label htmlFor={zoomId}>Zoom</label>
            <input
              type="range"
              id={zoomId}
              min="0"
              max="100"
              value={zoom}
              disabled={!isReady}
              onChange={(e) => waveform.changeZoom(Number(e.target.value))}
            />
          </div>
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
              onChange={(e) => waveform.changeVolume(Number(e.target.value))}
            />
          </div>
        </div>
        <p className="hint shortcuts">
          {[...PLAYBACK_SHORTCUTS, ...shortcuts].map(({ key, label }) => (
            <span key={key}>
              <kbd>{key}</kbd> {label}
            </span>
          ))}
        </p>
      </div>
    </>
  );
}
