import { EmbedBuilder } from 'discord.js';

/**
 * Armazenamento e gestão das mensagens de pedido em #aprovar (Stage 4A).
 *
 * Fonte de verdade: mensagem do Discord. Sem banco de dados.
 * Parser puro; operações de canal/mensagem recebem objetos discord.js injetados.
 */

export const REQUEST_MARKER_V1 = 'las-noches:pedido:v1';
export const REQUEST_MARKER_V2 = 'las-noches:pedido:v2';
export const REQUEST_MARKERS = /** @type {const} */ ([REQUEST_MARKER_V1, REQUEST_MARKER_V2]);

export const REQUEST_STATUS = /** @type {const} */ ({
  PENDING: 'PENDENTE',
  APPROVED: 'APROVADO',
  REJECTED: 'RECUSADO',
});

export const REQUEST_PHASE = /** @type {const} */ ({
  AWAIT_APPROVAL: 'await_approval',
  PHASE_A_DONE: 'phase_a_done',
  WAITING_MANUAL_P5: 'waiting_manual_p5',
  PHASE_C_IN_PROGRESS: 'phase_c_in_progress',
  BLOCKED: 'blocked',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});

export const REQUEST_COMPLETED_STEP = /** @type {const} */ ({
  ROLE_CREATED: 'role_created',
  CATEGORY_CREATED: 'category_created',
  P5_VERIFIED: 'p5_verified',
  GENERAL_CREATED: 'general_created',
  TOPIC_OVERWRITE_APPLIED: 'topic_overwrite_applied',
  MODERATOR_OVERWRITE_APPLIED: 'moderator_overwrite_applied',
  PANEL_ENSURED: 'panel_ensured',
});

export const REQUEST_NEXT = /** @type {const} */ ({
  AWAIT_APPROVAL: 'await_approval',
  VERIFY_MANUAL_P5: 'verify_manual_p5',
  RUN_PHASE_C: 'run_phase_c',
  ENSURE_PANEL: 'ensure_panel',
  COMPLETE: 'complete',
  BLOCKED: 'blocked',
  REJECTED: 'rejected',
});

const STATUS_VALUES = new Set(Object.values(REQUEST_STATUS));
const PHASE_VALUES = new Set(Object.values(REQUEST_PHASE));
const COMPLETED_VALUES = new Set(Object.values(REQUEST_COMPLETED_STEP));
const NEXT_VALUES = new Set(Object.values(REQUEST_NEXT));

const CANONICAL_SNOWFLAKE = /^[1-9][0-9]*$/;
const MAX_TOPIC_LENGTH = 32;
const MAX_REASON_LENGTH = 200;
const MAX_CHECKPOINT_JSON_LENGTH = 512;
const MAX_COMPLETED_ITEMS = 16;

/** @typedef {'PENDENTE'|'APROVADO'|'RECUSADO'} RequestStatus */
/** @typedef {'await_approval'|'phase_a_done'|'waiting_manual_p5'|'phase_c_in_progress'|'blocked'|'approved'|'rejected'} RequestPhase */
/** @typedef {'role_created'|'category_created'|'p5_verified'|'general_created'|'topic_overwrite_applied'|'moderator_overwrite_applied'|'panel_ensured'} RequestCompletedStep */
/** @typedef {'await_approval'|'verify_manual_p5'|'run_phase_c'|'ensure_panel'|'complete'|'blocked'|'rejected'} RequestNext */

/**
 * @typedef {Object} RequestCheckpoint
 * @property {1} version
 * @property {string | null} roleId
 * @property {string | null} categoryId
 * @property {string | null} generalChannelId
 * @property {RequestNext} next
 * @property {RequestCompletedStep[]} completed
 */

/**
 * @typedef {Object} RequestRecord
 * @property {'v1'|'v2'} version
 * @property {string} marker
 * @property {string} topic
 * @property {string} requesterId
 * @property {RequestStatus} status
 * @property {string | null} moderatorId
 * @property {RequestPhase | null} phase
 * @property {RequestCheckpoint | null} checkpoint
 * @property {string | null} lastReason
 * @property {boolean} legacy
 * @property {boolean} automatable
 * @property {boolean} adminInterventionRequired
 */

