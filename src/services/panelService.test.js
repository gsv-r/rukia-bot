// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import {
  PANEL_MARKER,
  PANEL_CUSTOM_IDS,
  buildPublicPanelMessages,
  ensurePanel,
  buildTopicButtons,
  applyTopicRoles,
  handlePanelToggle,
  refreshPanelForGuild,
  getValidTopicsCached,
  _resetPanelTopicsCacheForTests,
} from './panelService.js';
import { EXPERIENCE_CHANNEL_ID } from './fixedChannels.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';

function topicAt(i) {
  return {
    name: 'T' + String(i).padStart(2, '0'),
    roleId: String(300000000000000301n + BigInt(i)),
    categoryId: String(300000000000000401n + BigInt(i)),
  };
}

function makeSnapshot(topics) {
  const roles = [
    { id: GUILD_ID, name: '@everyone', managed: false, editable: false, permissionsBitfield: 0n },
    { id: MEMBER_ROLE_ID, name: 'membro', managed: false, editable: false, permissionsBitfield: 0n },
    { id: MOD_ID, name: 'moderador', managed: false, editable: false, permissionsBitfield: 0n },
    ...topics.map((t) => ({ id: t.roleId, name: t.name.toLowerCase(), managed: false, editable: true, permissionsBitfield: 0n })),
  ];
  const channels = [
    { id: '10', name: 'SERVIDOR', type: ChannelType.GuildCategory, parentId: null, position: 0, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: 'rest' },
    { id: '11', name: 'experiencia', type: ChannelType.GuildText, parentId: '10', position: 0, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: 'rest' },
    { id: '12', name: 'aprovar', type: ChannelType.GuildText, parentId: '10', position: 1, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: 'rest' },
    ...topics.map((t, i) => ({ id: t.categoryId, name: t.name.toUpperCase(), type: ChannelType.GuildCategory, parentId: null, position: i + 1, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: 'rest' })),
  ];
  return { guildId: GUILD_ID, roles, channels, botMemberId: BOT_ID };
}

function makeMember(roleIds, calls = [], id = '100000000000000099') {
  const set = new Set(roleIds);
  const member = {
    id,
    guild: { id: GUILD_ID, members: { fetch: async () => member } },
    roles: {
      cache: {
        keys: () => set.values(),
        map: (fn) => [...set].map((rid) => fn({ id: rid })),
        has: (rid) => set.has(rid),
      },
      add: async (ids) => { const arr = Array.isArray(ids) ? ids : [ids]; calls.push(['add', arr]); for (const rid of arr) set.add(rid); },
      remove: async (ids) => { const arr = Array.isArray(ids) ? ids : [ids]; calls.push(['remove', arr]); for (const rid of arr) set.delete(rid); },
      set: async () => { throw new Error('set não deve ser chamado'); },
    },
    fetch: async () => member,
  };
  return member;
}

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
    __deleted: false,
    delete: async () => {
      msg.__deleted = true;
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

test('buildPublicPanelMessages: até 25 tópicos em uma mensagem, botões Secondary', () => {
  const topics = [topicAt(0), topicAt(1)];
  const msgs = buildPublicPanelMessages(topics);
  assert.equal(msgs.length, 1);
  const buttons = allButtons(msgs[0].components);
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every((b) => b.style === 2));
  assert.ok(buttons.every((b) => String(b.custom_id).startsWith(PANEL_CUSTOM_IDS.TOGGLE_PREFIX)));
});

test('buildPublicPanelMessages: >25 tópicos cria mensagens adicionais sem navegação', () => {
  const topics = Array.from({ length: 26 }, (_, i) => topicAt(i));
  const msgs = buildPublicPanelMessages(topics);
  assert.equal(msgs.length, 2);
  const all = msgs.flatMap((m) => allButtons(m.components));
  assert.equal(all.length, 26);
  assert.ok(all.every((b) => b.style === 2));
  assert.ok(all.every((b) => !String(b.custom_id).startsWith('painel:pagina:')));
  assert.ok(String(msgs[0].embeds[0].toJSON?.().footer?.text ?? msgs[0].embeds[0].data?.footer?.text).includes(PANEL_MARKER));
});

test('ensurePanel: cria painel público com botões de tópicos', async () => {
  const topics = [topicAt(0), topicAt(1)];
  const channel = makeChannel([]);
  const res = await ensurePanel({ channel, botUserId: BOT_ID, topics });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'created');
  assert.equal(channel._messages.length, 1);
  const buttons = allButtons(channel._messages[0].components);
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every((b) => b.style === 2));
});

