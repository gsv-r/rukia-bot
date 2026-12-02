import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';

import {
  M_MANAGED,
  MODERATOR_ALLOW_EXPECTED,
  bindTopicRoleId,
  checkOverwriteConflicts,
  planInitialGeneralChannelPost,
  planModeratorOverwrite,
  planPrivateCategoryOverwrites,
  planTopicRoleGeneralOverwrite,
} from './topicProvisioning.js';

/**
 * Adaptador de provisionamento Discord (Stage 3).
 *
 * Executa operações de provisionamento via objetos discord.js injetados.
 * Não instancia Client, não faz login, não cria conexão própria e não
 * executa rollback destrutivo.
 */

/** @typedef {'READY_TO_CREATE' | 'WAITING_MANUAL_P5' | 'READY_FOR_GENERAL' | 'COMPLETED' | 'BLOCKED' | 'AMBIGUOUS'} ProvisioningStatus */

/**
 * @typedef {Object} ProvisioningIds
 * @property {string | null} roleId
 * @property {string | null} categoryId
 * @property {string | null} generalChannelId
 */

/**
 * @typedef {Object} ProvisioningResult
 * @property {boolean} ok
 * @property {ProvisioningStatus} status
 * @property {string} step
 * @property {string | null} nextStep
 * @property {ProvisioningIds} ids
 * @property {string[]} blockers
 * @property {string[]} completed
 * @property {Record<string, unknown>} [details]
 */

/**
 * @typedef {Object} AdapterLogger
 * @property {(msg: string, meta?: Record<string, unknown>) => void} [info]
 * @property {(msg: string, meta?: Record<string, unknown>) => void} [warn]
 * @property {(msg: string, meta?: Record<string, unknown>) => void} [error]
 */

/**
 * @typedef {Object} AdapterDeps
 * @property {any} guild Guild discord.js (ou mock compatível).
 * @property {string} botUserId ID do usuário do bot (Member overwrite).
 * @property {AdapterLogger} [logger]
 */

