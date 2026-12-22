import type { Operation } from '../types';

type OperationPickerProps = {
  operation: Operation;
  onChange: (operation: Operation) => void;
};

export function OperationPicker({ operation, onChange }: OperationPickerProps) {
  return (
    <section className="section">
      <h2 className="section-title">
        <span className="step-number">1</span>
        Pick an operation
      </h2>
      <div className="radio-group">
        <label
          className={`radio-card ${operation === 'convert' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="convert"
            checked={operation === 'convert'}
            onChange={() => onChange('convert')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Convert audio</title>
              <path d="M3.3 10.5a8.85 8.85 0 0 1 16.2-3" />
              <path d="M20 3v4.5h-4.5" />
              <path d="M20.7 13.5a8.85 8.85 0 0 1-16.2 3" />
              <path d="M4 21v-4.5h4.5" />
              <path d="M9 11v2" />
              <path d="M12 9v6" />
              <path d="M15 11v2" />
            </svg>
          </div>
          <span className="radio-card-label">Convert Audio</span>
        </label>
        <label
          className={`radio-card ${operation === 'trim' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="trim"
            checked={operation === 'trim'}
            onChange={() => onChange('trim')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Trim audio</title>
              <circle cx="6" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M20 4 8.1 15.9" />
              <path d="M14.5 14.5 20 20" />
              <path d="M8.1 8.1 12 12" />
            </svg>
          </div>
          <span className="radio-card-label">Trim Audio</span>
        </label>
        <label
          className={`radio-card ${operation === 'retag' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="retag"
            checked={operation === 'retag'}
            onChange={() => onChange('retag')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Retag MP3</title>
              <path d="M9.2 19.05 3.6 12.6A2 2 0 0 1 3 11.2V5a2 2 0 0 1 2-2h6.2a2 2 0 0 1 1.4.6L18 9" />
              <path d="M7.5 7.5h.01" />
              <path d="M18.4 12.6a1.7 1.7 0 0 1 2.4 2.4l-5.6 5.6-3.2.8.8-3.2z" />
            </svg>
          </div>
          <span className="radio-card-label">Retag MP3</span>
        </label>
        <label
          className={`radio-card ${operation === 'retag-wav' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="retag-wav"
            checked={operation === 'retag-wav'}
            onChange={() => onChange('retag-wav')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Retag WAV into MP3</title>
              <path d="M19 9.5V7l-5-5H5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h5" />
              <path d="M14 2v5h5" />
              <path d="M7 11.5v5" />
              <path d="M10.25 9.5v5" />
              <path d="M14 13.5h3.3a1 1 0 0 1 .7.3l3.4 3.4a1 1 0 0 1 0 1.4l-2.8 2.8a1 1 0 0 1-1.4 0l-3.4-3.4a1 1 0 0 1-.3-.7v-3.3a.5.5 0 0 1 .5-.5z" />
            </svg>
          </div>
          <span className="radio-card-label">Retag WAV into MP3</span>
        </label>
        <label
          className={`radio-card ${operation === 'noise' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="noise"
            checked={operation === 'noise'}
            onChange={() => onChange('noise')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Noise and track</title>
              <path d="M3 6.5h.01" />
              <path d="M7 4.5h.01" />
              <path d="M5.5 9.5h.01" />
              <path d="M10 7.5h.01" />
              <path d="M3 13h.01" />
              <path d="M8.5 12h.01" />
              <path d="M5.5 16h.01" />
              <path d="M3 19.5h.01" />
              <path d="M8.5 19.5h.01" />
              <circle cx="15" cy="17.5" r="2.5" />
              <path d="M17.5 17.5V5l4 2" />
            </svg>
          </div>
          <span className="radio-card-label">Noise + Track</span>
        </label>
        <label
          className={`radio-card ${operation === 'visualize' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="visualize"
            checked={operation === 'visualize'}
            onChange={() => onChange('visualize')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Visualizer</title>
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <path d="M6 11v2" />
              <path d="M9 9v6" />
              <path d="M12 7.5v9" />
              <path d="M15 10v4" />
              <path d="M18 11v2" />
            </svg>
          </div>
          <span className="radio-card-label">Visualizer</span>
        </label>
        <label
          className={`radio-card ${operation === 'cover' ? 'selected' : ''}`}
        >
          <input
            type="radio"
            name="operation"
            value="cover"
            checked={operation === 'cover'}
            onChange={() => onChange('cover')}
          />
          <div className="radio-card-icon">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <title>Extract cover</title>
              <path d="M11 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6" />
              <circle cx="8.5" cy="8.5" r="1.75" />
              <path d="m3.5 17.5 4.8-4.3a2 2 0 0 1 2.7 0l1.5 1.4" />
              <path d="M18 14.5V21" />
              <path d="m15 18.25 3 3 3-3" />
            </svg>
          </div>
          <span className="radio-card-label">Extract Cover</span>
        </label>
      </div>
    </section>
  );
}
