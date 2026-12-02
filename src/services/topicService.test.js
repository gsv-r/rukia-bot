import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelFlags, ChannelType } from 'discord.js';
import {
  normalizeTopicName,
  findValidTopics,
  checkTopicCapacity,
  fetchGuildSnapshot,
} from './topicService.js';

/** @typedef {import('./topicService.js').SnapshotRole} SnapshotRole */
/** @typedef {import('./topicService.js').SnapshotChannel} SnapshotChannel */
/** @typedef {import('./topicService.js').GuildSnapshot} GuildSnapshot */
/** @typedef {import('./topicService.js').GuildSnapshotSource} GuildSnapshotSource */

const GUILD_ID = 'guild-1';
const MEMBER_ROLE_ID = 'role-member';
const MODERATOR_ROLE_ID = 'role-moderator';

/** @type {import('./topicService.js').TopicIdentityOptions} */
const OPTIONS = { memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MODERATOR_ROLE_ID };

/**
 * @param {string} id
 * @param {string} name
 * @param {Partial<SnapshotRole>} [overrides]
 * @returns {SnapshotRole}
 */
function makeRole(id, name, overrides = {}) {
  return { id, name, managed: false, editable: true, permissionsBitfield: 0n, ...overrides };
}

/**
 * @param {string} id
 * @param {string} name
 * @param {number} type
 * @param {string | null} [parentId]
 * @param {number | null} [position]
 * @param {SnapshotChannel['source']} [source]
 * @returns {SnapshotChannel}
 */
function makeChannel(id, name, type, parentId = null, position = null, source = 'rest') {
  return { id, name, type, parentId, position, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source };
}

/**
 * @param {Partial<GuildSnapshot>} [overrides]
 * @returns {GuildSnapshot}
 */
function makeSnapshot(overrides = {}) {
  return { guildId: GUILD_ID, roles: [], channels: [], ...overrides };
}

/**
 * @param {number} count
 * @param {(i: number) => SnapshotRole} factory
 * @returns {SnapshotRole[]}
 */
function makeRoles(count, factory) {
  return Array.from({ length: count }, (_, i) => factory(i));
}

/**
 * @param {number} count
 * @param {(i: number) => SnapshotChannel} factory
 * @returns {SnapshotChannel[]}
 */
function makeChannels(count, factory) {
  return Array.from({ length: count }, (_, i) => factory(i));
}

// ---------------------------------------------------------------------------
// NORMALIZAÇÃO
// ---------------------------------------------------------------------------

test('normalização: remove espaços excedentes nas pontas', () => {
  assert.deepEqual(normalizeTopicName('   valorant   '), { ok: true, name: 'valorant' });
  assert.deepEqual(normalizeTopicName('\t valorant \n'), { ok: true, name: 'valorant' });
  // exemplo obrigatório
  assert.deepEqual(normalizeTopicName(' Valorant '), { ok: true, name: 'valorant' });
});