/**
 * @typedef {Object} ParseContext
 * @property {string} botUserId
 * @property {string} guildId
 * @property {string} approvalChannelId
 */

/**
 * @typedef {Object} ParseResult
 * @property {boolean} ok
 * @property {RequestRecord | null} record
 * @property {'not_request'|'invalid'|'legacy'|'ok'} kind
 * @property {boolean} identifiable
 * @property {string[]} errors
 */

/**
 * @typedef {Object} ConfirmedWriteResult
 * @property {boolean} ok
 * @property {boolean} confirmed
 * @property {RequestRecord | null} record
 * @property {string[]} errors
 * @property {any} [message]
 */

/** @param {unknown} value */
function isSnowflake(value) {
  return typeof value === 'string' && CANONICAL_SNOWFLAKE.test(value);
}

/** @param {unknown} value */
function isSnowflakeOrNull(value) {
  return value === null || isSnowflake(value);
}

/** @param {unknown} value */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value */
function normalizeReason(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, MAX_REASON_LENGTH);
}

/** @param {unknown} text */
function extractId(text) {
  if (typeof text !== 'string') return null;
  const mention = text.match(/<@!?([1-9][0-9]*)>/);
  if (mention) return mention[1];
  const raw = text.match(/\b([1-9][0-9]{15,30})\b/);
  if (raw) return raw[1];
  if (isSnowflake(text.trim())) return text.trim();
  return null;
}

/** @param {any} embed */
function getFooterText(embed) {
  return embed?.footer?.text ?? embed?.data?.footer?.text ?? null;
}

/** @param {any} embed */
function getEmbedFields(embed) {
  const fields = embed?.fields ?? embed?.data?.fields ?? [];
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const field of fields) {
    if (!field || typeof field.name !== 'string') continue;
    map.set(field.name.trim().toLowerCase(), typeof field.value === 'string' ? field.value : String(field.value ?? ''));
  }
  return map;
}

/** @param {unknown} value */
function parseCheckpointJson(value) {
  if (typeof value !== 'string') return { ok: false, errors: ['checkpoint_ausente'], checkpoint: /** @type {RequestCheckpoint | null} */ (null) };
  const trimmed = value.trim();
  const codeBlock = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const jsonText = (codeBlock ? codeBlock[1] : trimmed).trim();
  if (jsonText.length === 0) return { ok: false, errors: ['checkpoint_vazio'], checkpoint: /** @type {RequestCheckpoint | null} */ (null) };
  if (jsonText.length > MAX_CHECKPOINT_JSON_LENGTH) return { ok: false, errors: ['checkpoint_muito_grande'], checkpoint: /** @type {RequestCheckpoint | null} */ (null) };
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, errors: ['checkpoint_json_invalido'], checkpoint: /** @type {RequestCheckpoint | null} */ (null) };
  }
  return validateCheckpoint(parsed);
}

export function createInitialCheckpoint() {
  /** @type {RequestCheckpoint} */
  const checkpoint = {
    version: 1,
    roleId: null,
    categoryId: null,
    generalChannelId: null,
    next: REQUEST_NEXT.AWAIT_APPROVAL,
    completed: [],
  };
  return checkpoint;
}

