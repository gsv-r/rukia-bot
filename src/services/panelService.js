import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from 'discord.js';

import { fetchGuildSnapshot, findValidTopics } from './topicService.js';
import { withKeyLock } from './guildLock.js';
import { EXPERIENCE_CHANNEL_ID } from './fixedChannels.js';

export const PANEL_MARKER = 'las-noches:painel:v1';
export const PANEL_CUSTOM_IDS = /** @type {const} */ ({
  TOGGLE_PREFIX: 'painel:t:',
  // compat legado
  OPEN: 'painel:abrir',
  LEGACY_TOGGLE_PREFIX: 'painel:alternar:',
  PAGE_PREFIX: 'painel:pagina:',
});

export const PANEL_TITLE = 'Escolha seus tópicos';
export const PANEL_DESCRIPTION = 'Toque nos tópicos que você quer acompanhar.\nOs canais vão aparecer pra você.\nPode mudar quando quiser.';
export const TOPICS_PER_MESSAGE = 25;
const PANEL_TOPICS_TTL_MS = 45_000;

/** @type {Map<string, { topics: any[], at: number }>} */
const panelTopicsCache = new Map();

/** @param {string} guildId */
export function invalidatePanelTopicsCache(guildId) {
  if (typeof guildId === 'string') panelTopicsCache.delete(guildId);
}

export function _resetPanelTopicsCacheForTests() {
  panelTopicsCache.clear();
}

/**
 * Atualiza o painel público de #sua-experiencia para refletir tópicos válidos atuais.
 * Invalida cache, busca snapshot fresco e garante painel. Não exclui canais/categorias/histórico.
 * @param {{ guild: any, config: { guildId: string, memberRoleId: string, moderatorRoleId: string }, logger?: any }} deps
 */
export async function refreshPanelForGuild(deps) {
  const { guild, config, logger } = deps ?? {};
  const guildId = guild?.id;
  if (!guild || !config || guildId !== config.guildId) {
    return { ok: false, skipped: true, reason: 'guild_ignorada' };
  }
  return withKeyLock(`panel-sync:${guildId}`, async () => {
    invalidatePanelTopicsCache(guildId);
    const botUserId = guild?.client?.user?.id ?? guild?.members?.me?.id ?? null;
    if (typeof botUserId !== 'string' || botUserId.length === 0) {
      return { ok: false, skipped: false, reason: 'bot_user_indisponivel' };
    }
    /** @type {any} */
    let channel = null;
    try {
      channel = guild.channels?.cache?.get?.(EXPERIENCE_CHANNEL_ID)
        ?? await guild.channels?.fetch?.(EXPERIENCE_CHANNEL_ID);
    } catch {
      // keep channel null
    }
    if (!channel) {
      return { ok: false, skipped: false, reason: 'experience_channel_indisponivel' };
    }
    return ensurePanel({
      channel,
      guild,
      botUserId,
      memberRoleId: config.memberRoleId,
      moderatorRoleId: config.moderatorRoleId,
      logger,
    });
  });
}

/**
 * @param {{ guild: any, guildId?: string, memberRoleId: string, moderatorRoleId: string, botMemberId?: string|null, force?: boolean }} input
 */
export async function getValidTopicsCached(input) {
  const guildId = input.guildId ?? input.guild?.id;
  if (!guildId) throw new Error('guildId_ausente');
  const now = Date.now();
  const cached = panelTopicsCache.get(guildId);
  if (!input.force && cached && (now - cached.at) < PANEL_TOPICS_TTL_MS) {
    return { topics: cached.topics, source: 'cache' };
  }
  const snapshot = await fetchGuildSnapshot(input.guild);
  const topics = getValidTopicsForPanel(snapshot, {
    guildId: snapshot.guildId ?? guildId,
    memberRoleId: input.memberRoleId,
    moderatorRoleId: input.moderatorRoleId,
    botMemberId: /** @type {any} */ (snapshot).botMemberId ?? input.botMemberId ?? input.guild?.members?.me?.id ?? input.guild?.client?.user?.id ?? null,
  });
  panelTopicsCache.set(guildId, { topics, at: now });
  return { topics, source: 'fetch', snapshot };
}