const VIEW_CHANNEL = PermissionFlagsBits.ViewChannel;
const ATTACH_FILES = PermissionFlagsBits.AttachFiles;
const SEND_VOICE_MESSAGES = PermissionFlagsBits.SendVoiceMessages;

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isSnowflake(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

/**
 * @param {unknown} value
 * @returns {bigint | null}
 */
function parseDecimalBitfield(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

const KNOWN_PERMISSION_MASK = Object.values(PermissionFlagsBits).reduce((mask, bit) => (
  typeof bit === 'bigint' ? mask | bit : mask
), 0n);

/**
 * @param {bigint} bitfield
 * @returns {bigint}
 */
function unknownPermissionBits(bitfield) {
  return bitfield & ~KNOWN_PERMISSION_MASK;
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorCode(error) {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = /** @type {{ code?: unknown }} */ (error).code;
    return String(code);
  }
  return 'unknown';
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * @param {AdapterLogger | undefined} logger
 * @param {'info'|'warn'|'error'} level
 * @param {string} msg
 * @param {Record<string, unknown>} [meta]
 */
function log(logger, level, msg, meta) {
  const fn = logger?.[level];
  if (typeof fn === 'function') fn(msg, meta);
}

/**
 * @param {ProvisioningIds} ids
 * @returns {ProvisioningIds}
 */
function cloneIds(ids) {
  return {
    roleId: ids?.roleId ?? null,
    categoryId: ids?.categoryId ?? null,
    generalChannelId: ids?.generalChannelId ?? null,
  };
}

/**
 * @param {Partial<ProvisioningResult>} partial
 * @returns {ProvisioningResult}
 */
function result(partial) {
  return {
    ok: partial.ok ?? false,
    status: partial.status ?? 'BLOCKED',
    step: partial.step ?? 'unknown',
    nextStep: partial.nextStep ?? null,
    ids: cloneIds(partial.ids ?? { roleId: null, categoryId: null, generalChannelId: null }),
    blockers: partial.blockers ? [...partial.blockers] : [],
    completed: partial.completed ? [...partial.completed] : [],
    ...(partial.details ? { details: { ...partial.details } } : {}),
  };
}

/**
 * Converte bitfields decimais do plano para OverwriteData do discord.js.
 * Bloqueia templates, referências lógicas e IDs/subjects inválidos antes de qualquer escrita.
 * @param {import('./topicProvisioning.js').PermissionOverwrite} overwrite
 * @param {string} everyoneRoleId
 * @param {string} botUserId
 * @param {string} topicRoleId
 * @param {string} moderatorRoleId
 * @returns {{ id: string, type: number, allow: bigint, deny: bigint }}
 */
export function overwriteToDiscordData(overwrite, everyoneRoleId, botUserId, topicRoleId, moderatorRoleId) {
  if (!overwrite || typeof overwrite !== 'object') {
    throw new Error('Overwrite inválido.');
  }
  if (overwrite.template === true) {
    throw new Error('Overwrite template não pode alcançar operação Discord.');
  }

  const allow = parseDecimalBitfield(overwrite.allow);
  const deny = parseDecimalBitfield(overwrite.deny);
  if (allow === null || deny === null) {
    throw new Error('Bitfield allow/deny inválido no overwrite.');
  }
  if ((allow & deny) !== 0n) {
    throw new Error('Overwrite com colisão allow/deny.');
  }

  const subject = overwrite.subject;
  if (typeof subject !== 'string' || subject.trim().length === 0) {
    throw new Error('Subject de overwrite inválido.');
  }
  if (subject.includes('plannedTopicRole')) {
    throw new Error('Referência lógica plannedTopicRole não pode alcançar operação Discord.');
  }

  let id;
  let type;
  if (subject === '@everyone') {
    if (!isSnowflake(everyoneRoleId)) throw new Error('ID de guild inválido para @everyone.');
    id = everyoneRoleId;
    type = OverwriteType.Role;
  } else if (subject === 'moderator') {
    if (!isSnowflake(moderatorRoleId)) throw new Error('ID real de moderador ausente ou inválido.');
    id = moderatorRoleId;
    type = OverwriteType.Role;
  } else if (subject.startsWith('member:')) {
    id = subject.slice('member:'.length);
    if (!isSnowflake(id)) throw new Error('ID de member inválido no overwrite.');
    type = OverwriteType.Member;
  } else if (subject.startsWith('role:')) {
    id = subject.slice('role:'.length);
    if (!isSnowflake(id)) throw new Error('ID de cargo inválido no overwrite.');
    type = OverwriteType.Role;
  } else {
    throw new Error(`Subject de overwrite não suportado: ${subject}`);
  }

  // valida IDs contextuais usados nas comparações sensíveis
  if (subject.startsWith('member:') && botUserId !== undefined && botUserId !== null && String(botUserId).length > 0 && !isSnowflake(botUserId)) {
    throw new Error('ID de bot inválido.');
  }
  if (subject.startsWith('role:') && topicRoleId !== undefined && topicRoleId !== null && String(topicRoleId).length > 0 && !isSnowflake(topicRoleId)) {
    // não bloquear roles não relacionados só porque topicRoleId contextual é ruim; validação de contexto é feita pelo chamador
  }

  return { id, type, allow, deny };
}

/**
 * Converte allow/deny finais para PermissionOverwriteOptions (todas as flags explícitas).
 * @param {bigint} allow
 * @param {bigint} deny
 * @returns {Record<string, boolean | null>}
 */
export function bitfieldsToPermissionOptions(allow, deny) {
  /** @type {Record<string, boolean | null>} */
  const options = {};
  for (const [name, bit] of Object.entries(PermissionFlagsBits)) {
    if (typeof bit !== 'bigint') continue;
    if ((allow & bit) === bit) options[name] = true;
    else if ((deny & bit) === bit) options[name] = false;
    else options[name] = null;
  }
  return options;
}

/**
 * Extrai overwrites de um canal para formato de verificação.
 * @param {any} channel
 * @param {string} everyoneRoleId
 * @param {string} botUserId
 * @param {string} topicRoleId
 * @param {string} moderatorRoleId
 * @returns {import('./topicProvisioning.js').PermissionOverwrite[]}
 */
export function channelOverwritesToPlanFormat(channel, everyoneRoleId, botUserId, topicRoleId, moderatorRoleId) {
  const cache = channel?.permissionOverwrites?.cache;
  const values = cache?.values ? [...cache.values()] : [];
  return values.map((ow) => {
    let subject;
    if (ow.id === everyoneRoleId) subject = '@everyone';
    else if (ow.id === botUserId && ow.type === OverwriteType.Member) subject = `member:${botUserId}`;
    else if (ow.id === moderatorRoleId) subject = 'moderator';
    else if (ow.id === topicRoleId) subject = `role:${topicRoleId}`;
    else subject = ow.type === OverwriteType.Member ? `member:${ow.id}` : `role:${ow.id}`;
    const allow = typeof ow.allow?.bitfield === 'bigint' ? ow.allow.bitfield.toString() : String(ow.allow ?? '0');
    const deny = typeof ow.deny?.bitfield === 'bigint' ? ow.deny.bitfield.toString() : String(ow.deny ?? '0');
    return { subject, allow, deny };
  });
}

/**
 * @param {any} guild
 * @param {string} roleId
 * @returns {Promise<any|null>}
 */
async function fetchRole(guild, roleId) {
  if (!isSnowflake(roleId)) return null;
  if (guild?.roles?.fetch) return guild.roles.fetch(roleId).catch(() => null);
  return guild?.roles?.cache?.get?.(roleId) ?? null;
}

/**
 * @param {any} guild
 * @param {string} channelId
 * @returns {Promise<any|null>}
 */
async function fetchChannel(guild, channelId) {
  if (!isSnowflake(channelId)) return null;
  if (guild?.channels?.fetch) return guild.channels.fetch(channelId).catch(() => null);
  return guild?.channels?.cache?.get?.(channelId) ?? null;
}

/**
 * @param {any} channel
 * @param {string} botUserId
 * @returns {boolean | null}
 */
function botCanViewChannel(channel, botUserId) {
  if (!channel) return null;
  try {
    if (typeof channel.permissionsFor === 'function') {
      const perms = channel.permissionsFor(botUserId);
      if (!perms) return null;
      if (typeof perms.has === 'function') return Boolean(perms.has(VIEW_CHANNEL));
      if (typeof perms.bitfield === 'bigint') return (perms.bitfield & VIEW_CHANNEL) === VIEW_CHANNEL;
    }
  } catch {
    return null;
  }
  // Fallback conservador: sem permissionsFor, não afirmar.
  return null;
}

/**
 * @param {any} guild
 * @param {string} botUserId
 * @returns {Promise<any|null>}
 */
async function fetchBotMember(guild, botUserId) {
  if (guild?.members?.me && guild.members.me.id === botUserId) return guild.members.me;
  if (guild?.members?.fetch) return guild.members.fetch(botUserId).catch(() => null);
  return null;
}

/**
 * @param {any} channel
 * @param {string} botUserId
 * @returns {Promise<boolean | null>}
 */
async function botCanViewChannelSafe(channel, botUserId) {
  const direct = botCanViewChannel(channel, botUserId);
  if (direct !== null) return direct;
  // tentar via member.me
  const guild = channel?.guild;
  const me = await fetchBotMember(guild, botUserId);
  if (me && typeof channel.permissionsFor === 'function') {
    const perms = channel.permissionsFor(me);
    if (!perms) return null;
    if (typeof perms.has === 'function') return Boolean(perms.has(VIEW_CHANNEL));
  }
  return null;
}

/**
 * @param {any} guild
 * @param {string} botUserId
 * @param {string} moderatorRoleId
 * @returns {{ ok: boolean, blockers: string[] }}
 */
function checkPreconditions(guild, botUserId, moderatorRoleId) {
  /** @type {string[]} */
  const blockers = [];
  if (!guild) blockers.push('guild_ausente');
  if (!isSnowflake(botUserId)) blockers.push('bot_user_id_invalido');
  if (!isSnowflake(moderatorRoleId)) blockers.push('moderator_role_id_invalido');
  return { ok: blockers.length === 0, blockers };
}

/**
 * @param {any} guild
 * @returns {{ ok: boolean, blockers: string[] }}
 */
function checkBotCanManageRoles(guild) {
  const me = guild?.members?.me;
  if (!me) return { ok: false, blockers: ['bot_member_indisponivel'] };
  const perms = me.permissions;
  const has = perms?.has?.(PermissionFlagsBits.ManageRoles);
  if (has === false) return { ok: false, blockers: ['bot_sem_manage_roles'] };
  // se indeterminado, não bloquear aqui cegamente; operação real revelará. Mas reportar cautela.
  return { ok: true, blockers: [] };
}

/**
 * @param {any} guild
 * @param {string} topicRoleId
 * @returns {{ ok: boolean, blockers: string[] }}
 */
function checkRoleHierarchy(guild, topicRoleId) {
  const me = guild?.members?.me;
  if (!me) return { ok: true, blockers: [] }; // indeterminado
  const highest = me.roles?.highest;
  if (!highest) return { ok: true, blockers: [] };
  // se o cargo já existe e está acima/igual ao mais alto do bot, bloquear.
  const role = guild?.roles?.cache?.get?.(topicRoleId);
  if (role && highest.comparePositionTo(role) <= 0) {
    return { ok: false, blockers: ['hierarquia_cargo_insuficiente'] };
  }
  return { ok: true, blockers: [] };
}

/**
 * Verifica overwrites essenciais da categoria contra o plano privado aprovado.
 * @param {any} category
 * @param {string} everyoneRoleId
 * @param {string} botUserId
 * @param {string} topicRoleId
 * @param {string} moderatorRoleId
 * @returns {{ ok: boolean, missing: string[] }}
 */
export function verifyCategoryOverwrites(category, everyoneRoleId, botUserId, topicRoleId, moderatorRoleId) {
  const current = channelOverwritesToPlanFormat(category, everyoneRoleId, botUserId, topicRoleId, moderatorRoleId);
  const expected = planPrivateCategoryOverwrites(topicRoleId, botUserId).overwrites;
  /** @type {string[]} */
  const missing = [];
  for (const exp of expected) {
    const found = current.find((c) => c.subject === exp.subject);
    if (!found) {
      missing.push(`missing:${exp.subject}`);
      continue;
    }
    if (found.allow !== exp.allow || found.deny !== exp.deny) {
      missing.push(`mismatch:${exp.subject}`);
    }
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Consulta cargo e categoria por ID.
 * @param {AdapterDeps} deps
 * @param {{ roleId?: string | null, categoryId?: string | null }} ids
 */
export async function getProvisioningResources(deps, ids) {
  const role = ids.roleId ? await fetchRole(deps.guild, ids.roleId) : null;
  const category = ids.categoryId ? await fetchChannel(deps.guild, ids.categoryId) : null;
  return {
    role,
    category,
    ids: {
      roleId: role?.id ?? ids.roleId ?? null,
      categoryId: category?.id ?? ids.categoryId ?? null,
      generalChannelId: null,
    },
  };
}

/**
 * Consulta overwrites atuais de um canal em formato de plano.
 * @param {AdapterDeps} deps
 * @param {string} channelId
 * @param {{ topicRoleId: string, moderatorRoleId: string }} ctx
 */
export async function getChannelOverwrites(deps, channelId, ctx) {
  const channel = await fetchChannel(deps.guild, channelId);
  if (!channel) {
    return result({
      ok: false,
      status: 'BLOCKED',
      step: 'get_overwrites',
      nextStep: null,
      ids: { roleId: ctx.topicRoleId, categoryId: null, generalChannelId: channelId },
      blockers: ['canal_nao_encontrado'],
    });
  }
  const overwrites = channelOverwritesToPlanFormat(channel, deps.guild.id, deps.botUserId, ctx.topicRoleId, ctx.moderatorRoleId);
  return result({
    ok: true,
    status: 'READY_FOR_GENERAL',
    step: 'get_overwrites',
    nextStep: null,
    ids: { roleId: ctx.topicRoleId, categoryId: channel.parentId ?? null, generalChannelId: channelId },
    blockers: [],
    completed: ['get_overwrites'],
    details: { overwrites },
  });
}

/**
 * @param {any} channel
 * @param {string} targetId
 * @returns {{ allow: bigint, deny: bigint } | null}
 */
function getOverwriteBitfields(channel, targetId) {
  const ow = channel?.permissionOverwrites?.cache?.get?.(targetId);
  if (!ow) return null;
  const allow = parseDecimalBitfield(typeof ow.allow?.bitfield === 'bigint' ? ow.allow.bitfield.toString() : String(ow.allow?.bitfield ?? ow.allow ?? '0'));
  const deny = parseDecimalBitfield(typeof ow.deny?.bitfield === 'bigint' ? ow.deny.bitfield.toString() : String(ow.deny?.bitfield ?? ow.deny ?? '0'));
  if (allow === null || deny === null) return null;
  return { allow, deny };
}

/**
 * @param {any} channel
 * @param {string} botUserId
 * @returns {Promise<{ ok: boolean, blockers: string[], effective: bigint | null }>}
 */
async function checkBotEffectiveP5(channel, botUserId) {
  const blockers = [];
  const me = await fetchBotMember(channel?.guild, botUserId);
  const subject = me ?? botUserId;
  if (!channel || typeof channel.permissionsFor !== 'function') {
    return { ok: false, blockers: ['permissoes_efetivas_indeterminadas'], effective: null };
  }
  const perms = channel.permissionsFor(subject);
  if (!perms || typeof perms.has !== 'function' || typeof perms.bitfield !== 'bigint') {
    return { ok: false, blockers: ['permissoes_efetivas_indeterminadas'], effective: null };
  }
  const effective = /** @type {bigint} */ (perms.bitfield);
  if (!perms.has(VIEW_CHANNEL)) blockers.push('bot_sem_view_channel_efetivo');
  if (!perms.has(ATTACH_FILES)) blockers.push('bot_sem_attach_files_efetivo');
  if (!perms.has(SEND_VOICE_MESSAGES)) blockers.push('bot_sem_send_voice_messages_efetivo');
  return { ok: blockers.length === 0, blockers, effective };
}

/**
 * @param {any} channel
 * @param {string} expectedGuildId
 * @param {number} expectedType
 * @param {{ name?: string, parentId?: string | null }} [expected]
 * @returns {{ ok: boolean, blockers: string[] }}
 */
function validateResourceIdentity(channel, expectedGuildId, expectedType, expected = {}) {
  /** @type {string[]} */
  const blockers = [];
  if (!channel) return { ok: false, blockers: ['recurso_nao_encontrado'] };
  if (!isSnowflake(channel.id)) blockers.push('recurso_id_invalido');
  const guildId = channel.guildId ?? channel.guild?.id ?? null;
  if (expectedGuildId && guildId !== expectedGuildId) blockers.push('recurso_guild_incompativel');
  if (typeof channel.type === 'number' && channel.type !== expectedType) blockers.push('recurso_tipo_incompativel');
  if (expected.name !== undefined && channel.name !== expected.name) blockers.push('recurso_nome_incompativel');
  if (expected.parentId !== undefined) {
    const actualParent = channel.parentId ?? null;
    if (actualParent !== expected.parentId) blockers.push('recurso_parent_incompativel');
  }
  return { ok: blockers.length === 0, blockers };
}

/**
 * Verifica permissões efetivas P5 do bot na categoria.
 *
 * Não exige Member overwrite explícito com AttachFiles/SendVoiceMessages:
 * considera permissões efetivas calculadas por `permissionsFor()` na categoria.
 * Exige efetivamente ViewChannel, AttachFiles e SendVoiceMessages. Se qualquer
 * bit estiver ausente, negado ou indeterminado, bloqueia com motivo específico.
 *
 * @param {AdapterDeps} deps
 * @param {{ categoryId: string, topicRoleId: string, moderatorRoleId: string }} ctx
 * @returns {Promise<ProvisioningResult>}
 */
export async function verifyManualP5Grant(deps, ctx) {
  const ids = { roleId: ctx.topicRoleId, categoryId: ctx.categoryId, generalChannelId: null };
  const pre = checkPreconditions(deps.guild, deps.botUserId, ctx.moderatorRoleId);
  if (!pre.ok) return result({ ok: false, status: 'BLOCKED', step: 'verify_manual_p5', nextStep: null, ids, blockers: pre.blockers });
  if (!isSnowflake(ctx.categoryId)) return result({ ok: false, status: 'BLOCKED', step: 'verify_manual_p5', nextStep: null, ids, blockers: ['category_id_invalido'] });

  const category = await fetchChannel(deps.guild, ctx.categoryId);
  if (!category) return result({ ok: false, status: 'BLOCKED', step: 'verify_manual_p5', nextStep: null, ids, blockers: ['categoria_nao_encontrada'] });
  const identity = validateResourceIdentity(category, deps.guild.id, ChannelType.GuildCategory);
  if (!identity.ok) return result({ ok: false, status: 'BLOCKED', step: 'verify_manual_p5', nextStep: null, ids, blockers: identity.blockers });

  const botAccess = await botCanViewChannelSafe(category, deps.botUserId);
  if (botAccess !== true) {
    return result({ ok: false, status: 'BLOCKED', step: 'verify_manual_p5', nextStep: null, ids, blockers: ['bot_sem_view_channel_na_categoria'] });
  }

  const effective = await checkBotEffectiveP5(category, deps.botUserId);
  if (!effective.ok) {
    return result({
      ok: false,
      status: 'BLOCKED',
      step: 'verify_manual_p5',
      nextStep: null,
      ids,
      blockers: [...new Set(effective.blockers)],
      completed: ['category_created'],
    });
  }

  return result({
    ok: true,
    status: 'READY_FOR_GENERAL',
    step: 'verify_manual_p5',
    nextStep: 'create_general',
    ids,
    blockers: [],
    completed: ['category_created', 'manual_p5_verified'],
  });
}

/**
 * LEGADO/COMPATIBILIDADE: não usar no fluxo de aprovação D12.
 * O fluxo de produção deve usar `processApprovalProvisioning` + `executeProvisioningStep`,
 * com checkpoint E5 v2 confirmado por releitura antes/depois de cada escrita.
 *
 * Fase A: cria cargo e categoria privada. Retorna READY_FOR_GENERAL; a verificação P5 usa permissões efetivas.
 * @param {AdapterDeps} deps
 * @param {{ plan: any, moderatorRoleId: string, checkpoint?: Partial<ProvisioningIds> & { completed?: string[] } }} input
 * @returns {Promise<ProvisioningResult>}
 * @deprecated Use o orquestrador D12 (`processApprovalProvisioning` / `executeProvisioningStep`).
 */
export async function executePhaseA(deps, input) {
  const { plan, moderatorRoleId } = input;
  const checkpoint = input.checkpoint ?? {};
  const ids = {
    roleId: checkpoint.roleId ?? null,
    categoryId: checkpoint.categoryId ?? null,
    generalChannelId: checkpoint.generalChannelId ?? null,
  };
  /** @type {string[]} */
  const completed = Array.isArray(checkpoint.completed) ? [...checkpoint.completed] : [];

  const pre = checkPreconditions(deps.guild, deps.botUserId, moderatorRoleId);
  if (!pre.ok) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: pre.blockers, completed });
  if (!isSnowflake(deps.guild?.id)) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: ['guild_id_invalido'], completed });

  if (!plan || plan.state !== 'READY_TO_CREATE') {
    return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: ['plano_invalido_para_phase_a'], completed });
  }

  const manageRoles = checkBotCanManageRoles(deps.guild);
  if (!manageRoles.ok) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: manageRoles.blockers, completed });

  // Idempotência/ambiguidade: se IDs conhecidos, reler e validar identidade.
  if (ids.roleId) {
    if (!isSnowflake(ids.roleId)) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: ['role_id_invalido_checkpoint'], completed });
    const existingRole = await fetchRole(deps.guild, ids.roleId);
    if (!existingRole) return result({ ok: false, status: 'AMBIGUOUS', step: 'phase_a', nextStep: null, ids, blockers: ['cargo_checkpoint_nao_encontrado'], completed });
    if (existingRole?.guild?.id && existingRole.guild.id !== deps.guild.id) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: ['cargo_checkpoint_guild_incompativel'], completed });
  }
  if (ids.categoryId) {
    if (!isSnowflake(ids.categoryId)) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: ['category_id_invalido_checkpoint'], completed });
    const existingCat = await fetchChannel(deps.guild, ids.categoryId);
    if (!existingCat) return result({ ok: false, status: 'AMBIGUOUS', step: 'phase_a', nextStep: null, ids, blockers: ['categoria_checkpoint_nao_encontrada'], completed });
    const catIdentity = validateResourceIdentity(existingCat, deps.guild.id, ChannelType.GuildCategory, { name: plan.topic?.categoryName });
    if (!catIdentity.ok) return result({ ok: false, status: 'BLOCKED', step: 'phase_a', nextStep: null, ids, blockers: catIdentity.blockers, completed });
  }

  // 1. Criar cargo (somente se não existe no checkpoint)
  /** @type {any} */
  let boundPlan;
  if (!ids.roleId) {
    let role;
    try {
      role = await deps.guild.roles.create({
        name: plan.topic.name,
        permissions: 0n,
        reason: 'Provisionamento de tópico Rukia',
      });
    } catch (error) {
      log(deps.logger, 'error', 'phase_a_create_role_failed', { code: errorCode(error), message: errorMessage(error) });
      return result({
        ok: false,
        status: 'BLOCKED',
        step: 'create_role',
        nextStep: null,
        ids,
        blockers: [`create_role_failed:${errorCode(error)}`],
        completed,
        details: { error: errorMessage(error) },
      });
    }
    if (!isSnowflake(role?.id)) {
      return result({ ok: false, status: 'AMBIGUOUS', step: 'create_role', nextStep: null, ids, blockers: ['role_id_invalido_apos_criacao'], completed });
    }
    ids.roleId = role.id;
    completed.push('role_created');
  }

  try {
    boundPlan = bindTopicRoleId(plan, /** @type {string} */ (ids.roleId));
  } catch (error) {
    return result({ ok: false, status: 'BLOCKED', step: 'bind_role_id', nextStep: null, ids, blockers: ['bind_role_id_failed'], completed, details: { error: errorMessage(error) } });
  }

  // 2. Criar categoria (somente se não existe no checkpoint)
  if (!ids.categoryId) {
    const hierarchy = checkRoleHierarchy(deps.guild, /** @type {string} */ (ids.roleId));
    if (!hierarchy.ok) return result({ ok: false, status: 'BLOCKED', step: 'create_category', nextStep: null, ids, blockers: hierarchy.blockers, completed });

    const permissionOverwrites = boundPlan.categoryOverwrites.map((/** @type {import('./topicProvisioning.js').PermissionOverwrite} */ ow) =>
      overwriteToDiscordData(ow, deps.guild.id, deps.botUserId, /** @type {string} */ (ids.roleId), moderatorRoleId),
    );

    let category;
    try {
      category = await deps.guild.channels.create({
        name: boundPlan.topic.categoryName,
        type: ChannelType.GuildCategory,
        permissionOverwrites,
        reason: 'Provisionamento de tópico Rukia',
      });
    } catch (error) {
      log(deps.logger, 'error', 'phase_a_create_category_failed', { code: errorCode(error), message: errorMessage(error), roleId: ids.roleId });
      return result({
        ok: false,
        status: 'BLOCKED',
        step: 'create_category',
        nextStep: 'resolve_category_creation',
        ids,
        blockers: [`create_category_failed:${errorCode(error)}`],
        completed,
        details: { error: errorMessage(error) },
      });
    }
    if (!isSnowflake(category?.id)) {
      return result({ ok: false, status: 'AMBIGUOUS', step: 'create_category', nextStep: null, ids, blockers: ['category_id_invalido_apos_criacao'], completed });
    }
    ids.categoryId = category.id;
    completed.push('category_created');

    const botAccess = await botCanViewChannelSafe(category, deps.botUserId);
    if (botAccess !== true) {
      return result({
        ok: false,
        status: 'BLOCKED',
        step: 'verify_category_access',
        nextStep: null,
        ids,
        blockers: ['bot_sem_view_channel_na_categoria'],
        completed,
      });
    }
  } else {
    // checkpoint tinha categoria: verificar acesso
    const category = await fetchChannel(deps.guild, ids.categoryId);
    if (!category) return result({ ok: false, status: 'AMBIGUOUS', step: 'phase_a', nextStep: null, ids, blockers: ['categoria_checkpoint_nao_encontrada'], completed });
    const botAccess = await botCanViewChannelSafe(category, deps.botUserId);
    if (botAccess !== true) return result({ ok: false, status: 'BLOCKED', step: 'verify_category_access', nextStep: null, ids, blockers: ['bot_sem_view_channel_na_categoria'], completed });
    if (!completed.includes('category_created')) completed.push('category_created');
  }

  return result({
    ok: true,
    status: 'READY_FOR_GENERAL',
    step: 'phase_a',
    nextStep: 'verify_manual_p5',
    ids,
    blockers: [],
    completed,
    details: { boundTopicRoleId: ids.roleId },
  });
}