/** @param {unknown} value */
export function validateCheckpoint(value) {
  /** @type {string[]} */
  const errors = [];
  if (!isPlainObject(value)) return { ok: false, errors: ['checkpoint_nao_objeto'], checkpoint: /** @type {RequestCheckpoint | null} */ (null) };
  const obj = /** @type {Record<string, any>} */ (value);
  const allowedKeys = new Set(['version', 'roleId', 'categoryId', 'generalChannelId', 'next', 'completed']);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) errors.push(`checkpoint_chave_invalida:${key}`);
  }
  if (obj.version !== 1) errors.push('checkpoint_versao_invalida');
  if (!isSnowflakeOrNull(obj.roleId)) errors.push('checkpoint_role_id_invalido');
  if (!isSnowflakeOrNull(obj.categoryId)) errors.push('checkpoint_category_id_invalido');
  if (!isSnowflakeOrNull(obj.generalChannelId)) errors.push('checkpoint_general_channel_id_invalido');
  if (!NEXT_VALUES.has(obj.next)) errors.push('checkpoint_next_invalido');
  if (!Array.isArray(obj.completed)) {
    errors.push('checkpoint_completed_invalido');
  } else {
    if (obj.completed.length > MAX_COMPLETED_ITEMS) errors.push('checkpoint_completed_muito_grande');
    /** @type {Set<string>} */
    const seen = new Set();
    for (const item of obj.completed) {
      if (!COMPLETED_VALUES.has(item)) errors.push(`checkpoint_completed_item_invalido:${String(item)}`);
      if (seen.has(item)) errors.push(`checkpoint_completed_duplicado:${String(item)}`);
      seen.add(item);
    }
  }
  if (errors.length > 0) return { ok: false, errors, checkpoint: /** @type {RequestCheckpoint | null} */ (null) };
  /** @type {RequestCheckpoint} */
  const checkpoint = {
    version: 1,
    roleId: obj.roleId,
    categoryId: obj.categoryId,
    generalChannelId: obj.generalChannelId,
    next: obj.next,
    completed: [...obj.completed],
  };
  return { ok: true, errors: [], checkpoint };
}

/** @param {RequestCheckpoint} checkpoint */
export function checkpointToFieldValue(checkpoint) {
  const json = JSON.stringify(checkpoint);
  return `\`\`\`json\n${json}\n\`\`\``;
}

/** @param {Map<string,string>} fields @param {string} marker */
function fieldsToRecord(fields, marker) {
  const errors = [];
  const topic = fields.get('tópico')?.trim() ?? '';
  const requesterRaw = fields.get('solicitante') ?? '';
  const statusRaw = fields.get('status')?.trim() ?? '';
  const moderatorRaw = fields.get('moderador')?.trim() ?? '';
  const progressRaw = fields.get('progresso')?.trim() ?? '';
  const checkpointRaw = fields.get('checkpoint') ?? '';
  const reasonRaw = fields.get('último motivo') ?? fields.get('ultimo motivo') ?? '';

  if (!topic || topic.length > MAX_TOPIC_LENGTH) errors.push('campo_topico_invalido');
  const requesterId = extractId(requesterRaw);
  if (!requesterId) errors.push('campo_solicitante_invalido');
  if (!STATUS_VALUES.has(/** @type {any} */ (statusRaw))) errors.push('campo_status_invalido');
  const moderatorId = moderatorRaw && moderatorRaw !== '-' ? extractId(moderatorRaw) : null;
  if (moderatorRaw && moderatorRaw !== '-' && !moderatorId) errors.push('campo_moderador_invalido');

  const version = marker === REQUEST_MARKER_V2 ? 'v2' : 'v1';
  const legacy = version === 'v1';
  const status = /** @type {RequestStatus} */ (STATUS_VALUES.has(/** @type {any} */ (statusRaw)) ? statusRaw : REQUEST_STATUS.PENDING);

  /** @type {RequestRecord} */
  const record = {
    version,
    marker,
    topic,
    requesterId: requesterId ?? '',
    status,
    moderatorId,
    phase: null,
    checkpoint: null,
    lastReason: normalizeReason(reasonRaw),
    legacy,
    automatable: false,
    adminInterventionRequired: false,
  };

  if (version === 'v1') {
    // v1: campos extras não esperados, mas não bloqueiam identificação se identidade básica ok.
    // Sem checkpoint verificável: não retomável automaticamente.
    record.automatable = false;
    record.adminInterventionRequired = status === REQUEST_STATUS.PENDING;
    record.phase = status === REQUEST_STATUS.APPROVED ? REQUEST_PHASE.APPROVED : status === REQUEST_STATUS.REJECTED ? REQUEST_PHASE.REJECTED : REQUEST_PHASE.AWAIT_APPROVAL;
    return { ok: errors.length === 0, errors, record };
  }

  if (!PHASE_VALUES.has(/** @type {any} */ (progressRaw))) errors.push('campo_progresso_invalido');
  const checkpointResult = parseCheckpointJson(checkpointRaw);
  if (!checkpointResult.ok) errors.push(...checkpointResult.errors);

  record.phase = /** @type {RequestPhase | null} */ (PHASE_VALUES.has(/** @type {any} */ (progressRaw)) ? progressRaw : null);
  record.checkpoint = checkpointResult.ok ? checkpointResult.checkpoint : null;

  const identityOk = errors.filter((e) => e.startsWith('campo_topico') || e.startsWith('campo_solicitante') || e.startsWith('campo_status') || e.startsWith('campo_moderador')).length === 0;
  const checkpointOk = checkpointResult.ok;
  const phaseOk = PHASE_VALUES.has(/** @type {any} */ (progressRaw));
  record.automatable = identityOk && checkpointOk && phaseOk && status === REQUEST_STATUS.PENDING;
  record.adminInterventionRequired = identityOk && status === REQUEST_STATUS.PENDING && (!checkpointOk || !phaseOk);
  return { ok: errors.length === 0, errors, record };
}

