import { startBot } from './bot.js';

startBot().catch((err) => {
  console.error('[StickerBot] Başlatılamadı:', err);
  process.exit(1);
});
