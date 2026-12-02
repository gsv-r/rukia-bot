import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';

/**
 * Garante a estrutura fixa do servidor LAS NOCHES (Stage 4B).
 * Idempotente, injetável, sem exclusões automáticas.
 */

export const SERVER_CATEGORY_NAME = 'SERVIDOR';
export const EXPERIENCE_CHANNEL_NAME = 'experiencia';
export const APPROVAL_CHANNEL_NAME = 'aprovar';

/** @typedef {{ ok: boolean, action: 'created'|'adopted'|'unchanged'|'blocked'|'error', id: string | null, reason?: string, details?: any }} ResourceResult */
/** @typedef {{ ok: boolean, guildId: string | null, resources: { category: ResourceResult, experience: ResourceResult, approval: ResourceResult }, blockers: string[], warnings: string[], created: string[], adopted: string[] }} SetupResult */

/** @param {any} logger @param {string} level @param {string} event @param {any} [data] */
function log(logger, level, event, data) {
  try {
    const fn = logger?.[level];
    if (typeof fn === 'function') fn.call(logger, `[setup] ${event}`, data ?? '');
  } catch {
    // ignore logging failures
  }
}

/** @param {unknown} value */
function isSnowflake(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

/** @param {any} channel */
function isGuildCategory(channel) {
  return channel?.type === ChannelType.GuildCategory;
}

/** @param {any} channel */
function isGuildText(channel) {
  return channel?.type === ChannelType.GuildText;
}

/** @param {any} guild */
async function fetchChannels(guild) {
  if (!guild?.channels?.fetch) throw new Error('guild.channels.fetch indisponível');
  const fetched = await guild.channels.fetch();
  const values = Array.isArray(fetched) ? fetched : [...fetched.values()];
  return values.filter(Boolean);
}

/** @param {any} channel @param {string} targetId */
function getOverwrite(channel, targetId) {
  return channel?.permissionOverwrites?.cache?.get?.(targetId) ?? null;
}

/** @param {any} overwrite @param {bigint} bit */
function allowHas(overwrite, bit) {
  const v = overwrite?.allow?.bitfield;
  return typeof v === 'bigint' && (v & bit) === bit;
}

/** @param {any} overwrite @param {bigint} bit */
function denyHas(overwrite, bit) {
  const v = overwrite?.deny?.bitfield;
  return typeof v === 'bigint' && (v & bit) === bit;
}

/**
 * Build expected permission overwrites for creation. Uses only ID-based entries.
 */
/** @param {string} guildId @param {string} botUserId @param {string} moderatorRoleId */
function expectedCategoryOverwrites(guildId, botUserId, moderatorRoleId) {
  return [
    { id: guildId, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    { id: moderatorRoleId, type: OverwriteType.Role, allow: [PermissionFlagsBits.ViewChannel] },
    { id: botUserId, type: OverwriteType.Member, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ManageChannels] },
  ];
}

/** @param {string} guildId @param {string} botUserId @param {string} memberRoleId @param {string} moderatorRoleId */
function expectedExperienceOverwrites(guildId, botUserId, memberRoleId, moderatorRoleId) {
  return [
    { id: guildId, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    { id: memberRoleId, type: OverwriteType.Role, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.CreatePublicThreads, PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads] },
    { id: moderatorRoleId, type: OverwriteType.Role, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] },
    { id: botUserId, type: OverwriteType.Member, allow: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ViewChannel] },
  ];
}

/**
 * Overwrites para criação inicial de #experiencia sem denies de threads.
 * Criação enviando denies de bits sem permissão efetiva pode falhar com Missing Permissions (50013).
 * Os denies de threads (CreatePublicThreads/CreatePrivateThreads/SendMessagesInThreads) são aplicados
 * separadamente via permissionOverwrites.edit após a criação/conferência.
 * @param {string} guildId @param {string} botUserId @param {string} memberRoleId @param {string} moderatorRoleId
 */
