import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Events, MessageFlags } from 'discord.js';
import { normalizeTopicName, fetchGuildSnapshot, checkTopicCapacity, findValidTopics } from '../services/topicService.js';
import { handlePanelToggle, buildPrivatePanelResponse, PANEL_CUSTOM_IDS } from '../services/panelService.js';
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
    await editOrReplyEphemeral(interaction, 'Você não pode usar esse comando.');
    return;
  }

  const cooldown = checkRequestCooldown(interaction.user.id);
  if (!cooldown.ok) {
    const seconds = Math.max(1, Math.ceil(cooldown.remainingMs / 1000));
    await editOrReplyEphemeral(interaction, `Espera ${seconds}s antes de pedir outro tópico.`);
    return;
  }

  const rawName = interaction.options.getString('tópico', true);
  const normalized = normalizeTopicName(rawName);
  if (!normalized.ok) {
    await editOrReplyEphemeral(interaction, 'Esse nome não dá pra usar. Tenta outro nome.');
    return;
  }

  const guild = interaction.guild;
  if (!guild) {
    await editOrReplyEphemeral(interaction, 'Não deu pra enviar seu pedido agora. Tenta de novo daqui a pouco.');
    return;
  }

  const snapshot = await fetchGuildSnapshot(guild);
  const existingTopics = findValidTopics(snapshot, {
    memberRoleId: config.memberRoleId,
      moderatorRoleId: config.moderatorRoleId
    });
  if (existingTopics.topics.some((t) => t.name === normalized.name)) {
    await editOrReplyEphemeral(interaction, 'Esse tópico já existe. Você pode escolher ele em #sua-experiencia.');
    return;
  }

  const capacity = checkTopicCapacity(snapshot);
  if (!capacity.ok) {
    await editOrReplyEphemeral(interaction, 'Agora não dá pra criar esse pedido. Tenta de novo mais tarde.');
    return;
  }

  await withKeyLock(`topic:${config.guildId}:${normalized.name}`, async () => {
    const approvalLookup = await getFixedChannel(guild, APPROVAL_CHANNEL_NAME);
    if (!approvalLookup.ok || !approvalLookup.channel) {
      await editOrReplyEphemeral(interaction, 'Não achei o canal de aprovação. Tenta de novo mais tarde.');
      return;
    }
    const approvalChannel = approvalLookup.channel;
    const context = getRequestContext(interaction, config, approvalChannel.id);

    const duplicate = await findPendingRequestByTopic(approvalChannel, normalized.name, context);
    if (!duplicate.ok) {
      await editOrReplyEphemeral(interaction, 'Não deu pra conferir os pedidos pendentes agora. Tenta de novo mais tarde.');
      return;
    }
    if (duplicate.found) {
      await editOrReplyEphemeral(interaction, 'Já tem um pedido desse tópico esperando aprovação.');
      return;
    }

    // Recheck tópico/capacidade dentro do lock para reduzir corrida
    const snapshot2 = await fetchGuildSnapshot(guild);
    const existing2 = findValidTopics(snapshot2, {
      memberRoleId: config.memberRoleId,
      moderatorRoleId: config.moderatorRoleId
    });
    if (existing2.topics.some((t) => t.name === normalized.name)) {
      await editOrReplyEphemeral(interaction, 'Esse tópico já existe. Você pode escolher ele em #sua-experiencia.');
      return;
    }
    const capacity2 = checkTopicCapacity(snapshot2);
    if (!capacity2.ok) {
      await editOrReplyEphemeral(interaction, 'Agora não dá pra criar esse pedido. Tenta de novo mais tarde.');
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
      await editOrReplyEphemeral(interaction, 'Não deu pra enviar seu pedido agora. Tenta de novo mais tarde.');
      return;
    }

    markRequestCooldown(interaction.user.id);
    await editOrReplyEphemeral(interaction, 'Pedido enviado! Agora é só esperar um moderador.');
  });
}

/** painel:t:<roleId> ou painel:alternar:<page>:<roleId> */
 /** @param {any} interaction @param {any} config @param {string} roleId @param {number} page */
