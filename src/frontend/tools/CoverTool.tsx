import { useState } from 'react';
import { extractCover, processFiles } from '../api';
import { ActionsSection } from '../components/ActionsSection';
import { FileDropzone } from '../components/FileDropzone';
import { FileList } from '../components/FileList';
import { Section } from '../components/Section';
import { useJob } from '../hooks/useJob';
import type { ToolProps } from '../types';

export function CoverTool({ onReset }: ToolProps) {
  const [files, setFiles] = useState<File[]>([]);
  const job = useJob();

  const submit = () => {
    if (files.length === 0) {
      job.showError('Please choose an audio file.');
      return;
    }
    job.run(async (batchJob) => {
      const result = await processFiles(
        files,
        'covers.zip',
        extractCover,
        batchJob,
      );
      return {
        result,
        status:
          files.length === 1
            ? 'Cover extracted. Ready to download.'
            : `Extracted covers from ${result.files.length} of ${files.length} files. Ready to download ZIP.`,
      };
    });
  };

  return (
    <>
      <Section title="Choose audio files">
        <FileDropzone
          label="Select audio files with cover art"
          files={files}
          multiple
          onFiles={(nextFiles) => {
            setFiles(nextFiles);
            job.clear();
          }}
          onReject={job.showError}
        />
        <FileList files={files} />
        <p className="hint">
          We will extract the embedded cover (JPEG or PNG) if present.
        </p>
      </Section>

      <ActionsSection
        job={job}
        submitLabel="Extract cover"
        onSubmit={submit}
        onReset={onReset}
      />
    </>
  );
}