function creationExperienceOverwrites(guildId, botUserId, memberRoleId, moderatorRoleId) {
  return [
    { id: guildId, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    { id: memberRoleId, type: OverwriteType.Role, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory], deny: [PermissionFlagsBits.SendMessages] },
    { id: moderatorRoleId, type: OverwriteType.Role, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] },
    { id: botUserId, type: OverwriteType.Member, allow: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ViewChannel] },
  ];
}

/** @param {string} guildId @param {string} botUserId @param {string} moderatorRoleId */
function expectedApprovalOverwrites(guildId, botUserId, moderatorRoleId) {
  return [
    { id: guildId, type: OverwriteType.Role, deny: [PermissionFlagsBits.ViewChannel] },
    { id: moderatorRoleId, type: OverwriteType.Role, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory] },
    { id: botUserId, type: OverwriteType.Member, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory] },
  ];
}

/** @param {{ allow?: bigint[], deny?: bigint[] }} expected */
export function toPermissionOptions(expected) {
  /** @type {Record<string, boolean | null>} */
  const options = {};
  const bits = [...(expected.allow ?? []), ...(expected.deny ?? [])];
  for (const bit of bits) {
    const name = permissionName(bit);
    if (!name) {
      throw new Error(`bit_nao_representavel:${String(bit)}`);
    }
  }
  for (const bit of expected.allow ?? []) {
    const name = permissionName(bit);
    options[/** @type {string} */ (name)] = true;
  }
  for (const bit of expected.deny ?? []) {
    const name = permissionName(bit);
    options[/** @type {string} */ (name)] = false;
  }
  return options;
}

/** @param {bigint} bit */
function permissionName(bit) {
  for (const [name, value] of Object.entries(PermissionFlagsBits)) {
    if (value === bit) return name;
  }
  return null;
}

/** @param {any} channel @param {any[]} expectedOverwrites */
function hasExpectedOverwrites(channel, expectedOverwrites) {
  for (const expected of expectedOverwrites) {
    const ow = getOverwrite(channel, expected.id);
    if (!ow) return { ok: false, missing: expected.id };
    for (const bit of expected.allow ?? []) {
      if (!allowHas(ow, bit) || denyHas(ow, bit)) return { ok: false, missing: `${expected.id}:allow:${permissionName(bit)}` };
    }
    for (const bit of expected.deny ?? []) {
      if (!denyHas(ow, bit) || allowHas(ow, bit)) return { ok: false, missing: `${expected.id}:deny:${permissionName(bit)}` };
    }
  }
  return { ok: true, missing: null };
}

/** @param {any} channel @param {any[]} expectedOverwrites */
async function applyExpectedOverwrites(channel, expectedOverwrites) {
  for (const expected of expectedOverwrites) {
    await channel.permissionOverwrites.edit(expected.id, toPermissionOptions(expected), { type: expected.type });
  }
}

/** @param {any[]} channels @param {string} name @param {string} categoryId */
function findChannelsByIdentity(channels, name, categoryId) {
  return channels.filter((c) => isGuildText(c) && c.name === name && c.parentId === categoryId);
}

/** @param {any[]} channels */
function findServerCategories(channels) {
  return channels.filter((c) => isGuildCategory(c) && c.name === SERVER_CATEGORY_NAME);
}

/** @param {any[]} matches */
function candidateIds(matches) {
  return matches.map((c) => c.id).filter((id) => typeof id === 'string');
}

/**
 * @param {{ guild: any, botUserId: string, memberRoleId: string, moderatorRoleId: string, logger?: any }} deps
 * @returns {Promise<SetupResult>}
 */