/**
 * LEGADO/COMPATIBILIDADE: não usar no fluxo de aprovação D12.
 * O fluxo de produção deve usar `processApprovalProvisioning` + `executeProvisioningStep`,
 * com checkpoint E5 v2 confirmado por releitura antes/depois de cada escrita.
 *
 * Fase C: cria #geral após P5 comprovado.
 * @param {AdapterDeps} deps
 * @param {{ topicRoleId: string, categoryId: string, moderatorRoleId: string, checkpoint?: Partial<ProvisioningIds> & { completed?: string[] } }} input
 * @returns {Promise<ProvisioningResult>}
 * @deprecated Use o orquestrador D12 (`processApprovalProvisioning` / `executeProvisioningStep`).
 */
export async function executePhaseC(deps, input) {
  const { topicRoleId, categoryId, moderatorRoleId } = input;
  const checkpoint = input.checkpoint ?? {};
  const ids = {
    roleId: topicRoleId,
    categoryId,
    generalChannelId: checkpoint.generalChannelId ?? null,
  };
  /** @type {string[]} */
  const completed = Array.isArray(checkpoint.completed) ? [...checkpoint.completed] : [];

  const pre = checkPreconditions(deps.guild, deps.botUserId, moderatorRoleId);
  if (!pre.ok) return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers: pre.blockers, completed });
  if (!isSnowflake(deps.guild?.id)) return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers: ['guild_id_invalido'], completed });
  if (!isSnowflake(topicRoleId) || !isSnowflake(categoryId)) {
    return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers: ['ids_invalidos'], completed });
  }
  if (ids.generalChannelId && !isSnowflake(ids.generalChannelId)) {
    return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers: ['general_channel_id_invalido_checkpoint'], completed });
  }

  const category = await fetchChannel(deps.guild, categoryId);
  if (!category) return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers: ['categoria_nao_encontrada'], completed });
  const categoryIdentity = validateResourceIdentity(category, deps.guild.id, ChannelType.GuildCategory);
  if (!categoryIdentity.ok) return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers: categoryIdentity.blockers, completed });

  const p5 = await verifyManualP5Grant(deps, { categoryId, topicRoleId, moderatorRoleId });
  if (!p5.ok) {
    return result({ ok: false, status: p5.status, step: 'verify_manual_p5', nextStep: p5.nextStep, ids, blockers: p5.blockers, completed });
  }

  // 1. Criar #geral (ou reler checkpoint)
  let general;
  if (ids.generalChannelId) {
    general = await fetchChannel(deps.guild, ids.generalChannelId);
    if (!general) return result({ ok: false, status: 'AMBIGUOUS', step: 'phase_c', nextStep: null, ids, blockers: ['geral_checkpoint_nao_encontrado'], completed });
    const generalIdentity = validateResourceIdentity(general, deps.guild.id, ChannelType.GuildText, { name: 'geral', parentId: categoryId });
    if (!generalIdentity.ok) {
      const blockers = generalIdentity.blockers.map((b) => b === 'recurso_parent_incompativel' ? 'geral_checkpoint_categoria_incompativel' : b);
      return result({ ok: false, status: 'BLOCKED', step: 'phase_c', nextStep: null, ids, blockers, completed });
    }
    if (!completed.includes('general_created')) completed.push('general_created');
  } else {
    const postPlan = planInitialGeneralChannelPost(deps.botUserId);
    /** @type {{ id: string, type: number, allow: bigint, deny: bigint }[]} */
    let postOverwrites;
    try {
      postOverwrites = postPlan.overwrites.map((ow) => overwriteToDiscordData(ow, deps.guild.id, deps.botUserId, topicRoleId, moderatorRoleId));
    } catch (error) {
      return result({ ok: false, status: 'BLOCKED', step: 'create_general', nextStep: null, ids, blockers: ['overwrite_post_invalido'], completed, details: { error: errorMessage(error) } });
    }
    try {
      general = await deps.guild.channels.create({
        name: 'geral',
        type: ChannelType.GuildText,
        parent: categoryId,
        permissionOverwrites: postOverwrites,
        reason: 'Provisionamento de tópico Rukia - #geral',
      });
    } catch (error) {
      log(deps.logger, 'error', 'phase_c_create_general_failed', { code: errorCode(error), message: errorMessage(error) });
      return result({
        ok: false,
        status: 'BLOCKED',
        step: 'create_general',
        nextStep: 'resolve_general_creation',
        ids,
        blockers: [`create_general_failed:${errorCode(error)}`],
        completed,
        details: { error: errorMessage(error) },
      });
    }
    if (!isSnowflake(general?.id)) {
      return result({ ok: false, status: 'AMBIGUOUS', step: 'create_general', nextStep: null, ids, blockers: ['general_id_invalido_apos_criacao'], completed });
    }
    ids.generalChannelId = general.id;
    completed.push('general_created');
  }

  // 2. Confirmar acesso do bot
  const botAccess = await botCanViewChannelSafe(general, deps.botUserId);
  if (botAccess !== true) {
    return result({ ok: false, status: 'BLOCKED', step: 'verify_general_access', nextStep: null, ids, blockers: ['bot_sem_view_channel_no_geral'], completed });
  }

  /**
   * @param {string} targetId
   * @param {number} targetType
   * @param {string} step
   * @param {string} nextStepOnFail
   * @param {(baseAllow: string, baseDeny: string) => any} planFn
   * @param {string} appliedLabel
   * @param {{ allow: bigint, deny: bigint }} managedMasks
   * @returns {Promise<{ ok: true, channel: any } | { ok: false, res: ProvisioningResult }>}
   */
  const applyCx3Put = async (targetId, targetType, step, nextStepOnFail, planFn, appliedLabel, managedMasks) => {
    const currentChannel = await fetchChannel(deps.guild, /** @type {string} */ (ids.generalChannelId));
    if (!currentChannel) return { ok: false, res: result({ ok: false, status: 'AMBIGUOUS', step, nextStep: null, ids, blockers: ['geral_nao_encontrado_antes_put'], completed }) };

    const existing = getOverwriteBitfields(currentChannel, targetId);
    const baseAllow = existing ? existing.allow : 0n;
    const baseDeny = existing ? existing.deny : 0n;
    const unknown = unknownPermissionBits(baseAllow) | unknownPermissionBits(baseDeny);
    if (unknown !== 0n) {
      // Bits desconhecidos não estão em M_MANAGED e discord.js edit só toca flags conhecidas;
      // Cx3 preserva bits não administrados por fórmula. O mecanismo é seguro, mas registramos.
      // Não bloqueamos: preservação comprovável por composição e pela semântica de resolveOverwriteOptions.
      log(deps.logger, 'warn', 'unknown_bits_preserved_by_cx3', { targetId, unknown: unknown.toString(), step });
    }

    const planned = planFn(baseAllow.toString(), baseDeny.toString());
    if (!planned?.overwrite) {
      return { ok: false, res: result({ ok: false, status: 'BLOCKED', step, nextStep: null, ids, blockers: [`${step}_invalido`], completed, details: planned?.composition ?? null }) };
    }

    const finalAllow = BigInt(planned.overwrite.allow);
    const finalDeny = BigInt(planned.overwrite.deny);
    // Invariante: bits não administrados pela composição preservados
    if (((baseAllow & ~managedMasks.allow) !== (finalAllow & ~managedMasks.allow)) || ((baseDeny & ~managedMasks.deny) !== (finalDeny & ~managedMasks.deny))) {
      return { ok: false, res: result({ ok: false, status: 'BLOCKED', step, nextStep: null, ids, blockers: [`${step}_perderia_bits_nao_administrados`], completed }) };
    }

    try {
      await currentChannel.permissionOverwrites.edit(targetId, bitfieldsToPermissionOptions(finalAllow, finalDeny), {
        type: targetType,
        reason: `Provisionamento de tópico Rukia - ${step}`,
      });
    } catch (error) {
      log(deps.logger, 'error', `${step}_failed`, { code: errorCode(error), message: errorMessage(error) });
      return { ok: false, res: result({ ok: false, status: 'BLOCKED', step, nextStep: nextStepOnFail, ids, blockers: [`${step}_failed:${errorCode(error)}`], completed, details: { error: errorMessage(error) } }) };
    }

    const verified = await fetchChannel(deps.guild, /** @type {string} */ (ids.generalChannelId));
    if (!verified) return { ok: false, res: result({ ok: false, status: 'AMBIGUOUS', step, nextStep: null, ids, blockers: ['geral_nao_encontrado_pos_put'], completed }) };
    const after = getOverwriteBitfields(verified, targetId);
    if (!after) return { ok: false, res: result({ ok: false, status: 'BLOCKED', step, nextStep: nextStepOnFail, ids, blockers: [`${step}_overwrite_ausente_pos_put`], completed }) };
    if (after.allow !== finalAllow || after.deny !== finalDeny) {
      return { ok: false, res: result({ ok: false, status: 'BLOCKED', step, nextStep: nextStepOnFail, ids, blockers: [`${step}_verificacao_falhou`], completed, details: { expected: { allow: finalAllow.toString(), deny: finalDeny.toString() }, actual: { allow: after.allow.toString(), deny: after.deny.toString() } } }) };
    }
    // Confirma preservação de bits não administrados no resultado real
    if (((baseAllow & ~managedMasks.allow) !== (after.allow & ~managedMasks.allow)) || ((baseDeny & ~managedMasks.deny) !== (after.deny & ~managedMasks.deny))) {
      return { ok: false, res: result({ ok: false, status: 'BLOCKED', step, nextStep: null, ids, blockers: [`${step}_bits_nao_administrados_perdidos`], completed }) };
    }

    completed.push(appliedLabel);
    return { ok: true, channel: verified };
  };

  // 3. PUT cargo do tópico (Cx3 com base atual)
  const topicPutRes = await applyCx3Put(
    topicRoleId,
    OverwriteType.Role,
    'put_topic_overwrite',
    'retry_put_topic_overwrite',
    (baseAllow, baseDeny) => planTopicRoleGeneralOverwrite(topicRoleId, baseAllow, baseDeny),
    'topic_overwrite_applied',
    { allow: M_MANAGED, deny: M_MANAGED },
  );
  if (!topicPutRes.ok) return topicPutRes.res;

  // 4. PUT moderador (Cx3 com base atual)
  const moderatorPutRes = await applyCx3Put(
    moderatorRoleId,
    OverwriteType.Role,
    'put_moderator_overwrite',
    'retry_put_moderator_overwrite',
    (baseAllow, baseDeny) => planModeratorOverwrite(baseAllow, baseDeny),
    'moderator_overwrite_applied',
    { allow: M_MANAGED | MODERATOR_ALLOW_EXPECTED, deny: 0n },
  );
  if (!moderatorPutRes.ok) return moderatorPutRes.res;

  // 5. Re-fetch e verificação
  const refreshed = await fetchChannel(deps.guild, /** @type {string} */ (ids.generalChannelId));
  if (!refreshed) {
    return result({ ok: false, status: 'AMBIGUOUS', step: 'post_verify', nextStep: null, ids, blockers: ['geral_nao_encontrado_pos_verify'], completed });
  }
  const currentOverwrites = channelOverwritesToPlanFormat(refreshed, deps.guild.id, deps.botUserId, topicRoleId, moderatorRoleId);
  const conflictCheck = checkOverwriteConflicts(currentOverwrites, topicRoleId);
  if (!conflictCheck.ok) {
    return result({ ok: false, status: 'BLOCKED', step: 'post_verify', nextStep: null, ids, blockers: ['overwrites_geral_inseguros'], completed, details: { conflicts: conflictCheck.conflicts } });
  }

  const botAccessAfter = await botCanViewChannelSafe(refreshed, deps.botUserId);
  if (botAccessAfter !== true) {
    return result({ ok: false, status: 'BLOCKED', step: 'post_verify', nextStep: null, ids, blockers: ['bot_sem_view_channel_no_geral_pos_verify'], completed });
  }

  completed.push('post_verified');
  return result({
    ok: true,
    status: 'COMPLETED',
    step: 'phase_c',
    nextStep: null,
    ids,
    blockers: [],
    completed,
    details: { overwrites: currentOverwrites },
  });
}

