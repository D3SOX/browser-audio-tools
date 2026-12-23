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

async function chooseFiles(page: Page, ...names: string[]) {
  const chooser = page.waitForEvent('filechooser');
  await visible(page, '.file-dropzone').first().click();
  await (await chooser).setFiles(
    names.map((name) => ({
      name,
      mimeType: 'audio/wav',
      buffer: createWav(),
    })),
  );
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

test('converts and tags a file', async ({ page }) => {
  await page.goto('/convert');
  await chooseFiles(page, 'tone.wav');
  await page.getByText('Change tags or cover art').click();
  await page.getByLabel('Title').filter({ visible: true }).fill('My title');

  const { name, data } = await run(page, 'Convert to MP3');
  expect(name).toBe('tone.mp3');
  expect(data.subarray(0, 3).toString()).toBe('ID3');
  expect(data.length).toBeGreaterThan(50_000);

  await page.goto('/retag');
  const chooser = page.waitForEvent('filechooser');
  await visible(page, '.file-dropzone').first().click();
  await (await chooser).setFiles({
    name,
    mimeType: 'audio/mpeg',
    buffer: data,
  });
  await expect(page.getByLabel('Title').filter({ visible: true })).toHaveValue(
    'My title',
  );
});

test('converts several files at once', async ({ page }) => {
  await page.goto('/convert');
  await chooseFiles(page, 'a.wav', 'b.wav', 'c.wav', 'a.wav');
  const { name, data } = await run(page, 'Convert to MP3');
  expect(name).toBe('converted_mp3.zip');
  for (const file of ['a.mp3', 'b.mp3', 'c.mp3', 'a_1.mp3']) {
    expect(data.toString('latin1')).toContain(file);
  }
});

test('opens files that other apps share', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'Playwright blocks its service worker');
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  // What Android sends for the share target in the manifest
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<form action="/share" method="post" enctype="multipart/form-data"><input type="file" name="files" multiple></form>',
    );
  });
  const names = ['Vidéo & 2.wav', 'a.wav', '1.wav'];
  await page.locator('form input').setInputFiles(
    names.map((name) => ({
      name,
      mimeType: 'audio/wav',
      buffer: createWav(),
    })),
  );
  await page.locator('form').evaluate((form: HTMLFormElement) => form.submit());
  await expect(visible(page, '.file-list-name')).toHaveText(names);
  expect(new URL(page.url()).search).toBe('');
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
  await chooseFiles(page, 'tone.wav');
  await page.getByRole('button', { name: 'Cut at silences' }).click();
  await expect(visible(page, '.part-list-item')).toHaveCount(2);

  await context.setOffline(true);
  await page.goto('/split');
  await chooseFiles(page, 'tone.wav');
  await page.getByRole('button', { name: 'Cut at silences' }).click();
  await expect(visible(page, '.part-list-item')).toHaveCount(2);

  const { name, data } = await run(page, 'Split file');
  expect(name).toBe('tone_split.zip');
  expect(data.toString('latin1')).toContain('tone_02.wav');
});