/** @param {unknown} value */
function isSnowflake(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

/** @param {any} embed */
function getFooterText(embed) {
  return embed?.footer?.text ?? embed?.data?.footer?.text ?? null;
}

/** @param {string|null|undefined} text */
function hasPanelMarker(text) {
  return typeof text === 'string' && (text === PANEL_MARKER || text.startsWith(`${PANEL_MARKER} `) || text.startsWith(`${PANEL_MARKER}(`) || text.startsWith(`${PANEL_MARKER} •`));
}

/** @param {any} message @param {string} botUserId */
function isPanelMessage(message, botUserId) {
  if (!message || message.author?.id !== botUserId) return false;
  const embed = message.embeds?.[0];
  return hasPanelMarker(getFooterText(embed));
}

/** @param {any[]} [topics] */
function normalizeTopics(topics) {
  return (topics ?? []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR'));
}

/** @param {any[]} topics @param {number} index @param {number} total */
export function buildPublicPanelMessage(topics, index = 0, total = 1) {
  const footer = total > 1 ? `${PANEL_MARKER} • ${index + 1}/${total}` : PANEL_MARKER;
  const embed = new EmbedBuilder()
    .setTitle(PANEL_TITLE)
    .setDescription(PANEL_DESCRIPTION)
    .setFooter({ text: footer });

  /** @type {ActionRowBuilder<ButtonBuilder>[]} */
  const rows = [];
  for (let i = 0; i < topics.length; i += 5) {
    const row = /** @type {ActionRowBuilder<ButtonBuilder>} */ (new ActionRowBuilder());
    for (const topic of topics.slice(i, i + 5)) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`${PANEL_CUSTOM_IDS.TOGGLE_PREFIX}${topic.roleId}`)
          .setLabel(topic.name)
          .setStyle(ButtonStyle.Secondary),
      );
    }
    rows.push(row);
  }

  return { embeds: [embed], components: rows, allowedMentions: { parse: [] } };
}

/** @param {any[]} topics */
export function buildPublicPanelMessages(topics) {
  const normalized = normalizeTopics(topics);
  if (normalized.length === 0) {
    return [buildPublicPanelMessage([], 0, 1)];
  }
  /** @type {any[]} */
  const messages = [];
  for (let i = 0; i < normalized.length; i += TOPICS_PER_MESSAGE) {
    const chunk = normalized.slice(i, i + TOPICS_PER_MESSAGE);
    const index = messages.length;
    messages.push({ chunk, index });
  }
  const total = messages.length;
  return messages.map((m) => buildPublicPanelMessage(m.chunk, m.index, total));
}

// Compat: mensagem informativa antiga sem args
export function buildPanelMessage() {
  const embed = new EmbedBuilder()
    .setTitle(PANEL_TITLE)
    .setDescription(PANEL_DESCRIPTION)
    .setFooter({ text: PANEL_MARKER });
  return { embeds: [embed], components: [], allowedMentions: { parse: [] } };
}

/** @param {any} a @param {any} b */
function samePanelContent(a, b) {
  const ea = a?.embeds?.[0];
  const eb = b?.embeds?.[0];
  const titleA = ea?.data?.title ?? ea?.title;
  const titleB = eb?.data?.title ?? eb?.title;
  const descA = ea?.data?.description ?? ea?.description;
  const descB = eb?.data?.description ?? eb?.description;
  const footA = ea?.data?.footer?.text ?? ea?.footer?.text;
  const footB = eb?.data?.footer?.text ?? eb?.footer?.text;
  const rowsA = a?.components ?? [];
  const rowsB = b?.components ?? [];
  const compA = JSON.stringify(rowsA.flatMap((/** @type {any} */ row) => (row?.components ?? []).map((/** @type {any} */ c) => ({ custom_id: c.data?.custom_id ?? c.customId, label: c.data?.label ?? c.label, style: c.data?.style ?? c.style, disabled: c.data?.disabled ?? c.disabled }))));
  const compB = JSON.stringify(rowsB.flatMap((/** @type {any} */ row) => (row?.components ?? []).map((/** @type {any} */ c) => ({ custom_id: c.data?.custom_id ?? c.customId, label: c.data?.label ?? c.label, style: c.data?.style ?? c.style, disabled: c.data?.disabled ?? c.disabled }))));
  return titleA === titleB && descA === descB && footA === footB && compA === compB;
}

