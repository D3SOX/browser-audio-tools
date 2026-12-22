import { formatSize } from '../utils/formatSize';

export function FileList({ files }: { files: File[] }) {
  if (files.length < 2) return null;
  return (
    <ul className="file-list">
      {files.map((file, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: files can repeat and the list is static
        <li key={i} className="file-list-item">
          <span className="file-list-name">{file.name}</span>
          <span className="file-list-size">{formatSize(file.size)}</span>
        </li>
      ))}
    </ul>
  );
}