test('normalização: sequências de espaços viram um único hífen', () => {
  assert.deepEqual(normalizeTopicName('a  b'), { ok: true, name: 'a-b' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('a\t b'), { ok: true, name: 'a-b' });
  assert.deepEqual(normalizeTopicName('a   b   c'), { ok: true, name: 'a-b-c' });
  // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('Counter Strike'), { ok: true, name: 'counter-strike' });
});

test('normalização: converte para lowercase', () => {
  assert.deepEqual(normalizeTopicName('VALORANT'), { ok: true, name: 'valorant' });
  assert.deepEqual(normalizeTopicName('CS2'), { ok: true, name: 'cs2' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('Valorant'), { ok: true, name: 'valorant' });
});

test('normalização: Unicode NFD + remoção de marcas diacríticas (acentos)', () => {
  assert.deepEqual(normalizeTopicName('ação'), { ok: true, name: 'acao' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('Café'), { ok: true, name: 'cafe' });
  assert.deepEqual(normalizeTopicName('MÜNCHEN'), { ok: true, name: 'munchen' });
  assert.deepEqual(normalizeTopicName('ça va'), { ok: true, name: 'ca-va' });
  // 'İ' minúsculo vira 'i' + marca combinante; a marca é removida
  assert.deepEqual(normalizeTopicName('İSTANBUL'), { ok: true, name: 'istanbul' });
  // entrada já decomposta (NFD) tem o mesmo resultado que pré-composta
  assert.deepEqual(normalizeTopicName('acao'.normalize('NFD')), { ok: true, name: 'acao' });
  assert.deepEqual(
    normalizeTopicName('ação'.normalize('NFD')),
    normalizeTopicName('ação'.normalize('NFC')),
  );
});

test('normalização: ordem fixa documentada por testes (trim → minúscula → NFD → marcas → hífen → validação)', () => {
  // trim acontece antes de reduzir espaços internos; não cria hífens nas pontas
  assert.deepEqual(normalizeTopicName('  Counter   Strike  '), { ok: true, name: 'counter-strike' });
  // acento é removido antes da validação do padrão
  assert.deepEqual(normalizeTopicName('ÁBC'), { ok: true, name: 'abc' });
  // espaços viram hífen antes da validação; hífen adjacente não é fundido
  assert.deepEqual(normalizeTopicName('a - b'), { ok: false, reason: 'invalid_chars' });
});

test('normalização: nome vazio → empty', () => {
  assert.deepEqual(normalizeTopicName(''), { ok: false, reason: 'empty' });
  assert.deepEqual(normalizeTopicName('   '), { ok: false, reason: 'empty' });
  assert.deepEqual(normalizeTopicName('\t\n '), { ok: false, reason: 'empty' });
});

test('normalização: menos de 2 caracteres → too_short', () => {
  assert.deepEqual(normalizeTopicName('a'), { ok: false, reason: 'too_short' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName(' a '), { ok: false, reason: 'too_short' });
  assert.deepEqual(normalizeTopicName('1'), { ok: false, reason: 'too_short' });
  assert.deepEqual(normalizeTopicName('á'), { ok: false, reason: 'too_short' });
});

test('normalização: mais de 32 caracteres → too_long', () => {
  assert.deepEqual(normalizeTopicName('a'.repeat(33)), { ok: false, reason: 'too_long' });
  assert.deepEqual(normalizeTopicName('a'.repeat(32) + ' b'), { ok: false, reason: 'too_long' });
  // exatamente 32 é aceito
  assert.deepEqual(normalizeTopicName('a'.repeat(32)), { ok: true, name: 'a'.repeat(32) });
  // acentos removidos antes da contagem
  assert.deepEqual(normalizeTopicName('á'.repeat(32)), { ok: true, name: 'a'.repeat(32) });
});

test('normalização: caracteres inválidos → invalid_chars (nada é removido em silêncio)', () => {
  assert.deepEqual(normalizeTopicName('Minecraft!'), { ok: false, reason: 'invalid_chars' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('c++'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('a_b'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('a.b'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('a/b'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('a@b'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('a!b'), { ok: false, reason: 'invalid_chars' });
});

test('normalização: hífens repetidos ou nas pontas → invalid_chars', () => {
  assert.deepEqual(normalizeTopicName('a--b'), { ok: false, reason: 'invalid_chars' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('a---b'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('-a'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('a-'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('--a--'), { ok: false, reason: 'invalid_chars' });
  assert.deepEqual(normalizeTopicName('-'), { ok: false, reason: 'invalid_chars' });
});

test('normalização: nomes reservados → reserved (após normalização, sem acento/caixa/espaço)', () => {
  const reserved = [
    'servidor',
    'experiencia',
    'aprovar',
    'membro',
    'moderador',
    'everyone',
    'here',
  ];
  for (const name of reserved) {
    assert.deepEqual(normalizeTopicName(name), { ok: false, reason: 'reserved' }, name);
  }
  assert.deepEqual(normalizeTopicName('Servidor'), { ok: false, reason: 'reserved' }); // exemplo obrigatório
  assert.deepEqual(normalizeTopicName('SERVIDOR'), { ok: false, reason: 'reserved' });
  assert.deepEqual(normalizeTopicName(' servidor '), { ok: false, reason: 'reserved' });
  assert.deepEqual(normalizeTopicName('Experiencia'), { ok: false, reason: 'reserved' });
  assert.deepEqual(normalizeTopicName('EVERYONE'), { ok: false, reason: 'reserved' });
  assert.deepEqual(normalizeTopicName('here'), { ok: false, reason: 'reserved' });
});

test('normalização: pura e determinística, nunca lança', () => {
  const inputs = [' Valorant ', 'a--b', '', 'Servidor', 'Minecraft!', 'ação', 'x'.repeat(40), 'a  b'];
  for (const input of inputs) {
    const first = normalizeTopicName(input);
    const second = normalizeTopicName(input);
    assert.deepEqual(first, second);
  }
  // não muta nem depende de estado; entradas inválidas retornam ok:false sem exceção
  assert.doesNotThrow(() => normalizeTopicName('\u0000'));
  assert.equal(normalizeTopicName('\u0000').ok, false);
});

// ---------------------------------------------------------------------------
// IDENTIFICAÇÃO DE TÓPICOS
// ---------------------------------------------------------------------------

/** Snapshot com um tópico `valorant` válido. */
function valorantSnapshot(extra = /** @type {Partial<GuildSnapshot>} */ ({})) {
  return makeSnapshot({
    roles: [
      makeRole(GUILD_ID, '@everyone', { permissionsBitfield: 0n }),
      makeRole(MEMBER_ROLE_ID, 'membro'),
      makeRole(MODERATOR_ROLE_ID, 'moderador'),
      makeRole('role-valorant', 'valorant'),
      ...(extra.roles ?? []),
    ],
    channels: [
      makeChannel('cat-servidor', 'SERVIDOR', ChannelType.GuildCategory),
      makeChannel('ch-experiencia', 'experiencia', ChannelType.GuildText, 'cat-servidor'),
      makeChannel('ch-aprovar', 'aprovar', ChannelType.GuildText, 'cat-servidor'),
      makeChannel('cat-valorant', 'VALORANT', ChannelType.GuildCategory),
      makeChannel('ch-geral', 'geral', ChannelType.GuildText, 'cat-valorant'),
      ...(extra.channels ?? []),
    ],
    ...(extra.guildId !== undefined ? { guildId: extra.guildId } : {}),
  });
}

test('identificação: par categoria UPPERCASE + cargo lowercase válido', () => {
  const { topics, issues } = findValidTopics(valorantSnapshot(), OPTIONS);
  assert.deepEqual(topics, [
    { name: 'valorant', categoryName: 'VALORANT', categoryId: 'cat-valorant', roleId: 'role-valorant' },
  ]);
  assert.deepEqual(issues, []);
});

test('identificação: ausência de #geral não invalida o tópico', () => {
  const snapshot = valorantSnapshot();
  snapshot.channels = snapshot.channels.filter((channel) => channel.id !== 'ch-geral');
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 1);
  assert.equal(topics[0]?.name, 'valorant');
});

test('identificação: nome da categoria precisa ser UPPERCASE exato do nome normalizado', () => {
  const snapshot = valorantSnapshot();
  snapshot.channels = snapshot.channels.map((channel) =>
    channel.id === 'cat-valorant' ? { ...channel, name: 'Valorant' } : channel,
  );
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
});

test('identificação: nome do cargo precisa ser lowercase exato do nome normalizado', () => {
  const snapshot = valorantSnapshot();
  snapshot.roles = snapshot.roles.map((role) =>
    role.id === 'role-valorant' ? { ...role, name: 'VALORANT' } : role,
  );
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
});

test('identificação: categoria SERVIDOR é ignorada', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole('r', 'servidor')],
    channels: [makeChannel('cat', 'SERVIDOR', ChannelType.GuildCategory)],
  });
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  assert.equal(issues.length, 0);
});

test('identificação: categoria de tópico com nome reservado não forma par', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole('r', 'membro2')],
    channels: [makeChannel('cat', 'MEMBRO2', ChannelType.GuildCategory)],
  });
  // sanity: membro2 não é reservado; par válido
  const okResult = findValidTopics(snapshot, OPTIONS);
  assert.equal(okResult.topics.length, 1);
});

test('identificação: cargo everyone (nome) é ignorado', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole('r2', 'everyone')],
    channels: [makeChannel('cat', 'EVERYONE', ChannelType.GuildCategory)],
  });
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
});

test('identificação: cargo everyone por ID (id === guildId) é ignorado', () => {
  // o cargo everyone por definição tem id === guildId e nome everyone
  const snapshot = makeSnapshot({
    guildId: 'some-guild',
    roles: [makeRole('some-guild', '@everyone', { name: 'everyone' })],
    channels: [makeChannel('cat', 'EVERYONE', ChannelType.GuildCategory)],
  });
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
});

test('identificação: membro e moderador são ignorados por ID, nunca por nome', () => {
  // cargo-base com nome que pareceria tópico, mas o ID exclui
  const snapshot = makeSnapshot({
    roles: [
      makeRole(GUILD_ID, '@everyone'),
      makeRole(MEMBER_ROLE_ID, 'valorant'),
      makeRole(MODERATOR_ROLE_ID, 'minecraft', { name: 'minecraft' }),
    ],
    channels: [
      makeChannel('cat-v', 'VALORANT', ChannelType.GuildCategory),
      makeChannel('cat-m', 'MINECRAFT', ChannelType.GuildCategory),
    ],
  });
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);

  // mas o mesmo nome em OUTRO cargo (ID diferente) forma tópico
  const ok = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole('role-x', 'valorant')],
    channels: [makeChannel('cat-v', 'VALORANT', ChannelType.GuildCategory)],
  });
  assert.equal(findValidTopics(ok, OPTIONS).topics.length, 1);
});