export async function ensureServerSetup(deps) {
  const { guild, botUserId, memberRoleId, moderatorRoleId, logger } = deps ?? {};
  /** @type {SetupResult} */
  const result = {
    ok: false,
    guildId: guild?.id ?? null,
    resources: {
      category: { ok: false, action: 'blocked', id: null },
      experience: { ok: false, action: 'blocked', id: null },
      approval: { ok: false, action: 'blocked', id: null },
    },
    blockers: [],
    warnings: [],
    created: [],
    adopted: [],
  };

  if (!guild || !isSnowflake(guild.id)) { result.blockers.push('guild_invalida'); return result; }
  const guildId = /** @type {string} */ (guild.id);
  if (!isSnowflake(botUserId)) { result.blockers.push('bot_user_id_invalido'); return result; }
  if (!isSnowflake(memberRoleId)) { result.blockers.push('member_role_id_invalido'); return result; }
  if (!isSnowflake(moderatorRoleId)) { result.blockers.push('moderator_role_id_invalido'); return result; }

  let channels;
  try {
    channels = await fetchChannels(guild);
  } catch (error) {
    result.blockers.push(`fetch_channels_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
    return result;
  }

  const memberRole = guild.roles?.cache?.get?.(memberRoleId) ?? await guild.roles?.fetch?.(memberRoleId).catch(() => null);
  const moderatorRole = guild.roles?.cache?.get?.(moderatorRoleId) ?? await guild.roles?.fetch?.(moderatorRoleId).catch(() => null);
  if (!memberRole) { result.blockers.push('member_role_ausente'); return result; }
  if (!moderatorRole) { result.blockers.push('moderator_role_ausente'); return result; }

  // Category
  const categoryMatches = findServerCategories(channels);
  /** @type {any | null} */
  let category = null;
  if (categoryMatches.length > 1) {
    const ids = candidateIds(categoryMatches);
    const reason = 'categoria_servidor_duplicada';
    result.resources.category = {
      ok: false,
      action: 'blocked',
      id: null,
      reason,
      details: { candidateIds: ids, adminInterventionRequired: true },
    };
    result.blockers.push(`${reason}:${ids.join(',')}:intervencao_administrativa`);
    return result;
  } else if (categoryMatches.length === 1) {
    category = categoryMatches[0];
    result.resources.category = { ok: true, action: 'adopted', id: category.id };
    result.adopted.push(`category:${category.id}`);
  } else {
    try {
      category = await guild.channels.create({
        name: SERVER_CATEGORY_NAME,
        type: ChannelType.GuildCategory,
        permissionOverwrites: expectedCategoryOverwrites(guildId, botUserId, moderatorRoleId),
      });
      result.resources.category = { ok: true, action: 'created', id: category.id };
      result.created.push(`category:${category.id}`);
      log(logger, 'info', 'categoria SERVIDOR criada', { id: category.id });
    } catch (error) {
      result.resources.category = { ok: false, action: 'error', id: null, reason: `create_category_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}` };
      result.blockers.push(result.resources.category.reason ?? 'create_category_falhou');
      return result;
    }
  }

  // Category permissions (edit by ID only, never set)
  try {
    const expectedCat = expectedCategoryOverwrites(guildId, botUserId, moderatorRoleId);
    const check = hasExpectedOverwrites(category, expectedCat);
    if (!check.ok) {
      await applyExpectedOverwrites(category, expectedCat);
      const recheck = hasExpectedOverwrites(category, expectedCat);
      if (!recheck.ok) {
        const reason = `categoria_permissoes_divergentes:${recheck.missing}`;
        result.resources.category = { ...result.resources.category, ok: false, reason };
        result.blockers.push(reason);
      }
    }
  } catch (error) {
    const reason = `categoria_permissoes_falhou:${/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown'}`;
    result.resources.category = { ...result.resources.category, ok: false, reason };
    result.blockers.push(reason);
  }
  if (!result.resources.category.ok) {
    result.ok = false;
    return result;
  }

  // Channels
  /** @param {string} name @param {any[]} expectedOverwrites @param {'experience'|'approval'} key */
  const ensureTextChannel = async (name, expectedOverwrites, key) => {
    const creationOverwrites = name === EXPERIENCE_CHANNEL_NAME
      ? creationExperienceOverwrites(guildId, botUserId, memberRoleId, moderatorRoleId)
      : expectedOverwrites;
    const matches = findChannelsByIdentity(channels, name, category.id);
    /** @type {any} */
    let channel;
    if (matches.length > 1) {
      const ids = candidateIds(matches);
      const reason = `${name}_duplicado`;
      result.resources[key] = {
        ok: false,
        action: 'blocked',
        id: null,
        reason,
        details: { candidateIds: ids, adminInterventionRequired: true },
      };
      result.blockers.push(`${reason}:${ids.join(',')}:intervencao_administrativa`);
      return;
    } else if (matches.length === 1) {
      channel = matches[0];
      result.resources[key] = { ok: true, action: 'adopted', id: channel.id };
      result.adopted.push(`${name}:${channel.id}`);
    } else {
      try {
        channel = await guild.channels.create({
          name,
          type: ChannelType.GuildText,
          parent: category.id,
          permissionOverwrites: creationOverwrites,
        });
        result.resources[key] = { ok: true, action: 'created', id: channel.id };
        result.created.push(`${name}:${channel.id}`);
      } catch (error) {
        result.resources[key] = { ok: false, action: 'error', id: null, reason: `create_${name}_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}` };
        result.blockers.push(result.resources[key].reason ?? `create_${name}_falhou`);
        return;
      }
    }

    try {
      if (channel.parentId !== category.id) {
        result.resources[key] = { ok: false, action: 'blocked', id: channel.id, reason: 'canal_fora_da_categoria_servidor' };
        result.blockers.push(`${name}_fora_da_categoria`);
        return;
      }
      const check = hasExpectedOverwrites(channel, expectedOverwrites);
      if (!check.ok) {
        // Criação inicial de #experiencia não envia denies de threads; divergências são corrigidas via edit posterior.
        await applyExpectedOverwrites(channel, expectedOverwrites);
        const recheck = hasExpectedOverwrites(channel, expectedOverwrites);
        if (!recheck.ok) {
          const reason = `${name}_permissoes_divergentes:${recheck.missing}`;
          result.resources[key] = { ...result.resources[key], ok: false, reason };
          result.blockers.push(reason);
        }
      }
    } catch (error) {
      const reason = `${name}_permissoes_falhou:${/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown'}`;
      result.resources[key] = { ...result.resources[key], ok: false, reason };
      result.blockers.push(reason);
    }
  };

  await ensureTextChannel(EXPERIENCE_CHANNEL_NAME, expectedExperienceOverwrites(guildId, botUserId, memberRoleId, moderatorRoleId), 'experience');
  await ensureTextChannel(APPROVAL_CHANNEL_NAME, expectedApprovalOverwrites(guildId, botUserId, moderatorRoleId), 'approval');

  // Post-verification: re-fetch and confirm
  try {
    const refreshed = await fetchChannels(guild);
    const cat = refreshed.find((c) => c.id === result.resources.category.id);
    const exp = refreshed.find((c) => c.id === result.resources.experience.id);
    const appr = refreshed.find((c) => c.id === result.resources.approval.id);
    if (!cat || !isGuildCategory(cat)) {
      if (!result.resources.category.details?.adminInterventionRequired) {
        result.resources.category = { ...result.resources.category, ok: false, reason: 'categoria_nao_verificada' };
        result.blockers.push('categoria_nao_verificada');
      }
    }
    if (!exp || !isGuildText(exp) || exp.parentId !== result.resources.category.id) {
      if (!result.resources.experience.details?.adminInterventionRequired) {
        result.resources.experience = { ...result.resources.experience, ok: false, reason: 'experiencia_nao_verificada' };
        result.blockers.push('experiencia_nao_verificada');
      }
    }
    if (!appr || !isGuildText(appr) || appr.parentId !== result.resources.category.id) {
      if (!result.resources.approval.details?.adminInterventionRequired) {
        result.resources.approval = { ...result.resources.approval, ok: false, reason: 'aprovar_nao_verificada' };
        result.blockers.push('aprovar_nao_verificada');
      }
    }
  } catch (error) {
    const reason = `verificacao_final_falhou:${/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown'}`;
    result.blockers.push(reason);
    for (const key of /** @type {const} */ (['category', 'experience', 'approval'])) {
      if (result.resources[key].ok) {
        result.resources[key] = { ...result.resources[key], ok: false, reason };
      }
    }
  }

  result.ok = result.blockers.length === 0 && result.resources.category.ok && result.resources.experience.ok && result.resources.approval.ok;
  if (result.ok) log(logger, 'info', 'setup ok', { created: result.created, adopted: result.adopted });
  return result;
}
