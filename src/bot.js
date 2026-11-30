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
import { createJobQueue } from './queue.js';
import { extractXStatusUrl, fetchMediaFromX } from './xExtractor.js';

const logger = pino({ level: 'warn' });
const groupSubjectCache = new Map();
// One queue for every linked number: a second number never adds parallel load.
const jobQueue = createJobQueue({ maxPerUser: config.maxPendingPerUser });

/** Log prefix; names the number only when more than one is linked. */
function tag(account) {
  return config.accounts.length > 1 ? `[StickerBot:${account.name}]` : '[StickerBot]';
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
 * Check whether a chat JID is authorized to use the bot on this number.
 * @param {ReturnType<typeof makeWASocket>} sock
 * @param {string} remoteJid
 * @param {(typeof config.accounts)[number]} account
 * @returns {Promise<boolean>}
 */
async function isAuthorizedChat(sock, remoteJid, account) {
  if (!remoteJid || remoteJid === 'status@broadcast') return false;

  if (remoteJid.endsWith('@g.us')) {
    if (account.allowedGroupJids.includes(remoteJid)) return true;
    if (account.allowedGroupNames.length > 0) {
      const subject = await getGroupSubject(sock, remoteJid);
      return account.allowedGroupNames.includes(subject);
    }
    return false;
  }

  return account.allowedUserJids.includes(remoteJid);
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
 * @param {(typeof config.accounts)[number]} account
 */
async function handleMessage(sock, msg, account) {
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
      `${tag(account)} Komut alındı: ${text.split(/\s/)[0].toLowerCase()} sohbet=${remoteJid} benden=${Boolean(msg.key.fromMe)}`,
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
        text: `Grup: "${subject}"\nJID: ${remoteJid}\n\nBunu .env dosyasındaki ${account.envPrefix}ALLOWED_GROUP_JIDS satırına yapıştır.`,
      },
      { quoted: msg },
    );
    return;
  }

  const authorized = await isAuthorizedChat(sock, remoteJid, account);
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

  // Count per person: in groups the participant, in private chats the chat itself.
  const sender = `${account.name}:${msg.key.fromMe ? 'me' : msg.key.participant || remoteJid}`;
  // The job waits until ⏳ is sent, so ⏳ can never arrive after ⚙️ and hide it.
  let markAcked;
  const acked = new Promise((resolve) => {
    markAcked = resolve;
  });
  const job = jobQueue.add(sender, async () => {
    await acked;
    await react(sock, remoteJid, msg.key, '⚙️');
    return processMedia(sock, msg, remoteJid, mediaSpec, maxBytes, { cut, sourceMsg });
  });
  if (!job.accepted) {
    await sock.sendMessage(
      remoteJid,
      { text: `Sırada zaten ${job.userPending} işin var, onlar bitince tekrar gönder 🙏` },
      { quoted: msg },
    );
    return;
  }

  // Don't await the job itself: the next messages must be counted right away
  // so their queue position is correct.
  job.done.catch((err) => console.error('[StickerBot] Kuyruk işi başarısız:', err));
  try {
    await react(sock, remoteJid, msg.key, '⏳');
  } finally {
    markAcked();
  }
  if (job.ahead > 0) {
    await sock.sendMessage(
      remoteJid,
      { text: `⏳ Sıradasın: ${job.ahead + 1}. (önünde ${job.ahead} iş var)` },
      { quoted: msg },
    );
  }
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
 * Reconnect after a short delay; if starting fails (e.g. no internet), keep
 * retrying instead of crashing the process and taking the other numbers down.
 * @param {(typeof config.accounts)[number]} account
 * @param {number} delayMs
 */
function scheduleRestart(account, delayMs) {
  setTimeout(() => {
    startBot(account).catch((err) => {
      console.error(`${tag(account)} Yeniden bağlanamadı, 30 sn sonra tekrar denenecek:`, err.message);
      scheduleRestart(account, 30_000);
    });
  }, delayMs);
}

/**
 * Start the WhatsApp socket client for one linked number, with auto-reconnect.
 * @param {(typeof config.accounts)[number]} account
 */
export async function startBot(account) {
  const { state, saveCreds } = await useMultiFileAuthState(account.authDir);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    logger,
    auth: state,
    printQRInTerminal: false,
  });

  sock.ev.on('creds.update', saveCreds);

  // Optional: link with an 8-character code instead of scanning a QR.
  if (account.pairingPhone && !sock.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(account.pairingPhone);
        console.log(
          `\n${tag(account)} Eşleştirme kodu: ${code}\nWhatsApp > Bağlı cihazlar > Cihaz bağla > "Bunun yerine telefon numarasıyla bağla" ve bu kodu gir.`,
        );
      } catch (err) {
        console.error(`${tag(account)} Eşleştirme kodu alınamadı:`, err.message);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr && !account.pairingPhone) {
      console.log(`\n${tag(account)} WhatsApp > Bağlı cihazlar > Cihaz bağla ile bu QR kodu okut:`);
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.warn(
        `${tag(account)} Bağlantı kapandı (kod=${statusCode}). Yeniden bağlanılacak mı: ${shouldReconnect}`,
      );
      if (shouldReconnect) {
        scheduleRestart(account, 3000);
      }
    } else if (connection === 'open') {
      console.log(`${tag(account)} WhatsApp'a bağlandı.`);
      if (account.allowedGroupJids.length === 0 && account.allowedGroupNames.length === 0) {
        console.log(
          `${tag(account)} Henüz grup ayarlanmadı. Bu numaranın telefonundan gruba "!id" yaz, gelen JID'yi .env dosyasındaki ${account.envPrefix}ALLOWED_GROUP_JIDS satırına ekle.`,
        );
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        await handleMessage(sock, msg, account);
      } catch (err) {
        console.error(`${tag(account)} Mesaj işlenemedi:`, err);
      }
    }
  });
}
