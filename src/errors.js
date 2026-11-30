/**
 * An error whose message is safe to show to chat users (Turkish).
 */
export class BotError extends Error {
  /** @param {string} userMessage */
  constructor(userMessage) {
    super(userMessage);
    this.name = 'BotError';
    this.userMessage = userMessage;
  }
}
