import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { buildInventoryReport, generateInventoryReport } from './inventoryReport.js';

/** @typedef {import('./topicService.js').GuildSnapshot} GuildSnapshot */
/** @typedef {import('./topicService.js').SnapshotChannel} SnapshotChannel */

const COLLECTED_AT = '2026-12-01T12:00:00.000Z';

/**
 * @param {Partial<SnapshotChannel>} overrides
 * @returns {SnapshotChannel}
 */
function makeChannel(overrides = {}) {
  return {
    id: 'ch-1',
    name: 'geral',
    type: ChannelType.GuildText,
    parentId: 'cat-1',
    position: 0,
    obfuscated: false,
    unknown: false,
    inconsistent: false,
    source: 'rest',
    ...overrides,
    unrecognizedType: overrides.unrecognizedType === true,
  };
}

/**
 * @param {Partial<GuildSnapshot>} overrides
 * @returns {GuildSnapshot}
 */
function makeSnapshot(overrides = {}) {
  return {
    guildId: 'guild-1',
    roles: [],
    channels: [],
    ...overrides,
  };
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function stable(value) {
  return JSON.stringify(value);
}

test('R0: gera JSON válido e estrutura esperada', () => {
  const snapshot = makeSnapshot({ channels: [makeChannel()] });
  const { report, json } = generateInventoryReport(snapshot, { collectedAt: COLLECTED_AT });

  assert.equal(report.reportType, 'R0');
  assert.equal(report.guildId, 'guild-1');
  assert.equal(report.collectedAt, COLLECTED_AT);
  assert.ok(Array.isArray(report.scope));
  assert.ok(Array.isArray(report.limitations));
  assert.ok(Array.isArray(report.channels));
  assert.equal(typeof report.summary.totalChannels, 'number');

  const parsed = JSON.parse(json);
  assert.deepEqual(parsed, report);
  assert.equal(parsed.channels[0].id, 'ch-1');
  assert.equal(parsed.channels[0].flags.channelObfuscated, false);
});

test('R0: inclui metadados, escopo e limitações explícitas', () => {
  const report = buildInventoryReport(makeSnapshot(), { collectedAt: COLLECTED_AT });
  assert.equal(report.collectedAt, COLLECTED_AT);
  assert.ok(report.scope.some((item) => item.includes('read-only')));
  assert.ok(report.scope.some((item) => item.toLowerCase().includes('completude absoluta')));
  assert.ok(report.limitations.some((item) => item.includes('não inclui threads')));
  assert.ok(report.limitations.some((item) => item.toLowerCase().includes('omite canais')));
  assert.ok(report.limitations.some((item) => item.toLowerCase().includes('obfuscados')));
  assert.ok(report.limitations.some((item) => item.includes('source') && item.includes('encontrado durante a coleta')));
  assert.ok(
    report.limitations.some(
      (item) => item.includes('cache') && item.toLowerCase().includes('não comprova, isoladamente'),
    ),
  );
  assert.ok(
    report.limitations.some(
      (item) => item.includes('both') && item.includes('presença comprovada nas duas fontes consultadas'),
    ),
  );
  assert.ok(report.limitations.some((item) => item.includes('unknown') && item.toLowerCase().includes('indetermin')));
});

test('R0: canal normal visível', () => {
  const channel = makeChannel({
    id: 'c-visible',
    name: 'geral',
    type: ChannelType.GuildText,
    position: 3,
    parentId: 'cat-a',
    source: 'rest',
  });
  const report = buildInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  assert.equal(report.summary.totalChannels, 1);
  assert.equal(report.summary.visible, 1);
  assert.equal(report.summary.obfuscated, 0);
  assert.equal(report.summary.unknown, 0);
  assert.equal(report.summary.inconsistent, 0);
  assert.deepEqual(report.channels[0], {
    id: 'c-visible',
    name: 'geral',
    type: ChannelType.GuildText,
    typeName: 'GuildText',
    position: 3,
    parentId: 'cat-a',
    flags: { channelObfuscated: false },
    obfuscated: false,
    unknown: false,
    unrecognizedType: false,
    inconsistent: false,
    source: 'rest',
    sourceDeterminable: true,
  });
});

test('R0: canal obfuscado sem nome preserva ID e metadados sem deduzir nome', () => {
  const channel = makeChannel({
    id: 'c-hidden',
    name: null,
    type: ChannelType.GuildText,
    position: 7,
    parentId: 'cat-a',
    obfuscated: true,
    source: 'cache',
  });
  const report = buildInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  const item = report.channels[0];
  assert.equal(item.id, 'c-hidden');
  assert.equal(item.name, null);
  assert.equal(item.obfuscated, true);
  assert.equal(item.flags.channelObfuscated, true);
  assert.equal(item.unknown, false);
  assert.equal(item.unrecognizedType, false);
  assert.equal(item.source, 'cache');
  assert.equal(report.summary.obfuscated, 1);
});

test('R0: canal unknown', () => {
  const channel = makeChannel({
    id: 'c-unknown',
    name: null,
    type: null,
    parentId: null,
    position: null,
    unknown: true,
    source: 'rest',
  });
  const report = buildInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  assert.equal(report.channels[0].unknown, true);
  assert.equal(report.channels[0].unrecognizedType, false);
  assert.equal(report.channels[0].typeName, null);
  assert.equal(report.summary.unknown, 1);
});

test('R0: canal inconsistent', () => {
  const channel = makeChannel({
    id: 'c-inconsistent',
    name: 'VALORANT',
    type: ChannelType.GuildCategory,
    inconsistent: true,
    source: 'cache',
  });
  const report = buildInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  assert.equal(report.channels[0].inconsistent, true);
  assert.equal(report.channels[0].unknown, false);
  assert.equal(report.channels[0].unrecognizedType, false);
  assert.equal(report.summary.inconsistent, 1);
});

test('R0: diferentes tipos de canal e contagens por tipo', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel({ id: 'c1', type: ChannelType.GuildText }),
      makeChannel({ id: 'c2', type: ChannelType.GuildVoice }),
      makeChannel({ id: 'c3', type: ChannelType.GuildCategory, parentId: null }),
      makeChannel({ id: 'c4', type: ChannelType.GuildAnnouncement }),
      makeChannel({ id: 'c5', type: 999 }),
    ],
  });
  const report = buildInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  assert.equal(report.summary.totalChannels, 5);
  assert.equal(report.summary.byType.GuildText, 1);
  assert.equal(report.summary.byType.GuildVoice, 1);
  assert.equal(report.summary.byType.GuildCategory, 1);
  assert.equal(report.summary.byType.GuildAnnouncement, 1);
  assert.equal(report.summary.byType['Unknown(999)'], 1);
  assert.equal(report.summary.unrecognizedTypes, 1);
  assert.equal(report.channels.find((c) => c.id === 'c5')?.unrecognizedType, true);
  assert.equal(report.channels.find((c) => c.id === 'c1')?.unrecognizedType, false);
});