/**
 * Fábrica do adaptador com dependências injetadas.
 * @param {AdapterDeps} deps
 */
export function createDiscordProvisioningAdapter(deps) {
  return {
    /** @param {{ roleId?: string | null, categoryId?: string | null }} ids */
    getProvisioningResources: (ids) => getProvisioningResources(deps, ids),
    /** @param {string} channelId @param {{ topicRoleId: string, moderatorRoleId: string }} ctx */
    getChannelOverwrites: (channelId, ctx) => getChannelOverwrites(deps, channelId, ctx),
    /** @param {{ categoryId: string, topicRoleId: string, moderatorRoleId: string }} ctx */
    verifyManualP5Grant: (ctx) => verifyManualP5Grant(deps, ctx),
    /**
     * LEGADO/COMPATIBILIDADE: não usar no fluxo de aprovação D12.
     * @deprecated Use executeProvisioningStep + processApprovalProvisioning.
     * @param {{ plan: any, moderatorRoleId: string, checkpoint?: any }} input
     */
    executePhaseA: (input) => executePhaseA(deps, input),
    /**
     * LEGADO/COMPATIBILIDADE: não usar no fluxo de aprovação D12.
     * @deprecated Use executeProvisioningStep + processApprovalProvisioning.
     * @param {{ topicRoleId: string, categoryId: string, moderatorRoleId: string, checkpoint?: any }} input
     */
    executePhaseC: (input) => executePhaseC(deps, input),
    /** @param {{ plan: any, moderatorRoleId: string, checkpoint: any }} input */
    reconcileProvisioningState: (input) => reconcileProvisioningState(deps, input),
    /** @param {string} op @param {{ plan?: any, moderatorRoleId: string, topicRoleId?: string|null, categoryId?: string|null, generalChannelId?: string|null, ids?: any }} input */
    executeProvisioningStep: (op, input) => executeProvisioningStep(deps, op, input),
  };
}