/** @param {any} message @param {ParseContext} context */
function messageContextValid(message, context) {
  const errors = [];
  if (!message || typeof message !== 'object') return ['mensagem_invalida'];
  const authorId = message.author?.id;
  if (!isSnowflake(context?.botUserId)) errors.push('contexto_bot_invalido');
  if (!isSnowflake(context?.guildId)) errors.push('contexto_guild_invalido');
  if (!isSnowflake(context?.approvalChannelId)) errors.push('contexto_canal_invalido');
  if (errors.length > 0) return errors;
  if (authorId !== context.botUserId) errors.push('autor_invalido');
  const guildId = message.guildId ?? message.guild?.id ?? null;
  if (guildId !== context.guildId) errors.push('guild_invalida');
  const channelId = message.channelId ?? message.channel?.id ?? null;
  if (channelId !== context.approvalChannelId) errors.push('canal_invalido');
  return errors;
}

/** @param {any} message @param {ParseContext} context @returns {ParseResult} */
export function parseRequestMessage(message, context) {
  /** @type {ParseResult} */
  const base = { ok: false, record: null, kind: 'not_request', identifiable: false, errors: [] };
  if (!message || typeof message !== 'object') return { ...base, kind: 'invalid', errors: ['mensagem_invalida'] };

  const embed = message.embeds?.[0] ?? null;
  const marker = getFooterText(embed);
  if (!REQUEST_MARKERS.includes(marker)) return base;

  const contextErrors = messageContextValid(message, context);
  if (contextErrors.length > 0) return { ok: false, record: null, kind: 'invalid', identifiable: false, errors: contextErrors };

  const fields = getEmbedFields(embed);
  const parsed = fieldsToRecord(fields, marker);
  if (!parsed.ok) {
    const identityErrors = parsed.errors.filter((e) => e.startsWith('campo_topico') || e.startsWith('campo_solicitante') || e.startsWith('campo_status'));
    const identifiable = identityErrors.length === 0 && parsed.record !== null;
    return {
      ok: false,
      record: identifiable ? parsed.record : null,
      kind: 'invalid',
      identifiable,
      errors: parsed.errors,
    };
  }

  return {
    ok: true,
    record: parsed.record,
    kind: parsed.record.legacy ? 'legacy' : 'ok',
    identifiable: true,
    errors: [],
  };
}