test('R0: canais com e sem categoria pai', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel({ id: 'cat', name: 'VALORANT', type: ChannelType.GuildCategory, parentId: null }),
      makeChannel({ id: 'ch', name: 'geral', type: ChannelType.GuildText, parentId: 'cat' }),
    ],
  });
  const report = buildInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  const byId = new Map(report.channels.map((channel) => [channel.id, channel]));
  assert.equal(byId.get('cat')?.parentId, null);
  assert.equal(byId.get('ch')?.parentId, 'cat');
});

test('R0: identifica origens REST, cache do discord.js, ambas as fontes e indeterminável', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel({ id: 'c-rest', source: 'rest' }),
      makeChannel({ id: 'c-cache', source: 'cache' }),
      makeChannel({ id: 'c-both', source: 'both' }),
      /** @type {SnapshotChannel} */ ({ ...makeChannel({ id: 'c-unk' }), source: /** @type {any} */ ('unexpected') }),
    ],
  });
  const report = buildInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  const byId = new Map(report.channels.map((channel) => [channel.id, channel]));
  assert.equal(byId.get('c-rest')?.source, 'rest');
  assert.equal(byId.get('c-rest')?.sourceDeterminable, true);
  assert.equal(byId.get('c-cache')?.source, 'cache');
  assert.equal(byId.get('c-both')?.source, 'both');
  assert.equal(byId.get('c-unk')?.source, 'unknown');
  assert.equal(byId.get('c-unk')?.sourceDeterminable, false);
  assert.deepEqual(report.summary.bySource, { rest: 1, cache: 1, both: 1, unknown: 1 });
});

