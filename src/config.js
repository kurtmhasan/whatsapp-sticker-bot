import 'dotenv/config';

/**
 * Parse a comma-separated environment variable into a trimmed string array.
 * @param {string | undefined} raw
 * @returns {string[]}
 */
function parseCsvList(raw) {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = {
  packName: process.env.STICKER_PACK_NAME || 'dcss-stickers',
  author: process.env.STICKER_AUTHOR || 'dcss',
  allowedGroupJids: parseCsvList(process.env.ALLOWED_GROUP_JIDS),
  allowedGroupNames: parseCsvList(process.env.ALLOWED_GROUP_NAMES),
  allowedUserJids: parseCsvList(process.env.ALLOWED_USER_JIDS),
  maxVideoSeconds: Math.max(1, Number(process.env.MAX_VIDEO_SECONDS) || 8),
  ytdlpPath: process.env.YTDLP_PATH || 'yt-dlp',
  maxInputMb: Math.max(1, Number(process.env.MAX_INPUT_MB) || 30),
  pairingPhone: (process.env.PAIRING_PHONE || '').replace(/\D/g, ''),
  cutoutEnabled: (process.env.CUTOUT_ENABLED || 'true').toLowerCase() !== 'false',
  cutoutModel: process.env.CUTOUT_MODEL || 'u2net_human_seg',
  cutoutPython: process.env.CUTOUT_PYTHON || '.venv/bin/python',
};
