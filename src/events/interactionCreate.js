import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags } from 'discord.js';
import { normalizeTopicName, fetchGuildSnapshot, checkTopicCapacity, findValidTopics } from '../services/topicService.js';
import { buildPanelOpenResponse, handlePanelSelect, PANEL_CUSTOM_IDS } from '../services/panelService.js';
import {
  REQUEST_STATUS,
  REQUEST_PHASE,
  createInitialCheckpoint,
  createRequestMessage,
  findPendingRequestByTopic,
  parseRequestMessage,
  updateRequestMessage,
} from '../services/requestStore.js';
import { checkRequestCooldown, markRequestCooldown } from '../services/cooldowns.js';
import { withKeyLock } from '../services/guildLock.js';
import { fetchGuildChannels, findServerTextChannel, APPROVAL_CHANNEL_NAME } from '../services/fixedChannels.js';
import { processApprovalProvisioning } from '../services/approvalProvisioning.js';

const SAFE_ALLOWED_MENTIONS = { parse: [] };
const EPHEMERAL_FLAGS = MessageFlags.Ephemeral;

/** @param {any} interaction @param {string} guildId */
function isInConfiguredGuild(interaction, guildId) {
  return interaction?.guildId === guildId;
}

/** @param {any} interaction @param {string} memberRoleId @param {string} moderatorRoleId */
function memberHasAnyRole(interaction, memberRoleId, moderatorRoleId) {
  const member = interaction?.member;
  const cache = member?.roles?.cache;
  const has = (/** @type {string} */ id) => {
    if (!id) return false;
    if (cache?.has) return cache.has(id);
    const values = cache?.values ? [...cache.values()] : Array.isArray(cache) ? cache : [];
    return values.some((/** @type {any} */ r) => r?.id === id);
  };
  return has(memberRoleId) || has(moderatorRoleId);
}

/** @param {any} interaction @param {string} moderatorRoleId */
function isModerator(interaction, moderatorRoleId) {
  const member = interaction?.member;
  const cache = member?.roles?.cache;
  if (cache?.has) return cache.has(moderatorRoleId);
  const values = cache?.values ? [...cache.values()] : Array.isArray(cache) ? cache : [];
  return values.some((/** @type {any} */ r) => r?.id === moderatorRoleId);
}

/** @param {any} interaction @param {string} content */
async function replyEphemeral(interaction, content) {
  const payload = { content, flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS };
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp(payload);
  } else {
    await interaction.reply(payload);
  }
}

/** @param {any} interaction @param {string} content */
async function editOrReplyEphemeral(interaction, content) {
  const payload = { content, allowedMentions: SAFE_ALLOWED_MENTIONS };
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(payload);
  } else {
    await interaction.reply({ ...payload, flags: EPHEMERAL_FLAGS });
  }
}

/** @param {any} interaction */
async function safeDeferReplyEphemeral(interaction) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferReply({ flags: EPHEMERAL_FLAGS });
  }
}

/** @param {any} interaction */
async function safeDeferUpdate(interaction) {
  if (!interaction.deferred && !interaction.replied) {
    await interaction.deferUpdate();
  }
}

/** @param {any} error */
function safeErrorMessage(error) {
  if (error instanceof Error) return error.message;
  return 'erro_desconhecido';
}

/** @param {any} interaction @param {any} config */
/** @param {any} interaction @param {any} config @param {string} approvalChannelId */
function getRequestContext(interaction, config, approvalChannelId) {
  return {
    botUserId: interaction.client?.user?.id,
    guildId: config.guildId,
    approvalChannelId,
  };
}

/** @param {any} guild @param {string} name */
async function getFixedChannel(guild, name) {
  const channels = await fetchGuildChannels(guild);
  return findServerTextChannel(channels, name);
}

