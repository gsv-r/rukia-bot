// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ChannelType, Events } from 'discord.js';
import { registerRoleSync } from './roleSync.js';
import { ensurePanel, _resetPanelTopicsCacheForTests } from '../services/panelService.js';
import { EXPERIENCE_CHANNEL_ID } from '../services/fixedChannels.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';

function allButtons(components) {
  return (components ?? []).flatMap((row) => (row.components ?? row.toJSON?.()?.components ?? []).map((c) => c.toJSON?.() ?? c));
}

function makePanelMsgFromPayload(id, payload, channelArr = null) {
  const embed = payload.embeds[0];
  const data = embed.toJSON?.() ?? embed.data ?? embed;
  const msg = {
    id,
    author: { id: BOT_ID },
    embeds: [{ data, footer: data.footer }],
    components: payload.components,
    edit: async (p) => {
      const updated = makePanelMsgFromPayload(id, p, channelArr);
      msg.embeds = updated.embeds;
      msg.components = updated.components;
      return msg;
    },
    delete: async () => {
      if (Array.isArray(channelArr)) {
        const idx = channelArr.findIndex((m) => m.id === id);
        if (idx >= 0) channelArr.splice(idx, 1);
      }
    },
  };
  return msg;
}

function makeChannel(initialMessages = []) {
  const arr = [...initialMessages];
  let seq = 900000000000000000n;
  return {
    _messages: arr,
    send: async (payload) => {
      const msg = makePanelMsgFromPayload(String(seq++), payload, arr);
      arr.push(msg);
      return msg;
    },
    messages: {
      fetch: async ({ before } = {}) => {
        let idx = 0;
        if (before) { idx = arr.findIndex((m) => m.id === before); idx = idx === -1 ? arr.length : idx + 1; }
        const slice = arr.slice(idx, idx + 100);
        return { values: () => slice[Symbol.iterator]() };
      },
    },
  };
}

function makeGuild(topics, panelChannel) {
  const roles = [
    { id: GUILD_ID, name: '@everyone', managed: false, editable: false, permissions: { bitfield: 0n } },
    { id: MEMBER_ROLE_ID, name: 'membro', managed: false, editable: false, permissions: { bitfield: 0n } },
    { id: MOD_ID, name: 'moderador', managed: false, editable: false, permissions: { bitfield: 0n } },
    ...topics.map((t) => ({ id: t.roleId, name: t.name.toLowerCase(), managed: false, editable: true, permissions: { bitfield: 0n } })),
  ];
  const rawChannels = [
    { id: '10', name: 'SERVIDOR', type: ChannelType.GuildCategory, parent_id: null, position: 0, flags: 0 },
    { id: EXPERIENCE_CHANNEL_ID, name: 'sua-experiencia', type: ChannelType.GuildText, parent_id: '10', position: 0, flags: 0 },
    { id: '12', name: 'aprovar', type: ChannelType.GuildText, parent_id: '10', position: 1, flags: 0 },
    ...topics.map((t, i) => ({ id: t.categoryId, name: t.name.toUpperCase(), type: ChannelType.GuildCategory, parent_id: null, position: i + 1, flags: 0 })),
  ];
  const cache = new Map(rawChannels.map((c) => [c.id, { ...c, parentId: c.parent_id }]));
  if (panelChannel) cache.set(EXPERIENCE_CHANNEL_ID, panelChannel);
  return {
    id: GUILD_ID,
    client: { user: { id: BOT_ID }, rest: { get: async () => rawChannels } },
    roles: { fetch: async () => ({ values: () => roles.values() }) },
    channels: {
      cache,
      fetch: async (id) => (id === EXPERIENCE_CHANNEL_ID ? panelChannel : null),
    },
    members: { me: { id: BOT_ID } },
  };
}

async function flush() {
  await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 20));
}

const CONFIG = { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };

test('roleSync: exclusão de cargo de tópico remove botão do painel sem restart', async () => {
  _resetPanelTopicsCacheForTests();
  const topicA = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const topicB = { name: 'cs2', roleId: '300000000000000302', categoryId: '300000000000000402' };
  const panelChannel = makeChannel([]);
  const guild = makeGuild([topicA, topicB], panelChannel);
  await ensurePanel({ channel: panelChannel, guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });

  // Simula exclusão: snapshot futuro não terá mais valorant
  const guildAfterDelete = makeGuild([topicB], panelChannel);
  const client = new EventEmitter();
  registerRoleSync(client, CONFIG, { error() {} });
  client.emit(Events.GuildRoleDelete, { id: topicA.roleId, name: 'valorant', guild: guildAfterDelete });
  await flush();

  const labels = allButtons(panelChannel._messages[0].components).map((b) => b.label).sort();
  assert.deepEqual(labels, ['cs2']);
});

