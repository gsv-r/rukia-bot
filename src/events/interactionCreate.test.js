// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ChannelType } from 'discord.js';
import { registerInteractionCreate } from './interactionCreate.js';
import { _resetCooldownsForTests } from '../services/cooldowns.js';
import { _resetGuildLocksForTests, _hasGuildLockForTests } from '../services/guildLock.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';
const USER_ID = '100000000000000010';
const USER2_ID = '100000000000000011';
const CONFIG = { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };

function makeCollection(entries = []) {
  const map = new Map(entries.map((e) => [e.id, e]));
  return {
    has: (id) => map.has(id),
    get: (id) => map.get(id),
    keys: () => map.keys(),
    values: () => map.values(),
    map: (fn) => [...map.values()].map(fn),
    [Symbol.iterator]: () => map.values(),
  };
}

function makeRequestEmbed(topic, requesterId, status = 'PENDENTE', moderator = '-', phase = 'await_approval', checkpoint = { version: 1, roleId: null, categoryId: null, generalChannelId: null, next: 'await_approval', completed: [] }, reason = '-') {
  return [{
    data: {
      title: 'PEDIDO DE TÓPICO',
      footer: { text: 'las-noches:pedido:v2' },
      fields: [
        { name: 'Tópico', value: topic },
        { name: 'Solicitante', value: `<@${requesterId}>` },
        { name: 'Status', value: status },
        { name: 'Moderador', value: moderator },
        { name: 'Progresso', value: phase },
        { name: 'Checkpoint', value: '```json\n' + JSON.stringify(checkpoint) + '\n```' },
        { name: 'Último motivo', value: reason },
      ],
    },
  }];
}

function makeFixedChannels() {
  const approvalMessages = [];
  const experienceMessages = [];
  const category = { id: '200000000000000001', name: 'SERVIDOR', type: ChannelType.GuildCategory, parentId: null };
  const experience = {
    id: '200000000000000002', name: 'experiencia', type: ChannelType.GuildText, parentId: category.id,
    messages: {
      fetch: async () => ({ values: () => experienceMessages[Symbol.iterator]() }),
    },
    send: async (payload) => {
      const msg = { id: String(900000000000000000n + BigInt(experienceMessages.length)), author: { id: BOT_ID }, embeds: payload.embeds ?? [], components: payload.components ?? [], edit: async (p) => ({ ...msg, ...p }) };
      experienceMessages.push(msg);
      return msg;
    },
  };
  const approval = {
    id: '200000000000000003', name: 'aprovar', type: ChannelType.GuildText, parentId: category.id,
    messages: {
      fetch: async ({ before } = {}) => {
        let arr = [...approvalMessages].reverse(); // newest first for discord fetch behavior? we'll keep simple
        // our requestStore does fetch({limit,before}) and iterates values() in order received; simpler to return newest-first
        if (before) {
          const idx = arr.findIndex((m) => m.id === before);
          arr = idx >= 0 ? arr.slice(idx + 1) : [];
        }
        const page = arr.slice(0, 100);
        return { values: () => page[Symbol.iterator]() };
      },
    },
    send: async (payload) => {
      const msg = {
        id: String(800000000000000000n + BigInt(approvalMessages.length)),
        author: { id: BOT_ID },
        guildId: GUILD_ID,
        channelId: approval.id,
        channel: approval,
        embeds: payload.embeds?.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer })) ?? [],
        components: payload.components ?? [],
        fetch: async () => msg,
        edit: async (p) => {
          if (p.embeds) msg.embeds = p.embeds.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer }));
          if (p.components !== undefined) msg.components = p.components;
          return msg;
        },
      };
      // normalize footer for parseRequestMessage
      if (msg.embeds[0]?.data?.footer?.text && !msg.embeds[0].footer) msg.embeds[0].footer = msg.embeds[0].data.footer;
      approvalMessages.push(msg);
      return msg;
    },
  };
  return { category, experience, approval, approvalMessages, experienceMessages };
}

function makeGuild({ approvalMessages = [] } = {}) {
  const fixed = makeFixedChannels();
  // seed messages
  for (const m of approvalMessages) fixed.approvalMessages.push(m);
  const channels = new Map([[fixed.category.id, fixed.category], [fixed.experience.id, fixed.experience], [fixed.approval.id, fixed.approval]]);
  const roles = makeCollection([
    { id: GUILD_ID, name: '@everyone', managed: false, editable: false, permissions: { bitfield: 0n } },
    { id: MEMBER_ROLE_ID, name: 'membro', managed: false, editable: false, permissions: { bitfield: 0n } },
    { id: MOD_ID, name: 'moderador', managed: false, editable: false, permissions: { bitfield: 0n } },
  ]);
  const guild = {
    id: GUILD_ID,
    client: { user: { id: BOT_ID }, rest: { get: async () => [] } },
    channels: {
      cache: makeCollection([...channels.values()]),
      fetch: async (id) => id ? (channels.get(id) ?? null) : new Map(channels),
    },
    roles: {
      cache: roles,
      fetch: async () => roles,
    },
    members: { me: { id: BOT_ID } },
  };
  return { guild, fixed };
}