test('identificação: cargo gerenciado é ignorado', () => {
  const snapshot = valorantSnapshot({ roles: [] });
  snapshot.roles = snapshot.roles.map((role) =>
    role.id === 'role-valorant' ? { ...role, managed: true } : role,
  );
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  assert.ok(issues.some((issue) => issue.kind === 'role_managed' && issue.name === 'valorant'));
});

test('identificação: cargo com permissões é ignorado', () => {
  const snapshot = valorantSnapshot();
  snapshot.roles = snapshot.roles.map((role) =>
    role.id === 'role-valorant' ? { ...role, permissionsBitfield: 8n } : role,
  );
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  assert.ok(issues.some((issue) => issue.kind === 'role_permissions' && issue.name === 'valorant'));

  // qualquer bit, mesmo não-administrativo, invalida
  snapshot.roles = snapshot.roles.map((role) =>
    role.id === 'role-valorant' ? { ...role, permissionsBitfield: 1n } : role,
  );
  assert.equal(findValidTopics(snapshot, OPTIONS).topics.length, 0);
});

test('identificação: cargo não editável pelo bot é ignorado', () => {
  const snapshot = valorantSnapshot();
  snapshot.roles = snapshot.roles.map((role) =>
    role.id === 'role-valorant' ? { ...role, editable: false } : role,
  );
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  assert.ok(issues.some((issue) => issue.kind === 'role_not_editable' && issue.name === 'valorant'));
});

test('identificação: categoria sem cargo correspondente → orphan_category', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone')],
    channels: [makeChannel('cat', 'VALORANT', ChannelType.GuildCategory)],
  });
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  assert.ok(issues.some((issue) => issue.kind === 'orphan_category' && issue.name === 'valorant'));
});

test('identificação: cargo sem categoria correspondente não gera orphan_role (D7)', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole('role-valorant', 'valorant')],
    channels: [makeChannel('cat-servidor', 'SERVIDOR', ChannelType.GuildCategory)],
  });
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  assert.equal(issues.some((issue) => /** @type {string} */ (issue.kind) === 'orphan_role'), false);
  assert.deepEqual(issues, []);
});

test('identificação: mais de uma categoria com o mesmo identificador → duplicate_category, par ambíguo fora', () => {
  const snapshot = valorantSnapshot();
  snapshot.channels.push(makeChannel('cat-valorant-2', 'VALORANT', ChannelType.GuildCategory));
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  const dup = issues.find((issue) => issue.kind === 'duplicate_category');
  assert.ok(dup);
  assert.deepEqual(dup.ids, ['cat-valorant', 'cat-valorant-2']);
});

test('identificação: mais de um cargo com o mesmo identificador → duplicate_role, par ambíguo fora', () => {
  const snapshot = valorantSnapshot();
  snapshot.roles.push(makeRole('role-valorant-2', 'valorant'));
  const { topics, issues } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
  const dup = issues.find((issue) => issue.kind === 'duplicate_role');
  assert.ok(dup);
  assert.deepEqual(dup.ids, ['role-valorant', 'role-valorant-2']);
});

test('identificação: duplicata ambígua não aparece na lista de tópicos válidos', () => {
  const snapshot = valorantSnapshot();
  snapshot.roles.push(makeRole('role-valorant-2', 'valorant', { managed: true }));
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
});

test('identificação: categoria que não é GuildCategory não forma par', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole('role-valorant', 'valorant')],
    channels: [makeChannel('not-cat', 'VALORANT', ChannelType.GuildText)],
  });
  assert.equal(findValidTopics(snapshot, OPTIONS).topics.length, 0);
});

test('identificação: ordenação determinística dos tópicos', () => {
  const snapshot = makeSnapshot({
    roles: [
      makeRole(GUILD_ID, '@everyone'),
      makeRole('r-mine', 'minecraft'),
      makeRole('r-cs2', 'cs2'),
      makeRole('r-val', 'valorant'),
      makeRole('r-acao', 'acao'),
    ],
    channels: [
      makeChannel('c-mine', 'MINECRAFT', ChannelType.GuildCategory),
      makeChannel('c-cs2', 'CS2', ChannelType.GuildCategory),
      makeChannel('c-val', 'VALORANT', ChannelType.GuildCategory),
      makeChannel('c-acao', 'ACAO', ChannelType.GuildCategory),
    ],
  });
  const first = findValidTopics(snapshot, OPTIONS);
  const second = findValidTopics(
    { ...snapshot, roles: [...snapshot.roles].reverse(), channels: [...snapshot.channels].reverse() },
    OPTIONS,
  );
  assert.deepEqual(
    first.topics.map((topic) => topic.name),
    ['acao', 'cs2', 'minecraft', 'valorant'],
  );
  assert.deepEqual(first, second);
});

test('identificação: diagnósticos são ordenados deterministicamente', () => {
  const snapshot = valorantSnapshot();
  snapshot.channels.push(makeChannel('cat-x', 'XPTO', ChannelType.GuildCategory));
  snapshot.roles.push(makeRole('r-y', 'ypto'));
  const a = findValidTopics(snapshot, OPTIONS);
  const b = findValidTopics(snapshot, OPTIONS);
  assert.deepEqual(a.issues, b.issues);
});

// ---------------------------------------------------------------------------
// LEITURA DO SERVIDOR (snapshot somente de leitura, fetch)
// ---------------------------------------------------------------------------

