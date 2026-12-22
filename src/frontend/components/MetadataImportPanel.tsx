import { useState } from 'react';
import type { ID3Metadata } from '../api';
import { useObjectUrl } from '../hooks/useObjectUrl';
import type { TagSource } from '../hooks/useTagSource';
import { FIELD_LABELS, type MetadataField } from '../types';
import { Checkbox } from './Checkbox';

type MetadataImportPanelProps = {
  title: string;
  fields: MetadataField[];
  source: TagSource;
  disabled?: boolean;
  onImport: (tags: Partial<ID3Metadata>, cover: Blob | null) => void;
};

export function MetadataImportPanel({
  title,
  fields,
  source,
  disabled = false,
  onImport,
}: MetadataImportPanelProps) {
  const { file, content, loading } = source;
  const coverUrl = useObjectUrl(content?.cover ?? null);
  const [deselected, setDeselected] = useState<Set<MetadataField>>(new Set());

  const getValue = (field: MetadataField): string | null =>
    field === 'cover' ? coverUrl : content?.tags[field] || null;
  const available = fields.filter((field) => getValue(field) !== null);
  const selected = available.filter((field) => !deselected.has(field));

  const toggle = (field: MetadataField) => {
    setDeselected((prev) => {
      const next = new Set(prev);
      if (!next.delete(field)) next.add(field);
      return next;
    });
  };

  const handleImport = () => {
    const tags: Partial<ID3Metadata> = {};
    for (const field of selected) {
      if (field !== 'cover') tags[field] = content?.tags[field];
    }
    onImport(
      tags,
      selected.includes('cover') ? (content?.cover ?? null) : null,
    );
  };

  if (loading) {
    return <p className="hint">Loading metadata...</p>;
  }

  if (!file) {
    return null;
  }

  if (available.length === 0) {
    return (
      <p className="hint hint-warning">
        {content
          ? `No metadata found in ${file.name}.`
          : `Could not read the tags of ${file.name}.`}
      </p>
    );
  }

  return (
    <div className="donor-import-panel">
      <p className="donor-import-header">
        <strong>{title}</strong>
      </p>
      <div className="donor-fields-list">
        {fields.map((field) => {
          const value = getValue(field);
          return (
            <Checkbox
              key={field}
              className={`donor-field-item ${value === null ? 'donor-field-disabled' : ''}`}
              checked={selected.includes(field)}
              disabled={value === null}
              onChange={() => toggle(field)}
            >
              <span className="donor-field-label">{FIELD_LABELS[field]}</span>
              {value !== null &&
                (field === 'cover' ? (
                  <img
                    src={value}
                    alt="Cover art"
                    className="donor-cover-preview"
                  />
                ) : (
                  <span className="donor-field-value">{value}</span>
                ))}
            </Checkbox>
          );
        })}
      </div>
      <button
        type="button"
        className="btn btn-secondary btn-small"
        onClick={handleImport}
        disabled={disabled || selected.length === 0}
      >
        Import selected fields
      </button>
    </div>
  );
}
