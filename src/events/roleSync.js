import { Events } from 'discord.js';
import { refreshPanelForGuild } from '../services/panelService.js';

/**
 * @param {any} role
 * @returns {string|null}
 */
function guildIdOfRole(role) {
  return typeof role?.guild?.id === 'string' ? role.guild.id : null;
}

/**
 * Ignora cargos que nunca podem ser tópicos (base, moderação, @everyone, gerenciados).
 * @param {any} role
 * @param {{ guildId: string, memberRoleId: string, moderatorRoleId: string }} config
 */
function isIgnoredRole(role, config) {
  const id = typeof role?.id === 'string' ? role.id : null;
  if (!id) return false;
  if (id === config.guildId || id === config.memberRoleId || id === config.moderatorRoleId) return true;
  if (role?.managed === true) return true;
  return false;
}

/**
 * @param {any} client
 * @param {{ guildId: string, memberRoleId: string, moderatorRoleId: string }} config
 * @param {any} [logger]
 */
export function registerRoleSync(client, config, logger = console) {
  client.on(Events.GuildRoleDelete, async (/** @type {any} */ role) => {
    try {
      if (guildIdOfRole(role) !== config.guildId) return;
      if (isIgnoredRole(role, config)) return;
      await refreshPanelForGuild({ guild: role.guild, config, logger });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'erro_desconhecido';
      logger.error?.(`[roleSync] Falha ao atualizar painel após exclusão de cargo: ${msg}`);
    }
  });

  client.on(Events.GuildRoleUpdate, async (/** @type {any} */ oldRole, /** @type {any} */ newRole) => {
    try {
      const guildId = guildIdOfRole(newRole) ?? guildIdOfRole(oldRole);
      if (guildId !== config.guildId) return;
      const oldName = typeof oldRole?.name === 'string' ? oldRole.name : null;
      const newName = typeof newRole?.name === 'string' ? newRole.name : null;
      if (oldName === newName) return;
      if (isIgnoredRole(newRole, config) || isIgnoredRole(oldRole, config)) return;
      const guild = newRole?.guild ?? oldRole?.guild;
      await refreshPanelForGuild({ guild, config, logger });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'erro_desconhecido';
      logger.error?.(`[roleSync] Falha ao atualizar painel após renomeação de cargo: ${msg}`);
    }
  });
}