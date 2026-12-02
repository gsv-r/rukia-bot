import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';

import { findValidTopics } from './topicService.js';

export const PANEL_MARKER = 'las-noches:painel:v1';
export const PANEL_CUSTOM_IDS = /** @type {const} */ ({
  OPEN: 'painel:abrir',
  SELECT: 'painel:selecionar',
  PAGE_PREFIX: 'painel:pagina:',
});

export const PANEL_TITLE = 'PERSONALIZE SUA EXPERIÊNCIA';
export const PANEL_DESCRIPTION = 'Escolha os tópicos que deseja acompanhar na Rukia.\nOs canais dos tópicos escolhidos aparecerão para você.\nVocê pode alterar suas escolhas quando quiser.';
export const PANEL_BUTTON_LABEL = 'ESCOLHER TÓPICOS';
export const TOPICS_PER_PAGE = 25;

/** @param {unknown} value */
function isSnowflake(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

/** @param {any} embed */
function getFooterText(embed) {
  return embed?.footer?.text ?? embed?.data?.footer?.text ?? null;
}

/** @param {any} message @param {string} botUserId */
function isPanelMessage(message, botUserId) {
  if (!message || message.author?.id !== botUserId) return false;
  const embed = message.embeds?.[0];
  return getFooterText(embed) === PANEL_MARKER;
}

export function buildPanelMessage() {
  const embed = new EmbedBuilder()
    .setTitle(PANEL_TITLE)
    .setDescription(PANEL_DESCRIPTION)
    .setFooter({ text: PANEL_MARKER });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(PANEL_CUSTOM_IDS.OPEN).setLabel(PANEL_BUTTON_LABEL).setStyle(ButtonStyle.Primary),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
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
  const compA = JSON.stringify(a?.components?.[0]?.components?.map((/** @type {any} */ c) => ({ custom_id: c.data?.custom_id ?? c.customId, label: c.data?.label ?? c.label, style: c.data?.style ?? c.style })) ?? []);
  const compB = JSON.stringify(b?.components?.[0]?.components?.map((/** @type {any} */ c) => ({ custom_id: c.data?.custom_id ?? c.customId, label: c.data?.label ?? c.label, style: c.data?.style ?? c.style })) ?? []);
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
 * @param {{ channel: any, botUserId: string, logger?: any }} deps
 */
export async function ensurePanel(deps) {
  const { channel, botUserId, logger } = deps ?? {};
  const result = {
    ok: false,
    action: 'blocked',
    messageId: null,
    warnings: /** @type {string[]} */ ([]),
    errors: /** @type {string[]} */ ([]),
    writeAttempted: false,
    ambiguous: false,
  };
  if (!channel || !isSnowflake(botUserId)) { result.errors.push('deps_invalidas'); return result; }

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

  const desired = buildPanelMessage();
  if (panels.length === 0) {
    try {
      const sent = await channel.send(desired);
      result.ok = true;
      result.action = 'created';
      result.writeAttempted = true;
      result.ambiguous = false;
      result.messageId = sent?.id ?? null;
      return result;
    } catch (error) {
      // Escrita externa pode ter ocorrido sem confirmação confiável.
      result.action = 'error';
      result.writeAttempted = true;
      result.ambiguous = true;
      result.errors.push(`create_panel_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
      return result;
    }
  }

  if (panels.length > 1) {
    result.warnings.push('paineis_duplicados_mantido_mais_antigo');
    try { logger?.warn?.('[panel] paineis duplicados', { count: panels.length, kept: panels[0].id }); } catch { /* ignore */ }
  }

  const panel = panels[0];
  result.messageId = panel.id;
  const current = { embeds: panel.embeds, components: panel.components };
  if (samePanelContent(current, desired)) {
    result.ok = true;
    result.action = 'unchanged';
    result.writeAttempted = false;
    result.ambiguous = false;
    return result;
  }

  try {
    const edited = await panel.edit(desired);
    result.ok = true;
    result.action = 'updated';
    result.writeAttempted = true;
    result.ambiguous = false;
    result.messageId = edited?.id ?? panel.id;
    return result;
  } catch (error) {
    // Escrita externa pode ter ocorrido sem confirmação confiável.
    result.action = 'error';
    result.writeAttempted = true;
    result.ambiguous = true;
    result.errors.push(`edit_panel_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
    return result;
  }
}

/** @param {any} snapshot @param {any} options */
export function getValidTopicsForPanel(snapshot, options) {
  const result = findValidTopics(snapshot, options);
  return result.topics.slice().sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

/**
 * @param {{ topics: any[], memberRoleIds: string[], page?: number }} input
 */
export function buildTopicSelect(input) {
  const { topics, memberRoleIds, page = 0 } = input;
  const totalPages = Math.max(1, Math.ceil(topics.length / TOPICS_PER_PAGE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const start = safePage * TOPICS_PER_PAGE;
  const pageTopics = topics.slice(start, start + TOPICS_PER_PAGE);
  const memberSet = new Set(memberRoleIds ?? []);

  const selectCustomId = safePage === 0 ? PANEL_CUSTOM_IDS.SELECT : `${PANEL_CUSTOM_IDS.SELECT}:${safePage}`;
  const menu = new StringSelectMenuBuilder()
    .setCustomId(selectCustomId)
    .setPlaceholder('Selecione os tópicos desta página')
    .setMinValues(0)
    .setMaxValues(Math.max(1, pageTopics.length));

  for (const topic of pageTopics) {
    menu.addOptions({
      label: topic.name,
      value: topic.roleId,
      default: memberSet.has(topic.roleId),
    });
  }

  const rows = [new ActionRowBuilder().addComponents(menu)];
  if (totalPages > 1) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${PANEL_CUSTOM_IDS.PAGE_PREFIX}${safePage - 1}`).setLabel('Anterior').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
      new ButtonBuilder().setCustomId(`${PANEL_CUSTOM_IDS.PAGE_PREFIX}${safePage + 1}`).setLabel('Próxima').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= totalPages - 1),
    ));
  }

  return { components: rows, page: safePage, totalPages, pageTopics, topicIds: pageTopics.map((t) => t.roleId) };
}

/**
 * Calcula diff apenas para tópicos da página exibida.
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

  return {
    toAdd,
    toRemove,
    ignored, // compat: IDs inválidos
    ignoredDetails: ignored.map((id) => ({ id, reason: 'id_invalido_ou_indisponivel' })),
    outOfPage: outOfPage.map((id) => ({ id, reason: 'fora_pagina_atual' })),
    selectedValid,
  };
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

/**
 * Handler lógico para abertura do painel (sem roteamento global).
 * @param {{ snapshot: any, member: any, memberRoleId: string, moderatorRoleId: string, page?: number }} input
 */
export function buildPanelOpenResponse(input) {
  const { snapshot, member, memberRoleId, moderatorRoleId, page = 0 } = input;
  const memberRoleIds = [...(member?.roles?.cache?.keys?.() ?? member?.roles?.cache?.map?.((/** @type {any} */ r) => r.id) ?? [])];
  const isAuthorized = memberRoleIds.includes(memberRoleId) || memberRoleIds.includes(moderatorRoleId);
  if (!isAuthorized) return { ok: false, status: 'unauthorized', ephemeral: true, content: 'Você não tem permissão para usar este painel.' };

  const topics = getValidTopicsForPanel(snapshot, { guildId: snapshot.guildId, memberRoleId, moderatorRoleId, botMemberId: snapshot.botMemberId });
  if (topics.length === 0) return { ok: true, status: 'empty', ephemeral: true, content: 'Ainda não há tópicos disponíveis.' };

  const menu = buildTopicSelect({ topics, memberRoleIds, page });
  const pageNote = menu.totalPages > 1 ? ` Página ${menu.page + 1}/${menu.totalPages}.` : '';
  return {
    ok: true,
    status: 'ok',
    ephemeral: true,
    content: `Selecione os tópicos que deseja acompanhar. A seleção altera apenas os tópicos exibidos nesta página.${pageNote}`,
    components: menu.components,
    page: menu.page,
    totalPages: menu.totalPages,
    pageTopicIds: menu.topicIds,
  };
}

/**
 * Handler lógico para seleção (sem roteamento global).
 * @param {{ snapshot: any, member: any, selectedRoleIds: string[], memberRoleId: string, moderatorRoleId: string, page?: number }} input
 */
export async function handlePanelSelect(input) {
  const { snapshot, member, selectedRoleIds, memberRoleId, moderatorRoleId, page = 0 } = input;
  const memberRoleIds = [...(member?.roles?.cache?.keys?.() ?? member?.roles?.cache?.map?.((/** @type {any} */ r) => r.id) ?? [])];
  const isAuthorized = memberRoleIds.includes(memberRoleId) || memberRoleIds.includes(moderatorRoleId);
  if (!isAuthorized) return { ok: false, status: 'unauthorized', ephemeral: true, content: 'Você não tem permissão para usar este painel.' };

  const topics = getValidTopicsForPanel(snapshot, { guildId: snapshot.guildId, memberRoleId, moderatorRoleId, botMemberId: snapshot.botMemberId });
  const validTopicIds = topics.map((t) => t.roleId);
  const menu = buildTopicSelect({ topics, memberRoleIds, page });
  const diff = computeTopicDiff({ selectedRoleIds, memberRoleIds, pageTopicIds: menu.topicIds, validTopicIds });
  const applied = await applyTopicRoles({ member, toAdd: diff.toAdd, toRemove: diff.toRemove });

  const lines = [];
  if (applied.added.length > 0) lines.push(`Adicionados: ${applied.added.length}.`);
  if (applied.removed.length > 0) lines.push(`Removidos: ${applied.removed.length}.`);
  if (diff.ignored.length > 0) lines.push('Alguns tópicos selecionados não estão mais disponíveis.');
  if (diff.outOfPage.length > 0) lines.push('Tópicos de outra página foram ignorados; a seleção altera apenas a página exibida.');
  if (applied.errors.length > 0) lines.push('Algumas alterações não puderam ser aplicadas.');
  if (lines.length === 0) lines.push('Nenhuma alteração foi necessária.');

  return {
    ok: applied.ok,
    status: applied.ok ? 'ok' : 'partial',
    ephemeral: true,
    content: lines.join(' '),
    diff,
    applied,
  };
}
