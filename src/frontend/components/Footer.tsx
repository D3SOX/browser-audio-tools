export function Footer() {
  return (
    <footer className="card-footer">
      <p className="footer-hint">
        Runs entirely in your browser via{' '}
        <a
          href="https://github.com/ffmpegwasm/ffmpeg.wasm"
          target="_blank"
          rel="noreferrer"
        >
          ffmpeg.wasm
        </a>{' '}
        and{' '}
        <a
          href="https://github.com/CharlesWiltgen/TagLib-Wasm"
          target="_blank"
          rel="noreferrer"
        >
          TagLib-Wasm
        </a>
        . Files never leave your device.
      </p>
      <p className="footer-hint footer-hint--spaced">
        Need broader file conversions? Try{' '}
        <a href="https://vert.sh/" target="_blank" rel="noreferrer">
          VERT
        </a>{' '}
        (open source) — this site focuses on niche audio workflows.
      </p>
      <p className="footer-hint footer-hint--spaced">
        Need more browser-based tools? Try{' '}
        <a href="https://browserytools.com/" target="_blank" rel="noreferrer">
          BrowseryTools
        </a>{' '}
        (open source) — a collection of browser-based tools for various
        purposes.
      </p>
    </footer>
  );
}
