import { Events } from 'discord.js';
import { bootstrapGuild } from '../services/bootstrapGuild.js';

/**
 * @param {any} client
 * @param {{ guildId: string, memberRoleId: string, moderatorRoleId: string }} config
 * @param {any} [logger]
 */
export function registerReady(client, config, logger = console) {
  client.once(Events.ClientReady, async (/** @type {any} */ readyClient) => {
    try {
      const guild = readyClient.guilds.cache.get(config.guildId) ?? await readyClient.guilds.fetch(config.guildId).catch(() => null);
      if (!guild) {
        logger.warn?.('[ready] Guild configurada não encontrada no cache/fetch.');
        return;
      }
      await bootstrapGuild({ guild, config, logger });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'erro_desconhecido';
      logger.error?.(`[ready] Falha no bootstrap: ${msg}`);
    }
  });
}
