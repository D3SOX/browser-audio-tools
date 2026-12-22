import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';

const SAMPLE_RATE = 44100;

/** A mono 16-bit WAV with 1 s of tone, 1 s of silence, and 1 s of tone. */
function createWav(): Buffer {
  const count = SAMPLE_RATE * 3;
  const wav = Buffer.alloc(44 + count * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + count * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // channels
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    const second = Math.floor(i / SAMPLE_RATE);
    const sample = Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * 440) * 8000;
    wav.writeInt16LE(second === 1 ? 0 : Math.round(sample), 44 + i * 2);
  }
  return wav;
}

const visible = (page: Page, selector: string) =>
  page.locator(selector).filter({ visible: true });

async function chooseFile(page: Page) {
  const chooser = page.waitForEvent('filechooser');
  await visible(page, '.file-dropzone').first().click();
  await (await chooser).setFiles({
    name: 'tone.wav',
    mimeType: 'audio/wav',
    buffer: createWav(),
  });
}

async function run(page: Page, button: string) {
  await page.getByRole('button', { name: button, exact: true }).click();
  const link = visible(page, '.download-link');
  await expect(link).toBeVisible();
  const download = page.waitForEvent('download');
  await link.click();
  const file = await download;
  return {
    name: file.suggestedFilename(),
    data: await readFile(await file.path()),
  };
}

test('converts with the multi-threaded core', async ({ page }) => {
  const messages: string[] = [];
  page.on('console', (message) => messages.push(message.text()));
  await page.goto('/convert');
  await chooseFile(page);

  const { name, data } = await run(page, 'Convert to MP3');
  expect(name).toBe('tone.mp3');
  expect(data.subarray(0, 3).toString()).toBe('ID3');
  expect(data.length).toBeGreaterThan(50_000);
  expect(messages).toContain('[ffmpeg] using the multi-threaded core');
});

test('refreshing shows the latest version', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can mock its requests');
  await page.goto('/split');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();

  await context.route('**/split', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/<title>.*?</, '<title>New<');
    await route.fulfill({ response, body });
  });
  await page.reload();
  await expect(page).toHaveTitle('New');
});

test('works offline after the first use', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Playwright blocks its service worker');
  await page.goto('/split');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await chooseFile(page);
  await page.getByRole('button', { name: 'Cut at silences' }).click();
  await expect(visible(page, '.file-list-item')).toHaveCount(2);

  await context.setOffline(true);
  await page.goto('/split');
  await chooseFile(page);
  await page.getByRole('button', { name: 'Cut at silences' }).click();
  await expect(visible(page, '.file-list-item')).toHaveCount(2);

  const { name, data } = await run(page, 'Split file');
  expect(name).toBe('tone_split.zip');
  expect(data.toString('latin1')).toContain('tone_02.wav');
});
