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

const MAIN_AUTH_DIR = 'auth_info';
const ACCOUNT_NAME_REGEX = /^[a-z0-9_-]+$/i;

/**
 * WhatsApp numbers the bot runs on. The main one uses the plain variables
 * (ALLOWED_GROUP_JIDS, PAIRING_PHONE, ...); every name in EXTRA_ACCOUNTS uses
 * the same variables with its name as prefix (e.g. ARKADAS_ALLOWED_GROUP_JIDS)
 * and keeps its session in auth_info/<name>/. All numbers share one process and
 * one job queue, so adding a number never adds CPU/RAM load on the server.
 * @param {Record<string, string | undefined>} env
 */
export function buildAccounts(env) {
  const fromEnv = (name, prefix, authDir) => ({
    name,
    envPrefix: prefix,
    authDir,
    allowedGroupJids: parseCsvList(env[`${prefix}ALLOWED_GROUP_JIDS`]),
    allowedGroupNames: parseCsvList(env[`${prefix}ALLOWED_GROUP_NAMES`]),
    allowedUserJids: parseCsvList(env[`${prefix}ALLOWED_USER_JIDS`]),
    pairingPhone: (env[`${prefix}PAIRING_PHONE`] || '').replace(/\D/g, ''),
  });

  const accounts = [fromEnv('ana', '', MAIN_AUTH_DIR)];
  for (const name of parseCsvList(env.EXTRA_ACCOUNTS)) {
    const lower = name.toLowerCase();
    if (!ACCOUNT_NAME_REGEX.test(name) || lower === 'ana') {
      throw new Error(
        `EXTRA_ACCOUNTS içinde geçersiz isim: "${name}" (sadece harf, rakam, - ve _; "ana" olamaz)`,
      );
    }
    const prefix = `${name.toUpperCase().replace(/-/g, '_')}_`;
    if (accounts.some((acc) => acc.envPrefix === prefix)) continue;
    accounts.push(fromEnv(lower, prefix, `${MAIN_AUTH_DIR}/${lower}`));
  }
  return accounts;
}

export const config = {
  packName: process.env.STICKER_PACK_NAME || 'dcss-stickers',
  author: process.env.STICKER_AUTHOR || 'dcss',
  maxVideoSeconds: Math.max(1, Number(process.env.MAX_VIDEO_SECONDS) || 8),
  ytdlpPath: process.env.YTDLP_PATH || 'yt-dlp',
  maxInputMb: Math.max(1, Number(process.env.MAX_INPUT_MB) || 30),
  maxPendingPerUser: Math.max(1, Number(process.env.MAX_PENDING_PER_USER) || 3),
  accounts: buildAccounts(process.env),
  cutoutEnabled: (process.env.CUTOUT_ENABLED || 'true').toLowerCase() !== 'false',
  cutoutModel: process.env.CUTOUT_MODEL || 'u2net_human_seg',
  cutoutPython: process.env.CUTOUT_PYTHON || '.venv/bin/python',
};
