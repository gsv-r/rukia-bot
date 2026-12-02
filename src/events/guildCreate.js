import { Events } from 'discord.js';
import { bootstrapGuild } from '../services/bootstrapGuild.js';

/**
 * @param {any} client
 * @param {{ guildId: string, memberRoleId: string, moderatorRoleId: string }} config
 * @param {any} [logger]
 */
export function registerGuildCreate(client, config, logger = console) {
  client.on(Events.GuildCreate, async (/** @type {any} */ guild) => {
    try {
      await bootstrapGuild({ guild, config, logger });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'erro_desconhecido';
      logger.error?.(`[guildCreate] Falha no bootstrap: ${msg}`);
    }
  });
}