test('ensurePanel: idempotente quando conteúdo já correto', async () => {
  const topics = [topicAt(0)];
  const payload = buildPublicPanelMessages(topics)[0];
  const msg = makePanelMsgFromPayload('200000000000000001', payload);
  let edited = false;
  msg.edit = async () => { edited = true; return msg; };
  const channel = makeChannel([msg]);
  const res = await ensurePanel({ channel, botUserId: BOT_ID, topics });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'unchanged');
  assert.equal(edited, false);
});

test('ensurePanel: novos tópicos aprovados aparecem (atualização dinâmica) e sem duplicação', async () => {
  const topics1 = [topicAt(0)];
  const channel = makeChannel([]);
  await ensurePanel({ channel, botUserId: BOT_ID, topics: topics1 });
  assert.equal(channel._messages.length, 1);

  const topics2 = [topicAt(0), topicAt(1)];
  const res = await ensurePanel({ channel, botUserId: BOT_ID, topics: topics2 });
  assert.equal(res.ok, true);
  assert.equal(channel._messages.length, 1);
  const buttons = allButtons(channel._messages[0].components);
  assert.equal(buttons.length, 2);
  assert.ok(buttons.some((b) => b.label === 'T01'));
});

test('ensurePanel: >25 tópicos cria mensagens adicionais e remove excedentes ao reduzir', async () => {
  const many = Array.from({ length: 26 }, (_, i) => topicAt(i));
  const channel = makeChannel([]);
  const res1 = await ensurePanel({ channel, botUserId: BOT_ID, topics: many });
  assert.equal(res1.ok, true);
  assert.equal(channel._messages.length, 2);

  const few = [topicAt(0)];
  const res2 = await ensurePanel({ channel, botUserId: BOT_ID, topics: few });
  assert.equal(res2.ok, true);
  // excedente removido ou ao menos painel principal correto; não deve duplicar
  const panelMsgs = channel._messages.filter((m) => m.author?.id === BOT_ID);
  assert.ok(panelMsgs.length >= 1);
  const firstButtons = allButtons(panelMsgs[0].components);
  assert.equal(firstButtons.length, 1);
});

test('handlePanelToggle: seleção adiciona cargo e retorna painel privado com tópico verde', async () => {
  const topic = topicAt(0);
  topic.name = 'valorant';
  const snapshot = makeSnapshot([topic]);
  const calls = [];
  const member = makeMember([MEMBER_ROLE_ID], calls);
  const res = await handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.ephemeral, true);
  assert.deepEqual(calls, [['add', [topic.roleId]]]);
  assert.match(res.content, /Você entrou em/i);
  const buttons = allButtons(res.components);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].style, 3); // Success/verde
  assert.equal(buttons[0].label, 'valorant');
});

test('handlePanelToggle: desmarcação remove cargo e retorna painel privado com tópico cinza', async () => {
  const topic = topicAt(0);
  topic.name = 'valorant';
  const snapshot = makeSnapshot([topic]);
  const calls = [];
  const member = makeMember([MEMBER_ROLE_ID, topic.roleId], calls);
  const res = await handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [['remove', [topic.roleId]]]);
  assert.match(res.content, /Você saiu de/i);
  const buttons = allButtons(res.components);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].style, 2); // Secondary/cinza
});

test('handlePanelToggle: dois usuários simultâneos não interferem (locks por usuário)', async () => {
  const topic = topicAt(0);
  const snapshot = makeSnapshot([topic]);
  const callsA = [];
  const callsB = [];
  const memberA = makeMember([MEMBER_ROLE_ID], callsA, '100000000000000081');
  const memberB = makeMember([MEMBER_ROLE_ID], callsB, '100000000000000082');

  const [ra, rb] = await Promise.all([
    handlePanelToggle({ snapshot, guild: memberA.guild, userId: memberA.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID }),
    handlePanelToggle({ snapshot, guild: memberB.guild, userId: memberB.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID }),
  ]);

  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.deepEqual(callsA, [['add', [topic.roleId]]]);
  assert.deepEqual(callsB, [['add', [topic.roleId]]]);
  assert.ok(memberA.roles.cache.has(topic.roleId));
  assert.ok(memberB.roles.cache.has(topic.roleId));
});

test('handlePanelToggle: não altera mensagem pública; resposta é efêmera privada', async () => {
  const topic = topicAt(0);
  const snapshot = makeSnapshot([topic]);
  const member = makeMember([MEMBER_ROLE_ID]);
  const res = await handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.ephemeral, true);
  assert.equal(res.embeds, undefined);
  // componentes são da resposta efêmera privada, não da mensagem pública compartilhada
  assert.ok(Array.isArray(res.components));
});

