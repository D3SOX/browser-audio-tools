// Updates the pinned FFmpeg core and its integrity hashes to the latest release.
// Prints the new version, or nothing if there is no update.

const SOURCE = `${import.meta.dir}/../src/lib/audioProcessor.ts`;
// Matches the Dependabot cooldown
const MIN_AGE_DAYS = 7;

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function getIntegrity(url: string): Promise<string> {
  const data = await (await fetchOk(url)).arrayBuffer();
  const hash = new Bun.CryptoHasher('sha384').update(data).digest('base64');
  return `sha384-${hash}`;
}

let source = await Bun.file(SOURCE).text();
const current = source.match(/CORE_VERSION = '([^']+)'/)?.[1];
if (!current) throw new Error('CORE_VERSION not found');

const { 'dist-tags': tags, time } = (await (
  await fetchOk('https://registry.npmjs.org/@ffmpeg/core')
).json()) as { 'dist-tags': { latest: string }; time: Record<string, string> };
const { latest } = tags;
const ageInDays = (Date.now() - Date.parse(time[latest] ?? '')) / 86_400_000;

if (Bun.semver.order(latest, current) > 0 && ageInDays >= MIN_AGE_DAYS) {
  source = source.replace(
    `CORE_VERSION = '${current}'`,
    `CORE_VERSION = '${latest}'`,
  );
  for (const name of ['core-mt', 'core']) {
    // The hashes follow the URL of their package.
    const pattern = new RegExp(
      `(/@ffmpeg/${name}@[^\\n]+\\n\\s+js: ')[^']+(',\\n\\s+wasm: ')[^']+`,
    );
    if (!pattern.test(source)) throw new Error(`Hashes of ${name} not found`);
    const baseURL = `https://cdn.jsdelivr.net/npm/@ffmpeg/${name}@${latest}/dist/esm`;
    const js = await getIntegrity(`${baseURL}/ffmpeg-core.js`);
    const wasm = await getIntegrity(`${baseURL}/ffmpeg-core.wasm`);
    source = source.replace(
      pattern,
      (_, beforeJs: string, beforeWasm: string) =>
        beforeJs + js + beforeWasm + wasm,
    );
  }
  await Bun.write(SOURCE, source);
  console.log(latest);
}
