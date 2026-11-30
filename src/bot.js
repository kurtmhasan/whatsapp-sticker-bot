import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { config } from './config.js';
import { removeBackground } from './cutout.js';
import { convertToSticker } from './stickerConverter.js';
import { BotError } from './errors.js';
import { extractXStatusUrl, fetchMediaFromX } from './xExtractor.js';

const logger = pino({ level: 'warn' });
const groupSubjectCache = new Map();

// Process one conversion at a time: small (often shared) VPSes have a single
// CPU core, so never run several ffmpeg / AI jobs in parallel.
let queue = Promise.resolve();
function enqueue(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

const CUT_COMMAND_REGEX = /^!kes\b/i;
const CUT_PHOTO_ONLY_TEXT = '✂️ !kes sadece fotoğraflarda çalışır (video/GIF olmaz).';

/** True when the message text/caption starts with the !kes command. */
export function isCutCommand(text) {
  return CUT_COMMAND_REGEX.test(text);
}

/**
 * If this message is a reply ("Yanıtla") to another message, return a
 * pseudo message for the quoted one so it can be downloaded like a normal one.
 * @param {import('@whiskeysockets/baileys').proto.IWebMessageInfo} msg
 * @param {import('@whiskeysockets/baileys').proto.IMessage} content
 */
export function getQuotedMessage(msg, content) {
  const ctx = content.extendedTextMessage?.contextInfo;
  if (!ctx?.quotedMessage) return null;
  return {
    key: {
      remoteJid: msg.key.remoteJid,
      id: ctx.stanzaId,
      participant: ctx.participant,
      fromMe: false,
    },
    message: ctx.quotedMessage,
  };
}

/**
 * Size (bytes) WhatsApp declares for an incoming media message, 0 if unknown.
 * @param {import('@whiskeysockets/baileys').proto.IMessage} content
 */
function getDeclaredFileLength(content) {
  const media = content.imageMessage || content.videoMessage || content.documentMessage;
  const len = media?.fileLength;
  return len == null ? 0 : Number(len.toString());
}

/**
 * Unwrap nested ephemeral/view-once message wrappers from Baileys.
 * @param {import('@whiskeysockets/baileys').proto.IMessage | undefined} message
 */
function unwrapMessage(message) {
  let current = message;
  while (current) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else {
      break;
    }
  }
  return current;
}

/**
 * Extract plain text or caption from an unwrapped message.
 * @param {import('@whiskeysockets/baileys').proto.IMessage} content
 * @returns {string}
 */
function extractText(content) {
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    ''
  ).trim();
}

/**
 * Resolve and cache a WhatsApp group's subject name.
 * @param {ReturnType<typeof makeWASocket>} sock
 * @param {string} jid
 * @returns {Promise<string>}
 */
async function getGroupSubject(sock, jid) {
  if (groupSubjectCache.has(jid)) {
    return groupSubjectCache.get(jid);
  }
  try {
    const meta = await sock.groupMetadata(jid);
    const subject = meta?.subject || '';
    groupSubjectCache.set(jid, subject);
    return subject;
  } catch {
    return '';
  }
}

/**
 * Check whether a chat JID is authorized to use the bot.
 * @param {ReturnType<typeof makeWASocket>} sock
 * @param {string} remoteJid
 * @returns {Promise<boolean>}
 */
async function isAuthorizedChat(sock, remoteJid) {
  if (!remoteJid || remoteJid === 'status@broadcast') return false;

  if (remoteJid.endsWith('@g.us')) {
    if (config.allowedGroupJids.includes(remoteJid)) return true;
    if (config.allowedGroupNames.length > 0) {
      const subject = await getGroupSubject(sock, remoteJid);
      return config.allowedGroupNames.includes(subject);
    }
    return false;
  }

  return config.allowedUserJids.includes(remoteJid);
}

/**
 * Send a reaction emoji to a message (best-effort).
 * @param {ReturnType<typeof makeWASocket>} sock
 * @param {string} jid
 * @param {import('@whiskeysockets/baileys').proto.IMessageKey} key
 * @param {string} emoji
 */
