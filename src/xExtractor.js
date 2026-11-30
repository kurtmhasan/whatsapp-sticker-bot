import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { BotError } from './errors.js';

const execFileAsync = promisify(execFile);

const X_URL_REGEX =
  /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com)\/([A-Za-z0-9_]+)\/status\/(\d+)/i;

/**
 * Extract the first X/Twitter status URL and its user/statusId from text.
 * @param {string} text
 * @returns {{ url: string, user: string, statusId: string } | null}
 */
export function extractXStatusUrl(text) {
  if (!text) return null;
  const match = text.match(X_URL_REGEX);
  if (!match) return null;
  return {
    url: match[0],
    user: match[1],
    statusId: match[2],
  };
}

/**
 * Download a binary resource into a Buffer.
 * @param {string} url
 * @returns {Promise<Buffer>}
 */
async function downloadBuffer(url, maxBytes) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'whatsapp-sticker-bot/1.0' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while downloading ${url}`);
  }
  const declared = Number(res.headers.get('content-length') || 0);
  if (maxBytes && declared > maxBytes) {
    throw new BotError('Bu medya çok büyük, çıkartma yapamıyorum.');
  }
  const arrayBuf = await res.arrayBuffer();
  if (maxBytes && arrayBuf.byteLength > maxBytes) {
    throw new BotError('Bu medya çok büyük, çıkartma yapamıyorum.');
  }
  return Buffer.from(arrayBuf);
}

/**
 * Download video from an X/Twitter URL using yt-dlp as fallback.
 * @param {string} url
 * @param {string} ytdlpPath
 * @returns {Promise<Array<{ kind: 'video', buffer: Buffer, ext: string }>>}
 */
async function downloadWithYtDlp(url, ytdlpPath, maxBytes) {
  const workDir = await mkdtemp(join(tmpdir(), 'wsb-ytdlp-'));
  const outputTemplate = join(workDir, 'media.%(ext)s');
  try {
    await execFileAsync(ytdlpPath, [
      '--no-playlist',
      '--max-filesize',
      String(maxBytes || 30 * 1024 * 1024),
      '-f',
      'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
      '--merge-output-format',
      'mp4',
      '-o',
      outputTemplate,
      url,
    ], { timeout: 120_000 });
    const filePath = join(workDir, 'media.mp4');
    const buffer = await readFile(filePath);
    return [{ kind: 'video', buffer, ext: 'mp4' }];
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Fetch image(s) or video/GIF from an X/Twitter status URL.
 * Uses fxtwitter JSON API first and falls back to yt-dlp for videos.
 * @param {string} textOrUrl
 * @param {{ ytdlpPath?: string }} [options]
 * @returns {Promise<Array<{ kind: 'image' | 'video', buffer: Buffer, ext: string }>>}
 */
export async function fetchMediaFromX(textOrUrl, options = {}) {
  const parsed = extractXStatusUrl(textOrUrl);
  if (!parsed) {
    throw new BotError('Geçerli bir X/Twitter linki bulamadım.');
  }

  const ytdlpPath = options.ytdlpPath || 'yt-dlp';
  const maxBytes = options.maxBytes;
  const apiUrl = `https://api.fxtwitter.com/${parsed.user}/status/${parsed.statusId}`;

  try {
    const res = await fetch(apiUrl, {
      headers: { 'User-Agent': 'whatsapp-sticker-bot/1.0' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.ok) {
      const data = await res.json();
      const mediaAll = data?.tweet?.media?.all || [];
      if (mediaAll.length > 0) {
        const results = [];
        for (const item of mediaAll) {
          if (item.type === 'photo' && item.url) {
            const buffer = await downloadBuffer(item.url, maxBytes);
            results.push({ kind: 'image', buffer, ext: 'jpg' });
          } else if ((item.type === 'video' || item.type === 'gif') && item.url) {
            const buffer = await downloadBuffer(item.url, maxBytes);
            results.push({ kind: 'video', buffer, ext: 'mp4' });
          }
        }
        if (results.length > 0) {
          return results;
        }
      }
    }
  } catch (err) {
    if (err instanceof BotError) throw err;
    // Otherwise fall through to yt-dlp fallback
  }

  try {
    return await downloadWithYtDlp(parsed.url, ytdlpPath, maxBytes);
  } catch (err) {
    console.error('[StickerBot] yt-dlp failed:', err.message);
    throw new BotError(
      'Bu gönderiden medya indiremedim. Gönderi gizli/silinmiş olabilir ya da içinde video/GIF/fotoğraf yok.',
    );
  }
}