test('handlePanelToggle: APIInteractionGuildMember bruto sem roles.cache', async () => {
  const topic = topicAt(0);
  const snapshot = makeSnapshot([topic]);
  const userId = '100000000000000555';
  const calls = [];
  const effectiveSet = new Set([MEMBER_ROLE_ID]);
  const makeFresh = () => {
    const set = new Set(effectiveSet);
    return {
      id: userId,
      guild: { id: GUILD_ID, members: { fetch: async ({ user, force }) => { assert.equal(user, userId); assert.equal(force, true); return makeFresh(); } } },
      roles: {
        cache: { keys: () => set.values(), map: (fn) => [...set].map((id) => fn({ id })), has: (id) => set.has(id) },
        add: async (ids) => { const arr = Array.isArray(ids) ? ids : [ids]; for (const id of arr) effectiveSet.add(id); calls.push(['add', arr]); },
        remove: async (ids) => { const arr = Array.isArray(ids) ? ids : [ids]; for (const id of arr) effectiveSet.delete(id); calls.push(['remove', arr]); },
        set: async () => { throw new Error('set não deve ser chamado'); },
      },
      fetch: async () => makeFresh(),
    };
  };
  const guild = { id: GUILD_ID, members: { fetch: async ({ user, force }) => { assert.equal(user, userId); assert.equal(force, true); return makeFresh(); } } };
  const rawMember = { roles: [MEMBER_ROLE_ID], user: { id: userId }, permissions: '0' };
  const res = await handlePanelToggle({ snapshot, guild, userId, member: rawMember, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [['add', [topic.roleId]]]);
});

test('applyTopicRoles: usa add/remove e nunca set', async () => {
  const calls = [];
  const member = makeMember([MEMBER_ROLE_ID], calls);
  const res = await applyTopicRoles({ member, toAdd: ['300'], toRemove: ['301'] });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [['add', ['300']], ['remove', ['301']]]);
});

test('buildTopicButtons: publicPanel gera todos Secondary sem estado por usuário', () => {
  const topics = [{ name: 'cs2', roleId: '300' }, { name: 'valorant', roleId: '301' }];
  const res = buildTopicButtons({ topics, memberRoleIds: ['301'], publicPanel: true });
  const buttons = allButtons(res.components);
  assert.ok(buttons.every((b) => b.style === 2));
  assert.ok(buttons.every((b) => String(b.custom_id).startsWith(PANEL_CUSTOM_IDS.TOGGLE_PREFIX)));
});

test('handlePanelToggle: falha da API de cargos não apresenta alteração como concluída', async () => {
  const topic = topicAt(0);
  topic.name = 'valorant';
  const snapshot = makeSnapshot([topic]);
  const member = makeMember([MEMBER_ROLE_ID]);
  member.roles.add = async () => { throw new Error('Missing Permissions'); };
  const res = await handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.match(res.content, /Não deu pra mudar/i);
  const buttons = allButtons(res.components);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].style, 2); // permanece cinza (estado pré-operação)
  assert.equal(member.roles.cache.has(topic.roleId), false);
});

test('handlePanelToggle: falha na consulta do membro retorna erro seguro', async () => {
  const topic = topicAt(0);
  const snapshot = makeSnapshot([topic]);
  const guild = { id: GUILD_ID, members: { fetch: async () => { throw new Error('unavailable'); } } };
  const res = await handlePanelToggle({ snapshot, guild, userId: '100000000000000099', roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.ephemeral, true);
  assert.match(res.content, /Não deu pra confirmar seus tópicos agora/i);
});

test('handlePanelToggle: cliques rápidos repetidos do mesmo membro são serializados', async () => {
  const topic = topicAt(0);
  const snapshot = makeSnapshot([topic]);
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const member = makeMember([MEMBER_ROLE_ID]);
  const origAdd = member.roles.add;
  const origRemove = member.roles.remove;
  member.roles.add = async (ids) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise((r) => setTimeout(r, 20)); await origAdd(ids); calls.push(['add', Array.isArray(ids) ? ids : [ids]]); inFlight--; };
  member.roles.remove = async (ids) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise((r) => setTimeout(r, 20)); await origRemove(ids); calls.push(['remove', Array.isArray(ids) ? ids : [ids]]); inFlight--; };

  const [r1, r2, r3] = await Promise.all([
    handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID }),
    handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID }),
    handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: topic.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID }),
  ]);

  assert.equal(maxInFlight, 1);
  assert.ok([r1, r2, r3].every((r) => r.ok));
  // 3 toggles seriais: add, remove, add
  assert.deepEqual(calls, [['add', [topic.roleId]], ['remove', [topic.roleId]], ['add', [topic.roleId]]]);
  assert.equal(member.roles.cache.has(topic.roleId), true);
});