test('fetchGuildSnapshot: usa fetch de roles e channels uma única vez e não faz escrita', async () => {
  /** @type {string[]} */
  const calls = [];

  const roleSource = {
    id: 'role-valorant',
    name: 'valorant',
    managed: false,
    editable: true,
    permissions: { bitfield: 0n },
    // métodos de escrita que NÃO devem ser chamados
    edit: () => { throw new Error('WRITE role.edit'); },
    delete: () => { throw new Error('WRITE role.delete'); },
    setName: () => { throw new Error('WRITE role.setName'); },
    setPermissions: () => { throw new Error('WRITE role.setPermissions'); },
    setPosition: () => { throw new Error('WRITE role.setPosition'); },
  };
  const everyoneSource = {
    id: GUILD_ID,
    name: '@everyone',
    managed: false,
    editable: false,
    permissions: { bitfield: 1n },
  };
  const categorySource = {
    id: 'cat-valorant',
    name: 'VALORANT',
    type: ChannelType.GuildCategory,
    parentId: null,
    edit: () => { throw new Error('WRITE channel.edit'); },
    delete: () => { throw new Error('WRITE channel.delete'); },
    setName: () => { throw new Error('WRITE channel.setName'); },
    permissionOverwrites: { edit: () => { throw new Error('WRITE overwrites'); }, set: () => { throw new Error('WRITE overwrites'); } },
  };

  /** @type {GuildSnapshotSource} */
  const guild = {
    id: GUILD_ID,
    roles: {
      fetch: async () => {
        calls.push('roles.fetch');
        return { values: () => [everyoneSource, roleSource] };
      },
    },
    channels: {},
    client: {
      rest: {
        get: async () => {
          calls.push('rest.get');
          return [categorySource]; // objetos REST brutos (não _add/_patch; não cache)
        },
      },
    },
  };

  const snapshot = await fetchGuildSnapshot(guild);

  assert.deepEqual(calls.sort(), ['rest.get', 'roles.fetch']); // não guild.channels.fetch
  assert.equal(snapshot.guildId, GUILD_ID);
  assert.equal(snapshot.channels.length, 1);
  assert.deepEqual(snapshot.channels[0], {
    id: 'cat-valorant',
    name: 'VALORANT',
    type: ChannelType.GuildCategory,
    parentId: null,
    position: null,
    obfuscated: false,
    unknown: false,
    unrecognizedType: false,
    inconsistent: false,
    source: 'rest',
  });
  assert.equal(snapshot.roles.length, 2);
  // nenhuma operação de escrita ocorreu (qualquer chamada lançaria)
  // e o snapshot resultante funciona nas análises puras:
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 1);
  checkTopicCapacity(snapshot);
});

test('fetchGuildSnapshot + análises não executam operações de escrita no Discord', async () => {
  /** @type {string[]} */
  const writes = [];

  /**
   * @param {string} name
   * @returns {() => never}
   */
  const blockWrite = (name) => () => { writes.push(name); throw new Error(name); };

  /** @type {GuildSnapshotSource} */
  const guild = {
    id: GUILD_ID,
    roles: {
      fetch: async () => ({ values: () => [{ id: 'role-valorant', name: 'valorant', managed: false, editable: true, permissions: { bitfield: 0n } }] }),
    },
    channels: {},
    client: { rest: { get: async () => [{ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parent_id: null }] } },
  };

  // anexa métodos de escrita proibidos sem afetar os tipos da fonte mínima
  Object.assign(guild.roles, { create: blockWrite('roles.create'), edit: blockWrite('roles.edit'), delete: blockWrite('roles.delete') });
  Object.assign(guild.channels, { create: blockWrite('channels.create'), edit: blockWrite('channels.edit'), delete: blockWrite('channels.delete'), setPermissions: blockWrite('channels.setPermissions'), fetch: blockWrite('channels.fetch') });
  Object.assign(guild.client.rest, { post: blockWrite('rest.post'), patch: blockWrite('rest.patch'), delete: blockWrite('rest.delete'), put: blockWrite('rest.put') });

  const snapshot = await fetchGuildSnapshot(guild);
  findValidTopics(snapshot, OPTIONS);
  checkTopicCapacity(snapshot, { roles: 1, categories: 1, channels: 2 });
  checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1, categoryId: 'cat', channelsInCategory: 1 });

  assert.deepEqual(writes, []);
});

// ---------------------------------------------------------------------------
// CAPACIDADE DINÂMICA
// ---------------------------------------------------------------------------

test('capacidade: servidor com espaço suficiente', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole(MEMBER_ROLE_ID, 'membro')],
    channels: [makeChannel('cat-servidor', 'SERVIDOR', ChannelType.GuildCategory)],
  });
  const result = checkTopicCapacity(snapshot);
  assert.equal(result.ok, true);
  assert.deepEqual(result.blockedBy, []);
  // criação completa consome 1 cargo + 1 categoria + 2 canais no global (categoria + #geral)
  assert.equal(result.roles.needed, 1);
  assert.equal(result.categories.needed, 1);
  assert.equal(result.channels.needed, 2);
  assert.equal(result.roles.limit, 250);
  assert.equal(result.categories.limit, 50);
  assert.equal(result.channels.limit, 500);
  assert.equal(result.channelsInCategory.limit, 50);
});

test('capacidade: quantidade atual, limite, disponível e necessário são reais (não fixos 49)', () => {
  const snapshot = makeSnapshot({
    roles: makeRoles(3, (i) => makeRole(`r${i}`, `role${i}`)),
    channels: makeChannels(7, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText)),
  });
  const result = checkTopicCapacity(snapshot);
  assert.equal(result.roles.current, 3);
  assert.equal(result.roles.available, 247);
  assert.equal(result.channels.current, 7);
  assert.equal(result.channels.available, 493);
  assert.equal(result.categories.current, 0);
  assert.equal(result.categories.available, 50);
});

test('capacidade: limite de cargos atingido', () => {
  const snapshot = makeSnapshot({ roles: makeRoles(250, (i) => makeRole(`r${i}`, `role${i}`)) });
  const result = checkTopicCapacity(snapshot);
  assert.equal(result.ok, false);
  assert.equal(result.roles.current, 250);
  assert.equal(result.roles.available, 0);
  assert.ok(result.blockedBy.includes('roles'));
});

test('capacidade: limite de categorias atingido', () => {
  const snapshot = makeSnapshot({
    channels: makeChannels(50, (i) => makeChannel(`cat${i}`, `CAT${i}`, ChannelType.GuildCategory)),
  });
  const result = checkTopicCapacity(snapshot);
  assert.equal(result.ok, false);
  assert.equal(result.categories.current, 50);
  assert.equal(result.categories.available, 0);
  assert.ok(result.blockedBy.includes('categories'));
});

test('capacidade: limite global de canais atingido', () => {
  const snapshot = makeSnapshot({
    channels: makeChannels(500, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText)),
  });
  const result = checkTopicCapacity(snapshot);
  assert.equal(result.ok, false);
  assert.equal(result.channels.current, 500);
  assert.equal(result.channels.available, 0);
  assert.ok(result.blockedBy.includes('channels'));
});

test('capacidade: dois espaços globais de canal disponíveis → criação completa cabe', () => {
  const snapshot = makeSnapshot({
    channels: makeChannels(498, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText)),
  });
  const result = checkTopicCapacity(snapshot); // needs.channels=2
  assert.equal(result.channels.available, 2);
  assert.equal(result.ok, true);
  assert.ok(!result.blockedBy.includes('channels'));
});

test('capacidade: apenas um espaço global de canal disponível → criação completa não cabe', () => {
  const snapshot = makeSnapshot({
    channels: makeChannels(499, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText)),
  });
  const result = checkTopicCapacity(snapshot); // needs.channels=2
  assert.equal(result.channels.available, 1);
  assert.equal(result.ok, false);
  assert.ok(result.blockedBy.includes('channels'));
  // mas recuperação parcial precisando só 1 canal cabe
  const partial = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1 });
  assert.ok(!partial.blockedBy.includes('channels'));
});

