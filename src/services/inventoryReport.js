import { ChannelType } from 'discord.js';

/** @import { GuildSnapshot, SnapshotChannel } from './topicService.js' */

/**
 * @typedef {'rest' | 'cache' | 'both' | 'unknown'} InventoryChannelSource
 */

/**
 * @typedef {Object} InventoryReportChannel
 * @property {string} id
 * @property {string | null} name
 * @property {number | null} type
 * @property {string | null} typeName
 * @property {number | null} position
 * @property {string | null} parentId
 * @property {{ channelObfuscated: boolean }} flags
 * @property {boolean} obfuscated
 * @property {boolean} unknown
 * @property {boolean} unrecognizedType
 * @property {boolean} inconsistent
 * @property {InventoryChannelSource} source
 * @property {boolean} sourceDeterminable
 */

/**
 * @typedef {Object} InventoryReportSummary
 * @property {number} totalChannels
 * @property {number} visible
 * @property {number} obfuscated
 * @property {number} unknown
 * @property {number} unrecognizedTypes
 * @property {number} inconsistent
 * @property {{ rest: number, cache: number, both: number, unknown: number }} bySource
 * @property {Record<string, number>} byType
 */

/**
 * @typedef {Object} InventoryReport
 * @property {string} guildId
 * @property {string} collectedAt
 * @property {'R0'} reportType
 * @property {string[]} scope
 * @property {string[]} limitations
 * @property {InventoryReportSummary} summary
 * @property {InventoryReportChannel[]} channels
 */

/**
 * @typedef {Object} InventoryReportMetadata
 * @property {string} collectedAt Data/hora da coleta, recebida explicitamente.
 */

/** @type {Record<number, string>} */
const CHANNEL_TYPE_NAMES = {
  [ChannelType.GuildText]: 'GuildText',
  [ChannelType.DM]: 'DM',
  [ChannelType.GuildVoice]: 'GuildVoice',
  [ChannelType.GroupDM]: 'GroupDM',
  [ChannelType.GuildCategory]: 'GuildCategory',
  [ChannelType.GuildAnnouncement]: 'GuildAnnouncement',
  [ChannelType.AnnouncementThread]: 'AnnouncementThread',
  [ChannelType.PublicThread]: 'PublicThread',
  [ChannelType.PrivateThread]: 'PrivateThread',
  [ChannelType.GuildStageVoice]: 'GuildStageVoice',
  [ChannelType.GuildDirectory]: 'GuildDirectory',
  [ChannelType.GuildForum]: 'GuildForum',
  [ChannelType.GuildMedia]: 'GuildMedia',
};

const REPORT_SCOPE = Object.freeze([
  'Inventário read-only gerado a partir de um GuildSnapshot já disponível.',
  'Inclui apenas canais presentes no snapshot; não inclui threads (GET /guilds/{id}/channels não retorna threads).',
  'Não prova completude absoluta do inventário do servidor.',
]);

const REPORT_LIMITATIONS = Object.freeze([
  'GET /guilds/{guild.id}/channels não inclui threads.',
  'A resposta HTTP omite canais que o bot não tem permissão de ver; esses canais podem aparecer como obfuscados apenas no cache do discord.js, ou não aparecer no snapshot.',
  'Canais obfuscados podem ter nome oculto; o relatório preserva ID e metadados disponíveis e não deduz o nome.',
  'O campo source identifica onde o registro foi encontrado durante a coleta, somente quando comprovável pelo snapshot.',
  'source "cache" indica presença no cache do discord.js durante a coleta; não comprova, isoladamente, que a origem inicial dos dados foi o Gateway.',
  'source "both" significa presença comprovada nas duas fontes consultadas durante a coleta: REST e cache do discord.js.',
  'Origem indeterminável permanece classificada como source "unknown" e é apresentada como indeterminável.',
  'O campo unknown indica metadados insuficientes (tipo ausente/não determinável). O campo unrecognizedType indica tipo numérico presente, mas não reconhecido pelo enum ChannelType da versão instalada do discord.js; o tipo numérico original e o nome de fallback Unknown(<tipo>) são preservados.',
  'Este relatório R0 não executa chamadas à API do Discord e não altera permissões, cargos ou recursos.',
]);

/**
 * @param {unknown} value
 * @returns {value is GuildSnapshot}
 */
function isGuildSnapshot(value) {
  if (value === null || typeof value !== 'object') return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  return typeof record.guildId === 'string' && Array.isArray(record.roles) && Array.isArray(record.channels);
}