test('R0: contagens e totais separados por classificação e tipo', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel({ id: 'a', type: ChannelType.GuildText, source: 'rest' }),
      makeChannel({ id: 'b', type: ChannelType.GuildText, obfuscated: true, name: null, source: 'cache' }),
      makeChannel({ id: 'c', type: null, unknown: true, name: null, parentId: null, source: 'rest' }),
      makeChannel({ id: 'd', type: ChannelType.GuildCategory, inconsistent: true, parentId: null, source: 'cache' }),
    ],
  });
  const report = buildInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  assert.equal(report.summary.totalChannels, 4);
  assert.equal(report.summary.visible, 1);
  assert.equal(report.summary.obfuscated, 1);
  assert.equal(report.summary.unknown, 1);
  assert.equal(report.summary.unrecognizedTypes, 0);
  assert.equal(report.summary.inconsistent, 1);
  assert.equal(report.summary.byType.GuildText, 2);
  assert.equal(report.summary.byType.null, 1);
  assert.equal(report.summary.byType.GuildCategory, 1);
});

test('R0: Markdown inclui limitações e declaração de completude', () => {
  const { markdown } = generateInventoryReport(
    makeSnapshot({
      channels: [
        makeChannel({ id: 'c-vis', name: 'geral', type: ChannelType.GuildText, source: 'rest' }),
        makeChannel({ id: 'c-obf', name: null, obfuscated: true, source: 'cache' }),
        makeChannel({ id: 'c-both', name: 'ambos', type: ChannelType.GuildText, source: 'both' }),
      ],
    }),
    { collectedAt: COLLECTED_AT },
  );
  assert.match(markdown, /## Limitações/);
  assert.match(markdown, /não inclui threads/);
  assert.match(markdown, /omite canais/);
  assert.match(markdown, /não prova completude absoluta/i);
  assert.match(markdown, /encontrado durante a coleta/);
  assert.match(markdown, /não comprova, isoladamente/);
  assert.match(markdown, /presença comprovada nas duas fontes consultadas/);
  assert.match(markdown, /source "unknown"/);
  assert.match(markdown, /## Canais/);
  assert.match(markdown, /Origem/);
  assert.match(markdown, /cache do discord\.js/);
  assert.match(markdown, /REST \+ cache do discord\.js/);
  assert.match(markdown, /CHANNEL_OBFUSCATED/);
});

test('R0: Markdown diferencia origem indeterminável', () => {
  const channel = /** @type {SnapshotChannel} */ ({ ...makeChannel({ id: 'c1' }), source: /** @type {any} */ (undefined) });
  const { markdown } = generateInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  assert.match(markdown, /indeterminável/);
  assert.match(markdown, /Origem indeterminável/);
});

test('R0: saída determinística para a mesma entrada', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel({ id: 'b', name: 'b', type: ChannelType.GuildText, position: 2 }),
      makeChannel({ id: 'a', name: 'a', type: ChannelType.GuildCategory, parentId: null, position: 1 }),
    ],
  });
  const first = generateInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  const second = generateInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  assert.equal(first.json, second.json);
  assert.equal(first.markdown, second.markdown);
  assert.deepEqual(first.report, second.report);
  assert.deepEqual(
    first.report.channels.map((channel) => channel.id),
    ['a', 'b'],
  );
});

test('R0: não muta o snapshot original', () => {
  const snapshot = makeSnapshot({
    guildId: 'guild-1',
    channels: [
      makeChannel({ id: 'b', name: 'b' }),
      makeChannel({ id: 'a', name: 'a', parentId: null, type: ChannelType.GuildCategory }),
    ],
  });
  const before = stable(snapshot);
  const beforeChannels = snapshot.channels.map((channel) => stable(channel));

  generateInventoryReport(snapshot, { collectedAt: COLLECTED_AT });

  assert.equal(stable(snapshot), before);
  assert.deepEqual(snapshot.channels.map((channel) => stable(channel)), beforeChannels);
});

test('R0: rejeita metadados inválidos sem chamar Discord', () => {
  assert.throws(
    () => buildInventoryReport(makeSnapshot(), /** @type {any} */ ({})),
    /collectedAt/,
  );
  assert.throws(
    () => buildInventoryReport(makeSnapshot(), /** @type {any} */ ({ collectedAt: '' })),
    /collectedAt/,
  );
});