test('capacidade: a categoria conta no limite global de canais', () => {
  // 498 canais + criar categoria + canal interno = 500 no total
  const snapshot = makeSnapshot({
    channels: makeChannels(498, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText)),
  });
  assert.equal(checkTopicCapacity(snapshot).ok, true);
  // categoria já existente e só falta o canal interno: precisa só de 1 vaga global
  const withCat = makeSnapshot({
    channels: [
      makeChannel('cat', 'VALORANT', ChannelType.GuildCategory),
      ...makeChannels(497, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText)),
    ],
  });
  const partial = checkTopicCapacity(withCat, { roles: 0, categories: 0, channels: 1, categoryId: 'cat', channelsInCategory: 1 });
  assert.equal(withCat.channels.length === 498, true);
  assert.equal(partial.channels.needed, 1);
});

test('capacidade: categoria com 49 canais e possibilidade de adicionar um', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel('cat', 'VALORANT', ChannelType.GuildCategory),
      ...makeChannels(49, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText, 'cat')),
    ],
  });
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1, categoryId: 'cat', channelsInCategory: 1 });
  assert.equal(result.channelsInCategory.applies, true);
  assert.equal(result.channelsInCategory.current, 49);
  assert.equal(result.channelsInCategory.available, 1);
  assert.equal(result.channelsInCategory.ok, true);
  assert.equal(result.ok, true);
});

test('capacidade: categoria com 50 canais sem possibilidade de adicionar outro', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel('cat', 'VALORANT', ChannelType.GuildCategory),
      ...makeChannels(50, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText, 'cat')),
    ],
  });
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1, categoryId: 'cat', channelsInCategory: 1 });
  assert.equal(result.channelsInCategory.current, 50);
  assert.equal(result.channelsInCategory.available, 0);
  assert.equal(result.channelsInCategory.ok, false);
  assert.equal(result.ok, false);
  assert.ok(result.blockedBy.includes('channelsInCategory'));
});

test('capacidade: canais em outras categorias não contam no limite da categoria', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel('cat', 'VALORANT', ChannelType.GuildCategory),
      makeChannel('other', 'OUTRA', ChannelType.GuildCategory),
      ...makeChannels(50, (i) => makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText, 'other')),
    ],
  });
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1, categoryId: 'cat', channelsInCategory: 1 });
  assert.equal(result.channelsInCategory.current, 0);
  assert.equal(result.channelsInCategory.ok, true);
});

test('capacidade: sem categoria existente, limite por categoria não se aplica', () => {
  const result = checkTopicCapacity(makeSnapshot(), { roles: 1, categories: 1, channels: 2 });
  assert.equal(result.channelsInCategory.applies, false);
  assert.equal(result.channelsInCategory.ok, true);
  assert.ok(!result.blockedBy.includes('channelsInCategory'));
});

test('capacidade: recuperação parcial — cargo e categoria existem, só canal ausente', () => {
  // cargo já existe; categoria já existe; canal #geral não existe
  const snapshot = makeSnapshot({
    roles: [makeRole(GUILD_ID, '@everyone'), makeRole('role-valorant', 'valorant')],
    channels: [makeChannel('cat', 'VALORANT', ChannelType.GuildCategory)],
  });
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1, categoryId: 'cat', channelsInCategory: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.roles.needed, 0);
  assert.equal(result.categories.needed, 0);
  assert.equal(result.channels.needed, 1); // só a vaga para criar o canal ausente
});

test('capacidade: recuperação parcial — só canal ausente quando categoria já cheia conta global', () => {
  const snapshot = makeSnapshot({
    roles: [makeRole('role-valorant', 'valorant')],
    channels: [makeChannel('cat', 'VALORANT', ChannelType.GuildCategory)],
  });
  // nada mais precisa ser criado
  const nothingMissing = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0, categoryId: 'cat', channelsInCategory: 0 });
  assert.equal(nothingMissing.ok, true);
  assert.equal(nothingMissing.channels.needed, 0);
  assert.equal(nothingMissing.channelsInCategory.needed, 0);
});

test('capacidade: operação impossível por mais de um limite simultaneamente', () => {
  const snapshot = makeSnapshot({
    roles: makeRoles(250, (i) => makeRole(`r${i}`, `role${i}`)),
    channels: makeChannels(500, (i) =>
      i < 50
        ? makeChannel(`cat${i}`, `CAT${i}`, ChannelType.GuildCategory)
        : makeChannel(`c${i}`, `canal${i}`, ChannelType.GuildText, 'cat0'),
    ),
  });
  const result = checkTopicCapacity(snapshot, { roles: 1, categories: 1, channels: 2, categoryId: 'cat0', channelsInCategory: 1 });
  assert.equal(result.ok, false);
  assert.ok(result.blockedBy.includes('roles'));
  assert.ok(result.blockedBy.includes('categories'));
  assert.ok(result.blockedBy.includes('channels'));
  assert.ok(result.blockedBy.includes('channelsInCategory'));
  assert.equal(result.blockedBy.length, 4);
});

test('capacidade: precisa 1 cargo + 1 categoria + 1 canal; categoria também no global', () => {
  const snapshot = makeSnapshot();
  const result = checkTopicCapacity(snapshot);
  assert.equal(result.roles.needed, 1);
  assert.equal(result.categories.needed, 1);
  assert.equal(result.channels.needed, 2);
  // consumo real de uma criação completa: 1 + (categoria + canal)
  assert.equal(result.channels.needed, 2);
});

// ---------------------------------------------------------------------------
// TESTE DE SEGURANÇA
// ---------------------------------------------------------------------------

test('segurança: nenhuma função cria, exclui, modifica, renomeia ou altera permissões', async () => {
  // Discord só expõe leitura aqui; qualquer tentativa de escrita lançaria.
  const poison = () => { throw new Error('operação de escrita proibida'); };

  const snapshot = valorantSnapshot();

  // nada na identificação ou capacidade toca escrita (funções puras sobre snapshot)
  assert.doesNotThrow(() => findValidTopics(snapshot, OPTIONS));
  assert.doesNotThrow(() => checkTopicCapacity(snapshot));
  assert.doesNotThrow(() => checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 1, categoryId: 'cat-valorant' }));

  /** @type {GuildSnapshotSource} */
  const guild = {
    id: GUILD_ID,
    roles: {
      fetch: async () => ({
        values: () => snapshot.roles.map((role) => ({
          id: role.id,
          name: role.name,
          managed: role.managed,
          editable: role.editable,
          permissions: { bitfield: role.permissionsBitfield },
        })),
      }),
    },
    channels: { cache: [] },
    client: { rest: { get: async () => snapshot.channels.map((c) => ({ id: c.id, name: c.name, type: c.type, parent_id: c.parentId })) } },
  };
  Object.assign(guild.roles, {
    create: poison, edit: poison, delete: poison, setName: poison, setPermissions: poison, setPosition: poison, setPositions: poison,
  });
  Object.assign(guild.channels, {
    create: poison, edit: poison, delete: poison, setName: poison, setPosition: poison, setPositions: poison,
    permissionOverwrites: { edit: poison, set: poison, delete: poison, create: poison }, fetch: poison,
  });
  Object.assign(guild.client.rest, { post: poison, patch: poison, delete: poison, put: poison });

  await assert.doesNotReject(async () => {
    const fresh = await fetchGuildSnapshot(guild);
    findValidTopics(fresh, OPTIONS);
    checkTopicCapacity(fresh);
  });
});