/**
 * @param {unknown} value
 * @returns {value is InventoryReportMetadata}
 */
function isMetadata(value) {
  if (value === null || typeof value !== 'object') return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  return typeof record.collectedAt === 'string' && record.collectedAt.trim() !== '';
}

/**
 * @param {SnapshotChannel} channel
 * @returns {InventoryChannelSource}
 */
function normalizeSource(channel) {
  const source = channel.source;
  if (source === 'rest' || source === 'cache' || source === 'both' || source === 'unknown') {
    return source;
  }
  return 'unknown';
}

/**
 * @param {number | null} type
 * @returns {string | null}
 */
function channelTypeName(type) {
  if (typeof type !== 'number') return null;
  return CHANNEL_TYPE_NAMES[type] ?? `Unknown(${type})`;
}

/**
 * @param {SnapshotChannel} channel
 * @returns {InventoryReportChannel}
 */
function toReportChannel(channel) {
  const source = normalizeSource(channel);
  const type = typeof channel.type === 'number' ? channel.type : null;
  const unrecognizedType = type !== null && (channel.unrecognizedType === true || ChannelType[type] === undefined);
  return {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    typeName: channelTypeName(channel.type),
    position: channel.position,
    parentId: channel.parentId,
    flags: { channelObfuscated: channel.obfuscated === true },
    obfuscated: channel.obfuscated === true,
    unknown: channel.unknown === true,
    unrecognizedType,
    inconsistent: channel.inconsistent === true,
    source,
    sourceDeterminable: source !== 'unknown',
  };
}

/**
 * @param {InventoryReportChannel[]} channels
 * @returns {InventoryReportSummary}
 */
function buildSummary(channels) {
  /** @type {Record<string, number>} */
  const byType = {};
  const bySource = { rest: 0, cache: 0, both: 0, unknown: 0 };
  let obfuscated = 0;
  let unknown = 0;
  let unrecognizedTypes = 0;
  let inconsistent = 0;

  for (const channel of channels) {
    const typeKey = channel.typeName ?? 'null';
    byType[typeKey] = (byType[typeKey] ?? 0) + 1;
    bySource[channel.source] += 1;
    if (channel.obfuscated) obfuscated += 1;
    if (channel.unknown) unknown += 1;
    if (channel.unrecognizedType) unrecognizedTypes += 1;
    if (channel.inconsistent) inconsistent += 1;
  }

  const visible = channels.filter(
    (channel) => !channel.obfuscated && !channel.unknown && !channel.inconsistent,
  ).length;

  const sortedByType = Object.fromEntries(
    Object.entries(byType).sort(([a], [b]) => a.localeCompare(b)),
  );

  return {
    totalChannels: channels.length,
    visible,
    obfuscated,
    unknown,
    unrecognizedTypes,
    inconsistent,
    bySource,
    byType: sortedByType,
  };
}

/**
 * @param {InventoryReportChannel} channel
 * @returns {string}
 */
function formatSource(channel) {
  if (channel.source === 'rest') return 'REST';
  if (channel.source === 'cache') return 'cache do discord.js';
  if (channel.source === 'both') return 'REST + cache do discord.js';
  return 'indeterminável';
}

/**
 * @param {string | null} value
 * @returns {string}
 */
function mdCell(value) {
  if (value === null) return '';
  return value.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

/**
 * Gera o relatório R0 a partir de um snapshot existente, sem mutá-lo.
 *
 * @param {GuildSnapshot} snapshot Snapshot somente leitura.
 * @param {InventoryReportMetadata} metadata Metadados explícitos da coleta.
 * @returns {InventoryReport}
 */
export function buildInventoryReport(snapshot, metadata) {
  if (!isGuildSnapshot(snapshot)) {
    throw new TypeError('snapshot inválido: esperado GuildSnapshot com guildId, roles e channels.');
  }
  if (!isMetadata(metadata)) {
    throw new TypeError('metadata inválida: collectedAt deve ser uma string não vazia.');
  }

  const channels = snapshot.channels
    .map(toReportChannel)
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    guildId: snapshot.guildId,
    collectedAt: metadata.collectedAt,
    reportType: 'R0',
    scope: [...REPORT_SCOPE],
    limitations: [...REPORT_LIMITATIONS],
    summary: buildSummary(channels),
    channels,
  };
}

/**
 * Serializa o relatório R0 como JSON determinístico.
 *
 * @param {InventoryReport} report
 * @returns {string}
 */
