import { Select } from './Select';

type SilenceSelectsProps = {
  threshold: number;
  duration: number;
  onThresholdChange: (threshold: number) => void;
  onDurationChange: (duration: number) => void;
};

/** What counts as silence */
export function SilenceSelects({
  threshold,
  duration,
  onThresholdChange,
  onDurationChange,
}: SilenceSelectsProps) {
  return (
    <>
      <Select
        label="Silence threshold"
        value={threshold}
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
        onChange={onThresholdChange}
      />
      <Select
        label="Min silence duration"
        value={duration}
        groups={[
          {
            options: [0.1, 0.25, 0.5, 1, 2].map((seconds) => ({
              value: seconds,
              label: `${seconds}s`,
            })),
          },
        ]}
        onChange={onDurationChange}
      />
    </>
  );
}