async function react(sock, jid, key, emoji) {
  try {
    await sock.sendMessage(jid, { react: { text: emoji, key } });
  } catch {
    // Reactions are non-critical
  }
}

/**
 * Process a single incoming WhatsApp message.
 * @param {ReturnType<typeof makeWASocket>} sock
 * @param {import('@whiskeysockets/baileys').proto.IWebMessageInfo} msg
 */
async function handleMessage(sock, msg) {
  const remoteJid = msg.key?.remoteJid;
  if (!remoteJid || remoteJid === 'status@broadcast') return;

  const content = unwrapMessage(msg.message);
  if (!content) return;

  // Prevent infinite loop on stickers sent by the bot itself
  if (msg.key.fromMe && content.stickerMessage) return;

  const text = extractText(content);

  // Leave a short trace for commands (no message content) to ease debugging.
  if (text.startsWith('!')) {
    console.log(
      `[StickerBot] Komut alındı: ${text.split(/\s/)[0].toLowerCase()} sohbet=${remoteJid} benden=${Boolean(msg.key.fromMe)}`,
    );
  }

  // Setup helper: only the account owner (messages sent from your own phone)
  // can use !id, so nobody can trigger it in other groups.
  // Case-insensitive: Android keyboards often turn "!id" into "!Id".
  if (text.toLowerCase() === '!id' && msg.key.fromMe && remoteJid.endsWith('@g.us')) {
    const subject = await getGroupSubject(sock, remoteJid);
    await sock.sendMessage(
      remoteJid,
      {
        text: `Grup: "${subject}"\nJID: ${remoteJid}\n\nBunu .env dosyasındaki ALLOWED_GROUP_JIDS satırına yapıştır.`,
      },
      { quoted: msg },
    );
    return;
  }

  const authorized = await isAuthorizedChat(sock, remoteJid);
  if (!authorized) return;

  let sourceMsg = msg;
  let sourceContent = content;
  let mediaSpec = detectMediaInput(content, text);
  const cut = config.cutoutEnabled && isCutCommand(text);

  // "!kes" written as a reply to a photo already in the group.
  if (cut && !mediaSpec) {
    const quoted = getQuotedMessage(msg, content);
    const quotedContent = quoted && unwrapMessage(quoted.message);
    if (quotedContent) {
      sourceMsg = { ...quoted, message: quotedContent };
      sourceContent = quotedContent;
      mediaSpec = detectMediaInput(quotedContent, extractText(quotedContent));
    }
  }
  if (!mediaSpec) return;

  // Cutting runs an AI model: photos only, never video/GIF (RAM + nothing to cut).
  if (cut && mediaSpec.type === 'media' && mediaSpec.isAnimated) {
    await sock.sendMessage(remoteJid, { text: CUT_PHOTO_ONLY_TEXT }, { quoted: msg });
    return;
  }

  const maxBytes = config.maxInputMb * 1024 * 1024;
  if (getDeclaredFileLength(sourceContent) > maxBytes) {
    await sock.sendMessage(
      remoteJid,
      { text: `Dosya çok büyük (en fazla ${config.maxInputMb} MB).` },
      { quoted: msg },
    );
    return;
  }

  await react(sock, remoteJid, msg.key, '⏳');
  await enqueue(() =>
    processMedia(sock, msg, remoteJid, mediaSpec, maxBytes, { cut, sourceMsg }),
  );
}

/**
 * Turn a downloaded photo/video into a sticker; with cut=true photos get their
 * background removed first.
 */
async function makeSticker(buffer, { isAnimated, ext, cut }) {
  let input = buffer;
  let inputExt = ext;
  if (cut && !isAnimated) {
    input = await removeBackground(buffer, {
      python: config.cutoutPython,
      model: config.cutoutModel,
    });
    inputExt = 'png';
  }
  return convertToSticker(input, {
    isAnimated,
    ext: inputExt,
    packName: config.packName,
    author: config.author,
    maxVideoSeconds: config.maxVideoSeconds,
  });
}

/**
 * Download/convert the media and reply with the sticker(s).
 */
