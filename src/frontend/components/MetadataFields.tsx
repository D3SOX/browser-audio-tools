import { useId } from 'react';
import type { ID3Metadata } from '../api';
import { FIELD_LABELS, type TagField } from '../types';

const PLACEHOLDERS: Record<TagField, string> = {
  title: 'Track title',
  artist: 'Artist name',
  album: 'Album name',
  year: 'e.g. 2024',
  track: 'e.g. 1',
  genre: 'e.g. House',
};

type MetadataFieldsProps = {
  fields: TagField[];
  /** Several entries are edited together. */
  entries: ID3Metadata[];
  disabled?: boolean;
  onChange: (field: TagField, value: string) => void;
};

export function MetadataFields({
  fields,
  entries,
  disabled = false,
  onChange,
}: MetadataFieldsProps) {
  const id = useId();
  return (
    <div className="options-grid retag-fields-grid">
      {fields.map((field) => {
        const value = entries[0]?.[field] ?? '';
        const isMixed = entries.some((tags) => tags[field] !== value);
        return (
          <div key={field} className="input-group">
            <label htmlFor={`${id}-${field}`}>
              {FIELD_LABELS[field]}
              {field !== 'title' && field !== 'artist' && (
                <span className="optional-label">(optional)</span>
              )}
            </label>
            <input
              id={`${id}-${field}`}
              type="text"
              value={isMixed ? '' : value}
              onChange={(e) => onChange(field, e.target.value)}
              placeholder={isMixed ? 'Keep existing' : PLACEHOLDERS[field]}
              disabled={disabled}
            />
          </div>
        );
      })}
    </div>
  );
}