// ---------------------------------------------------------------------------
// Stage 4C - Operações unitárias D12 (aditivo)
// ---------------------------------------------------------------------------

/** @param {any} channel @param {string} expectedName @param {string|null} expectedParentId */
function isGeneralChannelMatch(channel, expectedName, expectedParentId) {
  if (!channel) return false;
  if (channel.type !== ChannelType.GuildText) return false;
  if (channel.name !== expectedName) return false;
  const actualParent = channel.parentId ?? null;
  if (actualParent !== expectedParentId) return false;
  return true;
}

/**
 * Reconciliação somente leitura. Não executa escrita.
 * @param {AdapterDeps} deps
 * @param {{ plan: any, moderatorRoleId: string, checkpoint: any }} input
 */
export async function reconcileProvisioningState(deps, input) {
  const { plan, moderatorRoleId, checkpoint } = input ?? {};
  /** @type {string[]} */
  const blockers = [];
  /** @type {string[]} */
  const notes = [];
  const ids = {
    roleId: checkpoint?.roleId ?? null,
    categoryId: checkpoint?.categoryId ?? null,
    generalChannelId: checkpoint?.generalChannelId ?? null,
  };
  const completed = Array.isArray(checkpoint?.completed) ? [...checkpoint.completed] : [];

  const pre = checkPreconditions(deps.guild, deps.botUserId, moderatorRoleId);
  if (!pre.ok) return { ok: false, status: 'BLOCKED', blockers: pre.blockers, ids, completed, notes };

  if (ids.roleId && !isSnowflake(ids.roleId)) return { ok: false, status: 'BLOCKED', blockers: ['role_id_invalido_checkpoint'], ids, completed, notes };
  if (ids.categoryId && !isSnowflake(ids.categoryId)) return { ok: false, status: 'BLOCKED', blockers: ['category_id_invalido_checkpoint'], ids, completed, notes };
  if (ids.generalChannelId && !isSnowflake(ids.generalChannelId)) return { ok: false, status: 'BLOCKED', blockers: ['general_channel_id_invalido_checkpoint'], ids, completed, notes };

  const [role, category, general] = await Promise.all([
    ids.roleId ? fetchRole(deps.guild, ids.roleId) : Promise.resolve(null),
    ids.categoryId ? fetchChannel(deps.guild, ids.categoryId) : Promise.resolve(null),
    ids.generalChannelId ? fetchChannel(deps.guild, ids.generalChannelId) : Promise.resolve(null),
  ]);

  if (ids.roleId) {
    if (!role) return { ok: false, status: 'AMBIGUOUS', blockers: ['cargo_checkpoint_nao_encontrado'], ids, completed, notes };
    if (role?.guild?.id && role.guild.id !== deps.guild.id) return { ok: false, status: 'BLOCKED', blockers: ['cargo_checkpoint_guild_incompativel'], ids, completed, notes };
    notes.push('role_id_confirmado');
  }

  if (ids.categoryId) {
    if (!category) return { ok: false, status: 'AMBIGUOUS', blockers: ['categoria_checkpoint_nao_encontrada'], ids, completed, notes };
    const catIdentity = validateResourceIdentity(category, deps.guild.id, ChannelType.GuildCategory, plan?.topic?.categoryName ? { name: plan.topic.categoryName } : {});
    if (!catIdentity.ok) return { ok: false, status: 'BLOCKED', blockers: catIdentity.blockers, ids, completed, notes };
    notes.push('category_id_confirmado');
  }

  if (ids.generalChannelId) {
    if (!general) return { ok: false, status: 'AMBIGUOUS', blockers: ['geral_checkpoint_nao_encontrado'], ids, completed, notes };
    const gIdentity = validateResourceIdentity(general, deps.guild.id, ChannelType.GuildText, { name: 'geral', parentId: ids.categoryId });
    if (!gIdentity.ok) {
      const gBlockers = gIdentity.blockers.map((b) => b === 'recurso_parent_incompativel' ? 'geral_checkpoint_categoria_incompativel' : b);
      return { ok: false, status: 'BLOCKED', blockers: gBlockers, ids, completed, notes };
    }
    notes.push('general_id_confirmado');
  }

  // Ambiguidade de criação: checkpoint sem ID mas recurso poderia existir - sem prova forte, bloquear.
  if (!ids.roleId && completed.includes('role_created')) {
    blockers.push('checkpoint_role_created_sem_role_id');
  }
  if (!ids.categoryId && completed.includes('category_created')) {
    blockers.push('checkpoint_category_created_sem_category_id');
  }
  if (!ids.generalChannelId && completed.includes('general_created')) {
    blockers.push('checkpoint_general_created_sem_general_channel_id');
  }

  // Se categoria conhecida e não há generalChannelId, procurar geral filho de forma conservadora
  if (ids.categoryId && !ids.generalChannelId) {
    try {
      const children = deps.guild.channels?.cache ? [...deps.guild.channels.cache.values()] : [];
      const matches = children.filter((c) => isGeneralChannelMatch(c, 'geral', ids.categoryId));
      if (matches.length === 1) {
        // evidência forte existe, mas não adotar automaticamente sem confirmação no checkpoint pelo orquestrador
        notes.push('geral_existente_detectado_nao_adotado');
        blockers.push('geral_existente_sem_checkpoint_confirmado');
      } else if (matches.length > 1) {
        blockers.push('gerais_duplicados_na_categoria');
      }
    } catch {
      notes.push('scan_geral_indisponivel');
    }
  }

  if (blockers.length > 0) {
    return { ok: false, status: blockers.some((b) => b.includes('ambiguous') || b.includes('sem_checkpoint_confirmado') || b.includes('duplicados')) ? 'AMBIGUOUS' : 'BLOCKED', blockers, ids, completed, notes, role, category, general };
  }

  return { ok: true, status: 'OK', blockers: [], ids, completed, notes, role, category, general };
}