async function processMedia(sock, msg, remoteJid, mediaSpec, maxBytes, { cut, sourceMsg }) {
  try {
    if (mediaSpec.type === 'x-url') {
      const items = await fetchMediaFromX(mediaSpec.text, {
        ytdlpPath: config.ytdlpPath,
        maxBytes,
      });
      const usable = cut ? items.filter((item) => item.kind === 'image') : items;
      if (usable.length === 0) {
        await react(sock, remoteJid, msg.key, '✂️');
        await sock.sendMessage(remoteJid, { text: CUT_PHOTO_ONLY_TEXT }, { quoted: msg });
        return;
      }
      for (const item of usable) {
        const sticker = await makeSticker(item.buffer, {
          isAnimated: item.kind === 'video',
          ext: item.ext,
          cut,
        });
        await sock.sendMessage(remoteJid, { sticker }, { quoted: msg });
      }
    } else {
      const buffer = await downloadMediaMessage(
        sourceMsg,
        'buffer',
        {},
        { logger, reuploadRequest: sock.updateMediaMessage },
      );
      const sticker = await makeSticker(buffer, {
        isAnimated: mediaSpec.isAnimated,
        ext: mediaSpec.ext,
        cut,
      });
      await sock.sendMessage(remoteJid, { sticker }, { quoted: msg });
    }

    await react(sock, remoteJid, msg.key, '✅');
  } catch (err) {
    console.error('[StickerBot] Error while processing message:', err);
    await react(sock, remoteJid, msg.key, '❌');
    const userMessage =
      err instanceof BotError ? err.userMessage : 'Bunu çıkartmaya çeviremedim 😕';
    await sock.sendMessage(remoteJid, { text: userMessage }, { quoted: msg });
  }
}

/**
 * Determine whether an incoming message contains convertible media or an X link.
 * @param {import('@whiskeysockets/baileys').proto.IMessage} content
 * @param {string} text
 */
export function detectMediaInput(content, text) {
  if (content.imageMessage) {
    return { type: 'media', isAnimated: false, ext: 'jpg' };
  }
  if (content.videoMessage) {
    return { type: 'media', isAnimated: true, ext: 'mp4' };
  }
  if (content.documentMessage) {
    const mime = content.documentMessage.mimetype || '';
    if (mime.startsWith('image/')) {
      const isGif = mime === 'image/gif';
      return { type: 'media', isAnimated: isGif, ext: isGif ? 'gif' : 'png' };
    }
    if (mime.startsWith('video/')) {
      return { type: 'media', isAnimated: true, ext: 'mp4' };
    }
  }
  if (extractXStatusUrl(text)) {
    return { type: 'x-url', text };
  }
  return null;
}

/**
 * Start the WhatsApp socket client with auto-reconnect.
 */
export async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    logger,
    auth: state,
    printQRInTerminal: false,
  });

  sock.ev.on('creds.update', saveCreds);

  // Optional: link with an 8-character code instead of scanning a QR.
  if (config.pairingPhone && !sock.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(config.pairingPhone);
        console.log(
          `\nEşleştirme kodu: ${code}\nWhatsApp > Bağlı cihazlar > Cihaz bağla > "Bunun yerine telefon numarasıyla bağla" ve bu kodu gir.`,
        );
      } catch (err) {
        console.error('[StickerBot] Eşleştirme kodu alınamadı:', err.message);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr && !config.pairingPhone) {
      console.log('\nWhatsApp > Bağlı cihazlar > Cihaz bağla ile bu QR kodu okut:');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.warn(
        `[StickerBot] Bağlantı kapandı (kod=${statusCode}). Yeniden bağlanılacak mı: ${shouldReconnect}`,
      );
      if (shouldReconnect) {
        setTimeout(() => startBot(), 3000);
      }
    } else if (connection === 'open') {
      console.log('[StickerBot] WhatsApp\'a bağlandı.');
      if (
        config.allowedGroupJids.length === 0 &&
        config.allowedGroupNames.length === 0
      ) {
        console.log(
          '[StickerBot] Henüz grup ayarlanmadı. Kendi telefonundan gruba "!id" yaz, gelen JID\'yi .env dosyasına ekle.',
        );
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      await handleMessage(sock, msg);
    }
  });
}