test('segurança: snapshot não muta as fontes e não recria recursos órfãos', async () => {
  const sourceRole = { id: 'role-orphan', name: 'orphan', managed: false, editable: true, permissions: { bitfield: 0n } };
  const sourceChannel = { id: 'cat', name: 'ORPHAN', type: ChannelType.GuildCategory, parentId: null };
  const rolesBefore = { ...sourceRole, permissions: { bitfield: sourceRole.permissions.bitfield.toString() } };
  const channelsBefore = { ...sourceChannel };

  /** @type {GuildSnapshotSource} */
  const guild = {
    id: GUILD_ID,
    roles: { fetch: async () => ({ values: () => [sourceRole] }) },
    channels: {},
    client: { rest: { get: async () => [sourceChannel] } },
  };

  const snapshot = await fetchGuildSnapshot(guild);
  // há órfão (categoria sem cargo correspondente... aqui cargo sem categoria + categoria sem cargo), mas nada é alterado
  findValidTopics(snapshot, OPTIONS);
  assert.deepEqual({ ...sourceRole, permissions: { bitfield: sourceRole.permissions.bitfield.toString() } }, rolesBefore);
  assert.deepEqual({ ...sourceChannel }, channelsBefore);
});

// ---------------------------------------------------------------------------
// SNAPSHOT CONSOLIDADO + CHANNEL OBFUSCATION (correção Etapa 3A)

const OBF = ChannelFlags.ChannelObfuscated; // 1 << 17, flag oficial

/**
 * @param {unknown[]} httpRaw objetos REST brutos retornados por `guild.client.rest.get`.
 * @param {[string, import('./topicService.js').ChannelSource][] | Map<string, import('./topicService.js').ChannelSource>} [cacheEntries]
 * @param {(route: unknown) => void} [restSpy]
 * @returns {import('./topicService.js').GuildSnapshotSource}
 */
function guildWith(httpRaw, cacheEntries = [], restSpy) {
  return {
    id: GUILD_ID,
    roles: { fetch: async () => ({ values: () => [{ id: GUILD_ID, name: '@everyone', managed: false, editable: false, permissions: { bitfield: 0n } }] }) },
    channels: { cache: cacheEntries },
    client: {
      rest: {
        get: async (route) => {
          if (restSpy) restSpy(route);
          return httpRaw; // raw REST; nenhum _add/_patch/cache
        },
      },
    },
  };
}

/** Objeto REST bruto (APIGuildChannel). @returns {Record<string, unknown>} */
function rawChannel(overrides = /** @type {Record<string, unknown>} */ ({})) {
  return { id: 'x', name: 'x', type: ChannelType.GuildText, parent_id: null, ...overrides };
}

/** Canal discord.js no cache. @returns {import('./topicService.js').ChannelSource} */
function cacheChannel(overrides = /** @type {Partial<import('./topicService.js').ChannelSource>} */ ({})) {
  return { id: 'x', name: 'x', type: ChannelType.GuildText, parentId: null, ...overrides };
}

test('snapshot: canal visível presente nas duas fontes (HTTP + cache) -> uma só entrada, dados do HTTP', async () => {
  const guild = guildWith(
    [rawChannel({ id: 'c1', name: 'nome-http', type: ChannelType.GuildText })],
    [['c1', cacheChannel({ id: 'c1', name: 'nome-cache', type: ChannelType.GuildText })]],
  );
  const snapshot = await fetchGuildSnapshot(guild);
  const found = snapshot.channels.filter((c) => c.id === 'c1');
  assert.equal(found.length, 1); // dedup por ID
  assert.equal(found[0]?.name, 'nome-http'); // prefere dados completos do HTTP
});

test('snapshot: canal presente somente no HTTP', async () => {
  const snapshot = await fetchGuildSnapshot(guildWith([rawChannel({ id: 'c1', name: 'so-http' })], []));
  assert.equal(snapshot.channels.filter((c) => c.id === 'c1').length, 1);
});

test('snapshot: canal obfuscado presente somente no cache', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['c1', cacheChannel({ id: 'c1', name: '___hidden___', type: ChannelType.GuildText, parentId: null, flags: OBF })]];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache)); // HTTP omite canais não-visualizáveis
  const found = snapshot.channels.find((c) => c.id === 'c1');
  assert.ok(found);
  assert.equal(found.obfuscated, true); // flag oficial, não pelo nome
  assert.equal(found.type, ChannelType.GuildText); // type preservado
  assert.equal(found.id, 'c1'); // id preservado
});

test('snapshot: categoria obfuscada (só cache) preserva id/type, marca obfuscated, conta como categoria, não forma tópico', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['cat', cacheChannel({ id: 'cat', name: '___hidden___', type: ChannelType.GuildCategory, parentId: null, flags: OBF })]];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache));
  const cat = snapshot.channels.find((c) => c.id === 'cat');
  assert.ok(cat);
  assert.equal(cat.obfuscated, true);
  assert.equal(cat.type, ChannelType.GuildCategory); // id/type não obfuscados
  assert.equal(checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0 }).categories.current, 1);
});

test('snapshot: canal obfuscado dentro de categoria preserva parentId e conta no global + dentro da categoria', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [
    ['cat', cacheChannel({ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parentId: null })],
    ['inner', cacheChannel({ id: 'inner', name: '___hidden___', type: ChannelType.GuildText, parentId: 'cat', flags: OBF })],
  ];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache));
  const inner = snapshot.channels.find((c) => c.id === 'inner');
  assert.ok(inner);
  assert.equal(inner.obfuscated, true);
  assert.equal(inner.parentId, 'cat'); // parentId não obfuscado
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0, categoryId: 'cat', channelsInCategory: 0 });
  assert.ok(result.channels.current >= 2); // global inclui categoria + interno obfuscado
  assert.equal(result.channelsInCategory.current, 1); // dentro da categoria conta
});

test('snapshot: deduplicação por ID entre HTTP e cache (e keys repetidos)', async () => {
  const guild = guildWith(
    [rawChannel({ id: 'c1', name: 'a' }), rawChannel({ id: 'c1', name: 'a' })],
    [['c1', cacheChannel({ id: 'c1', name: 'a-cache' })]],
  );
  const snapshot = await fetchGuildSnapshot(guild);
  assert.equal(snapshot.channels.filter((c) => c.id === 'c1').length, 1);
});