export function renderInventoryReportJson(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

/**
 * @param {InventoryReport} report
 * @returns {string}
 */
export function renderInventoryReportMarkdown(report) {
  /** @type {string[]} */
  const lines = [];
  lines.push('# Relatório R0 - Inventário de canais');
  lines.push('');
  lines.push(`- Tipo: ${report.reportType}`);
  lines.push(`- Servidor (guildId): ${report.guildId}`);
  lines.push(`- Coleta: ${report.collectedAt}`);
  lines.push(`- Total de canais no snapshot: ${report.summary.totalChannels}`);
  lines.push('');
  lines.push('## Escopo');
  lines.push('');
  for (const item of report.scope) {
    lines.push(`- ${item}`);
  }
  lines.push('');
  lines.push('## Limitações');
  lines.push('');
  for (const item of report.limitations) {
    lines.push(`- ${item}`);
  }
  lines.push('');
  lines.push('## Resumo');
  lines.push('');
  lines.push('| Métrica | Valor |');
  lines.push('|---|---:|');
  lines.push(`| Total | ${report.summary.totalChannels} |`);
  lines.push(`| Observados (não obfuscados, metadados suficientes) | ${report.summary.visible} |`);
  lines.push(`| Obfuscados | ${report.summary.obfuscated} |`);
  lines.push(`| Metadados insuficientes (unknown) | ${report.summary.unknown} |`);
  lines.push(`| Tipos não reconhecidos | ${report.summary.unrecognizedTypes} |`);
  lines.push(`| Inconsistentes | ${report.summary.inconsistent} |`);
  lines.push(`| Origem REST | ${report.summary.bySource.rest} |`);
  lines.push(`| Origem cache do discord.js | ${report.summary.bySource.cache} |`);
  lines.push(`| Origem REST + cache do discord.js | ${report.summary.bySource.both} |`);
  lines.push(`| Origem indeterminável | ${report.summary.bySource.unknown} |`);
  lines.push('');
  lines.push('### Totais por tipo');
  lines.push('');
  lines.push('| Tipo | Quantidade |');
  lines.push('|---|---:|');
  for (const [typeName, count] of Object.entries(report.summary.byType)) {
    lines.push(`| ${mdCell(typeName)} | ${count} |`);
  }
  if (Object.keys(report.summary.byType).length === 0) {
    lines.push('| (nenhum) | 0 |');
  }
  lines.push('');
  lines.push('## Canais');
  lines.push('');
  lines.push('| ID | Nome | Tipo | Posição | Categoria pai | Obfuscado | Unknown | Tipo não reconhecido | Inconsistente | Origem | Flags |');
  lines.push('|---|---|---|---:|---|:---:|:---:|:---:|:---:|---|---|');
  for (const channel of report.channels) {
    const name = channel.obfuscated && channel.name === null ? '(oculto/sem nome)' : (channel.name ?? '');
    lines.push(
      `| ${mdCell(channel.id)} | ${mdCell(name)} | ${mdCell(channel.typeName ?? (channel.type === null ? 'null' : String(channel.type)))} | ${channel.position ?? ''} | ${mdCell(channel.parentId ?? '')} | ${channel.obfuscated ? 'sim' : 'não'} | ${channel.unknown ? 'sim' : 'não'} | ${channel.unrecognizedType ? 'sim' : 'não'} | ${channel.inconsistent ? 'sim' : 'não'} | ${mdCell(formatSource(channel))} | ${channel.flags.channelObfuscated ? 'CHANNEL_OBFUSCATED' : ''} |`,
    );
  }
  if (report.channels.length === 0) {
    lines.push('| (nenhum canal no snapshot) |  |  |  |  |  |  |  |  |  |  |');
  }
  lines.push('');
  lines.push('## Declaração de completude');
  lines.push('');
  lines.push(
    '- Este relatório representa apenas o que foi observado no snapshot fornecido. Ele **não prova completude absoluta** do inventário do servidor; canais inacessíveis podem estar ausentes do HTTP e, dependendo do estado do Gateway/cache, podem não estar representados por nome.',
  );
  lines.push('');
  return `${lines.join('\n')}\n`;
}

/**
 * Gera JSON e Markdown do relatório R0 a partir de um snapshot existente.
 *
 * @param {GuildSnapshot} snapshot
 * @param {InventoryReportMetadata} metadata
 * @returns {{ report: InventoryReport, json: string, markdown: string }}
 */
export function generateInventoryReport(snapshot, metadata) {
  const report = buildInventoryReport(snapshot, metadata);
  return {
    report,
    json: renderInventoryReportJson(report),
    markdown: renderInventoryReportMarkdown(report),
  };
}
