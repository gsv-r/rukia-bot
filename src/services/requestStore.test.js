// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  REQUEST_MARKER_V1,
  REQUEST_MARKER_V2,
  REQUEST_PHASE,
  REQUEST_STATUS,
  REQUEST_NEXT,
  checkpointToFieldValue,
  createInitialCheckpoint,
  createRequestMessage,
  findPendingRequestByTopic,
  listRequestMessages,
  parseRequestMessage,
  updateRequestCheckpoint,
  updateRequestMessage,
} from './requestStore.js';

const GUILD_ID = '100000000000000001';
const CHANNEL_ID = '100000000000000002';
const BOT_ID = '100000000000000003';
const USER_ID = '100000000000000004';
const MOD_ID = '100000000000000005';

function ctx(overrides = {}) {
  return { botUserId: BOT_ID, guildId: GUILD_ID, approvalChannelId: CHANNEL_ID, ...overrides };
}

function makeEmbedV2({
  topic = 'valorant',
  requesterId = USER_ID,
  status = REQUEST_STATUS.PENDING,
  moderatorId = null,
  phase = REQUEST_PHASE.AWAIT_APPROVAL,
  checkpoint = createInitialCheckpoint(),
  lastReason = '-',
  marker = REQUEST_MARKER_V2,
} = {}) {
  return {
    data: { footer: { text: marker } },
    footer: { text: marker },
    fields: [
      { name: 'Tópico', value: topic },
      { name: 'Solicitante', value: `<@${requesterId}>` },
      { name: 'Status', value: status },
      { name: 'Moderador', value: moderatorId ? `<@${moderatorId}>` : '-' },
      { name: 'Progresso', value: phase },
      { name: 'Checkpoint', value: typeof checkpoint === 'string' ? checkpoint : checkpointToFieldValue(checkpoint) },
      { name: 'Último motivo', value: lastReason ?? '-' },
    ],
  };
}

function makeEmbedV1({
  topic = 'valorant',
  requesterId = USER_ID,
  status = REQUEST_STATUS.PENDING,
  moderatorId = null,
} = {}) {
  return {
    data: { footer: { text: REQUEST_MARKER_V1 } },
    footer: { text: REQUEST_MARKER_V1 },
    fields: [
      { name: 'Tópico', value: topic },
      { name: 'Solicitante', value: `<@${requesterId}>` },
      { name: 'Status', value: status },
      { name: 'Moderador', value: moderatorId ? `<@${moderatorId}>` : '-' },
    ],
  };
}

function makeMessage({
  id = '200000000000000001',
  embed,
  authorId = BOT_ID,
  guildId = GUILD_ID,
  channelId = CHANNEL_ID,
  components = [],
  fetchImpl,
  editImpl,
} = {}) {
  const msg = {
    id,
    author: { id: authorId },
    guildId,
    channelId,
    embeds: embed ? [embed] : [],
    components,
  };
  msg.fetch = fetchImpl ?? (async () => msg);
  msg.edit = editImpl ?? (async (payload) => {
    const nextEmbed = payload.embeds?.[0] ? normalizeEmbed(payload.embeds[0]) : msg.embeds[0];
    const next = makeMessage({
      id: msg.id,
      embed: nextEmbed,
      authorId: msg.author.id,
      guildId: msg.guildId,
      channelId: msg.channelId,
      components: payload.components ?? msg.components,
    });
    next.channel = msg.channel;
    return next;
  });
  return msg;
}

function normalizeEmbed(embed) {
  if (embed?.data && embed?.fields) return embed;
  if (embed?.toJSON) {
    const json = embed.toJSON();
    return { data: json, footer: json.footer, fields: json.fields ?? [] };
  }
  // EmbedBuilder
  if (embed?.data?.footer || embed?.data?.fields) {
    return { data: embed.data, footer: embed.data.footer, fields: embed.data.fields ?? [] };
  }
  return embed;
}

function makeChannel(pages) {
  const all = pages.flat();
  return {
    id: CHANNEL_ID,
    messages: {
      fetch: async ({ limit = 100, before } = {}) => {
        let idx = 0;
        if (before) {
          idx = all.findIndex((m) => m.id === before);
          idx = idx === -1 ? all.length : idx + 1;
        }
        const slice = all.slice(idx, idx + limit);
        return { values: () => slice[Symbol.iterator]() };
      },
    },
  };
}

// --- Parsing ---
test('parse E5 v2 válido', () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  const parsed = parseRequestMessage(msg, ctx());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'ok');
  assert.equal(parsed.record.version, 'v2');
  assert.equal(parsed.record.topic, 'valorant');
  assert.equal(parsed.record.requesterId, USER_ID);
  assert.equal(parsed.record.status, REQUEST_STATUS.PENDING);
  assert.equal(parsed.record.checkpoint.next, REQUEST_NEXT.AWAIT_APPROVAL);
});