/** /pedido */
/** @param {any} interaction @param {any} config */
async function handlePedido(interaction, config) {
  await safeDeferReplyEphemeral(interaction);

  if (!memberHasAnyRole(interaction, config.memberRoleId, config.moderatorRoleId)) {
    await editOrReplyEphemeral(interaction, 'Você não tem permissão para usar este comando.');
    return;
  }

  const cooldown = checkRequestCooldown(interaction.user.id);
  if (!cooldown.ok) {
    const seconds = Math.max(1, Math.ceil(cooldown.remainingMs / 1000));
    await editOrReplyEphemeral(interaction, `Aguarde ${seconds}s antes de enviar outro pedido.`);
    return;
  }

  const rawName = interaction.options.getString('tópico', true);
  const normalized = normalizeTopicName(rawName);
  if (!normalized.ok) {
    await editOrReplyEphemeral(interaction, 'O nome informado não é válido para um tópico. Verifique e tente novamente.');
    return;
  }

  const guild = interaction.guild;
  if (!guild) {
    await editOrReplyEphemeral(interaction, 'Não foi possível processar seu pedido agora.');
    return;
  }

  const snapshot = await fetchGuildSnapshot(guild);
  const existingTopics = findValidTopics(snapshot, {
    memberRoleId: config.memberRoleId,
      moderatorRoleId: config.moderatorRoleId
    });
  if (existingTopics.topics.some((t) => t.name === normalized.name)) {
    await editOrReplyEphemeral(interaction, 'Esse tópico já existe. Você pode escolhê-lo no painel de #experiencia.');
    return;
  }

  const capacity = checkTopicCapacity(snapshot);
  if (!capacity.ok) {
    await editOrReplyEphemeral(interaction, 'Não foi possível criar o pedido porque o servidor não tem capacidade disponível no momento.');
    return;
  }

  await withKeyLock(`topic:${config.guildId}:${normalized.name}`, async () => {
    const approvalLookup = await getFixedChannel(guild, APPROVAL_CHANNEL_NAME);
    if (!approvalLookup.ok || !approvalLookup.channel) {
      await editOrReplyEphemeral(interaction, 'Não foi possível localizar o canal de aprovação. Tente novamente mais tarde.');
      return;
    }
    const approvalChannel = approvalLookup.channel;
    const context = getRequestContext(interaction, config, approvalChannel.id);

    const duplicate = await findPendingRequestByTopic(approvalChannel, normalized.name, context);
    if (!duplicate.ok) {
      await editOrReplyEphemeral(interaction, 'Não foi possível verificar pedidos pendentes agora. Tente novamente mais tarde.');
      return;
    }
    if (duplicate.found) {
      await editOrReplyEphemeral(interaction, 'Já existe um pedido pendente para esse tópico.');
      return;
    }

    // Recheck tópico/capacidade dentro do lock para reduzir corrida
    const snapshot2 = await fetchGuildSnapshot(guild);
    const existing2 = findValidTopics(snapshot2, {
      memberRoleId: config.memberRoleId,
      moderatorRoleId: config.moderatorRoleId
    });
    if (existing2.topics.some((t) => t.name === normalized.name)) {
      await editOrReplyEphemeral(interaction, 'Esse tópico já existe. Você pode escolhê-lo no painel de #experiencia.');
      return;
    }
    const capacity2 = checkTopicCapacity(snapshot2);
    if (!capacity2.ok) {
      await editOrReplyEphemeral(interaction, 'Não foi possível criar o pedido porque o servidor não tem capacidade disponível no momento.');
      return;
    }

    const components = [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('pedido:aprovar').setLabel('Aprovar').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('pedido:recusar').setLabel('Recusar').setStyle(ButtonStyle.Danger),
      ),
    ];

    const created = await createRequestMessage(
      approvalChannel,
      {
        topic: normalized.name,
        requesterId: interaction.user.id,
        status: REQUEST_STATUS.PENDING,
        moderatorId: null,
        phase: REQUEST_PHASE.AWAIT_APPROVAL,
        checkpoint: createInitialCheckpoint(),
        lastReason: null,
      },
      context,
      { components },
    );

    if (!created.ok) {
      await editOrReplyEphemeral(interaction, 'Não foi possível registrar seu pedido agora. Tente novamente mais tarde.');
      return;
    }

    markRequestCooldown(interaction.user.id);
    await editOrReplyEphemeral(interaction, 'Seu pedido foi enviado para aprovação.');
  });
}