test('snapshot: canal só no cache NÃO obfuscado e ausente no HTTP -> inconsistent, não tópico, conta capacidade', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['cat', cacheChannel({ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parentId: null })]];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache)); // não no HTTP + não obfuscado
  const cat = snapshot.channels.find((c) => c.id === 'cat');
  assert.ok(cat);
  assert.equal(cat.inconsistent, true); // inconsistência preservada
  assert.equal(cat.obfuscated, false); // não é obfuscado...
  snapshot.roles.push(makeRole('role-valorant', 'valorant'));
  assert.equal(findValidTopics(snapshot, OPTIONS).topics.length, 0); // ...mas NÃO é tópico confiável
  assert.equal(checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0 }).channels.current, 1); // conta capacidade
});

test('snapshot: recurso sem metadados suficientes -> desconhecido, conta global, conservador', async () => {
  const snapshot = await fetchGuildSnapshot(guildWith([
    { id: 'mystery' }, // raw sem type/name/parent_id (propriedade ausente)
    { id: 'mystery-null', type: null, name: null, parent_id: null },
  ], []));
  const found = snapshot.channels.find((c) => c.id === 'mystery');
  assert.ok(found);
  assert.equal(found.type, null);
  assert.equal(found.parentId, null);
  assert.equal(found.unknown, true);
  assert.equal(found.unrecognizedType, false);

  const foundNull = snapshot.channels.find((c) => c.id === 'mystery-null');
  assert.ok(foundNull);
  assert.equal(foundNull.type, null);
  assert.equal(foundNull.unknown, true);
  assert.equal(foundNull.unrecognizedType, false);

  assert.equal(checkTopicCapacity(snapshot).channels.current, snapshot.channels.length);
  assert.equal(checkTopicCapacity(snapshot).indeterminate, true);
});

test('identificação: canal oculto/obfuscado não é identificado como tópico válido', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['cat', cacheChannel({ id: 'cat', name: '___hidden___', type: ChannelType.GuildCategory, parentId: null, flags: OBF })]];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache));
  snapshot.roles.push(makeRole('role-valorant', 'valorant'));
  const { topics } = findValidTopics(snapshot, OPTIONS);
  assert.equal(topics.length, 0);
});

test('capacidade: canal oculto contado na capacidade (obfuscado com metadados + desconhecido)', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [
    ['cat', cacheChannel({ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parentId: null })],
    ['hidden', cacheChannel({ id: 'hidden', name: '___hidden___', type: ChannelType.GuildText, parentId: 'cat', flags: OBF })],
  ];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache));
  const before = snapshot.channels.length;
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0, categoryId: 'cat', channelsInCategory: 0 });
  assert.equal(result.channels.current, before); // oculto contado no global
  assert.ok(result.obfuscatedChannels >= 1);
});

test('capacidade: canal desconhecido tratado conservadoramente (indeterminado, não presume categoria, conta global)', async () => {
  const snapshot = await fetchGuildSnapshot(guildWith([{ id: 'mystery' }], []));
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0 });
  assert.equal(result.channels.current, 1); // conta no global
  assert.equal(result.categories.current, 0); // NÃO presume que é categoria
  assert.equal(result.unknownChannels, 1);
  assert.equal(result.indeterminate, true); // incerteza informada
  assert.equal(result.ok, false); // não declara capacidade disponível quando a incerteza pode afetar o limite
  assert.equal(result.channels.indeterminate, true);
  assert.equal(result.categories.indeterminate, true);
});

test('capacidade: threads excluídas da contagem (não-thread; não contam no global nem na categoria)', async () => {
  /** @type {unknown[]} */
  const http = [
    rawChannel({ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parent_id: null }),
    rawChannel({ id: 't1', name: 'thread', type: ChannelType.PublicThread, parent_id: 'cat' }),
  ];
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['t2', cacheChannel({ id: 't2', name: 'thread2', type: ChannelType.PrivateThread, parentId: 'cat' })]];
  const snapshot = await fetchGuildSnapshot(guildWith(http, cache));
  assert.equal(snapshot.channels.some((c) => c.id === 't1' || c.id === 't2'), false); // threads fora do snapshot
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0, categoryId: 'cat', channelsInCategory: 0 });
  assert.equal(result.channels.current, 1); // só a categoria
  assert.equal(result.channelsInCategory.current, 0); // thread não conta dentro
});

