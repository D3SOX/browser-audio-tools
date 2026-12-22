import { convertToWav } from '../api';

export type WaveformStyle = {
  width: number;
  height: number;
  waveColor: string;
  backgroundColor: string;
  /** Percent */
  backgroundOpacity: number;
  barWidth: number;
  barGap: number;
  amplitude: number;
  normalize: boolean;
};

// Enough detail for an image, and saves memory with long files
const SAMPLE_RATE = 8000;

/** Decode a file, with FFmpeg if the browser can't. */
export async function decodeAudio(
  file: File,
  signal: AbortSignal,
): Promise<AudioBuffer> {
  const decode = async (blob: Blob) =>
    new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(
      await blob.arrayBuffer(),
    );
  try {
    return await decode(file);
  } catch (error) {
    signal.throwIfAborted();
    console.info('Converting the file to WAV, the browser failed:', error);
    return decode(await convertToWav(file, { signal }));
  }
}

/**
 * SVG path of the bars. The upper half shows the first channel, the lower half
 * the second one.
 */
export function getWaveformPath(
  channels: Float32Array[],
  {
    width,
    height,
    barWidth,
    barGap,
    amplitude,
    normalize,
  }: Pick<
    WaveformStyle,
    'width' | 'height' | 'barWidth' | 'barGap' | 'amplitude' | 'normalize'
  >,
): string {
  const [top = new Float32Array(), bottom = top] = channels;
  const count = Math.max(1, Math.floor((width + barGap) / (barWidth + barGap)));
  const samplesPerBar = top.length / count;

  const getPeaks = (samples: Float32Array) =>
    Array.from({ length: count }, (_, i) => {
      const start = Math.floor(i * samplesPerBar);
      // Short files can have fewer samples than bars.
      const end = Math.max(start + 1, Math.floor((i + 1) * samplesPerBar));
      let peak = 0;
      for (let j = start; j < end; j++) {
        peak = Math.max(peak, Math.abs(samples[j] ?? 0));
      }
      return peak;
    });
  const topPeaks = getPeaks(top);
  const bottomPeaks = bottom === top ? topPeaks : getPeaks(bottom);

  const max = [...topPeaks, ...bottomPeaks].reduce((a, b) => Math.max(a, b), 0);
  const scale = (normalize && max > 0 ? 1 / max : 1) * amplitude;
  const middle = height / 2;
  // Silence still gets a thin line.
  const toHeight = (peak = 0) =>
    Math.max(0.5, Math.min(1, peak * scale) * middle);
  const left = (width - (count * (barWidth + barGap) - barGap)) / 2;

  const round = (value: number) => Number(value.toFixed(2));
  return topPeaks
    .map((peak, i) => {
      const upper = toHeight(peak);
      const lower = toHeight(bottomPeaks[i]);
      const radius = Math.min(barWidth / 2, (upper + lower) / 2);
      const x = round(left + i * (barWidth + barGap));
      const side = round(upper + lower - 2 * radius);
      const inner = round(barWidth - 2 * radius);
      const r = round(radius);
      const arc = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
      return `M${x} ${round(middle - upper + radius)}${arc(r, -r)}h${inner}${arc(r, r)}v${side}${arc(-r, r)}h${-inner}${arc(-r, -r)}z`;
    })
    .join('');
}

export function createWaveformSvg(path: string, style: WaveformStyle): Blob {
  const { width, height, waveColor, backgroundColor, backgroundOpacity } =
    style;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const add = (name: string, attributes: Record<string, string | number>) => {
    const element = document.createElementNS(svg.namespaceURI, name);
    for (const [key, value] of Object.entries(attributes)) {
      element.setAttribute(key, String(value));
    }
    svg.append(element);
  };
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  if (backgroundOpacity > 0) {
    add('rect', {
      width,
      height,
      fill: backgroundColor,
      'fill-opacity': backgroundOpacity / 100,
    });
  }
  add('path', { d: path, fill: waveColor });
  return new Blob([new XMLSerializer().serializeToString(svg)], {
    type: 'image/svg+xml',
  });
}

export async function createWaveformPng(
  path: string,
  style: WaveformStyle,
): Promise<Blob> {
  const { width, height, waveColor, backgroundColor, backgroundOpacity } =
    style;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not draw the image.');
  if (backgroundOpacity > 0) {
    context.globalAlpha = backgroundOpacity / 100;
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, width, height);
    context.globalAlpha = 1;
  }
  context.fillStyle = waveColor;
  context.fill(new Path2D(path));
  return canvas.convertToBlob({ type: 'image/png' });
}