/** @param {any} record */
export function buildRequestMessage(record) {
  const checkpoint = record.checkpoint ?? createInitialCheckpoint();
  const checkpointValidation = validateCheckpoint(checkpoint);
  if (!checkpointValidation.ok) throw new Error(`Checkpoint inválido: ${checkpointValidation.errors.join(',')}`);
  if (!STATUS_VALUES.has(/** @type {any} */ (record.status))) throw new Error('Status inválido.');
  if (record.phase !== null && !PHASE_VALUES.has(/** @type {any} */ (record.phase))) throw new Error('Progresso inválido.');
  if (!isSnowflake(record.requesterId)) throw new Error('Solicitante inválido.');
  if (!record.topic || typeof record.topic !== 'string') throw new Error('Tópico inválido.');

  const embed = new EmbedBuilder()
    .setTitle('Pedido de tópico')
    .setFooter({ text: REQUEST_MARKER_V2 })
    .addFields(
      { name: 'Tópico', value: record.topic, inline: true },
      { name: 'Solicitante', value: `<@${record.requesterId}>`, inline: true },
      { name: 'Status', value: record.status, inline: true },
      { name: 'Moderador', value: record.moderatorId ? `<@${record.moderatorId}>` : '-', inline: true },
      { name: 'Progresso', value: record.phase ?? REQUEST_PHASE.AWAIT_APPROVAL, inline: true },
      { name: 'Checkpoint', value: checkpointToFieldValue(/** @type {RequestCheckpoint} */ (checkpointValidation.checkpoint)), inline: false },
      { name: 'Último motivo', value: normalizeReason(record.lastReason) ?? '-', inline: false },
    );

  return {
    embeds: [embed],
    allowedMentions: { parse: [] },
  };
}

/** @param {any} record @param {any} [updates] */
function makeRequestRecordFromV2(record, updates = {}) {
  const next = {
    ...record,
    ...updates,
  };
  if (next.marker !== REQUEST_MARKER_V2) next.marker = REQUEST_MARKER_V2;
  if (next.version !== 'v2') next.version = 'v2';
  next.legacy = false;
  const checkpoint = next.checkpoint ?? record.checkpoint ?? createInitialCheckpoint();
  const checkpointValidation = validateCheckpoint(checkpoint);
  if (!checkpointValidation.ok) return { ok: false, errors: checkpointValidation.errors, record: null };
  next.checkpoint = checkpointValidation.checkpoint;
  if (!STATUS_VALUES.has(next.status)) return { ok: false, errors: ['status_invalido'], record: null };
  if (!PHASE_VALUES.has(next.phase)) return { ok: false, errors: ['progresso_invalido'], record: null };
  if (!isSnowflake(next.requesterId)) return { ok: false, errors: ['solicitante_invalido'], record: null };
  if (next.moderatorId !== null && !isSnowflake(next.moderatorId)) return { ok: false, errors: ['moderador_invalido'], record: null };
  if (typeof next.topic !== 'string' || next.topic.length === 0 || next.topic.length > MAX_TOPIC_LENGTH) return { ok: false, errors: ['topico_invalido'], record: null };
  next.lastReason = normalizeReason(next.lastReason);
  next.automatable = next.status === REQUEST_STATUS.PENDING && next.phase !== REQUEST_PHASE.BLOCKED;
  next.adminInterventionRequired = next.status === REQUEST_STATUS.PENDING && next.phase === REQUEST_PHASE.BLOCKED;
  return { ok: true, errors: [], record: next };
}

/** @param {RequestRecord} expected @param {RequestRecord | null} actual */
function recordsMatchExpected(expected, actual) {
  if (!actual) return false;
  if (actual.marker !== expected.marker) return false;
  if (actual.topic !== expected.topic) return false;
  if (actual.requesterId !== expected.requesterId) return false;
  if (actual.status !== expected.status) return false;
  if ((actual.moderatorId ?? null) !== (expected.moderatorId ?? null)) return false;
  if ((actual.phase ?? null) !== (expected.phase ?? null)) return false;
  const ecp = expected.checkpoint;
  const acp = actual.checkpoint;
  if (!!ecp !== !!acp) return false;
  if (ecp && acp) {
    if (JSON.stringify(ecp) !== JSON.stringify(acp)) return false;
  }
  return true;
}