test('R0: rejeita snapshot inválido', () => {
  assert.throws(
    () => buildInventoryReport(/** @type {any} */ (null), { collectedAt: COLLECTED_AT }),
    /snapshot inválido/,
  );
});


test('R0: tipo numérico não reconhecido (20) preserva tipo, fallback Unknown(20) e distingue de unknown', () => {
  const channel = makeChannel({
    id: 'c-20',
    name: 'server-hub',
    type: 20,
    position: 0,
    parentId: null,
    obfuscated: false,
    unknown: false,
    unrecognizedType: true,
    inconsistent: false,
    source: 'rest',
  });
  const report = buildInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  const item = report.channels[0];
  assert.equal(item.id, 'c-20');
  assert.equal(item.name, 'server-hub');
  assert.equal(item.type, 20);
  assert.equal(item.typeName, 'Unknown(20)');
  assert.equal(item.unknown, false);
  assert.equal(item.unrecognizedType, true);
  assert.equal(item.obfuscated, false);
  assert.equal(item.inconsistent, false);
  assert.equal(report.summary.unknown, 0);
  assert.equal(report.summary.unrecognizedTypes, 1);
  assert.equal(report.summary.byType['Unknown(20)'], 1);
});

test('R0: tipo ausente/null é unknown (metadados insuficientes), não unrecognizedType', () => {
  const channel = makeChannel({
    id: 'c-null',
    name: null,
    type: null,
    parentId: null,
    position: null,
    unknown: true,
    unrecognizedType: false,
    source: 'rest',
  });
  const report = buildInventoryReport(makeSnapshot({ channels: [channel] }), { collectedAt: COLLECTED_AT });
  const item = report.channels[0];
  assert.equal(item.type, null);
  assert.equal(item.typeName, null);
  assert.equal(item.unknown, true);
  assert.equal(item.unrecognizedType, false);
  assert.equal(report.summary.unknown, 1);
  assert.equal(report.summary.unrecognizedTypes, 0);
});

test('R0: contagens coerentes entre JSON e Markdown incluem unrecognizedTypes', () => {
  const snapshot = makeSnapshot({
    channels: [
      makeChannel({ id: 'c-known', type: ChannelType.GuildText, source: 'rest' }),
      makeChannel({ id: 'c-20', name: 'server-hub', type: 20, parentId: null, unrecognizedType: true, source: 'rest' }),
      makeChannel({ id: 'c-null', type: null, name: null, parentId: null, unknown: true, unrecognizedType: false, source: 'cache' }),
      makeChannel({ id: 'c-obf', type: ChannelType.GuildText, name: null, obfuscated: true, source: 'cache' }),
      makeChannel({ id: 'c-inc', type: ChannelType.GuildCategory, parentId: null, inconsistent: true, source: 'cache' }),
    ],
  });
  const { report, json, markdown } = generateInventoryReport(snapshot, { collectedAt: COLLECTED_AT });
  const parsed = JSON.parse(json);
  assert.deepEqual(parsed.summary, report.summary);
  assert.equal(report.summary.totalChannels, 5);
  assert.equal(report.summary.obfuscated, 1);
  assert.equal(report.summary.unknown, 1);
  assert.equal(report.summary.unrecognizedTypes, 1);
  assert.equal(report.summary.inconsistent, 1);

  assert.match(markdown, /Observados \(n.*obfuscados, metadados suficientes\)/);
  assert.match(markdown, /Metadados insuficientes \(unknown\)/);
  assert.match(markdown, /Tipos n.*o reconhecidos \| 1 \|/);
  assert.match(markdown, /Unknown\(20\)/);
  assert.match(markdown, /Tipo n.*o reconhecido/);
  // JSON and Markdown counts align
  assert.match(markdown, new RegExp(`\\| Total \\| ${report.summary.totalChannels} \\|`));
  assert.match(markdown, new RegExp(`\\| Metadados insuficientes \\(unknown\\) \\| ${report.summary.unknown} \\|`));
  assert.match(markdown, new RegExp(`\\| Tipos n.*o reconhecidos \\| ${report.summary.unrecognizedTypes} \\|`));
});
