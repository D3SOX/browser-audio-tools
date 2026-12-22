import { useState } from 'react';
import { convertWavToMp3 } from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { CoverArtPicker } from '../components/CoverArtPicker';
import { FileDropzone } from '../components/FileDropzone';
import { MetadataFields } from '../components/MetadataFields';
import { MetadataImportPanel } from '../components/MetadataImportPanel';
import { OutputFilenameSection } from '../components/OutputFilenameSection';
import { Section } from '../components/Section';
import { useJob } from '../hooks/useJob';
import { useOutputFilename } from '../hooks/useOutputFilename';
import { useTagSource } from '../hooks/useTagSource';
import { EMPTY_TAGS, TAG_FIELDS, type ToolProps } from '../types';
import { splitFilename } from '../utils/splitFilename';

export function RetagWavTool({ onReset }: ToolProps) {
  const wav = useTagSource();
  const mp3 = useTagSource();
  const [tags, setTags] = useState(EMPTY_TAGS);
  const [cover, setCover] = useState<Blob | null>(null);
  const job = useJob();
  const loading = wav.loading || mp3.loading;

  const nameSource = mp3.file ?? wav.file;
  const filename = useOutputFilename(
    tags,
    nameSource ? splitFilename(nameSource.name).base : 'output',
  );

  const submit = () => {
    const { file } = wav;
    if (!file) {
      job.showError('Please choose a WAV file.');
      return;
    }
    job.run(async (batchJob) => ({
      result: await convertWavToMp3(
        file,
        mp3.file,
        tags,
        `${filename.name}.mp3`,
        cover,
        batchJob,
      ),
      status: 'WAV retagged into 320kbps MP3 with metadata. Ready to download.',
    }));
  };

  return (
    <>
      <Section title="Choose audio files">
        <p className="hint">
          Outputs a 320kbps MP3. Optionally import tags and art from an MP3.
        </p>
        <div className="convert-files-grid">
          <FileDropzone
            label="Select WAV source audio"
            files={wav.file ? [wav.file] : []}
            kind="wav"
            small
            cta="WAV file (source audio)"
            hint="The audio to convert"
            onFiles={([file]) => {
              if (!file) return;
              job.clear();
              filename.setCustomName(null);
              wav.select(file);
            }}
            onReject={job.showError}
          />
          <FileDropzone
            label="Select MP3 for metadata"
            files={mp3.file ? [mp3.file] : []}
            kind="mp3"
            small
            cta="MP3 file (optional)"
            hint="Import tags & artwork from"
            onFiles={([file]) => {
              if (!file) return;
              job.clear();
              filename.setCustomName(null);
              mp3.select(file);
            }}
            onReject={job.showError}
          />
        </div>
        <div className="metadata-import-panels-grid">
          <MetadataImportPanel
            title="From WAV file"
            fields={TAG_FIELDS}
            source={wav}
            onImport={(imported) =>
              setTags((prev) => ({ ...prev, ...imported }))
            }
          />
          <MetadataImportPanel
            title="From MP3 source file"
            fields={[...TAG_FIELDS, 'cover']}
            source={mp3}
            onImport={(imported, importedCover) => {
              setTags((prev) => ({ ...prev, ...imported }));
              if (importedCover) setCover(importedCover);
            }}
          />
        </div>
      </Section>

      <Section
        title={
          <>
            Edit metadata
            {loading && <span className="loading-text"> (loading...)</span>}
          </>
        }
      >
        <div className="retag-metadata-layout">
          <CoverArtPicker cover={cover} onChange={setCover} />
          <MetadataFields
            fields={TAG_FIELDS}
            entries={[tags]}
            onChange={(field, value) =>
              setTags((prev) => ({ ...prev, [field]: value }))
            }
          />
        </div>
        <p className="hint">
          Import metadata from the WAV or MP3 source files above, or edit
          manually before converting.
        </p>
      </Section>

      <OutputFilenameSection filename={filename} extension="mp3" />

      <ActionsSection
        job={job}
        submitLabel="Convert to MP3"
        disabled={loading}
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