function makeInteraction({ type = 'chat', commandName = 'pedido', customId, values = [], userId = USER_ID, roles = [MEMBER_ROLE_ID], guild, message } = {}) {
  const interaction = new EventEmitter();
  interaction.guildId = GUILD_ID;
  interaction.guild = guild;
  interaction.client = { user: { id: BOT_ID } };
  interaction.user = { id: userId };
  interaction.member = { roles: { cache: makeCollection(roles.map((id) => ({ id }))) } };
  interaction.deferred = false;
  interaction.replied = false;
  interaction.commandName = commandName;
  interaction.customId = customId;
  interaction.values = values;
  interaction.message = message;
  interaction.options = { getString: (name) => name === 'tópico' ? interaction.__topico : null };
  interaction.isChatInputCommand = () => type === 'chat';
  interaction.isButton = () => type === 'button';
  interaction.isStringSelectMenu = () => type === 'select';
  interaction.inCachedGuild = () => true;
  interaction.reply = async (payload) => { interaction.replied = true; interaction.__replies.push(payload); return payload; };
  interaction.deferReply = async (payload) => { interaction.deferred = true; interaction.__defers.push(payload); return payload; };
  interaction.editReply = async (payload) => { interaction.__edits.push(payload); return payload; };
  interaction.followUp = async (payload) => { interaction.__followUps.push(payload); return payload; };
  interaction.deferUpdate = async (payload) => { interaction.deferred = true; interaction.__updates.push(payload); return payload; };
  interaction.__replies = []; interaction.__defers = []; interaction.__edits = []; interaction.__followUps = []; interaction.__updates = [];
  return interaction;
}

async function emitInteraction(client, interaction) {
  client.emit('interactionCreate', interaction);
  await new Promise((r) => setTimeout(r, 50));
}

test('interactionCreate: ignora guild diferente', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ guild });
  i.guildId = '999';
  await emitInteraction(client, i);
  assert.equal(i.__replies.length + i.__defers.length + i.__edits.length, 0);
});

test('interactionCreate: /pedido rejeita sem cargo autorizado', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ guild, roles: ['999999999999999999'] });
  i.__topico = 'valorant';
  await emitInteraction(client, i);
  assert.ok(i.__edits.some((p) => /permissão/i.test(p.content)));
});

test('interactionCreate: /pedido cooldown E6 por membro', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();

  const i1 = makeInteraction({ guild, userId: USER_ID, roles: [MEMBER_ROLE_ID] });
  i1.__topico = 'valorant';
  await emitInteraction(client, i1);
  assert.ok(i1.__edits.some((p) => /enviado para aprovação/i.test(p.content)));

  const i2 = makeInteraction({ guild, userId: USER_ID, roles: [MEMBER_ROLE_ID] });
  i2.__topico = 'minecraft';
  await emitInteraction(client, i2);
  assert.ok(i2.__edits.some((p) => /Aguarde/i.test(p.content)));
});

test('interactionCreate: botão desconhecido responde ação expirada', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ type: 'button', customId: 'foo:bar', guild });
  await emitInteraction(client, i);
  assert.ok(i.__replies.some((p) => /expirou|não é reconhecida/i.test(p.content)));
});

test('interactionCreate: pedido:recusar exige moderador', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  const reqMsg = {
    id: '800000000000000099', author: { id: BOT_ID }, guildId: GUILD_ID, channelId: fixed.approval.id, channel: fixed.approval,
    embeds: makeRequestEmbed('valorant', USER2_ID), components: [],
    fetch: async () => reqMsg,
    edit: async (p) => { reqMsg.embeds = p.embeds?.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer })) ?? reqMsg.embeds; reqMsg.components = p.components ?? reqMsg.components; return reqMsg; },
  };
  fixed.approvalMessages.push(reqMsg);
  const i = makeInteraction({ type: 'button', customId: 'pedido:recusar', guild, roles: [MEMBER_ROLE_ID], message: reqMsg });
  await emitInteraction(client, i);
  assert.ok(i.__followUps.some((p) => /não tem permissão/i.test(p.content)));
});

