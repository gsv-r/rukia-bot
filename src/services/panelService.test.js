// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import {
  PANEL_MARKER,
  PANEL_CUSTOM_IDS,
  buildPanelMessage,
  ensurePanel,
  buildTopicSelect,
  computeTopicDiff,
  applyTopicRoles,
  buildPanelOpenResponse,
  handlePanelSelect,
} from './panelService.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';

function makePanelMsg(id = '200000000000000001') {
  const payload = buildPanelMessage();
  const embed = { data: payload.embeds[0].toJSON?.() ?? payload.embeds[0].data, footer: { text: PANEL_MARKER } };
  return {
    id,
    author: { id: BOT_ID },
    embeds: [embed],
    components: payload.components,
    edit: async () => makePanelMsg(id),
  };
}

function makeChannel(messages = []) {
  const arr = [...messages];
  return {
    send: async () => { const msg = makePanelMsg(String(200000000000000100n + BigInt(arr.length))); arr.push(msg); return msg; },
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

function makeSnapshot(topics) {
  // topics: [{name, roleId, categoryId}]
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

test('ensurePanel: cria quando ausente', async () => {
  const channel = makeChannel([]);
  const res = await ensurePanel({ channel, botUserId: BOT_ID });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'created');
  assert.ok(res.messageId);
});

test('ensurePanel: existente e correto fica unchanged', async () => {
  const msg = makePanelMsg('200000000000000001');
  const channel = makeChannel([msg]);
  let edited = false;
  msg.edit = async () => { edited = true; return msg; };
  const res = await ensurePanel({ channel, botUserId: BOT_ID });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'unchanged');
  assert.equal(edited, false);
});

test('ensurePanel: duplicados mantêm mais antigo e avisam', async () => {
  const old = makePanelMsg('200000000000000001');
  const newer = makePanelMsg('200000000000000002');
  const channel = makeChannel([old, newer]);
  const res = await ensurePanel({ channel, botUserId: BOT_ID });
  assert.equal(res.ok, true);
  assert.equal(res.messageId, '200000000000000001');
  assert.ok(res.warnings.includes('paineis_duplicados_mantido_mais_antigo'));
});

test('buildTopicSelect: seleção múltipla com defaults', () => {
  const topics = [{ name: 'cs2', roleId: '300' }, { name: 'valorant', roleId: '301' }];
  const res = buildTopicSelect({ topics, memberRoleIds: ['301'], page: 0 });
  assert.equal(res.components.length, 1);
  const menu = res.components[0].components[0];
  const json = menu.toJSON();
  assert.equal(json.custom_id, PANEL_CUSTOM_IDS.SELECT);
  assert.equal(json.min_values, 0);
  assert.equal(json.max_values, 2);
  assert.equal(json.options.find((o) => o.value === '301').default, true);
});

test('computeTopicDiff: só considera página exibida e valida IDs', () => {
  const diff = computeTopicDiff({
    selectedRoleIds: ['300', '999'],
    memberRoleIds: ['301'],
    pageTopicIds: ['300', '301'],
    validTopicIds: ['300', '301', '302'],
  });
  assert.deepEqual(diff.toAdd, ['300']);
  assert.deepEqual(diff.toRemove, ['301']); // 301 on page, member has, not selected
  assert.deepEqual(diff.ignored, ['999']);
});

test('applyTopicRoles: usa add/remove e nunca set', async () => {
  const calls = [];
  const member = {
    roles: {
      add: async (ids) => { calls.push(['add', ids]); },
      remove: async (ids) => { calls.push(['remove', ids]); },
      set: async () => { throw new Error('set não deve ser chamado'); },
    },
  };
  const res = await applyTopicRoles({ member, toAdd: ['300'], toRemove: ['301'] });
  assert.equal(res.ok, true);
  assert.deepEqual(calls, [['add', ['300']], ['remove', ['301']]]);
});

test('applyTopicRoles: falha parcial reportada', async () => {
  const member = {
    roles: {
      add: async () => { const e = new Error('Missing Permissions'); e.code = 50013; throw e; },
      remove: async () => {},
    },
  };
  const res = await applyTopicRoles({ member, toAdd: ['300'], toRemove: [] });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('add_falhou')));
});

test('buildPanelOpenResponse: sem tópicos', () => {
  const snapshot = makeSnapshot([]);
  const member = { roles: { cache: new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }]]) } };
  const res = buildPanelOpenResponse({ snapshot, member, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'empty');
});

test('buildPanelOpenResponse: lista dinâmica de tópicos válidos', () => {
  const snapshot = makeSnapshot([{ name: 'Valorant', roleId: '300000000000000301', categoryId: '300000000000000401' }]);
  const member = { roles: { cache: new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }]]) } };
  const res = buildPanelOpenResponse({ snapshot, member, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'ok');
  assert.equal(res.components.length, 1);
});

test('handlePanelSelect: valida cargos e preserva não gerenciados', async () => {
  const snapshot = makeSnapshot([{ name: 'Valorant', roleId: '300000000000000301', categoryId: '300000000000000401' }]);
  const calls = [];
  const member = {
    roles: {
      cache: new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }], [MOD_ID, { id: MOD_ID }], ['999999999999999999', { id: '999999999999999999' }]]),
      add: async (ids) => { calls.push(['add', ids]); },
      remove: async (ids) => { calls.push(['remove', ids]); },
      set: async () => { throw new Error('set proibido'); },
    },
  };
  const res = await handlePanelSelect({ snapshot, member, selectedRoleIds: ['300000000000000301', '888888888888888888'], memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.diff.ignored.includes('888888888888888888'), true);
  assert.deepEqual(res.diff.toAdd, ['300000000000000301']);
  assert.deepEqual(calls, [['add', ['300000000000000301']]]);
});