/** @param {any} message */
async function reReadMessage(message) {
  if (message && typeof message.fetch === 'function') {
    return message.fetch();
  }
  const channel = message?.channel;
  const id = message?.id;
  if (channel?.messages?.fetch && isSnowflake(id)) {
    return channel.messages.fetch(id);
  }
  return null;
}

/** @param {any} message @param {RequestRecord} expectedRecord @param {ParseContext} context @returns {Promise<ConfirmedWriteResult>} */
async function confirmPersistedMessage(message, expectedRecord, context) {
  const errors = [];
  let persisted = message;
  let reread = null;
  try {
    reread = await reReadMessage(message);
    if (reread) persisted = reread;
  } catch (error) {
    errors.push(`confirmacao_reread_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`);
  }

  if (!reread) {
    errors.push('confirmacao_reread_indisponivel');
    return { ok: false, confirmed: false, record: null, errors, message: persisted };
  }

  const parsed = parseRequestMessage(persisted, context);
  if (!parsed.ok || !parsed.record) {
    errors.push(...(parsed.errors.length ? parsed.errors : ['confirmacao_parse_falhou']));
    return { ok: false, confirmed: false, record: parsed.record ?? null, errors, message: persisted };
  }
  if (!recordsMatchExpected(expectedRecord, parsed.record)) {
    errors.push('confirmacao_divergente');
    return { ok: false, confirmed: false, record: parsed.record, errors, message: persisted };
  }
  if (!isSnowflake(persisted?.id)) errors.push('confirmacao_id_invalido');
  if (errors.length > 0) return { ok: false, confirmed: false, record: parsed.record, errors, message: persisted };
  return { ok: true, confirmed: true, record: parsed.record, errors: [], message: persisted };
}

/** @param {any} channel @param {any} record @param {ParseContext} context @param {{ components?: any[] }} [options] @returns {Promise<ConfirmedWriteResult>} */
export async function createRequestMessage(channel, record, context, options = {}) {
  try {
    const expected = makeRequestRecordFromV2({
      version: 'v2',
      marker: REQUEST_MARKER_V2,
      topic: record.topic,
      requesterId: record.requesterId,
      status: record.status ?? REQUEST_STATUS.PENDING,
      moderatorId: record.moderatorId ?? null,
      phase: record.phase ?? REQUEST_PHASE.AWAIT_APPROVAL,
      checkpoint: record.checkpoint ?? createInitialCheckpoint(),
      lastReason: record.lastReason ?? null,
      legacy: false,
      automatable: true,
      adminInterventionRequired: false,
    });
    if (!expected.ok) return { ok: false, confirmed: false, record: null, errors: expected.errors };

    /** @type {any} */
    const payload = buildRequestMessage(expected.record);
    if (options.components !== undefined) payload.components = options.components;
    const sent = await channel.send(payload);
    if (!context) return { ok: false, confirmed: false, record: null, errors: ['contexto_confirmacao_ausente'], message: sent };
    return confirmPersistedMessage(sent, expected.record, context);
  } catch (error) {
    return { ok: false, confirmed: false, record: null, errors: [`create_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`] };
  }
}

/** @param {any} message @param {any} updates @param {ParseContext} context @returns {Promise<ConfirmedWriteResult>} */
export async function updateRequestMessage(message, updates, context) {
  const parsed = parseRequestMessage(message, context);
  if (!parsed.ok || !parsed.record) return { ok: false, confirmed: false, record: parsed.record, errors: parsed.errors.length ? parsed.errors : ['registro_invalido'] };
  if (parsed.record.legacy) return { ok: false, confirmed: false, record: parsed.record, errors: ['v1_nao_editavel_nesta_operacao'] };

  // Preserva identidade imutável
  if (updates.topic !== undefined && updates.topic !== parsed.record.topic) return { ok: false, confirmed: false, record: parsed.record, errors: ['topico_imutavel'] };
  if (updates.requesterId !== undefined && updates.requesterId !== parsed.record.requesterId) return { ok: false, confirmed: false, record: parsed.record, errors: ['solicitante_imutavel'] };
  if (updates.marker !== undefined && updates.marker !== parsed.record.marker) return { ok: false, confirmed: false, record: parsed.record, errors: ['marcador_imutavel'] };
  if (updates.version !== undefined && updates.version !== parsed.record.version) return { ok: false, confirmed: false, record: parsed.record, errors: ['versao_imutavel'] };

  const next = makeRequestRecordFromV2(parsed.record, updates);
  if (!next.ok) return { ok: false, confirmed: false, record: parsed.record, errors: next.errors };

  /** @type {any} */
  const payload = buildRequestMessage(next.record);
  if (updates.components !== undefined) {
    payload.components = updates.components;
  } else if (Array.isArray(message.components)) {
    payload.components = message.components;
  }

  try {
    const edited = await message.edit(payload);
    return confirmPersistedMessage(edited, next.record, context);
  } catch (error) {
    return { ok: false, confirmed: false, record: parsed.record, errors: [`edit_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`] };
  }
}