/** @param {any} channel @param {string} botUserId */
export async function findPanelMessages(channel, botUserId) {
  /** @type {any[]} */
  const found = [];
  let before;
  let exhausted = false;
  while (!exhausted) {
    /** @type {any} */
    const fetched = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    const values = Array.isArray(fetched) ? fetched : [...fetched.values()];
    if (values.length === 0) break;
    for (const msg of values) {
      if (isPanelMessage(msg, botUserId)) found.push(msg);
    }
    const last = values[values.length - 1];
    before = last?.id;
    if (!isSnowflake(before) || values.length < 100) exhausted = true;
  }
  found.sort((a, b) => {
    try { return BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0; } catch { return 0; }
  });
  return found;
}

/**
 * Garante o painel permanente em #sua-experiencia. Suporta múltiplas mensagens quando >25 tópicos.
 * @param {{ channel: any, guild?: any, botUserId: string, memberRoleId?: string, moderatorRoleId?: string, topics?: any[], logger?: any }} deps
 */
export async function ensurePanel(deps) {
  const { channel, guild, botUserId, memberRoleId, moderatorRoleId, topics: topicsArg, logger } = deps ?? {};
  const result = {
    ok: false,
    action: 'blocked',
    messageId: /** @type {string|null} */ (null),
    messageIds: /** @type {string[]} */ ([]),
    warnings: /** @type {string[]} */ ([]),
    errors: /** @type {string[]} */ ([]),
    writeAttempted: false,
    ambiguous: false,
  };
  if (!channel || !isSnowflake(botUserId)) { result.errors.push('deps_invalidas'); return result; }

  let topics = topicsArg;
  let topicsUnknown = false;
  if (!Array.isArray(topics) && guild && isSnowflake(memberRoleId) && isSnowflake(moderatorRoleId)) {
    try {
      const snapshot = await fetchGuildSnapshot(guild);
      topics = getValidTopicsForPanel(snapshot, { guildId: snapshot.guildId ?? guild.id, memberRoleId, moderatorRoleId, botMemberId: /** @type {any} */ (snapshot).botMemberId ?? botUserId });
    } catch (error) {
      result.warnings.push(`fetch_topics_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
      topicsUnknown = true;
    }
  }

  let panels;
  try {
    panels = await findPanelMessages(channel, botUserId);
  } catch (error) {
    result.action = 'error';
    result.writeAttempted = false;
    result.ambiguous = false;
    result.errors.push(`fetch_panels_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
    return result;
  }

  if (topicsUnknown) {
    if (panels.length > 0) {
      result.ok = true;
      result.action = 'unchanged';
      result.writeAttempted = false;
      result.ambiguous = false;
      result.messageId = panels[0].id;
      result.messageIds = panels.map((p) => p.id);
      return result;
    }
    // Sem painel existente e sem tópicos: cria painel vazio para manter idempotência; será atualizado quando tópicos forem resolvíveis.
    topics = [];
  }

  if (!topicsUnknown && Array.isArray(topics)) {
    const gid = guild?.id ?? channel?.guildId ?? channel?.guild?.id ?? null;
    if (typeof gid === 'string') {
      panelTopicsCache.set(gid, { topics: normalizeTopics(topics), at: Date.now() });
    }
  }
  const desiredMessages = Array.isArray(topics) ? buildPublicPanelMessages(topics) : [buildPanelMessage()];
  const kept = panels.slice(0, desiredMessages.length);
  const surplus = panels.slice(desiredMessages.length);
  if (surplus.length > 0) {
    result.warnings.push('paineis_excedentes_detectados');
  }

  /** @param {string} action @param {boolean} ambiguous @param {any} error */
  const fail = (action, ambiguous, error) => {
    result.ok = false;
    result.action = 'error';
    result.writeAttempted = true;
    result.ambiguous = ambiguous;
    result.errors.push(`${action}:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
    return result;
  };

  // Atualiza/cria mensagens necessárias em ordem
  for (let i = 0; i < desiredMessages.length; i++) {
    const desired = desiredMessages[i];
    const existing = kept[i];
    if (!existing) {
      try {
        const sent = await channel.send(desired);
        result.writeAttempted = true;
        if (sent?.id) result.messageIds.push(sent.id);
      } catch (error) {
        return fail('create_panel_falhou', true, error);
      }
      continue;
    }

    const current = { embeds: existing.embeds, components: existing.components };
    if (samePanelContent(current, desired)) {
      result.messageIds.push(existing.id);
      continue;
    }
    try {
      const edited = await existing.edit(desired);
      result.writeAttempted = true;
      result.messageIds.push(edited?.id ?? existing.id);
    } catch (error) {
      return fail('edit_panel_falhou', true, error);
    }
  }

  // Remove excedentes apenas se forem painéis nossos identificados
  for (const msg of surplus) {
    try {
      if (typeof msg.delete === 'function') {
        await msg.delete();
        result.writeAttempted = true;
      } else {
        result.warnings.push('painel_excedente_nao_removido');
      }
    } catch (error) {
      result.warnings.push(`painel_excedente_nao_removido:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
      try { logger?.warn?.('[panel] falha ao remover painel excedente', { id: msg?.id }); } catch { /* ignore */ }
    }
  }

  result.ok = true;
  result.action = result.writeAttempted ? (panels.length === 0 ? 'created' : 'updated') : 'unchanged';
  if (panels.length === desiredMessages.length && !result.writeAttempted) result.action = 'unchanged';
  result.messageId = result.messageIds[0] ?? null;
  result.ambiguous = false;
  return result;
}

/** @param {any} snapshot @param {any} options */
export function getValidTopicsForPanel(snapshot, options) {
  const result = findValidTopics(snapshot, options);
  return result.topics.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * Botões de tópico. Para painel público, memberRoleIds vazio => todos Secondary.
 * @param {{ topics: any[], memberRoleIds?: string[], page?: number, publicPanel?: boolean }} input
 */
export function buildTopicButtons(input) {
  const { topics, memberRoleIds = [], page = 0, publicPanel = false } = input;
  const perPage = TOPICS_PER_MESSAGE;
  const totalPages = Math.max(1, Math.ceil(topics.length / perPage));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const start = safePage * perPage;
  const pageTopics = topics.slice(start, start + perPage);
  const memberSet = new Set(publicPanel ? [] : memberRoleIds);

  /** @type {ActionRowBuilder<ButtonBuilder>[]} */
  const rows = [];
  for (let i = 0; i < pageTopics.length; i += 5) {
    const row = /** @type {ActionRowBuilder<ButtonBuilder>} */ (new ActionRowBuilder());
    for (const topic of pageTopics.slice(i, i + 5)) {
      const selected = !publicPanel && memberSet.has(topic.roleId);
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(publicPanel ? `${PANEL_CUSTOM_IDS.TOGGLE_PREFIX}${topic.roleId}` : `${PANEL_CUSTOM_IDS.LEGACY_TOGGLE_PREFIX}${safePage}:${topic.roleId}`)
          .setLabel(topic.name)
          .setStyle(selected ? ButtonStyle.Success : ButtonStyle.Secondary),
      );
    }
    rows.push(row);
  }

  if (!publicPanel && totalPages > 1) {
    rows.push(/** @type {ActionRowBuilder<ButtonBuilder>} */ (/** @type {unknown} */ (new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${PANEL_CUSTOM_IDS.PAGE_PREFIX}${safePage - 1}`).setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
      new ButtonBuilder().setCustomId(`${PANEL_CUSTOM_IDS.PAGE_PREFIX}${safePage + 1}`).setLabel('Próxima').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= totalPages - 1),
    ))));
  }

  return { components: rows, page: safePage, totalPages, pageTopics, topicIds: pageTopics.map((t) => t.roleId) };
}

/** @deprecated compat */
/** @param {any} input */
export function buildTopicSelect(input) {
  return buildTopicButtons(input);
}

/**
 * @param {{ selectedRoleIds: string[], memberRoleIds: string[], pageTopicIds: string[], validTopicIds: string[] }} input
 */
export function computeTopicDiff(input) {
  const validSet = new Set(input.validTopicIds);
  const pageSet = new Set(input.pageTopicIds);
  const memberSet = new Set(input.memberRoleIds);
  const selectedValid = input.selectedRoleIds.filter((id) => validSet.has(id) && pageSet.has(id));
  const selectedSet = new Set(selectedValid);
  const ignored = input.selectedRoleIds.filter((id) => !validSet.has(id));
  const outOfPage = input.selectedRoleIds.filter((id) => validSet.has(id) && !pageSet.has(id));
  const toAdd = selectedValid.filter((id) => !memberSet.has(id));
  const toRemove = input.pageTopicIds.filter((id) => memberSet.has(id) && !selectedSet.has(id) && validSet.has(id));
  return { toAdd, toRemove, ignored, ignoredDetails: ignored.map((id) => ({ id, reason: 'id_invalido_ou_indisponivel' })), outOfPage: outOfPage.map((id) => ({ id, reason: 'fora_pagina_atual' })), selectedValid };
}

/**
 * Aplica seleção de tópicos. Nunca usa roles.set.
 * @param {{ member: any, toAdd: string[], toRemove: string[], reason?: string }} input
 */
export async function applyTopicRoles(input) {
  const { member, toAdd, toRemove, reason = 'Painel de tópicos Rukia' } = input;
  const result = { ok: true, added: /** @type {string[]} */ ([]), removed: /** @type {string[]} */ ([]), errors: /** @type {string[]} */ ([]) };
  if (toAdd.length > 0) {
    try {
      await member.roles.add(toAdd, reason);
      result.added.push(...toAdd);
    } catch (error) {
      result.ok = false;
      result.errors.push(`add_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
    }
  }
  if (toRemove.length > 0) {
    try {
      await member.roles.remove(toRemove, reason);
      result.removed.push(...toRemove);
    } catch (error) {
      result.ok = false;
      result.errors.push(`remove_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
    }
  }
  return result;
}

/** @param {any} member */
function getMemberRoleIds(member) {
  return [...(member?.roles?.cache?.keys?.() ?? member?.roles?.cache?.map?.((/** @type {any} */ r) => r.id) ?? [])];
}

/** @param {any[]} topics @param {string} roleId */
function roleDisplay(topics, roleId) {
  const topic = (topics ?? []).find((t) => t.roleId === roleId);
  return topic?.name ?? 'tópico';
}

/**
 * @param {any[]} topics
 * @param {string[]} memberRoleIds
 * @param {number} page
 */
function buildPrivatePanelComponents(topics, memberRoleIds, page) {
  const view = buildTopicButtons({ topics, memberRoleIds, page, publicPanel: false });
  return { components: view.components, page: view.page, totalPages: view.totalPages, pageTopicIds: view.topicIds };
}

/**
 * Toggle de tópico com resposta efêmera individual. Nunca altera mensagem pública.
 * Após sucesso em add/remove, não faz refetch forçado: usa estado pré-operação + alteração confirmada.
 * @param {{ snapshot?: any, topics?: any[], guild?: any, userId?: string, member?: any, roleId: string, memberRoleId: string, moderatorRoleId: string, page?: number }} input
 */
export async function handlePanelToggle(input) {
  const { roleId, memberRoleId, moderatorRoleId } = input;
  const page = Number.isInteger(input.page) && (input.page ?? 0) >= 0 ? /** @type {number} */ (input.page) : 0;
  const guild = input.guild ?? input.member?.guild ?? null;
  const userId = input.userId ?? input.member?.id ?? input.member?.user?.id;
  const guildId = guild?.id ?? input.snapshot?.guildId ?? 'unknown';
  const lockKey = `panel:${guildId}:${userId}`;

  return withKeyLock(lockKey, async () => {
    const fetchFreshMember = async () => {
      if (guild?.members?.fetch) return guild.members.fetch({ user: userId, force: true });
      if (typeof input.member?.fetch === 'function') return input.member.fetch();
      throw new Error('member_fetch_indisponivel');
    };

    if (!guild || !userId) {
      return { ok: false, status: 'error', ephemeral: true, content: 'Não deu pra confirmar seus tópicos agora. Tenta de novo.' };
    }

    /** @type {any[]} */
    let topics;
    if (Array.isArray(input.topics)) {
      topics = normalizeTopics(input.topics);
    } else if (input.snapshot) {
      topics = getValidTopicsForPanel(input.snapshot, {
        guildId: input.snapshot.guildId ?? guildId,
        memberRoleId,
        moderatorRoleId,
        botMemberId: input.snapshot.botMemberId,
      });
    } else {
      const fetched = await getValidTopicsCached({ guild, guildId, memberRoleId, moderatorRoleId, botMemberId: guild?.members?.me?.id ?? guild?.client?.user?.id ?? null });
      topics = fetched.topics;
    }

    const validTopicIds = new Set(topics.map((t) => t.roleId));
    if (!validTopicIds.has(roleId)) {
      // Se tópico não está no cache, tenta um refresh forçado uma vez para evitar falso negativo por cache stale.
      if (!input.snapshot && !Array.isArray(input.topics)) {
        try {
          const refreshed = await getValidTopicsCached({ guild, guildId, memberRoleId, moderatorRoleId, botMemberId: guild?.members?.me?.id ?? guild?.client?.user?.id ?? null, force: true });
          topics = refreshed.topics;
        } catch { /* mantém topics atuais */ }
      }
    }
    const validAfterRefresh = new Set(topics.map((t) => t.roleId));
    if (!validAfterRefresh.has(roleId)) {
      return { ok: true, status: 'ignored', ephemeral: true, content: 'Esse tópico não está mais disponível.' };
    }

    /** @type {any} */
    let currentMember;
    /** @type {string[]} */
    let currentRoleIds;
    try {
      currentMember = await fetchFreshMember();
      currentRoleIds = getMemberRoleIds(currentMember);
    } catch {
      return { ok: false, status: 'unconfirmed', ephemeral: true, content: 'Não deu pra confirmar seus tópicos agora. Tenta de novo.' };
    }

    const isAuthorized = currentRoleIds.includes(memberRoleId) || currentRoleIds.includes(moderatorRoleId);
    if (!isAuthorized) return { ok: false, status: 'unauthorized', ephemeral: true, content: 'Você não pode usar esse painel.' };

    const name = roleDisplay(topics, roleId);
    const hadRole = currentRoleIds.includes(roleId);
    const applied = await applyTopicRoles({
      member: currentMember,
      toAdd: hadRole ? [] : [roleId],
      toRemove: hadRole ? [roleId] : [],
    });

    if (!applied.ok) {
      // Falha: não apresenta alteração como concluída. Reconstrói UI com estado pré-operação.
      const panel = buildPrivatePanelComponents(topics, currentRoleIds, page);
      return {
        ok: false,
        status: 'partial',
        ephemeral: true,
        content: `Não deu pra mudar **${name}**. Tenta de novo.`,
        components: panel.components,
        page: panel.page,
        totalPages: panel.totalPages,
        applied,
      };
    }

    // Sucesso: atualiza estado local sem refetch forçado.
    const effectiveRoleIds = hadRole
      ? currentRoleIds.filter((id) => id !== roleId)
      : [...currentRoleIds, roleId];
    const panel = buildPrivatePanelComponents(topics, effectiveRoleIds, page);
    const content = hadRole
      ? `Você saiu de **${name}**.`
      : `Você entrou em **${name}**. O canal já deve aparecer pra você.`;
    return {
      ok: true,
      status: 'ok',
      ephemeral: true,
      content,
      components: panel.components,
      page: panel.page,
      totalPages: panel.totalPages,
      applied,
    };
  });
}

/**
 * Constrói resposta efêmera do painel privado (sem alternar tópico). Usado para navegação de página.
 * @param {{ guild?: any, snapshot?: any, topics?: any[], userId?: string, member?: any, memberRoleId: string, moderatorRoleId: string, page?: number }} input
 */
export async function buildPrivatePanelResponse(input) {
  const { memberRoleId, moderatorRoleId, page = 0 } = input;
  const guild = input.guild ?? input.member?.guild ?? null;
  const userId = input.userId ?? input.member?.id ?? input.member?.user?.id;
  if (!guild || !userId) return { ok: false, status: 'error', ephemeral: true, content: 'Não deu pra abrir o painel agora. Tenta de novo.' };

  /** @type {any} */
  let realMember;
  try {
    if (guild?.members?.fetch) {
      realMember = await guild.members.fetch({ user: userId, force: true });
    } else if (typeof input.member?.fetch === 'function') {
      realMember = await input.member.fetch();
    } else {
      throw new Error('member_fetch_indisponivel');
    }
  } catch {
    return { ok: false, status: 'error', ephemeral: true, content: 'Não deu pra confirmar seus tópicos agora. Tenta de novo.' };
  }

  const memberRoleIds = getMemberRoleIds(realMember);
  const isAuthorized = memberRoleIds.includes(memberRoleId) || memberRoleIds.includes(moderatorRoleId);
  if (!isAuthorized) return { ok: false, status: 'unauthorized', ephemeral: true, content: 'Você não pode usar esse painel.' };

  /** @type {any[]} */
  let topics;
  if (Array.isArray(input.topics)) {
    topics = normalizeTopics(input.topics);
  } else if (input.snapshot) {
    topics = getValidTopicsForPanel(input.snapshot, { guildId: input.snapshot.guildId ?? guild.id, memberRoleId, moderatorRoleId, botMemberId: input.snapshot.botMemberId });
  } else {
    const fetched = await getValidTopicsCached({ guild, guildId: guild.id, memberRoleId, moderatorRoleId, botMemberId: guild?.members?.me?.id ?? guild?.client?.user?.id ?? null });
    topics = fetched.topics;
  }

  if (topics.length === 0) return { ok: true, status: 'empty', ephemeral: true, content: 'Ainda não tem tópicos disponíveis.' };

  const panel = buildPrivatePanelComponents(topics, memberRoleIds, page);
  const pageNote = panel.totalPages > 1 ? ` Página ${panel.page + 1}/${panel.totalPages}.` : '';
  return {
    ok: true,
    status: 'ok',
    ephemeral: true,
    content: `Toque em um tópico pra entrar ou sair.${pageNote}`,
    components: panel.components,
    page: panel.page,
    totalPages: panel.totalPages,
    pageTopicIds: panel.pageTopicIds,
  };
}

/**
 * Compat legado para testes/fluxos antigos; não usado pelo painel público.
 * @param {{ snapshot: any, guild?: any, userId?: string, member?: any, memberRoleId: string, moderatorRoleId: string, page?: number }} input
 */
export async function buildPanelOpenResponse(input) {
  const { snapshot, memberRoleId, moderatorRoleId, page = 0 } = input;
  const guild = input.guild ?? input.member?.guild ?? null;
  const userId = input.userId ?? input.member?.id ?? input.member?.user?.id;
  if (!guild || !userId) return { ok: false, status: 'error', ephemeral: true, content: 'Não deu pra abrir o painel agora. Tenta de novo.' };

  /** @type {any} */
  let realMember;
  try {
    if (guild?.members?.fetch) {
      realMember = await guild.members.fetch({ user: userId, force: true });
    } else if (typeof input.member?.fetch === 'function') {
      realMember = await input.member.fetch();
    } else {
      throw new Error('member_fetch_indisponivel');
    }
  } catch {
    return { ok: false, status: 'error', ephemeral: true, content: 'Não deu pra confirmar seus tópicos agora. Tenta de novo.' };
  }

  const memberRoleIds = getMemberRoleIds(realMember);
  const isAuthorized = memberRoleIds.includes(memberRoleId) || memberRoleIds.includes(moderatorRoleId);
  if (!isAuthorized) return { ok: false, status: 'unauthorized', ephemeral: true, content: 'Você não pode usar esse painel.' };

  const topics = getValidTopicsForPanel(snapshot, { guildId: snapshot.guildId ?? guild.id, memberRoleId, moderatorRoleId, botMemberId: snapshot.botMemberId });
  if (topics.length === 0) return { ok: true, status: 'empty', ephemeral: true, content: 'Ainda não tem tópicos disponíveis.' };

  const view = buildTopicButtons({ topics, memberRoleIds, page, publicPanel: false });
  const pageNote = view.totalPages > 1 ? ` Página ${view.page + 1}/${view.totalPages}.` : '';
  return {
    ok: true,
    status: 'ok',
    ephemeral: true,
    content: `Toque em um tópico pra entrar ou sair.${pageNote}`,
    components: view.components,
    page: view.page,
    totalPages: view.totalPages,
    pageTopicIds: view.topicIds,
  };
}

/** @deprecated compat */
/** @param {any} input */
export async function handlePanelSelect(input) {
  const { selectedRoleIds } = input;
  const memberRoleIds = getMemberRoleIds(input.member);
  const topics = getValidTopicsForPanel(input.snapshot, {
    guildId: input.snapshot.guildId,
    memberRoleId: input.memberRoleId,
    moderatorRoleId: input.moderatorRoleId,
    botMemberId: input.snapshot.botMemberId,
  });
  const validTopicIds = topics.map((t) => t.roleId);
  const view = buildTopicButtons({ topics, memberRoleIds, page: input.page ?? 0, publicPanel: false });
  const diff = computeTopicDiff({ selectedRoleIds: selectedRoleIds ?? [], memberRoleIds, pageTopicIds: view.topicIds, validTopicIds });
  const applied = await applyTopicRoles({ member: input.member, toAdd: diff.toAdd, toRemove: diff.toRemove });
  const updatedView = buildTopicButtons({ topics, memberRoleIds: getMemberRoleIds(input.member), page: view.page, publicPanel: false });
  const lines = [];
  if (applied.added.length > 0) lines.push(`Adicionados: ${applied.added.length}.`);
  if (applied.removed.length > 0) lines.push(`Removidos: ${applied.removed.length}.`);
  if (diff.ignored.length > 0) lines.push('Alguns tópicos selecionados não estão mais disponíveis.');
  if (diff.outOfPage.length > 0) lines.push('Tópicos de outra página foram ignorados; a seleção altera apenas a página exibida.');
  if (applied.errors.length > 0) lines.push('Algumas alterações não puderam ser aplicadas.');
  if (lines.length === 0) lines.push('Nenhuma alteração foi necessária.');
  return { ok: applied.ok, status: applied.ok ? 'ok' : 'partial', ephemeral: true, content: lines.join(' '), components: updatedView.components, page: updatedView.page, totalPages: updatedView.totalPages, pageTopicIds: updatedView.topicIds, diff, applied };
}
