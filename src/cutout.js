import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BotError } from './errors.js';

const execFileAsync = promisify(execFile);
const SCRIPT_PATH = join(dirname(fileURLToPath(import.meta.url)), 'cutout.py');
const NO_SUBJECT_EXIT_CODE = 3;

/**
 * Remove the background of a photo with rembg (separate Python process) and
 * return a transparent PNG cropped to the subject.
 * @param {Buffer} imageBuffer
 * @param {{ python: string, model: string }} options
 * @returns {Promise<Buffer>}
 */
export async function removeBackground(imageBuffer, { python, model }) {
  const workDir = await mkdtemp(join(tmpdir(), 'wsb-cut-'));
  const inputPath = join(workDir, 'input');
  const outputPath = join(workDir, 'output.png');
  try {
    await writeFile(inputPath, imageBuffer);
    await execFileAsync(python, [SCRIPT_PATH, inputPath, outputPath, model], {
      timeout: 120_000,
      // One thread: the container only gets half a CPU core anyway.
      env: { ...process.env, OMP_NUM_THREADS: '1' },
    });
    return await readFile(outputPath);
  } catch (err) {
    if (err.code === NO_SUBJECT_EXIT_CODE) {
      throw new BotError('Fotoğrafta kesilecek bir şey bulamadım 🤔');
    }
    console.error('[StickerBot] Arka plan silme başarısız:', err.stderr || err.message);
    throw new BotError('Arka planı silemedim 😕 Başka bir fotoğrafla dener misin?');
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
