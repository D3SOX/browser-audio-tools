import { useState } from 'react';
import { type AudioDetails, analyzeAudio } from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { FileDropzone } from '../components/FileDropzone';
import { Section } from '../components/Section';
import { useJob } from '../hooks/useJob';
import type { ToolProps } from '../types';
import { formatSize } from '../utils/formatSize';
import { formatTime } from '../utils/time';

const formatLevel = (value: number | null, unit: string) =>
  value === null ? 'Silent' : `${value.toFixed(1)} ${unit}`;

const getRows = (file: File, details: AudioDetails): [string, string][] => [
  ['Codec', details.codec],
  ['Container', details.container],
  [
    'Bitrate',
    details.bitrate ? `${Math.round(details.bitrate / 1000)} kbps` : 'Unknown',
  ],
  ['Bit depth', details.bitDepth ? `${details.bitDepth} bits` : 'None (lossy)'],
  ['Sample rate', `${details.sampleRate / 1000} kHz`],
  ['Channels', `${details.channels} (${details.layout})`],
  ['Duration', formatTime(details.duration)],
  ['Size', formatSize(file.size)],
  ['Loudness', formatLevel(details.loudness, 'LUFS')],
  ['Loudness range', formatLevel(details.loudnessRange, 'LU')],
  ['True peak', formatLevel(details.truePeak, 'dBFS')],
];

export function InfoTool({ onReset }: ToolProps) {
  const [file, setFile] = useState<File | null>(null);
  const [details, setDetails] = useState<AudioDetails | null>(null);
  const job = useJob();

  const submit = () => {
    if (!file) {
      job.showError('Please choose an audio file.');
      return;
    }
    setDetails(null);
    job.run(async (batchJob) => {
      const { details, spectrogram } = await analyzeAudio(file, batchJob);
      // Another file could be selected by now.
      batchJob.signal?.throwIfAborted();
      setDetails(details);
      return { result: spectrogram, status: 'Analyzed the file.' };
    });
  };

  return (
    <div className="file-analysis">
      <Section title="Choose audio file">
        <FileDropzone
          label="Select an audio file to analyze"
          files={file ? [file] : []}
          onFiles={([nextFile]) => {
            setFile(nextFile ?? null);
            setDetails(null);
            job.clear();
          }}
          onReject={job.showError}
        />
      </Section>

      <ActionsSection
        job={job}
        submitLabel="Analyze file"
        onSubmit={submit}
        onReset={onReset}
      />

      {file && details && (
        <Section title="Details">
          <dl className="details-grid">
            {getRows(file, details).map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <p className="hint">
            The spectrogram shows which frequencies the file contains. If a
            lossless file has nothing above a sharp line at 16 to 20 kHz, it was
            probably made from a lossy one.
          </p>
        </Section>
      )}
    </div>
  );
}