/**
 * Executa exatamente 1 operação de escrita de provisionamento.
 * @param {AdapterDeps} deps
 * @param {string} op
 * @param {{ plan?: any, moderatorRoleId: string, topicRoleId?: string|null, categoryId?: string|null, generalChannelId?: string|null, ids?: any, preFetched?: { role?: any, category?: any, general?: any } }} input
 */
export async function executeProvisioningStep(deps, op, input) {
  const moderatorRoleId = input?.moderatorRoleId;
  const ids = {
    roleId: input?.ids?.roleId ?? input?.topicRoleId ?? null,
    categoryId: input?.ids?.categoryId ?? input?.categoryId ?? null,
    generalChannelId: input?.ids?.generalChannelId ?? input?.generalChannelId ?? null,
  };
  const preFetched = input?.preFetched ?? {};
  /** @param {string|null|undefined} id */
  const getRole = async (id) => {
    if (!isSnowflake(id)) return null;
    if (preFetched.role?.id === id) return preFetched.role;
    return fetchRole(deps.guild, id);
  };
  /** @param {string|null|undefined} id */
  const getChannel = async (id) => {
    if (!isSnowflake(id)) return null;
    if (preFetched.category?.id === id) return preFetched.category;
    if (preFetched.general?.id === id) return preFetched.general;
    return fetchChannel(deps.guild, id);
  };

  const pre = checkPreconditions(deps.guild, deps.botUserId, moderatorRoleId);
  if (!pre.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: pre.blockers });

  if (op === 'verify_manual_p5') {
    if (!ids.categoryId || !ids.roleId) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['ids_insuficientes_para_p5'] });
    return verifyManualP5Grant(deps, { categoryId: ids.categoryId, topicRoleId: ids.roleId, moderatorRoleId });
  }

  if (op === 'create_role') {
    const plan = input?.plan;
    if (!plan || plan.state !== 'READY_TO_CREATE') return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['plano_invalido_para_create_role'] });
    if (ids.roleId) {
      if (!isSnowflake(ids.roleId)) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['role_id_invalido_checkpoint'] });
      const existing = await getRole(ids.roleId);
      if (!existing) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['cargo_checkpoint_nao_encontrado'] });
      if (existing?.guild?.id && existing.guild.id !== deps.guild.id) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['cargo_checkpoint_guild_incompativel'] });
      return result({ ok: true, status: 'COMPLETED', step: op, nextStep: 'create_category', ids, blockers: [], completed: ['role_created'], details: { reused: true } });
    }
    const manageRoles = checkBotCanManageRoles(deps.guild);
    if (!manageRoles.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: manageRoles.blockers });
    let role;
    try {
      role = await deps.guild.roles.create({ name: plan.topic.name, permissions: 0n, reason: 'Provisionamento de tópico Rukia' });
    } catch (error) {
      // Sem prova confiável de que a escrita não ocorreu: tratar como ambíguo (D12).
      return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: [`create_role_failed:${errorCode(error)}`], details: { error: errorMessage(error) } });
    }
    if (!isSnowflake(role?.id)) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['role_id_invalido_apos_criacao'] });
    ids.roleId = role.id;
    const verified = await fetchRole(deps.guild, role.id);
    if (!verified) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['cargo_nao_confirmado_pos_criacao'] });
    if (verified?.guild?.id && verified.guild.id !== deps.guild.id) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['cargo_guild_incompativel_pos_criacao'] });
    return result({ ok: true, status: 'COMPLETED', step: op, nextStep: 'create_category', ids, blockers: [], completed: ['role_created'] });
  }

  if (op === 'create_category') {
    const plan = input?.plan;
    if (!plan || plan.state !== 'READY_TO_CREATE') return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['plano_invalido_para_create_category'] });
    if (!isSnowflake(ids.roleId)) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['role_id_ausente_para_create_category'] });
    if (ids.categoryId) {
      if (!isSnowflake(ids.categoryId)) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['category_id_invalido_checkpoint'] });
      const existing = await getChannel(ids.categoryId);
      if (!existing) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['categoria_checkpoint_nao_encontrada'] });
      const identity = validateResourceIdentity(existing, deps.guild.id, ChannelType.GuildCategory, { name: plan.topic?.categoryName ?? '' });
      if (!identity.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: identity.blockers });
      const botAccess = await botCanViewChannelSafe(existing, deps.botUserId);
      if (botAccess !== true) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['bot_sem_view_channel_na_categoria'] });
      return result({ ok: true, status: 'COMPLETED', step: op, nextStep: 'verify_manual_p5', ids, blockers: [], completed: ['category_created'], details: { reused: true } });
    }
    let boundPlan;
    try { boundPlan = bindTopicRoleId(plan, /** @type {string} */ (ids.roleId)); }
    catch (error) { return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['bind_role_id_failed'], details: { error: errorMessage(error) } }); }
    const hierarchy = checkRoleHierarchy(deps.guild, /** @type {string} */ (ids.roleId));
    if (!hierarchy.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: hierarchy.blockers });
    if (!boundPlan.topic?.categoryName) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['plano_sem_categoria'] });
    const permissionOverwrites = boundPlan.categoryOverwrites.map((/** @type {any} */ ow) => overwriteToDiscordData(ow, deps.guild.id, deps.botUserId, /** @type {string} */ (ids.roleId), moderatorRoleId));
    let category;
    try {
      category = await deps.guild.channels.create({ name: boundPlan.topic.categoryName, type: ChannelType.GuildCategory, permissionOverwrites, reason: 'Provisionamento de tópico Rukia' });
    } catch (error) {
      // Sem prova confiável de que a escrita não ocorreu: tratar como ambíguo (D12).
      return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: [`create_category_failed:${errorCode(error)}`], details: { error: errorMessage(error) } });
    }
    if (!isSnowflake(category?.id)) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['category_id_invalido_apos_criacao'] });
    ids.categoryId = category.id;
    const verified = await fetchChannel(deps.guild, category.id);
    if (!verified) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['categoria_nao_confirmada_pos_criacao'] });
    const identity = validateResourceIdentity(verified, deps.guild.id, ChannelType.GuildCategory, { name: boundPlan.topic?.categoryName ?? '' });
    if (!identity.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: identity.blockers });
    const botAccess = await botCanViewChannelSafe(verified, deps.botUserId);
    if (botAccess !== true) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['bot_sem_view_channel_na_categoria'] });
    return result({ ok: true, status: 'COMPLETED', step: op, nextStep: 'verify_manual_p5', ids, blockers: [], completed: ['category_created'] });
  }

  if (op === 'create_general') {
    if (!isSnowflake(ids.roleId) || !isSnowflake(ids.categoryId)) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['ids_insuficientes_para_create_general'] });
    const category = await getChannel(ids.categoryId);
    if (!category) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['categoria_nao_encontrada'] });
    const categoryIdentity = validateResourceIdentity(category, deps.guild.id, ChannelType.GuildCategory);
    if (!categoryIdentity.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: categoryIdentity.blockers });
    if (ids.generalChannelId) {
      if (!isSnowflake(ids.generalChannelId)) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['general_channel_id_invalido_checkpoint'] });
      const existing = await getChannel(ids.generalChannelId);
      if (!existing) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['geral_checkpoint_nao_encontrado'] });
      const gIdentity = validateResourceIdentity(existing, deps.guild.id, ChannelType.GuildText, { name: 'geral', parentId: ids.categoryId });
      if (!gIdentity.ok) {
        const blockers = gIdentity.blockers.map((b) => b === 'recurso_parent_incompativel' ? 'geral_checkpoint_categoria_incompativel' : b);
        return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers });
      }
      const botAccess = await botCanViewChannelSafe(existing, deps.botUserId);
      if (botAccess !== true) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['bot_sem_view_channel_no_geral'] });
      return result({ ok: true, status: 'COMPLETED', step: op, nextStep: 'put_topic_overwrite', ids, blockers: [], completed: ['general_created'], details: { reused: true } });
    }
    // segurança: não criar se já existir geral sem checkpoint confirmado
    const children = deps.guild.channels?.cache ? [...deps.guild.channels.cache.values()] : [];
    const matches = children.filter((c) => isGeneralChannelMatch(c, 'geral', ids.categoryId));
    if (matches.length === 1) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['geral_existente_sem_checkpoint_confirmado'] });
    if (matches.length > 1) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['gerais_duplicados_na_categoria'] });

    const postPlan = planInitialGeneralChannelPost(deps.botUserId);
    let postOverwrites;
    try {
      postOverwrites = postPlan.overwrites.map((ow) => overwriteToDiscordData(ow, deps.guild.id, deps.botUserId, ids.roleId, moderatorRoleId));
    } catch (error) {
      return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['overwrite_post_invalido'], details: { error: errorMessage(error) } });
    }
    let general;
    try {
      general = await deps.guild.channels.create({ name: 'geral', type: ChannelType.GuildText, parent: ids.categoryId, permissionOverwrites: postOverwrites, reason: 'Provisionamento de tópico Rukia - #geral' });
    } catch (error) {
      // Sem prova confiável de que a escrita não ocorreu: tratar como ambíguo (D12).
      return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: [`create_general_failed:${errorCode(error)}`], details: { error: errorMessage(error) } });
    }
    if (!isSnowflake(general?.id)) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['general_id_invalido_apos_criacao'] });
    ids.generalChannelId = general.id;
    const verified = await fetchChannel(deps.guild, general.id);
    if (!verified) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['geral_nao_confirmado_pos_criacao'] });
    const gIdentity = validateResourceIdentity(verified, deps.guild.id, ChannelType.GuildText, { name: 'geral', parentId: ids.categoryId });
    if (!gIdentity.ok) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: gIdentity.blockers });
    const botAccess = await botCanViewChannelSafe(verified, deps.botUserId);
    if (botAccess !== true) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['bot_sem_view_channel_no_geral'] });
    return result({ ok: true, status: 'COMPLETED', step: op, nextStep: 'put_topic_overwrite', ids, blockers: [], completed: ['general_created'] });
  }

  if (op === 'put_topic_overwrite' || op === 'put_moderator_overwrite') {
    if (!isSnowflake(ids.roleId) || !isSnowflake(ids.categoryId) || !isSnowflake(ids.generalChannelId)) {
      return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['ids_insuficientes_para_put'] });
    }
    const general = await getChannel(ids.generalChannelId);
    if (!general) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['geral_nao_encontrado_antes_put'] });
    const gIdentity = validateResourceIdentity(general, deps.guild.id, ChannelType.GuildText, { name: 'geral', parentId: ids.categoryId });
    if (!gIdentity.ok) {
      const blockers = gIdentity.blockers.map((b) => b === 'recurso_parent_incompativel' ? 'geral_checkpoint_categoria_incompativel' : b);
      return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers });
    }

    const isTopic = op === 'put_topic_overwrite';
    const targetId = isTopic ? ids.roleId : moderatorRoleId;
    const targetType = OverwriteType.Role;
    const planFn = isTopic
      ? (/** @type {string} */ baseAllow, /** @type {string} */ baseDeny) => planTopicRoleGeneralOverwrite(/** @type {string} */ (ids.roleId), baseAllow, baseDeny)
      : (/** @type {string} */ baseAllow, /** @type {string} */ baseDeny) => planModeratorOverwrite(baseAllow, baseDeny);
    const appliedLabel = isTopic ? 'topic_overwrite_applied' : 'moderator_overwrite_applied';
    const managedMasks = isTopic ? { allow: M_MANAGED, deny: M_MANAGED } : { allow: M_MANAGED | MODERATOR_ALLOW_EXPECTED, deny: 0n };
    const nextStep = isTopic ? 'put_moderator_overwrite' : 'ensure_panel';

    const existing = getOverwriteBitfields(general, targetId);
    const baseAllow = existing ? existing.allow : 0n;
    const baseDeny = existing ? existing.deny : 0n;

    const planned = planFn(baseAllow.toString(), baseDeny.toString());
    if (!planned?.overwrite) return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: [`${op}_invalido`], details: planned?.composition ?? null });
    const finalAllow = BigInt(planned.overwrite.allow);
    const finalDeny = BigInt(planned.overwrite.deny);

    // Cx3: preservação de bits não administrados
    if (((baseAllow & ~managedMasks.allow) !== (finalAllow & ~managedMasks.allow)) || ((baseDeny & ~managedMasks.deny) !== (finalDeny & ~managedMasks.deny))) {
      return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: [`${op}_perderia_bits_nao_administrados`] });
    }

    // Se já está no estado esperado, pode marcar concluído (idempotente)
    if (existing && existing.allow === finalAllow && existing.deny === finalDeny) {
      return result({ ok: true, status: 'COMPLETED', step: op, nextStep, ids, blockers: [], completed: [appliedLabel], details: { reused: true } });
    }

    // Divergência em bits administrados com conflito: bloquear, nunca corrigir automaticamente
    const p5DenyBits = /** @type {bigint} */ (PermissionFlagsBits.AttachFiles | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.SendVoiceMessages);
    const p5AllowBits = /** @type {bigint} */ (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.ReadMessageHistory);
    const managedConflict = ((existing?.allow ?? 0n) & p5DenyBits) !== 0n || ((existing?.deny ?? 0n) & p5AllowBits) !== 0n;
    if (isTopic && managedConflict && !(existing && existing.allow === finalAllow && existing.deny === finalDeny)) {
      // Se estado atual difere do esperado por conflito em bits administrados, bloquear
      const currentManagedDiffers = !existing || existing.allow !== finalAllow || existing.deny !== finalDeny;
      const hasManagedConflict = ((existing?.allow ?? 0n) & p5DenyBits) !== 0n || ((existing?.deny ?? 0n) & p5AllowBits) !== 0n;
      if (currentManagedDiffers && hasManagedConflict) {
        return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: [`${op}_conflito_bits_administrados`] });
      }
    }
    if (!isTopic) {
      const modConflict = ((existing?.deny ?? 0n) & MODERATOR_ALLOW_EXPECTED) !== 0n;
      if (modConflict && !(existing && existing.allow === finalAllow && existing.deny === finalDeny)) {
        return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: [`${op}_conflito_bits_administrados`] });
      }
    }

    try {
      await general.permissionOverwrites.edit(targetId, bitfieldsToPermissionOptions(finalAllow, finalDeny), { type: targetType, reason: `Provisionamento de tópico Rukia - ${op}` });
    } catch (error) {
      return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: [`${op}_failed:${errorCode(error)}`], details: { error: errorMessage(error) } });
    }

    const verifiedChannel = await fetchChannel(deps.guild, ids.generalChannelId);
    if (!verifiedChannel) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep: null, ids, blockers: ['geral_nao_encontrado_pos_put'] });
    const after = getOverwriteBitfields(verifiedChannel, targetId);
    if (!after) return result({ ok: false, status: 'AMBIGUOUS', step: op, nextStep, ids, blockers: [`${op}_overwrite_ausente_pos_put`] });
    if (after.allow !== finalAllow || after.deny !== finalDeny) {
      // Se o estado lido confirma conflito Cx3 em bits administrados, bloquear; caso contrário, ambíguo por falha de verificação pós-escrita.
      const topicManagedConflict = ((after.allow & p5DenyBits) !== 0n) || ((after.deny & p5AllowBits) !== 0n);
      const modManagedConflict = (after.deny & MODERATOR_ALLOW_EXPECTED) !== 0n;
      const verifiedManagedConflict = isTopic ? topicManagedConflict : modManagedConflict;
      const status = verifiedManagedConflict ? 'BLOCKED' : 'AMBIGUOUS';
      return result({ ok: false, status, step: op, nextStep, ids, blockers: [verifiedManagedConflict ? `${op}_conflito_bits_administrados_verificado` : `${op}_verificacao_falhou`], details: { expected: { allow: finalAllow.toString(), deny: finalDeny.toString() }, actual: { allow: after.allow.toString(), deny: after.deny.toString() } } });
    }
    if (((baseAllow & ~managedMasks.allow) !== (after.allow & ~managedMasks.allow)) || ((baseDeny & ~managedMasks.deny) !== (after.deny & ~managedMasks.deny))) {
      return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: [`${op}_bits_nao_administrados_perdidos`] });
    }
    return result({ ok: true, status: 'COMPLETED', step: op, nextStep, ids, blockers: [], completed: [appliedLabel] });
  }

  return result({ ok: false, status: 'BLOCKED', step: op, nextStep: null, ids, blockers: ['op_invalida'] });
}