test('parse E5 v1 legado reconhecido e não automatizável', () => {
  const msg = makeMessage({ embed: makeEmbedV1({ status: REQUEST_STATUS.PENDING }) });
  const parsed = parseRequestMessage(msg, ctx());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'legacy');
  assert.equal(parsed.record.legacy, true);
  assert.equal(parsed.record.automatable, false);
  assert.equal(parsed.record.adminInterventionRequired, true);
});

test('autor incorreto invalida', () => {
  const msg = makeMessage({ embed: makeEmbedV2(), authorId: '999999999999999999' });
  const parsed = parseRequestMessage(msg, ctx());
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.includes('autor_invalido'));
});

test('guild/canal incorretos invalidam', () => {
  const msg = makeMessage({ embed: makeEmbedV2(), guildId: '999999999999999999' });
  const parsed = parseRequestMessage(msg, ctx());
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.includes('guild_invalida'));
  const msg2 = makeMessage({ embed: makeEmbedV2(), channelId: '999999999999999999' });
  const parsed2 = parseRequestMessage(msg2, ctx());
  assert.equal(parsed2.ok, false);
  assert.ok(parsed2.errors.includes('canal_invalido'));
});

test('marcador ausente ou desconhecido não é pedido', () => {
  const embed = makeEmbedV2();
  embed.footer.text = 'outra-coisa';
  embed.data.footer.text = 'outra-coisa';
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.kind, 'not_request');
});

test('campos obrigatórios ausentes invalidam', () => {
  const embed = makeEmbedV2();
  embed.fields = embed.fields.filter((f) => f.name !== 'Tópico');
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.some((e) => e.includes('topico')));
});

test('status inválido rejeitado', () => {
  const embed = makeEmbedV2({ status: 'TALVEZ' });
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.includes('campo_status_invalido'));
});

test('JSON inválido ou truncado rejeitado como checkpoint inválido', () => {
  const embed = makeEmbedV2({ checkpoint: '```json\n{"version":1,\n```' });
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.ok, false);
  assert.equal(parsed.identifiable, true);
  assert.ok(parsed.errors.some((e) => e.includes('checkpoint_json_invalido')));
  assert.equal(parsed.record.adminInterventionRequired, true);
  assert.equal(parsed.record.automatable, false);
});

test('Snowflake inválido no checkpoint rejeitado', () => {
  const embed = makeEmbedV2({ checkpoint: { version: 1, roleId: 'abc', categoryId: null, generalChannelId: null, next: REQUEST_NEXT.AWAIT_APPROVAL, completed: [] } });
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.ok, false);
  assert.equal(parsed.identifiable, true);
  assert.ok(parsed.errors.some((e) => e.includes('role_id')));
});

test('checkpoint incompleto rejeitado', () => {
  const embed = makeEmbedV2({ checkpoint: { version: 1, roleId: null } });
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.ok, false);
  assert.equal(parsed.identifiable, true);
});

test('identidade adulterada/tópico inválido não automatiza', () => {
  const embed = makeEmbedV2({ requesterId: 'not-a-snowflake' });
  // requesterId not snowflake in mention
  embed.fields[1].value = '@alguem';
  const parsed = parseRequestMessage(makeMessage({ embed }), ctx());
  assert.equal(parsed.ok, false);
});

// --- Criação e atualização ---
test('criação de pedido v2 com checkpoint inicial correto', async () => {
  const sent = [];
  const channel = {
    id: CHANNEL_ID,
    send: async (payload) => {
      const embed = normalizeEmbed(payload.embeds[0]);
      const msg = makeMessage({ id: '200000000000000099', embed, components: payload.components ?? [] });
      msg.channel = { messages: { fetch: async (id) => (id === msg.id ? msg : null) } };
      msg.fetch = async () => msg;
      sent.push(payload);
      return msg;
    },
  };
  const res = await createRequestMessage(channel, { topic: 'valorant', requesterId: USER_ID }, ctx(), { components: [{ type: 1 }] });
  assert.equal(res.ok, true);
  assert.equal(res.confirmed, true);
  assert.equal(res.record.marker, REQUEST_MARKER_V2);
  assert.equal(res.record.status, REQUEST_STATUS.PENDING);
  assert.deepEqual(res.record.checkpoint, createInitialCheckpoint());
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
});

test('edição preserva tópico, solicitante e marcador', async () => {
  const msg = makeMessage({ embed: makeEmbedV2({ topic: 'valorant', requesterId: USER_ID }) });
  msg.channel = { messages: { fetch: async () => msg } };
  const badTopic = await updateRequestMessage(msg, { topic: 'cs2' }, ctx());
  assert.equal(badTopic.ok, false);
  assert.ok(badTopic.errors.includes('topico_imutavel'));
  const badReq = await updateRequestMessage(msg, { requesterId: MOD_ID }, ctx());
  assert.equal(badReq.ok, false);
  assert.ok(badReq.errors.includes('solicitante_imutavel'));
});

