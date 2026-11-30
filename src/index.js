import { config } from './config.js';
import { startBot } from './bot.js';

// Every linked number runs in this one process and shares one job queue.
for (const account of config.accounts) {
  startBot(account).catch((err) => {
    console.error(`[StickerBot:${account.name}] Başlatılamadı:`, err);
    process.exit(1);
  });
}