test('panelService: interface informa escopo da página', () => {
  const topics = [{ name: 'cs2', roleId: '300' }, { name: 'valorant', roleId: '301' }];
  const res = buildTopicSelect({ topics, memberRoleIds: [], page: 0 });
  const menu = res.components[0].components[0].toJSON();
  assert.equal(menu.placeholder, 'Selecione os tópicos desta página');

  const snapshot = makeSnapshot([{ name: 'Valorant', roleId: '300000000000000301', categoryId: '300000000000000401' }]);
  const member = { roles: { cache: new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }]]) } };
  const open = buildPanelOpenResponse({ snapshot, member, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.match(open.content, /apenas os tópicos exibidos nesta página/i);
});

test('panelService: ID válido de outra página recebe fora_pagina_atual', () => {
  const diff = computeTopicDiff({
    selectedRoleIds: ['300', '302'],
    memberRoleIds: [],
    pageTopicIds: ['300', '301'],
    validTopicIds: ['300', '301', '302'],
  });
  assert.deepEqual(diff.toAdd, ['300']);
  assert.deepEqual(diff.ignored, []);
  assert.deepEqual(diff.outOfPage, [{ id: '302', reason: 'fora_pagina_atual' }]);
});

test('panelService: ID de outra página não provoca add/remove', async () => {
  const calls = [];
  // build a case where pageTopicIds excludes target by forcing page split: 26 topics
  const manyTopics = Array.from({ length: 26 }, (_, i) => ({ name: 'T' + String(i).padStart(2, '0'), roleId: String(300000000000000301n + BigInt(i)), categoryId: String(300000000000000401n + BigInt(i)) }));
  const snap2 = makeSnapshot(manyTopics);
  const targetOtherPage = String(300000000000000301n + 25n); // last, on page 1
  const member2 = {
    roles: {
      cache: new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }], [targetOtherPage, { id: targetOtherPage }]]),
      add: async (ids) => { calls.push(['add', ids]); },
      remove: async (ids) => { calls.push(['remove', ids]); },
      set: async () => { throw new Error('set proibido'); },
    },
  };
  const res = await handlePanelSelect({ snapshot: snap2, member: member2, selectedRoleIds: [targetOtherPage], memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID, page: 0 });
  assert.deepEqual(calls, []);
  assert.deepEqual(res.diff.outOfPage, [{ id: targetOtherPage, reason: 'fora_pagina_atual' }]);
});

test('panelService: tópico removido entre abertura e seleção não provoca alteração indevida', async () => {
  const snapshot = makeSnapshot([{ name: 'Valorant', roleId: '300000000000000301', categoryId: '300000000000000401' }]);
  const calls = [];
  const member = {
    roles: {
      cache: new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }]]),
      add: async (ids) => { calls.push(['add', ids]); },
      remove: async (ids) => { calls.push(['remove', ids]); },
      set: async () => { throw new Error('set proibido'); },
    },
  };
  // topic 399 was selected but no longer valid in snapshot
  const res = await handlePanelSelect({ snapshot, member, selectedRoleIds: ['300000000000000399'], memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID, page: 0 });
  assert.deepEqual(calls, []);
  assert.ok(res.diff.ignored.includes('300000000000000399'));
  assert.equal(res.ok, true);
});


test('ensurePanel: falha no send é ambígua (escrita pode ter ocorrido)', async () => {
  const channel = makeChannel([]);
  channel.send = async () => { const e = new Error('timeout'); e.code = 'ETIMEDOUT'; throw e; };
  const res = await ensurePanel({ channel, botUserId: BOT_ID });
  assert.equal(res.ok, false);
  assert.equal(res.ambiguous, true);
  assert.equal(res.writeAttempted, true);
  assert.ok(res.errors.some((e) => e.includes('create_panel_falhou')));
});

test('ensurePanel: falha no edit é ambígua (escrita pode ter ocorrido)', async () => {
  const msg = makePanelMsg('200000000000000001');
  msg.embeds = [{ data: { title: 'velho', description: 'velho', footer: { text: PANEL_MARKER } }, footer: { text: PANEL_MARKER } }];
  msg.edit = async () => { const e = new Error('network'); e.code = 500; throw e; };
  const channel = makeChannel([msg]);
  const res = await ensurePanel({ channel, botUserId: BOT_ID });
  assert.equal(res.ok, false);
  assert.equal(res.ambiguous, true);
  assert.equal(res.writeAttempted, true);
  assert.ok(res.errors.some((e) => e.includes('edit_panel_falhou')));
});

test('ensurePanel: falha no fetch não é ambígua (nenhuma escrita tentada)', async () => {
  const channel = makeChannel([]);
  channel.messages.fetch = async () => { const e = new Error('forbidden'); e.code = 50013; throw e; };
  const res = await ensurePanel({ channel, botUserId: BOT_ID });
  assert.equal(res.ok, false);
  assert.equal(res.ambiguous, false);
  assert.equal(res.writeAttempted, false);
  assert.ok(res.errors.some((e) => e.includes('fetch_panels_falhou')));
});