test('preservação de componentes quando aplicável', async () => {
  const components = [{ type: 1, components: [{ custom_id: 'pedido:aprovar' }] }];
  const msg = makeMessage({ embed: makeEmbedV2(), components });
  let editedPayload;
  msg.edit = async (payload) => {
    editedPayload = payload;
    const next = makeMessage({ embed: normalizeEmbed(payload.embeds[0]), components: payload.components });
    next.channel = { messages: { fetch: async () => next } };
    next.fetch = async () => next;
    return next;
  };
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestMessage(msg, { lastReason: 'aguardando' }, ctx());
  assert.equal(res.ok, true);
  assert.deepEqual(editedPayload.components, components);
});

test('atualização de status e progresso', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.edit = async (payload) => {
    const next = makeMessage({ embed: normalizeEmbed(payload.embeds[0]), components: payload.components ?? [] });
    next.fetch = async () => next;
    next.channel = { messages: { fetch: async () => next } };
    return next;
  };
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestMessage(msg, { status: REQUEST_STATUS.PENDING, phase: REQUEST_PHASE.WAITING_MANUAL_P5, lastReason: 'aguardando P5' }, ctx());
  assert.equal(res.ok, true);
  assert.equal(res.confirmed, true);
  assert.equal(res.record.phase, REQUEST_PHASE.WAITING_MANUAL_P5);
});

// --- Checkpoint ---
test('checkpoint: edição bem-sucedida e confirmação', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.edit = async (payload) => {
    const next = makeMessage({ embed: normalizeEmbed(payload.embeds[0]) });
    next.fetch = async () => next;
    next.channel = { messages: { fetch: async () => next } };
    return next;
  };
  msg.channel = { messages: { fetch: async () => msg } };
  const cp = { version: 1, roleId: '300000000000000001', categoryId: '300000000000000002', generalChannelId: null, next: REQUEST_NEXT.VERIFY_MANUAL_P5, completed: ['role_created', 'category_created'] };
  const res = await updateRequestCheckpoint(msg, cp, ctx(), { phase: REQUEST_PHASE.WAITING_MANUAL_P5 });
  assert.equal(res.ok, true);
  assert.equal(res.confirmed, true);
  assert.equal(res.record.checkpoint.roleId, cp.roleId);
});

test('checkpoint: edição rejeitada retorna falha explícita', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.edit = async () => { const e = new Error('Missing Permissions'); e.code = 50013; throw e; };
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestCheckpoint(msg, createInitialCheckpoint(), ctx());
  assert.equal(res.ok, false);
  assert.equal(res.confirmed, false);
  assert.ok(res.errors.some((e) => e.includes('edit_falhou')));
});

test('checkpoint: leitura posterior divergente não confirma', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.edit = async (payload) => {
    const next = makeMessage({ embed: normalizeEmbed(payload.embeds[0]) });
    const divergentEmbed = makeEmbedV2({ checkpoint: createInitialCheckpoint() });
    const divergent = makeMessage({ id: next.id, embed: divergentEmbed });
    next.fetch = async () => divergent;
    next.channel = { messages: { fetch: async () => divergent } };
    return next;
  };
  msg.channel = { messages: { fetch: async () => msg } };
  const cp = { version: 1, roleId: '300000000000000001', categoryId: null, generalChannelId: null, next: REQUEST_NEXT.VERIFY_MANUAL_P5, completed: ['role_created'] };
  const res = await updateRequestCheckpoint(msg, cp, ctx(), { phase: REQUEST_PHASE.PHASE_A_DONE });
  assert.equal(res.ok, false);
  assert.equal(res.confirmed, false);
  assert.ok(res.errors.includes('confirmacao_divergente'));
});

test('checkpoint: leitura posterior indisponível não confirma', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.edit = async (payload) => {
    const next = makeMessage({ embed: normalizeEmbed(payload.embeds[0]) });
    next.fetch = async () => { throw new Error('Unknown Message'); };
    next.channel = { messages: { fetch: async () => { throw new Error('Unknown Message'); } } };
    return next;
  };
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestCheckpoint(msg, createInitialCheckpoint(), ctx());
  assert.equal(res.ok, false);
  assert.equal(res.confirmed, false);
  assert.ok(res.errors.some((e) => e.includes('confirmacao_reread')));
});

test('não permite confirmed true sem confirmação suficiente', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.edit = async (payload) => {
    const next = makeMessage({ embed: normalizeEmbed(payload.embeds[0]) });
    next.fetch = undefined;
    next.channel = {};
    return next;
  };
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestCheckpoint(msg, createInitialCheckpoint(), ctx());
  assert.equal(res.ok, false);
  assert.equal(res.confirmed, false);
  assert.ok(res.errors.includes('confirmacao_reread_indisponivel'));
});

