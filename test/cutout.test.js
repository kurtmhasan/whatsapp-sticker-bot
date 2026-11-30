import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import webp from 'node-webpmux';
import { detectMediaInput, getQuotedMessage, isCutCommand } from '../src/bot.js';
import { removeBackground } from '../src/cutout.js';
import { BotError } from '../src/errors.js';
import { convertToSticker } from '../src/stickerConverter.js';

const execFileAsync = promisify(execFile);
const PYTHON = '.venv/bin/python';
const hasRembg = existsSync(PYTHON);
const MODEL = process.env.CUTOUT_MODEL || 'u2net_human_seg';

test('isCutCommand only matches a leading !kes', () => {
  assert.equal(isCutCommand('!kes'), true);
  assert.equal(isCutCommand('!KES lütfen'), true);
  assert.equal(isCutCommand('!kesme'), false);
  assert.equal(isCutCommand('bunu !kes'), false);
  assert.equal(isCutCommand(''), false);
});

test('video and GIF are detected as animated (so !kes refuses them)', () => {
  assert.equal(detectMediaInput({ videoMessage: {} }, '!kes').isAnimated, true);
  assert.equal(
    detectMediaInput({ documentMessage: { mimetype: 'image/gif' } }, '!kes').isAnimated,
    true,
  );
  assert.equal(detectMediaInput({ imageMessage: {} }, '!kes').isAnimated, false);
});

test('getQuotedMessage builds a downloadable message from a reply', () => {
  const msg = { key: { remoteJid: '123@g.us', id: 'REPLY' } };
  const content = {
    extendedTextMessage: {
      text: '!kes',
      contextInfo: {
        stanzaId: 'PHOTO',
        participant: '905551112233@s.whatsapp.net',
        quotedMessage: { imageMessage: { mimetype: 'image/jpeg' } },
      },
    },
  };
  const quoted = getQuotedMessage(msg, content);
  assert.equal(quoted.key.id, 'PHOTO');
  assert.equal(quoted.key.remoteJid, '123@g.us');
  assert.ok(quoted.message.imageMessage);
  assert.equal(getQuotedMessage(msg, { conversation: '!kes' }), null);
});

test('removeBackground cuts out a person and makes a valid sticker', { skip: !hasRembg }, async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'wsb-test-cut-'));
  try {
    const photo = join(workDir, 'astronaut.jpg');
    await execFileAsync(PYTHON, [
      '-c',
      `from skimage import data; from PIL import Image; Image.fromarray(data.astronaut()).save(${JSON.stringify(photo)})`,
    ]);
    const png = await removeBackground(await readFile(photo), { python: PYTHON, model: MODEL });
    const { stdout } = await execFileAsync(PYTHON, [
      '-c',
      'import sys; from PIL import Image; im = Image.open(sys.argv[1]); print(im.mode, im.getchannel("A").getextrema()[0])',
      await (async () => {
        const p = join(workDir, 'cut.png');
        await (await import('node:fs/promises')).writeFile(p, png);
        return p;
      })(),
    ]);
    const [mode, minAlpha] = stdout.trim().split(' ');
    assert.equal(mode, 'RGBA');
    assert.equal(Number(minAlpha), 0, 'background should be fully transparent somewhere');

    const sticker = await convertToSticker(png, { isAnimated: false, ext: 'png' });
    assert.ok(sticker.length <= 100 * 1024, `sticker too big: ${sticker.length}`);
    const img = new webp.Image();
    await img.load(sticker);
    assert.equal(img.width, 512);
    assert.equal(img.height, 512);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('removeBackground reports a friendly error when nothing can be cut', { skip: !hasRembg }, async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'wsb-test-cut-'));
  try {
    const blank = join(workDir, 'blank.png');
    await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=white:s=400x400:d=1', '-frames:v', '1', blank]);
    await assert.rejects(
      removeBackground(await readFile(blank), { python: PYTHON, model: MODEL }),
      (err) => err instanceof BotError && /bulamadım/.test(err.userMessage),
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
