import { FORMAT_CONFIG, type OutputFormat } from '../api';
import { Select, type SelectGroup } from './Select';

const BITRATE_OPTIONS = [96, 128, 192, 256, 320].map((kbps) => ({
  value: `${kbps}k`,
  label: `${kbps} kbps`,
}));

const getFormatOptions = (lossless: boolean) =>
  (Object.keys(FORMAT_CONFIG) as OutputFormat[])
    .filter((format) => FORMAT_CONFIG[format].lossless === lossless)
    .map((format) => ({ value: format, label: FORMAT_CONFIG[format].label }));

const FORMAT_GROUPS: SelectGroup<OutputFormat>[] = [
  { label: 'Lossy', options: getFormatOptions(false) },
  { label: 'Lossless', options: getFormatOptions(true) },
];

type FormatSelectProps<T extends string> = {
  value: OutputFormat | T;
  onChange: (value: OutputFormat | T) => void;
  /** Extra choice for keeping the original format. */
  original?: { value: T; label: string };
};

export function FormatSelect<T extends string = never>({
  value,
  onChange,
  original,
}: FormatSelectProps<T>) {
  return (
    <Select<OutputFormat | T>
      label="Output format"
      value={value}
      groups={
        original
          ? [{ label: 'Original', options: [original] }, ...FORMAT_GROUPS]
          : FORMAT_GROUPS
      }
      onChange={onChange}
    />
  );
}

type BitrateSelectProps = {
  value: string;
  onChange: (value: string) => void;
  /** Disables the field and explains why. */
  disabledReason?: string | false;
};

export function BitrateSelect({
  value,
  onChange,
  disabledReason,
}: BitrateSelectProps) {
  return (
    <Select
      label={
        <>
          <span>Bitrate</span>
          {disabledReason && (
            <span
              className="tooltip-icon tooltip-icon-active"
              data-tooltip={disabledReason}
              aria-label={disabledReason}
              role="tooltip"
            >
              i
            </span>
          )}
        </>
      }
      value={value}
      groups={[{ options: BITRATE_OPTIONS }]}
      onChange={onChange}
      disabled={!!disabledReason}
    />
  );
}

export function CoverArtWarning({ format }: { format: OutputFormat }) {
  const { label, supportsCoverArt } = FORMAT_CONFIG[format];
  if (supportsCoverArt) return null;
  return (
    <p className="format-warning">⚠️ {label} does not support cover art.</p>
  );
}
