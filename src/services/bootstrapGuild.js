import { ensureServerSetup } from './serverSetup.js';
import { ensurePanel } from './panelService.js';
import { withGuildLock } from './guildLock.js';

/**
 * @param {any} logger
 * @param {'info'|'warn'|'error'} level
 * @param {string} scope
 * @param {string} message
 * @param {any} [meta]
 */
function log(logger, level, scope, message, meta) {
  try {
    const fn = logger?.[level];
    if (typeof fn === 'function') {
      fn(`[${scope}] ${message}`, meta ?? '');
      return;
    }
  } catch {
    // ignore
  }
  const fallback = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
  fallback(`[${level}] [${scope}] ${message}`);
}

/**
 * @param {any} guild
 * @param {string} channelId
 */
async function fetchChannelById(guild, channelId) {
  if (!guild?.channels?.fetch || typeof channelId !== 'string' || channelId.length === 0) return null;
  try {
    return await guild.channels.fetch(channelId);
  } catch {
    return null;
  }
}

/**
 * Bootstrap idempotente por guild com lock compartilhado.
 * @param {{
 *   guild: any,
 *   config: { guildId: string, memberRoleId: string, moderatorRoleId: string },
 *   logger?: any,
 * }} deps
 */
export async function bootstrapGuild(deps) {
  const { guild, config, logger } = deps ?? {};
  const scope = 'bootstrap';
  const guildId = guild?.id;

  if (!config || guildId !== config.guildId) {
    return { ok: true, skipped: true, reason: 'guild_ignorada', guildId: guildId ?? null };
  }

  return withGuildLock(guildId, async () => {
    const botUserId = guild?.client?.user?.id;
    /** @type {any} */
    const result = {
      ok: false,
      skipped: false,
      guildId,
      setup: null,
      panel: null,
      blockers: [],
      warnings: [],
    };

    if (typeof botUserId !== 'string' || botUserId.length === 0) {
      result.blockers.push('bot_user_indisponivel');
      return result;
    }

    try {
      result.setup = await ensureServerSetup({
        guild,
        botUserId,
        memberRoleId: config.memberRoleId,
        moderatorRoleId: config.moderatorRoleId,
        logger,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'erro_desconhecido';
      result.blockers.push(`setup_excecao:${msg}`);
      log(logger, 'error', scope, 'ensureServerSetup falhou', { guildId });
      return result;
    }

    if (!result.setup?.ok) {
      result.blockers.push(...(result.setup?.blockers ?? ['setup_nao_ok']));
      result.warnings.push(...(result.setup?.warnings ?? []));
      log(logger, 'warn', scope, 'Setup incompleto', { guildId, blockers: result.setup?.blockers ?? [] });
      return result;
    }

    const experienceId = result.setup.resources?.experience?.id;
    const experienceChannel = await fetchChannelById(guild, experienceId);
    if (!experienceChannel) {
      result.blockers.push('experience_channel_nao_encontrado_pos_setup');
      return result;
    }

    try {
      result.panel = await ensurePanel({
        channel: experienceChannel,
        guild,
        botUserId,
        memberRoleId: config.memberRoleId,
        moderatorRoleId: config.moderatorRoleId,
        logger,
      });
    } catch {
      result.blockers.push('panel_excecao');
      log(logger, 'error', scope, 'ensurePanel falhou', { guildId });
      return result;
    }

    if (!result.panel?.ok) {
      result.blockers.push(...(result.panel?.errors ?? ['panel_nao_ok']));
      result.warnings.push(...(result.panel?.warnings ?? []));
      return result;
    }

    result.ok = true;
    result.warnings.push(...(result.setup?.warnings ?? []), ...(result.panel?.warnings ?? []));
    return result;
  });
}