/** @param {any} message @param {unknown} checkpoint @param {ParseContext} context @param {any} [updates] @returns {Promise<ConfirmedWriteResult>} */
export async function updateRequestCheckpoint(message, checkpoint, context, updates = {}) {
  const validation = validateCheckpoint(checkpoint);
  if (!validation.ok) return { ok: false, confirmed: false, record: null, errors: validation.errors };
  return updateRequestMessage(message, { ...updates, checkpoint: validation.checkpoint }, context);
}

/** @param {any} channel @param {ParseContext} context */
export async function listRequestMessages(channel, context) {
  const results = [];
  let before;
  let exhausted = false;
  while (!exhausted) {
    /** @type {{ messages?: any, error?: any }} */
    let page;
    try {
      const fetched = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
      const values = Array.isArray(fetched) ? fetched : [...fetched.values()];
      page = { messages: values };
    } catch (error) {
      return { ok: false, complete: false, records: results, errors: [`historico_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`] };
    }
    const messages = page.messages ?? [];
    if (messages.length === 0) break;
    for (const message of messages) {
      const parsed = parseRequestMessage(message, context);
      if (parsed.kind === 'not_request') continue;
      results.push({ message, parsed });
    }
    /** @type {any} */
    const last = messages[messages.length - 1];
    before = last?.id;
    if (!isSnowflake(before) || messages.length < 100) exhausted = true;
  }
  return { ok: true, complete: true, records: results, errors: [] };
}

/** @param {any} channel @param {string} normalizedTopic @param {ParseContext} context */
export async function findPendingRequestByTopic(channel, normalizedTopic, context) {
  let before;
  let exhausted = false;
  while (!exhausted) {
    /** @type {any[]} */
    let messages;
    try {
      /** @type {any} */
      const fetched = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
      messages = Array.isArray(fetched) ? fetched : [...fetched.values()];
    } catch (error) {
      return { ok: false, complete: false, found: false, record: null, message: null, errors: [`historico_falhou:${/** @type {any} */ (error)?.code ?? 'unknown'}`] };
    }
    if (messages.length === 0) break;
    for (const message of messages) {
      const parsed = parseRequestMessage(message, context);
      if (parsed.kind === 'not_request') continue;
      if (parsed.ok && parsed.record && parsed.record.status === REQUEST_STATUS.PENDING && parsed.record.topic === normalizedTopic) {
        return { ok: true, complete: true, found: true, record: parsed.record, message, errors: [] };
      }
      // v1 legado ou registro com identidade válida mas checkpoint inválido: se for mesmo tópico PENDENTE, conta como encontrado/não automatizável
      if (parsed.record && parsed.record.status === REQUEST_STATUS.PENDING && parsed.record.topic === normalizedTopic) {
        return { ok: true, complete: true, found: true, record: parsed.record, message, errors: parsed.errors };
      }
    }
    const last = messages[messages.length - 1];
    before = last?.id;
    if (!isSnowflake(before) || messages.length < 100) exhausted = true;
  }
  return { ok: true, complete: true, found: false, record: null, message: null, errors: [] };
}