test('roleSync: renomeação de cargo de tópico atualiza texto do botão', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  const guild = makeGuild([topic], panelChannel);
  await ensurePanel({ channel: panelChannel, guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });

  const renamed = { ...topic, name: 'valorant-br' };
  const guildAfterRename = makeGuild([renamed], panelChannel);
  const client = new EventEmitter();
  registerRoleSync(client, CONFIG, { error() {} });
  client.emit(Events.GuildRoleUpdate,
    { id: topic.roleId, name: 'valorant', guild },
    { id: topic.roleId, name: 'valorant-br', guild: guildAfterRename },
  );
  await flush();

  const labels = allButtons(panelChannel._messages[0].components).map((b) => b.label);
  assert.deepEqual(labels, ['valorant-br']);
});

test('roleSync: update sem mudança de nome não força refresh', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  const guild = makeGuild([topic], panelChannel);
  await ensurePanel({ channel: panelChannel, guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  const msg = panelChannel._messages[0];
  let edits = 0;
  const origEdit = msg.edit;
  msg.edit = async (p) => { edits++; return origEdit(p); };

  const client = new EventEmitter();
  registerRoleSync(client, CONFIG, { error() {} });
  client.emit(Events.GuildRoleUpdate,
    { id: topic.roleId, name: 'valorant', guild },
    { id: topic.roleId, name: 'valorant', guild },
  );
  await flush();
  assert.equal(edits, 0);
});

test('roleSync: ignora eventos de outra guild', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  const guild = makeGuild([topic], panelChannel);
  await ensurePanel({ channel: panelChannel, guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  const msg = panelChannel._messages[0];
  let edits = 0;
  const origEdit = msg.edit;
  msg.edit = async (p) => { edits++; return origEdit(p); };

  const otherGuild = { ...guild, id: '999999999999999999' };
  const client = new EventEmitter();
  registerRoleSync(client, CONFIG, { error() {} });
  client.emit(Events.GuildRoleDelete, { id: topic.roleId, name: 'valorant', guild: otherGuild });
  await flush();
  assert.equal(edits, 0);
});

test('roleSync: ignora cargos-base, moderação, @everyone e gerenciados', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  const guild = makeGuild([topic], panelChannel);
  await ensurePanel({ channel: panelChannel, guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  const msg = panelChannel._messages[0];
  let edits = 0;
  const origEdit = msg.edit;
  msg.edit = async (p) => { edits++; return origEdit(p); };

  const client = new EventEmitter();
  registerRoleSync(client, CONFIG, { error() {} });
  const ignored = [
    { id: MEMBER_ROLE_ID, name: 'membro', guild, managed: false },
    { id: MOD_ID, name: 'moderador', guild, managed: false },
    { id: GUILD_ID, name: '@everyone', guild, managed: false },
    { id: '300000000000000999', name: 'bot-role', guild, managed: true },
  ];
  for (const role of ignored) {
    client.emit(Events.GuildRoleDelete, role);
    client.emit(Events.GuildRoleUpdate, { ...role, name: 'antes' }, { ...role, name: 'depois' });
  }
  await flush();
  assert.equal(edits, 0);
  const labels = allButtons(panelChannel._messages[0].components).map((b) => b.label);
  assert.deepEqual(labels, ['valorant']);
});

test('roleSync: falha ao atualizar painel não quebra o handler nem corrompe mensagem', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  const guild = makeGuild([topic], panelChannel);
  await ensurePanel({ channel: panelChannel, guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  const before = JSON.stringify(panelChannel._messages[0].components);

  const brokenGuild = makeGuild([topic], panelChannel);
  brokenGuild.channels.fetch = async () => { throw new Error('fetch falhou'); };
  const errors = [];
  const client = new EventEmitter();
  registerRoleSync(client, CONFIG, { error: (...args) => errors.push(args) });

  client.emit(Events.GuildRoleDelete, { id: topic.roleId, name: 'valorant', guild: brokenGuild });
  await flush();

  // handler não lançou exceção não tratada; painel existente permanece íntegro
  const after = JSON.stringify(panelChannel._messages[0].components);
  assert.equal(after, before);
  const labels = allButtons(panelChannel._messages[0].components).map((b) => b.label);
  assert.deepEqual(labels, ['valorant']);
});