/** painel:abrir */
/** @param {any} interaction @param {any} config */
async function handlePanelOpen(interaction, config) {
  await safeDeferReplyEphemeral(interaction);
  const guild = interaction.guild;
  if (!guild) { await editOrReplyEphemeral(interaction, 'Não foi possível abrir o painel agora.'); return; }

  const snapshot = await fetchGuildSnapshot(guild);
  const response = buildPanelOpenResponse({
    snapshot,
    member: interaction.member,
    memberRoleId: config.memberRoleId,
    moderatorRoleId: config.moderatorRoleId,
    page: 0,
  });

  if (!response.ok) {
    await editOrReplyEphemeral(interaction, response.content ?? 'Você não tem permissão para usar este painel.');
    return;
  }
  if (response.status === 'empty') {
    await editOrReplyEphemeral(interaction, response.content ?? 'Ainda não há tópicos disponíveis.');
    return;
  }

  await interaction.editReply({ content: response.content, components: response.components, allowedMentions: SAFE_ALLOWED_MENTIONS });
}

/** painel:pagina:N */
/** @param {any} interaction @param {any} config @param {number} page */
async function handlePanelPage(interaction, config, page) {
  await safeDeferUpdate(interaction);
  const guild = interaction.guild;
  if (!guild) { await interaction.followUp({ content: 'Não foi possível atualizar o painel.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS }); return; }
  const snapshot = await fetchGuildSnapshot(guild);
  const response = buildPanelOpenResponse({
    snapshot,
    member: interaction.member,
    memberRoleId: config.memberRoleId,
    moderatorRoleId: config.moderatorRoleId,
    page,
  });
  if (!response.ok || response.status !== 'ok') {
    await interaction.followUp({ content: response.content ?? 'Não foi possível atualizar o painel.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }
  await interaction.editReply({ content: response.content, components: response.components, allowedMentions: SAFE_ALLOWED_MENTIONS });
}

/** painel:selecionar */
/** @param {any} interaction @param {any} config @param {number} [page] */
async function handlePanelSelectInteraction(interaction, config, page = 0) {
  await safeDeferUpdate(interaction);
  const guild = interaction.guild;
  if (!guild) { await interaction.followUp({ content: 'Não foi possível aplicar sua seleção.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS }); return; }
  const snapshot = await fetchGuildSnapshot(guild);
  const selectedRoleIds = Array.isArray(interaction.values) ? interaction.values.filter((/** @type {any} */ v) => typeof v === 'string') : [];
  const response = await handlePanelSelect({
    snapshot,
    member: interaction.member,
    selectedRoleIds,
    memberRoleId: config.memberRoleId,
    moderatorRoleId: config.moderatorRoleId,
    page,
  });
  await interaction.followUp({ content: response.content ?? 'Seleção processada.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
}

/** @param {any} interaction @param {any} config */
async function getApprovalContext(interaction, config) {
  const guild = interaction.guild;
  if (!guild) return { ok: false, reason: 'guild_ausente' };
  const lookup = await getFixedChannel(guild, APPROVAL_CHANNEL_NAME);
  if (!lookup.ok || !lookup.channel) return { ok: false, reason: lookup.reason ?? 'aprovar_nao_encontrado' };
  return { ok: true, guild, approvalChannel: lookup.channel, context: getRequestContext(interaction, config, lookup.channel.id) };
}

/** pedido:recusar */
/** @param {any} interaction @param {any} config */
async function handlePedidoRecusar(interaction, config) {
  await safeDeferUpdate(interaction);

  if (!isModerator(interaction, config.moderatorRoleId)) {
    await interaction.followUp({ content: 'Você não tem permissão para realizar esta ação.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  const approval = await getApprovalContext(interaction, config);
  if (!approval.ok) {
    await interaction.followUp({ content: 'Não foi possível processar a solicitação agora.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  await withKeyLock(`request:${config.guildId}:${interaction.message?.id}`, async () => {
    let message;
    try {
      message = await interaction.message.fetch();
    } catch {
      await interaction.followUp({ content: 'Não foi possível ler o pedido. Tente novamente.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }

    const parsed = parseRequestMessage(message, /** @type {any} */ (/** @type {any} */ (approval.context)));
    if (!parsed.ok || !parsed.record) {
      await interaction.followUp({ content: 'Este pedido não pode ser processado automaticamente.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }
    if (parsed.record.status !== REQUEST_STATUS.PENDING) {
      await interaction.followUp({ content: 'Este pedido já foi processado.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }
    if (parsed.record.legacy) {
      await interaction.followUp({ content: 'Este pedido usa formato legado sem checkpoint verificável. É necessária intervenção administrativa.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }

    const updated = await updateRequestMessage(message, {
      status: REQUEST_STATUS.REJECTED,
      phase: REQUEST_PHASE.REJECTED,
      moderatorId: interaction.user.id,
      lastReason: 'Recusado pela moderação.',
      components: [],
    }, /** @type {any} */ (approval.context));

    if (!updated.ok) {
      await interaction.followUp({ content: 'Não foi possível atualizar o pedido. Tente novamente.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }
  });
}

/** pedido:aprovar - orquestração D12/E5 v2 (O1, sem mudança de formato de checkpoint) */
/** @param {any} interaction @param {any} config */
async function handlePedidoAprovar(interaction, config) {
  await safeDeferUpdate(interaction);

  if (!isModerator(interaction, config.moderatorRoleId)) {
    await interaction.followUp({ content: 'Você não tem permissão para realizar esta ação.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  const approval = await getApprovalContext(interaction, config);
  if (!approval.ok) {
    await interaction.followUp({ content: 'Não foi possível processar a solicitação agora.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  await withKeyLock(`request:${config.guildId}:${interaction.message?.id}`, async () => {
    let responded = false;
    /** @param {string} content */
    const followUpSafe = async (content) => {
      if (responded) return;
      responded = true;
      try {
        await interaction.followUp({ content, flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      } catch { /* ignore */ }
    };

    try {
      let message;
      try {
        message = await interaction.message.fetch();
      } catch {
        await followUpSafe('Não foi possível ler o pedido. Tente novamente.');
        return;
      }

      const parsed = parseRequestMessage(message, /** @type {any} */ (approval.context));
      if (!parsed.ok || !parsed.record) {
        await followUpSafe('Este pedido não pode ser processado automaticamente.');
        return;
      }
      if (parsed.record.status !== REQUEST_STATUS.PENDING) {
        await followUpSafe('Este pedido já foi processado.');
        return;
      }
      if (parsed.record.legacy) {
        await followUpSafe('Este pedido usa formato legado sem checkpoint verificável. É necessária intervenção administrativa.');
        return;
      }

      const duplicate = await findPendingRequestByTopic(approval.approvalChannel, parsed.record.topic, /** @type {any} */ (approval.context));
      if (!duplicate.ok) {
        await followUpSafe('Não foi possível verificar pedidos duplicados agora. Tente novamente.');
        return;
      }
      if (duplicate.found && duplicate.message?.id !== message.id) {
        await followUpSafe('Existe outro pedido pendente para o mesmo tópico. Resolva a duplicidade antes de aprovar.');
        return;
      }

      const result = await processApprovalProvisioning({
        guild: approval.guild,
        config,
        requestMessage: message,
        moderatorId: interaction.user.id,
        logger: console,
      });

      if (result.ok && result.status === 'COMPLETED') {
        await followUpSafe('Pedido aprovado e provisionamento concluído com sucesso.');
        return;
      }
      if (result.status === 'WAITING_MANUAL_P5') {
        await followUpSafe('Provisionamento bloqueado por permissões P5 efetivas insuficientes na categoria. Verifique as permissões do cargo do bot e tente novamente.');
        return;
      }
      if (result.status === 'AMBIGUOUS') {
        await followUpSafe('Estado ambíguo detectado. Nenhuma escrita adicional foi executada. É necessária intervenção administrativa.');
        return;
      }
      if (result.ok && result.status === 'NOOP') {
        await followUpSafe('Este pedido já foi processado.');
        return;
      }
      await followUpSafe('O provisionamento foi bloqueado com segurança. O pedido permanece pendente para intervenção ou nova tentativa, conforme o estado confirmado.');
    } catch (error) {
      try { console.error('[interaction] pedido:aprovar erro inesperado', { code: /** @type {any} */ (error)?.code, message: /** @type {any} */ (error)?.message }); } catch { /* ignore */ }
      await followUpSafe('Ocorreu um erro inesperado ao processar a aprovação. Verifique o estado do pedido antes de tentar novamente.');
    }
  });
}

/**
 * Registra o roteador único de interações.
 * @param {any} client
 * @param {{ guildId: string, memberRoleId: string, moderatorRoleId: string }} config
 * @param {any} [logger]
 */
export function registerInteractionCreate(client, config, logger = console) {
  client.on(Events.InteractionCreate, async (/** @type {any} */ interaction) => {
    try {
      if (!isInConfiguredGuild(interaction, config.guildId)) return;

      if (interaction.isChatInputCommand()) {
        if (interaction.commandName === 'pedido') {
          await handlePedido(interaction, config);
          return;
        }
        await replyEphemeral(interaction, 'Comando não reconhecido.');
        return;
      }

      if (interaction.isButton()) {
        const id = interaction.customId ?? '';
        if (id === PANEL_CUSTOM_IDS.OPEN) { await handlePanelOpen(interaction, config); return; }
        if (id.startsWith(PANEL_CUSTOM_IDS.PAGE_PREFIX)) {
          const page = Number.parseInt(id.slice(PANEL_CUSTOM_IDS.PAGE_PREFIX.length), 10);
          await handlePanelPage(interaction, config, Number.isFinite(page) ? page : 0);
          return;
        }
        if (id === 'pedido:aprovar') { await handlePedidoAprovar(interaction, config); return; }
        if (id === 'pedido:recusar') { await handlePedidoRecusar(interaction, config); return; }
        await replyEphemeral(interaction, 'Esta ação expirou ou não é reconhecida.');
        return;
      }

      if (interaction.isStringSelectMenu()) {
        const id = interaction.customId ?? '';
        if (id === PANEL_CUSTOM_IDS.SELECT || id.startsWith(`${PANEL_CUSTOM_IDS.SELECT}:`)) {
          const rawPage = id === PANEL_CUSTOM_IDS.SELECT ? '0' : id.slice(`${PANEL_CUSTOM_IDS.SELECT}:`.length);
          const page = Number.parseInt(rawPage, 10);
          await handlePanelSelectInteraction(interaction, config, Number.isFinite(page) ? page : 0);
          return;
        }
        await replyEphemeral(interaction, 'Esta ação expirou ou não é reconhecida.');
        return;
      }
    } catch (error) {
      const msg = safeErrorMessage(error);
      logger.error?.('[interactionCreate] erro', msg);
      try {
        await replyEphemeral(interaction, 'Ocorreu um erro ao processar sua solicitação. Tente novamente mais tarde.');
      } catch {
        // ignore
      }
    }
  });
}

export const _test = {
  isInConfiguredGuild,
  memberHasAnyRole,
  isModerator,
  getFixedChannel,
};