test('impede sobrescrita de checkpoint válido por dado inválido', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestCheckpoint(msg, { version: 1, roleId: 'abc', categoryId: null, generalChannelId: null, next: REQUEST_NEXT.AWAIT_APPROVAL, completed: [] }, ctx());
  assert.equal(res.ok, false);
  assert.equal(res.confirmed, false);
  assert.ok(res.errors.some((e) => e.includes('role_id')));
});

// --- Histórico ---
test('paginação com 100 mensagens e busca por tópico pendente', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => makeMessage({ id: String(200000000000000100n - BigInt(i)), embed: makeEmbedV2({ topic: i === 50 ? 'outro' : 'alvo-' + i }) }));
  const target = makeMessage({ id: '200000000000000000', embed: makeEmbedV2({ topic: 'valorant' }) });
  const page2 = [target];
  const channel = { id: CHANNEL_ID, messages: { fetch: async ({ before }) => {
    if (!before) return { values: () => page1[Symbol.iterator]() };
    if (before === page1[page1.length - 1].id) return { values: () => page2[Symbol.iterator]() };
    return { values: () => [][Symbol.iterator]() };
  } } };
  const res = await findPendingRequestByTopic(channel, 'valorant', ctx());
  assert.equal(res.ok, true);
  assert.equal(res.complete, true);
  assert.equal(res.found, true);
  assert.equal(res.record.topic, 'valorant');
});

test('mensagens de outros autores e outros marcadores ignoradas', async () => {
  const otherAuthor = makeMessage({ embed: makeEmbedV2({ topic: 'valorant' }), authorId: '999999999999999999' });
  const otherMarkerEmbed = makeEmbedV2({ topic: 'valorant' });
  otherMarkerEmbed.footer.text = 'outro:marcador';
  otherMarkerEmbed.data.footer.text = 'outro:marcador';
  const otherMarker = makeMessage({ embed: otherMarkerEmbed });
  const channel = makeChannel([[otherAuthor, otherMarker]]);
  const res = await findPendingRequestByTopic(channel, 'valorant', ctx());
  assert.equal(res.ok, true);
  assert.equal(res.found, false);
});

test('histórico incompleto por falha de leitura não tratado como ausência de duplicata', async () => {
  const channel = { id: CHANNEL_ID, messages: { fetch: async () => { throw new Error('timeout'); } } };
  const res = await findPendingRequestByTopic(channel, 'valorant', ctx());
  assert.equal(res.ok, false);
  assert.equal(res.complete, false);
  assert.equal(res.found, false);
  assert.ok(res.errors.some((e) => e.includes('historico_falhou')));
});

test('listRequestMessages retorna registros e ignora não-pedidos', async () => {
  const req = makeMessage({ id: '200000000000000010', embed: makeEmbedV2({ topic: 'valorant' }) });
  const noise = makeMessage({ id: '200000000000000011', embed: { footer: { text: 'nada' }, data: { footer: { text: 'nada' } }, fields: [] } });
  const channel = makeChannel([[req, noise]]);
  const res = await listRequestMessages(channel, ctx());
  assert.equal(res.ok, true);
  assert.equal(res.complete, true);
  assert.equal(res.records.length, 1);
  assert.equal(res.records[0].parsed.record.topic, 'valorant');
});


test('v1 legado pendente é encontrado mas não automatizável', async () => {
  const msg = makeMessage({ id: '200000000000000020', embed: makeEmbedV1({ topic: 'valorant', status: REQUEST_STATUS.PENDING }) });
  const channel = makeChannel([[msg]]);
  const res = await findPendingRequestByTopic(channel, 'valorant', ctx());
  assert.equal(res.ok, true);
  assert.equal(res.found, true);
  assert.equal(res.record.legacy, true);
  assert.equal(res.record.automatable, false);
});

test('updateRequestMessage rejeita edição de mensagem v1', async () => {
  const msg = makeMessage({ embed: makeEmbedV1() });
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestMessage(msg, { lastReason: 'x' }, ctx());
  assert.equal(res.ok, false);
  assert.ok(res.errors.includes('v1_nao_editavel_nesta_operacao'));
});

test('checkpoint válido não é sobrescrito por checkpoint inválido via updateRequestMessage', async () => {
  const msg = makeMessage({ embed: makeEmbedV2() });
  msg.channel = { messages: { fetch: async () => msg } };
  const res = await updateRequestMessage(msg, { checkpoint: { version: 1, roleId: 'bad', categoryId: null, generalChannelId: null, next: REQUEST_NEXT.AWAIT_APPROVAL, completed: [] } }, ctx());
  assert.equal(res.ok, false);
  assert.equal(res.confirmed, false);
});