test('interactionCreate: pedido:recusar atualiza pedido pendente v2', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  const reqMsg = {
    id: '800000000000000099', author: { id: BOT_ID }, guildId: GUILD_ID, channelId: fixed.approval.id, channel: fixed.approval,
    embeds: makeRequestEmbed('valorant', USER2_ID), components: [{ type: 1, components: [] }],
    fetch: async () => reqMsg,
    edit: async (p) => { reqMsg.embeds = p.embeds?.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer })) ?? reqMsg.embeds; reqMsg.components = p.components ?? reqMsg.components; return reqMsg; },
  };
  fixed.approvalMessages.push(reqMsg);
  const i = makeInteraction({ type: 'button', customId: 'pedido:recusar', guild, roles: [MOD_ID], userId: MOD_ID, message: reqMsg });
  await emitInteraction(client, i);
  const statusField = reqMsg.embeds[0].data.fields.find((f) => f.name === 'Status');
  assert.equal(statusField.value, 'RECUSADO');
  assert.deepEqual(reqMsg.components, []);
});


test('interactionCreate: /pedido cria pedido v2 e localiza duplicata pendente', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  const i1 = makeInteraction({ guild, userId: USER_ID, roles: [MEMBER_ROLE_ID] });
  i1.__topico = 'minecraft';
  await emitInteraction(client, i1);
  assert.equal(fixed.approvalMessages.length, 1);
  assert.ok(i1.__edits.some((p) => /enviado para aprovação/i.test(p.content)));

  _resetCooldownsForTests();
  const i2 = makeInteraction({ guild, userId: USER2_ID, roles: [MEMBER_ROLE_ID] });
  i2.__topico = 'minecraft';
  await emitInteraction(client, i2);
  assert.ok(i2.__edits.some((p) => /Já existe um pedido pendente/i.test(p.content)));
});

test('interactionCreate: lock E2 por tópico serializa criação concorrente', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();

  // make channels.fetch slightly delayed to widen race window
  const origFetch = guild.channels.fetch;
  guild.channels.fetch = async (...args) => { await new Promise((r) => setTimeout(r, 20)); return origFetch(...args); };

  const i1 = makeInteraction({ guild, userId: USER_ID, roles: [MEMBER_ROLE_ID] });
  i1.__topico = 'corrida';
  const i2 = makeInteraction({ guild, userId: USER2_ID, roles: [MEMBER_ROLE_ID] });
  i2.__topico = 'corrida';
  client.emit('interactionCreate', i1);
  client.emit('interactionCreate', i2);
  await new Promise((r) => setTimeout(r, 400));
  // apenas um pedido deve ser criado; o outro deve ver duplicado ou aguardar lock
  assert.equal(fixed.approvalMessages.length, 1);
});

test('interactionCreate: painel abrir exige autorização e responde ephemerally', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ type: 'button', customId: 'painel:abrir', guild, roles: ['999999999999999999'] });
  await emitInteraction(client, i);
  assert.ok(i.__edits.some((p) => /não tem permissão/i.test(p.content)));
});

test('interactionCreate: painel abrir sem tópicos disponíveis', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ type: 'button', customId: 'painel:abrir', guild, roles: [MEMBER_ROLE_ID] });
  await emitInteraction(client, i);
  assert.ok(i.__edits.some((p) => /Ainda não há tópicos disponíveis/i.test(p.content)));
});

test('interactionCreate: pedido:aprovar exige moderador', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  const reqMsg = {
    id: '800000000000000099', author: { id: BOT_ID }, guildId: GUILD_ID, channelId: fixed.approval.id, channel: fixed.approval,
    embeds: makeRequestEmbed('valorant', USER2_ID), components: [],
    fetch: async () => reqMsg,
    edit: async (p) => { reqMsg.embeds = p.embeds?.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer })) ?? reqMsg.embeds; reqMsg.components = p.components ?? reqMsg.components; return reqMsg; },
  };
  fixed.approvalMessages.push(reqMsg);
  const i = makeInteraction({ type: 'button', customId: 'pedido:aprovar', guild, roles: [MEMBER_ROLE_ID], message: reqMsg });
  await emitInteraction(client, i);
  assert.ok(i.__followUps.some((p) => /não tem permissão/i.test(p.content)));
});

test('interactionCreate: pedido:aprovar usa caminho D12 e bloqueia com segurança sem aprovar quando provisionamento não pode concluir', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  const reqMsg = {
    id: '800000000000000099', author: { id: BOT_ID }, guildId: GUILD_ID, channelId: fixed.approval.id, channel: fixed.approval,
    embeds: makeRequestEmbed('valorant', USER2_ID), components: [{ type: 1, components: [] }],
    fetch: async () => reqMsg,
    edit: async (p) => { reqMsg.embeds = p.embeds?.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer })) ?? reqMsg.embeds; reqMsg.components = p.components ?? reqMsg.components; return reqMsg; },
  };
  fixed.approvalMessages.push(reqMsg);
  const i = makeInteraction({ type: 'button', customId: 'pedido:aprovar', guild, roles: [MOD_ID], userId: MOD_ID, message: reqMsg });
  await emitInteraction(client, i);
  assert.ok(i.__followUps.some((p) => /bloqueado com segurança|ambíguo|aguardando/i.test(p.content)));
  const statusField = reqMsg.embeds[0].data.fields.find((f) => f.name === 'Status');
  assert.equal(statusField.value, 'PENDENTE');
});