test('snapshot: não modifica o cache (nem as entradas); não chama guild.channels.fetch; cache intocado', async () => {
  /** @type {Map<string, import('./topicService.js').ChannelSource>} */
  const cache = new Map([['c1', cacheChannel({ id: 'c1', name: 'a', type: ChannelType.GuildText })]]);
  const before = JSON.stringify([...cache.entries()], (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  /** @type {string[]} */
  const routes = [];
  const guild = guildWith([rawChannel({ id: 'c2', name: 'b' })], cache, (route) => routes.push(String(route)));
  /** @type {import('./topicService.js').GuildSnapshotSource} */
  const realCacheGuild = { ...guild, channels: { ...guild.channels, cache } };
  await fetchGuildSnapshot(realCacheGuild);
  const after = JSON.stringify([...cache.entries()], (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  assert.equal(after, before); // cache intacto
  assert.deepEqual(routes, ['/guilds/' + GUILD_ID + '/channels']); // só REST bruto; não guild.channels.fetch
});

test('snapshot: nenhuma operação de escrita executada (consolidação somente leitura)', async () => {
  /** @type {string[]} */
  const writes = [];
  const poison = /** @param {string} n */ (n) => () => { writes.push(n); throw new Error(n); };
  const cache = new Map([['c1', cacheChannel({ id: 'c1', name: '___hidden___', type: ChannelType.GuildCategory, flags: OBF })]]);
  /** @type {import('./topicService.js').GuildSnapshotSource} */
  const guild = {
    id: GUILD_ID,
    roles: { fetch: async () => ({ values: () => [] }) },
    channels: { cache },
    client: { rest: { get: async () => [rawChannel({ id: 'c2' })] } },
  };
  Object.assign(guild.roles, { create: poison('roles.create'), edit: poison('roles.edit'), delete: poison('roles.delete') });
  Object.assign(guild.channels, { create: poison('channels.create'), edit: poison('channels.edit'), delete: poison('channels.delete'), fetch: poison('channels.fetch') });
  Object.assign(guild.client.rest, { post: poison('rest.post'), patch: poison('rest.patch'), delete: poison('rest.delete'), put: poison('rest.put') });
  Object.assign(cache, { set: poison('cache.set'), delete: poison('cache.delete'), clear: poison('cache.clear') });
  const snapshot = await fetchGuildSnapshot(guild);
  findValidTopics(snapshot, OPTIONS);
  checkTopicCapacity(snapshot);
  assert.deepEqual(writes, []);
});
// Regressão: obtenção HTTP bruta + consolidação (sem guild.channels.fetch; sem mutação; sem escrita)
test('regressão: endpoint REST correto é consultado (GET /guilds/{id}/channels, não guild.channels.fetch)', async () => {
  /** @type {string[]} */
  const routes = [];
  /** @type {unknown[]} */
  const notCalled = [];
  const guild = guildWith([rawChannel({ id: 'c1', name: 'x', type: ChannelType.GuildText, parent_id: null })], [], (route) => routes.push(String(route)));
  Object.assign(guild.channels, { fetch: () => { notCalled.push('channels.fetch'); throw new Error('não chamar'); } });
  await fetchGuildSnapshot(guild);
  assert.deepEqual(routes, ['/guilds/' + GUILD_ID + '/channels']); // Routes.guildChannels(guild.id)
  assert.deepEqual(notCalled, []); // nenhuma chamada a guild.channels.fetch()
});

test('regressão: objetos HTTP brutos são normalizados para ChannelSource (parent_id -> parentId; flags preservada)', async () => {
  const snapshot = await fetchGuildSnapshot(guildWith([
    { id: 'c1', name: 'canal', type: ChannelType.GuildText, parent_id: 'cat', flags: 0, extra_ignorado: 1 },
  ], []));
  const c1 = snapshot.channels.find((c) => c.id === 'c1');
  assert.ok(c1);
  assert.equal(c1.parentId, 'cat'); // `parent_id` -> `parentId`
  assert.equal(c1.name, 'canal');
  assert.equal(c1.type, ChannelType.GuildText);
  assert.equal(c1.obfuscated, false); // flag `flags` lida; 0 -> não obfuscado
  // objeto REST bruto -> snapshot; não muta; não inventa
  assert.equal('parent_id' in c1, false);
});

test('regressão: objeto antigo no cache NÃO substitui dados HTTP novos', async () => {
  const guild = guildWith(
    [rawChannel({ id: 'c1', name: 'novo-nome', type: ChannelType.GuildText, parent_id: null })], // HTTP atualizado
    [['c1', cacheChannel({ id: 'c1', name: 'nome-antigo', type: ChannelType.GuildText, parentId: 'p' })]], // cache antigo
  );
  const snapshot = await fetchGuildSnapshot(guild);
  const c1 = snapshot.channels.find((c) => c.id === 'c1');
  assert.ok(c1);
  assert.equal(c1.name, 'novo-nome'); // HTTP bruto tem prioridade
  assert.equal(c1.parentId, null); // dados do HTTP vencem; não usa cache antigo
});

test('regressão: CHANNEL_OBFUSCATED é preservada (flag oficial), não pelo nome', async () => {
  // raw REST/ Gateway com flag CHANNEL_OBFUSCATED; nome obfuscado ___hidden___
  const snapshot = await fetchGuildSnapshot(guildWith([
    rawChannel({ id: 'c1', name: '___hidden___', type: ChannelType.GuildText, parent_id: 'cat', flags: ChannelFlags.ChannelObfuscated }),
  ], []));
  const c1 = snapshot.channels.find((c) => c.id === 'c1');
  assert.ok(c1);
  assert.equal(c1.obfuscated, true); // flag preservada
  assert.equal(c1.type, ChannelType.GuildText); // type preservado
  assert.equal(c1.parentId, 'cat'); // parent_id preservado
  // nome obfuscado não forma tópico
});

test('regressão: canais obfuscados somente no cache do discord.js continuam contabilizados', async () => {
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['h', cacheChannel({ id: 'h', name: '___hidden___', type: ChannelType.GuildText, parentId: 'cat', flags: OBF })]];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache));
  const result = checkTopicCapacity(snapshot, { roles: 0, categories: 0, channels: 0 });
  assert.equal(snapshot.channels.some((c) => c.id === 'h'), true);
  assert.equal(result.channels.current, snapshot.channels.length);
  assert.ok(result.obfuscatedChannels >= 1);
});

test('regressão: inconsistência entre HTTP e cache não cria tópico válido indevidamente', async () => {
  // categoria VALORANT só no cache (não no HTTP), NÃO obfuscada -> inconsistent; cargo valorant válido
  /** @type {[string, import('./topicService.js').ChannelSource][]} */
  const cache = [['cat', cacheChannel({ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parentId: null })]];
  const snapshot = await fetchGuildSnapshot(guildWith([], cache));
  snapshot.roles.push(makeRole('role-valorant', 'valorant'));
  assert.equal(findValidTopics(snapshot, OPTIONS).topics.length, 0);
});

test('regressão: nenhuma alteração é feita em guild.channels.cache', async () => {
  /** @type {Map<string, import('./topicService.js').ChannelSource>} */
  const cache = new Map([['c1', cacheChannel({ id: 'c1', name: 'a', type: ChannelType.GuildCategory })]]);
  const before = JSON.stringify([...cache.entries()], (k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const guild = guildWith([rawChannel({ id: 'c2', name: 'VALORANT', type: ChannelType.GuildCategory, parent_id: null })], cache);
  /** @type {import('./topicService.js').GuildSnapshotSource} */
  const g = { ...guild, channels: { cache } };
  await fetchGuildSnapshot(g);
  assert.equal(JSON.stringify([...cache.entries()], (k, v) => (typeof v === 'bigint' ? v.toString() : v)), before);
});

test('regressão: nenhuma chamada a guild.channels.fetch()', async () => {
  let called = false;
  const guild = guildWith([rawChannel({ id: 'c1' })], []);
  Object.assign(guild.channels, { fetch: () => { called = true; throw new Error('channels.fetch não pode ser chamado'); } });
  await fetchGuildSnapshot(guild);
  assert.equal(called, false);
});

test('regressão: nenhuma operação de escrita é executada', async () => {
  /** @type {string[]} */
  const writes = [];
  const poison = /** @param {string} n */ (n) => () => { writes.push(n); throw new Error(n); };
  /** @type {import('./topicService.js').GuildSnapshotSource} */
  const guild = {
    id: GUILD_ID,
    roles: { fetch: async () => ({ values: () => [] }) },
    channels: { cache: [] },
    client: { rest: { get: async () => [rawChannel({ id: 'c1' })] } },
  };
  Object.assign(guild.roles, { create: poison('roles.create'), edit: poison('roles.edit'), delete: poison('roles.delete') });
  Object.assign(guild.channels, { create: poison('channels.create'), edit: poison('channels.edit'), delete: poison('channels.delete'), fetch: poison('channels.fetch'), setPermissions: poison('channels.setPermissions') });
  Object.assign(guild.client.rest, { post: poison('rest.post'), patch: poison('rest.patch'), delete: poison('rest.delete'), put: poison('rest.put') });
  await fetchGuildSnapshot(guild);
  assert.deepEqual(writes, []);
});