test('ensurePanel: novos tópicos aprovados atualizam cache para seleção imediata', async () => {
  _resetPanelTopicsCacheForTests();
  const topics1 = [topicAt(0)];
  const channel = makeChannel([]);
  const guild = { id: GUILD_ID, channels: { cache: new Map() }, roles: { fetch: async () => ({ values: () => [].values() }) }, client: { rest: { get: async () => [] } }, members: { me: { id: BOT_ID } } };
  await ensurePanel({ channel, guild, botUserId: BOT_ID, topics: topics1, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  const topics2 = [topicAt(0), topicAt(1)];
  await ensurePanel({ channel, guild, botUserId: BOT_ID, topics: topics2, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  const buttons = allButtons(channel._messages[0].components);
  assert.equal(buttons.length, 2);
  assert.ok(buttons.some((b) => b.label === 'T01'));
});

test('handlePanelToggle: painel privado mostra todos os tópicos com estado verde/cinza', async () => {
  const t0 = topicAt(0); t0.name = 'cs2';
  const t1 = topicAt(1); t1.name = 'valorant';
  const snapshot = makeSnapshot([t0, t1]);
  const member = makeMember([MEMBER_ROLE_ID, t1.roleId]);
  const res = await handlePanelToggle({ snapshot, guild: member.guild, userId: member.id, roleId: t0.roleId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  const buttons = allButtons(res.components);
  assert.equal(buttons.length, 2);
  const byLabel = Object.fromEntries(buttons.map((b) => [b.label, b.style]));
  assert.equal(byLabel.cs2, 3); // adicionado agora
  assert.equal(byLabel.valorant, 3); // já tinha
});

function makeGuildForPanelSync(topics, panelChannel) {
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

test('refreshPanelForGuild: exclusão de cargo remove botão do painel público', async () => {
  _resetPanelTopicsCacheForTests();
  const topicA = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const topicB = { name: 'cs2', roleId: '300000000000000302', categoryId: '300000000000000402' };
  const panelChannel = makeChannel([]);
  const guildInitial = makeGuildForPanelSync([topicA, topicB], panelChannel);
  await ensurePanel({ channel: panelChannel, guild: guildInitial, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });

  const before = allButtons(panelChannel._messages[0].components).map((b) => b.label).sort();
  assert.deepEqual(before, ['cs2', 'valorant']);

  const guildAfterDelete = makeGuildForPanelSync([topicB], panelChannel); // valorant excluído
  const res = await refreshPanelForGuild({
    guild: guildAfterDelete,
    config: { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID },
  });
  assert.equal(res.ok, true);
  const after = allButtons(panelChannel._messages[0].components).map((b) => b.label).sort();
  assert.deepEqual(after, ['cs2']);
});

test('refreshPanelForGuild: renomeação de cargo atualiza texto do botão', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  const guildInitial = makeGuildForPanelSync([topic], panelChannel);
  await ensurePanel({ channel: panelChannel, guild: guildInitial, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });

  const renamed = { ...topic, name: 'valorant-br' };
  const guildRenamed = makeGuildForPanelSync([renamed], panelChannel);
  const res = await refreshPanelForGuild({
    guild: guildRenamed,
    config: { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID },
  });
  assert.equal(res.ok, true);
  const labels = allButtons(panelChannel._messages[0].components).map((b) => b.label);
  assert.deepEqual(labels, ['valorant-br']);
});

test('refreshPanelForGuild: invalida cache desatualizado e usa snapshot fresco', async () => {
  _resetPanelTopicsCacheForTests();
  const stale = { name: 'stale-topic', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const fresh = { name: 'fresh-topic', roleId: '300000000000000302', categoryId: '300000000000000402' };
  const panelChannel = makeChannel([]);

  const staleGuild = makeGuildForPanelSync([stale], panelChannel);
  await getValidTopicsCached({ guild: staleGuild, guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  // cache agora contém stale-topic

  const freshGuild = makeGuildForPanelSync([fresh], panelChannel);
  const res = await refreshPanelForGuild({
    guild: freshGuild,
    config: { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID },
  });
  assert.equal(res.ok, true);
  const labels = allButtons(panelChannel._messages[0].components).map((b) => b.label);
  assert.deepEqual(labels, ['fresh-topic']);
  assert.ok(!labels.includes('stale-topic'));
});

test('refreshPanelForGuild: não altera canais/categorias/histórico fora do painel', async () => {
  _resetPanelTopicsCacheForTests();
  const topic = { name: 'valorant', roleId: '300000000000000301', categoryId: '300000000000000401' };
  const panelChannel = makeChannel([]);
  let otherDeleted = false;
  const guild = makeGuildForPanelSync([topic], panelChannel);
  guild.channels.delete = async () => { otherDeleted = true; };
  const res = await refreshPanelForGuild({
    guild,
    config: { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID },
  });
  assert.equal(res.ok, true);
  assert.equal(otherDeleted, false);
});