test('interactionCreate: comando desconhecido responde ephemerally', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ guild, commandName: 'naoexiste' });
  await emitInteraction(client, i);
  assert.ok(i.__replies.some((p) => /não reconhecido/i.test(p.content)));
});

test('interactionCreate: select desconhecido responde ação expirada', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ type: 'select', customId: 'foo:bar', guild });
  await emitInteraction(client, i);
  assert.ok(i.__replies.some((p) => /expirou|não é reconhecida/i.test(p.content)));
});

test('interactionCreate: painel selecionar roteia sem lançar erro', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild } = makeGuild();
  const i = makeInteraction({ type: 'select', customId: 'painel:selecionar', values: [], guild, roles: [MEMBER_ROLE_ID] });
  await emitInteraction(client, i);
  assert.ok(i.__updates.length === 1);
  assert.ok(i.__followUps.length >= 1);
});


test('interactionCreate: dois cliques simultâneos de aprovação na mesma mensagem são serializados (E2/lock)', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  let fetchCount = 0;
  let releaseFirst;
  const firstFetchGate = new Promise((r) => { releaseFirst = r; });
  const reqMsg = {
    id: '800000000000000099', author: { id: BOT_ID }, guildId: GUILD_ID, channelId: fixed.approval.id, channel: fixed.approval,
    embeds: makeRequestEmbed('valorant', USER2_ID), components: [{ type: 1, components: [] }],
    fetch: async () => {
      fetchCount++;
      if (fetchCount === 1) await firstFetchGate;
      return reqMsg;
    },
    edit: async (p) => { if (p.embeds) reqMsg.embeds = p.embeds.map((e) => ({ data: e.data ?? e.toJSON?.() ?? e, footer: e.data?.footer ?? e.footer })); if (p.components !== undefined) reqMsg.components = p.components; return reqMsg; },
  };

  const i1 = makeInteraction({ type: 'button', customId: 'pedido:aprovar', guild, message: reqMsg, roles: [MOD_ID], userId: USER2_ID });
  const i2 = makeInteraction({ type: 'button', customId: 'pedido:aprovar', guild, message: reqMsg, roles: [MOD_ID], userId: USER2_ID });

  const p1 = emitInteraction(client, i1);
  // give first handler time to acquire lock and enter
  await new Promise((r) => setTimeout(r, 20));
  const p2 = emitInteraction(client, i2);
  await new Promise((r) => setTimeout(r, 20));
  releaseFirst();
  await Promise.all([p1, p2]);

  // Both should respond; second should see processed/blocked safely, not cause duplicate unsafe work
  assert.ok(i1.__followUps.length >= 1);
  assert.ok(i2.__followUps.length >= 1);
  const all = [...i1.__followUps, ...i2.__followUps].map((p) => p.content || '').join('\n');
  assert.ok(/aprovado|bloqueado|aguardando|processado|ambíguo|não foi possível|já foi processado/i.test(all));
});


test('interactionCreate: pedido:aprovar trata exceção inesperada com resposta efêmera segura e libera lock', async () => {
  _resetCooldownsForTests(); _resetGuildLocksForTests();
  const client = new EventEmitter();
  registerInteractionCreate(client, CONFIG, { error() {} });
  const { guild, fixed } = makeGuild();
  const reqMsg = {
    id: '800000000000000099', author: { id: BOT_ID }, guildId: GUILD_ID, channelId: fixed.approval.id, channel: fixed.approval,
    get embeds() { throw new Error('boom'); },
    components: [{ type: 1, components: [] }],
    fetch: async () => reqMsg,
    edit: async () => reqMsg,
  };
  const i = makeInteraction({ type: 'button', customId: 'pedido:aprovar', guild, message: reqMsg, roles: [MOD_ID], userId: USER2_ID });
  await emitInteraction(client, i);
  assert.ok(i.__followUps.some((p) => /erro inesperado/i.test(p.content)));
  assert.equal(i.__followUps.filter((p) => /erro inesperado/i.test(p.content)).length, 1);
  assert.equal(_hasGuildLockForTests('request:' + GUILD_ID + ':800000000000000099'), false);
});