async function handlePanelToggleInteraction(interaction, config, roleId, page = 0) {
  const isEphemeralMessage = interaction.message?.flags?.has?.(MessageFlags.Ephemeral) === true;
  if (isEphemeralMessage) {
    await safeDeferUpdate(interaction);
  } else {
    await safeDeferReplyEphemeral(interaction);
  }
  const guild = interaction.guild;
  if (!guild) {
    const msg = 'Não deu pra mudar sua seleção agora. Tenta de novo.';
    if (isEphemeralMessage) await interaction.editReply({ content: msg, components: [], allowedMentions: SAFE_ALLOWED_MENTIONS });
    else await editOrReplyEphemeral(interaction, msg);
    return;
  }
  const userId = interaction.user?.id;
  if (!userId) {
    const msg = 'Não deu pra mudar sua seleção agora. Tenta de novo.';
    if (isEphemeralMessage) await interaction.editReply({ content: msg, components: [], allowedMentions: SAFE_ALLOWED_MENTIONS });
    else await editOrReplyEphemeral(interaction, msg);
    return;
  }

  const response = await handlePanelToggle({
    guild,
    userId,
    roleId,
    memberRoleId: config.memberRoleId,
    moderatorRoleId: config.moderatorRoleId,
    page,
  });

  const content = response.content ?? 'Não deu pra mudar sua seleção agora. Tenta de novo.';
  if (isEphemeralMessage) {
    await interaction.editReply({ content, components: response.components ?? [], allowedMentions: SAFE_ALLOWED_MENTIONS });
  } else {
    // Resposta efêmera com painel privado completo
    await interaction.editReply({ content, components: response.components ?? [], allowedMentions: SAFE_ALLOWED_MENTIONS });
  }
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
    await interaction.followUp({ content: 'Só os moderadores podem fazer isso.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  const approval = await getApprovalContext(interaction, config);
  if (!approval.ok) {
    await interaction.followUp({ content: 'Não deu pra fazer isso agora. Tenta de novo.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  await withKeyLock(`request:${config.guildId}:${interaction.message?.id}`, async () => {
    let message;
    try {
      message = await interaction.message.fetch();
    } catch {
      await interaction.followUp({ content: 'Não deu pra ler o pedido. Tenta de novo.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }

    const parsed = parseRequestMessage(message, /** @type {any} */ (/** @type {any} */ (approval.context)));
    if (!parsed.ok || !parsed.record) {
      await interaction.followUp({ content: 'Não dá pra cuidar desse pedido agora. Pede ajuda pra alguém da equipe.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }
    if (parsed.record.status !== REQUEST_STATUS.PENDING) {
      await interaction.followUp({ content: 'Esse pedido já foi resolvido.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }
    if (parsed.record.legacy) {
      await interaction.followUp({ content: 'Esse pedido é antigo e não dá pra continuar sozinho. Pede ajuda pra alguém da equipe.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }

    const updated = await updateRequestMessage(message, {
      status: REQUEST_STATUS.REJECTED,
      phase: REQUEST_PHASE.REJECTED,
      moderatorId: interaction.user.id,
      lastReason: 'Recusado por um moderador.',
      components: [],
    }, /** @type {any} */ (approval.context));

    if (!updated.ok) {
      await interaction.followUp({ content: 'Não deu pra atualizar o pedido. Tenta de novo.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
      return;
    }
  });
}

/** pedido:aprovar - orquestração D12/E5 v2 (O1, sem mudança de formato de checkpoint) */
/** @param {any} interaction @param {any} config */
async function handlePedidoAprovar(interaction, config) {
  await safeDeferUpdate(interaction);

  if (!isModerator(interaction, config.moderatorRoleId)) {
    await interaction.followUp({ content: 'Só os moderadores podem fazer isso.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
    return;
  }

  const approval = await getApprovalContext(interaction, config);
  if (!approval.ok) {
    await interaction.followUp({ content: 'Não deu pra fazer isso agora. Tenta de novo.', flags: EPHEMERAL_FLAGS, allowedMentions: SAFE_ALLOWED_MENTIONS });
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
        await followUpSafe('Não deu pra ler o pedido. Tenta de novo.');
        return;
      }

      const parsed = parseRequestMessage(message, /** @type {any} */ (approval.context));
      if (!parsed.ok || !parsed.record) {
        await followUpSafe('Não dá pra cuidar desse pedido agora. Pede ajuda pra alguém da equipe.');
        return;
      }
      if (parsed.record.status !== REQUEST_STATUS.PENDING) {
        await followUpSafe('Esse pedido já foi resolvido.');
        return;
      }
      if (parsed.record.legacy) {
        await followUpSafe('Esse pedido é antigo e não dá pra continuar sozinho. Pede ajuda pra alguém da equipe.');
        return;
      }

      const duplicate = await findPendingRequestByTopic(approval.approvalChannel, parsed.record.topic, /** @type {any} */ (approval.context));
      if (!duplicate.ok) {
        await followUpSafe('Não deu pra conferir outros pedidos agora. Tenta de novo.');
        return;
      }
      if (duplicate.found && duplicate.message?.id !== message.id) {
        await followUpSafe('Já tem outro pedido pendente desse tópico. Resolve isso antes de aprovar.');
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
        await followUpSafe('Pronto! O tópico foi criado.');
        return;
      }
      if (result.status === 'WAITING_MANUAL_P5') {
        await followUpSafe('Não deu pra criar o tópico porque o bot não tem permissão suficiente. Confere as permissões do bot e tenta de novo.');
        return;
      }
      if (result.status === 'AMBIGUOUS') {
        await followUpSafe('Deu algo incerto e eu parei pra não bagunçar nada. Pede ajuda pra alguém da equipe.');
        return;
      }
      if (result.ok && result.status === 'NOOP') {
        await followUpSafe('Esse pedido já foi resolvido.');
        return;
      }
      await followUpSafe('Não deu pra terminar agora. O pedido continua pendente. Você pode tentar de novo ou pedir ajuda pra alguém da equipe.');
    } catch (error) {
      try { console.error('[interaction] pedido:aprovar erro inesperado', { code: /** @type {any} */ (error)?.code, message: /** @type {any} */ (error)?.message }); } catch { /* ignore */ }
      await followUpSafe('Deu um erro ao aprovar. Dá uma olhada no pedido antes de tentar de novo.');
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
        await replyEphemeral(interaction, 'Não conheço esse comando.');
        return;
      }

      if (interaction.isButton()) {
        const id = interaction.customId ?? '';
        if (id.startsWith(PANEL_CUSTOM_IDS.TOGGLE_PREFIX)) {
          const roleId = id.slice(PANEL_CUSTOM_IDS.TOGGLE_PREFIX.length);
          await handlePanelToggleInteraction(interaction, config, roleId, 0);
          return;
        }
        if (id.startsWith(PANEL_CUSTOM_IDS.LEGACY_TOGGLE_PREFIX)) {
          const rest = id.slice(PANEL_CUSTOM_IDS.LEGACY_TOGGLE_PREFIX.length);
          const sep = rest.indexOf(':');
          const page = sep >= 0 ? Number.parseInt(rest.slice(0, sep), 10) : 0;
          const roleId = sep >= 0 ? rest.slice(sep + 1) : rest;
          await handlePanelToggleInteraction(interaction, config, roleId, Number.isFinite(page) ? page : 0);
          return;
        }
        if (id.startsWith(PANEL_CUSTOM_IDS.PAGE_PREFIX)) {
          const isEphemeralMessage = interaction.message?.flags?.has?.(MessageFlags.Ephemeral) === true;
          if (isEphemeralMessage) {
            const page = Number.parseInt(id.slice(PANEL_CUSTOM_IDS.PAGE_PREFIX.length), 10);
            await safeDeferUpdate(interaction);
            const response = await buildPrivatePanelResponse({
              guild: interaction.guild,
              userId: interaction.user?.id,
              memberRoleId: config.memberRoleId,
              moderatorRoleId: config.moderatorRoleId,
              page: Number.isFinite(page) ? page : 0,
            });
            await interaction.editReply({ content: response.content ?? 'Não deu pra abrir o painel agora. Tenta de novo.', components: response.components ?? [], allowedMentions: SAFE_ALLOWED_MENTIONS });
            return;
          }
          await replyEphemeral(interaction, 'Usa os botões do painel em #sua-experiencia pra escolher seus tópicos.');
          return;
        }
        if (id === PANEL_CUSTOM_IDS.OPEN) {
          await replyEphemeral(interaction, 'Usa os botões do painel em #sua-experiencia pra escolher seus tópicos.');
          return;
        }
        if (id === 'pedido:aprovar') { await handlePedidoAprovar(interaction, config); return; }
        if (id === 'pedido:recusar') { await handlePedidoRecusar(interaction, config); return; }
        await replyEphemeral(interaction, 'Esse botão não funciona mais. Tenta de novo.');
        return;
      }

      if (interaction.isStringSelectMenu()) {
        await replyEphemeral(interaction, 'Esse menu não funciona mais. Tenta de novo.');
        return;
      }
    } catch (error) {
      const msg = safeErrorMessage(error);
      logger.error?.('[interactionCreate] erro', msg);
      try {
        await replyEphemeral(interaction, 'Deu algo errado por aqui. Tenta de novo daqui a pouco.');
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
