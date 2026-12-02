import { fetchGuildSnapshot, findValidTopics } from './topicService.js';
import { PermissionFlagsBits } from 'discord.js';
import { planTopicProvisioning, planModeratorOverwrite, MODERATOR_ALLOW_EXPECTED } from './topicProvisioning.js';
import { executeProvisioningStep, reconcileProvisioningState } from './discordProvisioningAdapter.js';
import { ensurePanel } from './panelService.js';
import {
  REQUEST_STATUS,
  REQUEST_PHASE,
  REQUEST_NEXT,
  REQUEST_COMPLETED_STEP,
  parseRequestMessage,
  updateRequestMessage,
} from './requestStore.js';
import { fetchGuildChannels, findServerTextChannel, APPROVAL_CHANNEL_NAME, EXPERIENCE_CHANNEL_NAME } from './fixedChannels.js';

/** @param {any} record */
function baseCheckpoint(record) {
  const cp = record?.checkpoint;
  return {
    version: 1,
    roleId: cp?.roleId ?? null,
    categoryId: cp?.categoryId ?? null,
    generalChannelId: cp?.generalChannelId ?? null,
    next: cp?.next ?? REQUEST_NEXT.AWAIT_APPROVAL,
    completed: Array.isArray(cp?.completed) ? [...cp.completed] : [],
  };
}

/** @param {any} record @param {any} patch */
function nextRecord(record, patch = {}) {
  return {
    status: patch.status ?? record.status,
    moderatorId: patch.moderatorId !== undefined ? patch.moderatorId : record.moderatorId,
    phase: patch.phase ?? record.phase,
    checkpoint: patch.checkpoint ?? record.checkpoint,
    lastReason: patch.lastReason !== undefined ? patch.lastReason : record.lastReason,
    components: patch.components !== undefined ? patch.components : undefined,
  };
}

/**
 * @param {any} recordMessage
 * @param {any} context
 * @param {any} patch
 * @param {string} blockReason
 */
async function persistOrBlock(recordMessage, context, patch, blockReason) {
  const res = await updateRequestMessage(recordMessage, patch, context);
  if (res.ok) return res;
  return { ...res, blocked: true, blockReason: blockReason ?? 'persistencia_falhou' };
}

/** @param {any} guild */
async function getApprovalAndExperience(guild) {
  const channels = await fetchGuildChannels(guild);
  const approval = findServerTextChannel(channels, APPROVAL_CHANNEL_NAME);
  const experience = findServerTextChannel(channels, EXPERIENCE_CHANNEL_NAME);
  return { approval, experience };
}

/** Determina próxima operação a partir de checkpoint/IDs confirmados (O1, sem estado implícito).
 * @param {any} record
 */
const ADMIN_RECOVERY_TARGET = Object.freeze({
  guildId: '306239487153930251',
  requestMessageId: '1577640275386564649',
  topic: 'teste-moderador-id-20261202',
  roleId: '1577640329283244096',
  categoryId: '1577640338065981580',
  generalChannelId: '1577640347390058586',
  status: REQUEST_STATUS.PENDING,
  phase: REQUEST_PHASE.BLOCKED,
  next: REQUEST_NEXT.BLOCKED,
  completed: Object.freeze([
    REQUEST_COMPLETED_STEP.ROLE_CREATED,
    REQUEST_COMPLETED_STEP.CATEGORY_CREATED,
    REQUEST_COMPLETED_STEP.P5_VERIFIED,
    REQUEST_COMPLETED_STEP.GENERAL_CREATED,
    REQUEST_COMPLETED_STEP.TOPIC_OVERWRITE_APPLIED,
  ]),
  ambiguousStep: 'put_moderator_overwrite',
});

/** @param {any} record @param {any} context @param {any} message */
function matchesAdminRecoveryTarget(record, context, message) {
  const cp = record?.checkpoint;
  const completed = Array.isArray(cp?.completed) ? cp.completed : [];
  const sameCompleted = completed.length === ADMIN_RECOVERY_TARGET.completed.length
    && ADMIN_RECOVERY_TARGET.completed.every((s, idx) => completed[idx] === s);
  return (
    context?.guildId === ADMIN_RECOVERY_TARGET.guildId
    && context?.approvalChannelId != null
    && String(message?.channelId) === String(context.approvalChannelId)
    && String(message?.guildId) === String(context.guildId)
    && message?.id === ADMIN_RECOVERY_TARGET.requestMessageId
    && record?.marker === 'las-noches:pedido:v2'
    && record?.legacy === false
    && record?.topic === ADMIN_RECOVERY_TARGET.topic
    && record?.status === ADMIN_RECOVERY_TARGET.status
    && record?.phase === ADMIN_RECOVERY_TARGET.phase
    && cp?.version === 1
    && cp?.roleId === ADMIN_RECOVERY_TARGET.roleId
    && cp?.categoryId === ADMIN_RECOVERY_TARGET.categoryId
    && cp?.generalChannelId === ADMIN_RECOVERY_TARGET.generalChannelId
    && cp?.next === ADMIN_RECOVERY_TARGET.next
    && sameCompleted
  );
}

/**
 * @param {any} record
 */
export function deriveNextOperation(record) {
  const cp = record?.checkpoint;
  const completed = Array.isArray(cp?.completed) ? cp.completed : [];
  const has = (/** @type {string} */ s) => completed.includes(s);
  if (record.status !== REQUEST_STATUS.PENDING) return { op: 'none', reason: 'nao_pendente' };
  if (record.phase === REQUEST_PHASE.BLOCKED || cp?.next === REQUEST_NEXT.BLOCKED) return { op: 'blocked', reason: 'bloqueado' };
  if (!has(REQUEST_COMPLETED_STEP.ROLE_CREATED)) return { op: 'create_role' };
  if (!has(REQUEST_COMPLETED_STEP.CATEGORY_CREATED)) return { op: 'create_category' };
  if (!has(REQUEST_COMPLETED_STEP.P5_VERIFIED)) return { op: 'verify_manual_p5' };
  if (!has(REQUEST_COMPLETED_STEP.GENERAL_CREATED)) return { op: 'create_general' };
  if (!has(REQUEST_COMPLETED_STEP.TOPIC_OVERWRITE_APPLIED)) return { op: 'put_topic_overwrite' };
  if (!has(REQUEST_COMPLETED_STEP.MODERATOR_OVERWRITE_APPLIED)) return { op: 'put_moderator_overwrite' };
  if (!has(REQUEST_COMPLETED_STEP.PANEL_ENSURED)) return { op: 'ensure_panel' };
  return { op: 'finalize_approval' };
}

/** @param {any} checkpoint @param {string} step */
function withCompleted(checkpoint, step) {
  const completed = Array.isArray(checkpoint.completed) ? [...checkpoint.completed] : [];
  if (!completed.includes(step)) completed.push(step);
  return { ...checkpoint, completed };
}

/**
 * D12: persistir checkpoint atual antes da escrita e confirmar por releitura.
 * Não altera semântica de negócio além de reason seguro; preserva phase/status/checkpoint.
 * @param {any} message
 * @param {any} context
 * @param {any} record
 * @param {string} reason
 */
async function ensureSafePreWriteCheckpoint(message, context, record, reason) {
  const patch = nextRecord(record, {
    checkpoint: baseCheckpoint(record),
    lastReason: reason,
  });
  return persistOrBlock(message, context, patch, 'confirmacao_pre_escrita_falhou');
}

/**
 * @param {any} message
 * @param {any} context
 * @param {any} record
 * @param {string} reason
 */
async function blockRequest(message, context, record, reason) {
  const cp = { ...baseCheckpoint(record), next: REQUEST_NEXT.BLOCKED };
  return persistOrBlock(message, context, nextRecord(record, {
    phase: REQUEST_PHASE.BLOCKED,
    checkpoint: cp,
    lastReason: reason,
  }), 'bloqueio_nao_confirmado');
}

/** @param {any} cp */
function normalizeNextByCompleted(cp) {
  const next = { ...cp };
  const has = (/** @type {string} */ s) => next.completed.includes(s);
  if (has(REQUEST_COMPLETED_STEP.PANEL_ENSURED)) next.next = REQUEST_NEXT.COMPLETE;
  else if (has(REQUEST_COMPLETED_STEP.MODERATOR_OVERWRITE_APPLIED)) next.next = REQUEST_NEXT.ENSURE_PANEL;
  else if (has(REQUEST_COMPLETED_STEP.P5_VERIFIED)) next.next = REQUEST_NEXT.RUN_PHASE_C;
  else if (has(REQUEST_COMPLETED_STEP.CATEGORY_CREATED)) next.next = REQUEST_NEXT.VERIFY_MANUAL_P5;
  else next.next = REQUEST_NEXT.AWAIT_APPROVAL;
  return next;
}

/** @param {any} cp */
function phaseForCheckpoint(cp) {
  const has = (/** @type {string} */ s) => cp.completed.includes(s);
  if (has(REQUEST_COMPLETED_STEP.PANEL_ENSURED)) return REQUEST_PHASE.PHASE_C_IN_PROGRESS;
  if (has(REQUEST_COMPLETED_STEP.MODERATOR_OVERWRITE_APPLIED)) return REQUEST_PHASE.PHASE_C_IN_PROGRESS;
  if (has(REQUEST_COMPLETED_STEP.GENERAL_CREATED)) return REQUEST_PHASE.PHASE_C_IN_PROGRESS;
  if (has(REQUEST_COMPLETED_STEP.TOPIC_OVERWRITE_APPLIED)) return REQUEST_PHASE.PHASE_C_IN_PROGRESS;
  if (has(REQUEST_COMPLETED_STEP.P5_VERIFIED)) return REQUEST_PHASE.PHASE_C_IN_PROGRESS;
  if (has(REQUEST_COMPLETED_STEP.CATEGORY_CREATED)) return REQUEST_PHASE.WAITING_MANUAL_P5;
  if (has(REQUEST_COMPLETED_STEP.ROLE_CREATED)) return REQUEST_PHASE.PHASE_A_DONE;
  return REQUEST_PHASE.AWAIT_APPROVAL;
}

/** @param {any} snapshot @param {string} roleId */
function snapshotWithoutRole(snapshot, roleId) {
  return {
    ...snapshot,
    roles: (snapshot.roles ?? []).filter((/** @type {any} */ r) => r.id !== roleId),
  };
}

/** @param {any} record @param {any} plan @param {string} op @param {any} snapshot @param {any} config @param {string} botUserId */
function resolvePlanForOp(record, plan, op, snapshot, config, botUserId) {
  const cp = baseCheckpoint(record);
  if (op === 'create_category' && cp.roleId && cp.completed.includes(REQUEST_COMPLETED_STEP.ROLE_CREATED)) {
    if (plan.ok && plan.state === 'READY_TO_CREATE') return plan;
    // Mid-provisioning: role exists, category missing. Planner may report cargo_isolado.
    if (!plan.ok && typeof plan.reason === 'string' && plan.reason.includes('cargo_isolado')) {
      const synthetic = planTopicProvisioning({
        topicName: record.topic,
        snapshot: snapshotWithoutRole(snapshot, cp.roleId),
        botMemberId: botUserId,
        memberRoleId: config.memberRoleId,
        moderatorRoleId: config.moderatorRoleId,
      });
      if (synthetic.ok && synthetic.state === 'READY_TO_CREATE') return synthetic;
    }
  }
  return plan;
}

/** @param {any} record @param {any} plan @param {string} op */
function planBlocksWrite(record, plan, op) {
  if (op === 'create_role') {
    return !(plan.ok && plan.state === 'READY_TO_CREATE');
  }
  if (op === 'create_category') {
    const cp = baseCheckpoint(record);
    if (plan.ok && plan.state === 'READY_TO_CREATE') return false;
    // allow when role was already created/confirmed and we have synthetic-ready plan handled by caller
    if (cp.roleId && cp.completed.includes(REQUEST_COMPLETED_STEP.ROLE_CREATED) && plan.ok && plan.state === 'READY_TO_CREATE') return false;
    return !(plan.ok && plan.state === 'READY_TO_CREATE');
  }
  if (plan.ok && (plan.state === 'READY_TO_CREATE' || plan.state === 'READY_TO_ADOPT' || plan.state === 'NO_OP')) return false;
  const cp = baseCheckpoint(record);
  if (op === 'create_general' || op === 'put_topic_overwrite' || op === 'put_moderator_overwrite') {
    return !(cp.roleId && cp.categoryId);
  }
  return !plan.ok;
}

/** @param {unknown} value */
function isSnowflake(value) {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
}

/**
 * Recuperação administrativa explícita e restrita ao pedido-alvo documentado.
 * Só reconhece put_moderator_overwrite como reutilizada quando o overwrite atual
 * do moderador em #geral corresponde exatamente ao plano esperado. Sem PUT.
 * @param {{ guild:any, config:any, context:any, message:any, record:any, moderatorId:string, botUserId?:string, logger?:any, perf:(step:string, extra?:Record<string,unknown>)=>void }} input
 */
async function attemptAdminRecovery(input) {
  const { guild, config, context, message, record, moderatorId, perf } = input;
  const botUserId = input.botUserId ?? guild?.client?.user?.id;
  if (!matchesAdminRecoveryTarget(record, context, message)) {
    return { ok: false, status: 'BLOCKED', reason: 'recovery_target_invalido' };
  }
  if (!isSnowflake(moderatorId)) {
    return { ok: false, status: 'BLOCKED', reason: 'moderador_invalido' };
  }

  const preT0 = performance.now();
  const pre = await ensureSafePreWriteCheckpoint(message, context, record, 'Estou conferindo o pedido antes de continuar.');
  perf('recovery_prewrite_persist', { op: 'admin_recovery', msStep: Math.round(performance.now() - preT0), ok: pre.ok });
  if (!pre.ok) return { ok: false, status: 'BLOCKED', reason: 'recovery_prewrite_falhou', errors: pre.errors, message, record };
  let currentMessage = pre.message ?? message;
  let currentRecord = pre.record ?? record;
  const cp = baseCheckpoint(currentRecord);

  // Read-only Discord checks
  let role;
  let category;
  let general;
  try {
    role = await guild.roles.fetch(ADMIN_RECOVERY_TARGET.roleId);
  } catch (error) {
    perf('recovery_read', { op: 'admin_recovery', ok: false, blockers: [`role_fetch_failed:${String(/** @type {any} */ (error)?.code ?? 'unknown')}`] });
    return { ok: false, status: 'BLOCKED', reason: 'recovery_consulta_falhou', blockers: ['role_fetch_failed'], message: currentMessage, record: currentRecord };
  }
  try {
    category = await guild.channels.fetch(ADMIN_RECOVERY_TARGET.categoryId);
  } catch (error) {
    perf('recovery_read', { op: 'admin_recovery', ok: false, blockers: [`category_fetch_failed:${String(/** @type {any} */ (error)?.code ?? 'unknown')}`] });
    return { ok: false, status: 'BLOCKED', reason: 'recovery_consulta_falhou', blockers: ['category_fetch_failed'], message: currentMessage, record: currentRecord };
  }
  try {
    general = await guild.channels.fetch(ADMIN_RECOVERY_TARGET.generalChannelId);
  } catch (error) {
    perf('recovery_read', { op: 'admin_recovery', ok: false, blockers: [`general_fetch_failed:${String(/** @type {any} */ (error)?.code ?? 'unknown')}`] });
    return { ok: false, status: 'BLOCKED', reason: 'recovery_consulta_falhou', blockers: ['general_fetch_failed'], message: currentMessage, record: currentRecord };
  }

  /** @type {string[]} */
  const blockers = [];
  if (!role || role.id !== ADMIN_RECOVERY_TARGET.roleId) blockers.push('role_id_divergente');
  if (role?.name !== ADMIN_RECOVERY_TARGET.topic) blockers.push('role_nome_divergente');
  if (!category || category.id !== ADMIN_RECOVERY_TARGET.categoryId) blockers.push('category_id_divergente');
  if (category?.type !== 4) blockers.push('category_tipo_divergente');
  if (!general || general.id !== ADMIN_RECOVERY_TARGET.generalChannelId) blockers.push('general_id_divergente');
  if (general?.type !== 0) blockers.push('general_tipo_divergente');
  if (general?.parentId !== ADMIN_RECOVERY_TARGET.categoryId) blockers.push('general_parent_divergente');
  if (category?.guildId !== context.guildId || general?.guildId !== context.guildId) blockers.push('guild_divergente');

  const moderatorRoleId = config.moderatorRoleId;
  if (!isSnowflake(moderatorRoleId)) blockers.push('moderador_config_invalido');

  // Read overwrites from #geral (read-only)
  const modOw = general?.permissionOverwrites?.cache?.get?.(moderatorRoleId);
  const topicOw = general?.permissionOverwrites?.cache?.get?.(ADMIN_RECOVERY_TARGET.roleId);
  const everyoneOw = general?.permissionOverwrites?.cache?.get?.(context.guildId);
  const botOw = botUserId ? general?.permissionOverwrites?.cache?.get?.(botUserId) : null;

  /** @param {unknown} v @returns {bigint|null} */
  const toBig = (v) => {
    try {
      if (typeof v === 'bigint') return v;
      if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return BigInt(v);
      return BigInt(0);
    } catch { return null; }
  };
  const modAllow = toBig(modOw?.allow?.bitfield);
  const modDeny = toBig(modOw?.deny?.bitfield);
  const topicAllow = toBig(topicOw?.allow?.bitfield);
  const topicDeny = toBig(topicOw?.deny?.bitfield);
  const everyoneAllow = toBig(everyoneOw?.allow?.bitfield);
  const everyoneDeny = toBig(everyoneOw?.deny?.bitfield);
  const botAllow = toBig(botOw?.allow?.bitfield);
  const botDeny = toBig(botOw?.deny?.bitfield);

  if (!modOw) blockers.push('moderator_overwrite_ausente');
  if (!topicOw) blockers.push('topic_overwrite_ausente');
  if (!everyoneOw) blockers.push('everyone_overwrite_ausente');
  if (!botOw) blockers.push('bot_overwrite_ausente');
  if ([modAllow, modDeny, topicAllow, topicDeny, everyoneAllow, everyoneDeny, botAllow, botDeny].some((v) => v === null)) {
    blockers.push('overwrite_bitfield_invalido');
  }

  if (blockers.length === 0) {
    // Expected moderator overwrite must match exactly the plan for the CURRENT base.
    const plannedMod = planModeratorOverwrite(String(modAllow), String(modDeny));
    const expectedModAllow = toBig(plannedMod?.overwrite?.allow);
    const expectedModDeny = toBig(plannedMod?.overwrite?.deny);
    if (!plannedMod?.overwrite || expectedModAllow === null || expectedModDeny === null) {
      blockers.push('moderator_plano_invalido');
    } else if (modAllow !== expectedModAllow || modDeny !== expectedModDeny) {
      blockers.push('moderator_overwrite_divergente_do_plano');
    }

    // Cx3/P5 conflicts on relevant overwrites (conservative)
    const p5DenyBits = /** @type {bigint} */ (PermissionFlagsBits.AttachFiles | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.SendVoiceMessages);
    const p5AllowBits = /** @type {bigint} */ (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.ReadMessageHistory);
    const modConflict = ((/** @type {bigint} */ (modDeny)) & MODERATOR_ALLOW_EXPECTED) !== 0n;
    const topicManagedConflict = (((/** @type {bigint} */ (topicAllow)) & p5DenyBits) !== 0n) || (((/** @type {bigint} */ (topicDeny)) & p5AllowBits) !== 0n);
    const everyoneLeak = (((/** @type {bigint} */ (everyoneAllow)) & p5AllowBits) !== 0n);
    if (modConflict) blockers.push('moderator_conflito_cx3_p5');
    if (topicManagedConflict) blockers.push('topic_conflito_cx3_p5');
    if (everyoneLeak) blockers.push('everyone_conflito_p5');

    // Ensure topic overwrite also matches expected managed state? requirement says "relevant overwrites... no Cx3/P5 conflicts".
    // Keep conservative: if topic overwrite is missing expected allow/deny bits for managed set, block.
    const topicMissingAllow = (p5AllowBits & /** @type {bigint} */ (topicAllow)) !== p5AllowBits;
    const topicMissingDeny = (p5DenyBits & /** @type {bigint} */ (topicDeny)) !== p5DenyBits;
    if (topicMissingAllow || topicMissingDeny) blockers.push('topic_overwrite_p5_incompleto');
  }

  perf('recovery_read', { op: 'admin_recovery', ok: blockers.length === 0, blockers: blockers.length ? blockers : undefined });

  if (blockers.length > 0) {
    return {
      ok: false,
      status: 'BLOCKED',
      reason: 'recovery_nao_segura',
      blockers,
      message: currentMessage,
      record: currentRecord,
    };
  }

  // Recovery: recognize moderator_overwrite_applied as reused (no PUT), persist with D12 post-confirm
  let newCp = withCompleted({ ...cp }, REQUEST_COMPLETED_STEP.MODERATOR_OVERWRITE_APPLIED);
  newCp = normalizeNextByCompleted(newCp);
  const postT0 = performance.now();
  const saved = await persistOrBlock(currentMessage, context, nextRecord(currentRecord, {
    phase: phaseForCheckpoint(newCp),
    checkpoint: newCp,
    lastReason: 'Já conferi as permissões e estou seguindo com o pedido.',
  }), 'recovery_postwrite_falhou');
  perf('recovery_postwrite_persist', { op: 'admin_recovery', msStep: Math.round(performance.now() - postT0), ok: saved.ok, blockers: saved.ok ? undefined : saved.errors });
  if (!saved.ok) {
    const b = await blockRequest(currentMessage, context, currentRecord, 'Não consegui confirmar essa etapa. Pede ajuda pra alguém da equipe.');
    return { ok: false, status: 'AMBIGUOUS', reason: 'recovery_postwrite_falhou', errors: saved.errors, confirmed: b.ok, message: b.message ?? currentMessage, record: b.record ?? currentRecord };
  }
  perf('recovery_completed', { op: 'admin_recovery', ok: true, reused: true });
  return { ok: true, status: 'RECOVERED', message: saved.message ?? currentMessage, record: saved.record ?? currentRecord, checkpoint: newCp };
}

/**
 * @param {{ guild:any, config:any, requestMessage:any, moderatorId?: string, logger?:any }} deps
 */
export async function processApprovalProvisioning(deps) {
  const { guild, config, requestMessage, logger } = deps ?? {};
  const moderatorId = deps?.moderatorId;
  const botUserId = guild?.client?.user?.id;
  const perfT0 = performance.now();
  /** @param {unknown} value @param {number} [depth] @returns {unknown} */
  const sanitizePerfValue = (value, depth = 0) => {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return value.length > 200 ? `${value.slice(0, 200)}…` : value;
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (depth >= 3) return '[truncated]';
    if (Array.isArray(value)) return value.slice(0, 20).map((/** @type {unknown} */ v) => sanitizePerfValue(v, depth + 1));
    if (typeof value === 'object') {
      /** @type {Record<string, unknown>} */
      const out = {};
      for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (value)).slice(0, 20)) {
        if (/token|secret|password|authorization/i.test(k)) { out[k] = '[redacted]'; continue; }
        out[k] = sanitizePerfValue(v, depth + 1);
      }
      return out;
    }
    return String(value);
  };
  /** @param {string} step @param {Record<string, unknown>} [extra] */
  const perf = (step, extra = {}) => {
    try { logger?.info?.('[approval-perf]', { step, ms: Math.round(performance.now() - perfT0), ...(/** @type {Record<string, unknown>} */ (sanitizePerfValue(extra))) }); } catch { /* ignore */ }
  };
  const channels = await getApprovalAndExperience(guild);
  if (!channels.approval.ok || !channels.approval.channel) {
    perf('blocked_channel_unavailable');
    return { ok: false, status: 'BLOCKED', reason: 'canal_aprovar_indisponivel' };
  }
  const context = { botUserId, guildId: config.guildId, approvalChannelId: channels.approval.channel.id };

  let message = requestMessage;
  let parsed = parseRequestMessage(message, context);
  if (!parsed.ok || !parsed.record) return { ok: false, status: 'BLOCKED', reason: 'registro_invalido', errors: parsed.errors };
  if (parsed.record.legacy) return { ok: false, status: 'BLOCKED', reason: 'legado_v1' };
  if (parsed.record.status !== REQUEST_STATUS.PENDING) return { ok: false, status: 'NOOP', reason: 'nao_pendente' };
  if (!isSnowflake(moderatorId)) {
    perf('blocked_moderator_invalid');
    return { ok: false, status: 'BLOCKED', reason: 'moderador_invalido' };
  }
  perf('start', { topic: parsed.record.topic });

  for (let i = 0; i < 16; i++) {
    parsed = parseRequestMessage(message, context);
    if (!parsed.ok || !parsed.record) return { ok: false, status: 'BLOCKED', reason: 'registro_invalido', errors: parsed.errors };
    if (parsed.record.status !== REQUEST_STATUS.PENDING) return { ok: true, status: 'NOOP', reason: 'nao_pendente' };

    let rec = parsed.record;
    let cp = baseCheckpoint(rec);
    const next = deriveNextOperation(rec);

    if (next.op === 'none') return { ok: true, status: 'NOOP' };
    if (next.op === 'blocked') {
      if (matchesAdminRecoveryTarget(rec, context, message)) {
        const recovery = await attemptAdminRecovery({ guild, config, context, message, record: rec, moderatorId: /** @type {string} */ (moderatorId), botUserId, logger, perf });
        if (recovery.ok) {
          message = recovery.message ?? message;
          continue;
        }
        return {
          ok: false,
          status: recovery.status ?? 'BLOCKED',
          reason: recovery.reason ?? rec.lastReason ?? 'bloqueado',
          blockers: recovery.blockers,
          errors: recovery.errors,
          confirmed: recovery.confirmed,
        };
      }
      return { ok: false, status: 'BLOCKED', reason: rec.lastReason ?? 'bloqueado' };
    }

    const writeOpNeedsPlan = next.op === 'create_role' || next.op === 'create_category';
    const needsPlanning = writeOpNeedsPlan || (['create_general', 'put_topic_overwrite', 'put_moderator_overwrite'].includes(next.op) && !(cp.roleId && cp.categoryId));
    /** @type {any} */
    let snapshot = null;
    /** @type {any} */
    let plan = null;
    if (needsPlanning) {
      // Snapshot/plan fresh per iteration (read-only)
      const snapT0 = performance.now();
      snapshot = await fetchGuildSnapshot(guild);
      const valid = findValidTopics(snapshot, { memberRoleId: config.memberRoleId, moderatorRoleId: config.moderatorRoleId });
      const existing = valid.topics.find((/** @type {any} */ t) => t.name === rec.topic) ?? null;
      plan = planTopicProvisioning({
        topicName: rec.topic,
        snapshot,
        botMemberId: botUserId,
        memberRoleId: config.memberRoleId,
        moderatorRoleId: config.moderatorRoleId,
        topicRoleId: cp.roleId ?? (existing?.roleId ?? undefined),
      });
      perf('snapshot_plan', { iter: i, msStep: Math.round(performance.now() - snapT0), op: next.op });

      // Se o tópico já existe como adotável e checkpoint ainda não tem role/category criados, preencha IDs confirmados
      if (plan.ok && (plan.state === 'READY_TO_ADOPT' || plan.state === 'NO_OP') && plan.topic?.roleId && plan.topic?.categoryId) {
        const needsRole = !cp.completed.includes(REQUEST_COMPLETED_STEP.ROLE_CREATED) || !cp.roleId;
        const needsCat = !cp.completed.includes(REQUEST_COMPLETED_STEP.CATEGORY_CREATED) || !cp.categoryId;
        if (needsRole || needsCat) {
          const newCp = normalizeNextByCompleted(withCompleted(withCompleted({ ...cp, roleId: cp.roleId ?? plan.topic.roleId, categoryId: cp.categoryId ?? plan.topic.categoryId }, REQUEST_COMPLETED_STEP.ROLE_CREATED), REQUEST_COMPLETED_STEP.CATEGORY_CREATED));
          const saved = await persistOrBlock(message, context, nextRecord(rec, {
            phase: phaseForCheckpoint(newCp),
            checkpoint: newCp,
            lastReason: 'Encontrei partes desse tópico já criadas. Estou conferindo tudo.',
          }), 'adocao_nao_confirmada');
          if (!saved.ok) return { ok: false, status: 'BLOCKED', reason: 'confirmacao_adocao_falhou', errors: saved.errors };
          message = saved.message ?? message;
          continue;
        }
      }
    }

    if (next.op === 'verify_manual_p5') {
      if (!cp.categoryId || !cp.roleId) {
        const b = await blockRequest(message, context, rec, 'Faltam informações desse pedido. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'BLOCKED', reason: 'ids_ausentes_p5', confirmed: b.ok };
      }
      /** @type {any} */
      let p5;
      const p5T0 = performance.now();
      try {
        p5 = await executeProvisioningStep({ guild, botUserId, logger }, 'verify_manual_p5', {
          moderatorRoleId: config.moderatorRoleId,
          ids: { roleId: cp.roleId, categoryId: cp.categoryId, generalChannelId: cp.generalChannelId },
        });
      } catch (error) {
        perf('op_execute', { iter: i, op: 'verify_manual_p5', msStep: Math.round(performance.now() - p5T0), ok: false, status: 'EXCEPTION', blockers: [String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown')] });
        const b = await blockRequest(message, context, rec, 'Deu um erro ao conferir as permissões. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'BLOCKED', reason: 'p5_excecao_inesperada', errors: [String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown')], confirmed: b.ok };
      }
      perf('op_execute', { iter: i, op: 'verify_manual_p5', msStep: Math.round(performance.now() - p5T0), ok: !!p5.ok, status: p5.status, blockers: Array.isArray(p5?.blockers) ? p5.blockers : undefined, details: p5?.details ?? undefined });
      if (p5.ok) {
        let newCp = withCompleted({ ...cp }, REQUEST_COMPLETED_STEP.P5_VERIFIED);
        newCp = normalizeNextByCompleted(newCp);
        const postP5T0 = performance.now();
        const saved = await persistOrBlock(message, context, nextRecord(rec, {
          phase: REQUEST_PHASE.PHASE_C_IN_PROGRESS,
          checkpoint: newCp,
          lastReason: 'Permissões conferidas. Estou criando o canal.',
        }), 'p5_pos_confirmacao_falhou');
        perf('postwrite_persist', { iter: i, op: 'verify_manual_p5', msStep: Math.round(performance.now() - postP5T0), ok: saved.ok });
        if (!saved.ok) return { ok: false, status: 'BLOCKED', reason: 'confirmacao_pos_p5_falhou', errors: saved.errors };
        message = saved.message;
        continue;
      }
      const reason = 'O bot não tem permissão suficiente na categoria desse tópico. Confere as permissões do bot e tenta aprovar de novo.';
      const cpWait = { ...baseCheckpoint(rec), next: REQUEST_NEXT.VERIFY_MANUAL_P5 };
      const waitP5T0 = performance.now();
      const saved = await persistOrBlock(message, context, nextRecord(rec, {
        phase: REQUEST_PHASE.WAITING_MANUAL_P5,
        checkpoint: cpWait,
        lastReason: reason,
      }), 'wait_p5_nao_confirmado');
      perf('postwrite_persist', { iter: i, op: 'verify_manual_p5', msStep: Math.round(performance.now() - waitP5T0), ok: saved.ok, waiting: true });
      return { ok: false, status: 'WAITING_MANUAL_P5', reason: 'p5_bloqueado', errors: p5.blockers, confirmed: saved.ok };
    }

    if (next.op === 'ensure_panel') {
      if (!channels.experience.ok || !channels.experience.channel) {
        const b = await blockRequest(message, context, rec, 'Não achei o canal #sua-experiencia. Tenta de novo mais tarde.');
        return { ok: false, status: 'BLOCKED', reason: 'sua_experiencia_indisponivel', confirmed: b.ok };
      }
      const preT0 = performance.now();
      const pre = await ensureSafePreWriteCheckpoint(message, context, rec, 'Estou atualizando o painel de tópicos.');
      perf('prewrite_persist', { iter: i, op: 'ensure_panel', msStep: Math.round(performance.now() - preT0), ok: pre.ok });
      if (!pre.ok) return { ok: false, status: 'BLOCKED', reason: 'confirmacao_pre_painel_falhou', errors: pre.errors };
      message = pre.message ?? message;
      rec = pre.record ?? rec;
      cp = baseCheckpoint(rec);

      /** @type {any} */
      let panelRes;
      const panelT0 = performance.now();
      try {
        panelRes = await ensurePanel({
          channel: channels.experience.channel,
          guild,
          botUserId,
          memberRoleId: config.memberRoleId,
          moderatorRoleId: config.moderatorRoleId,
          logger,
        });
      } catch (error) {
        perf('op_execute', { iter: i, op: 'ensure_panel', msStep: Math.round(performance.now() - panelT0), ok: false, status: 'EXCEPTION', blockers: [String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown')] });
        const b = await blockRequest(message, context, rec, 'Deu um erro ao atualizar o painel. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'AMBIGUOUS', reason: 'panel_excecao_inesperada', errors: [String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown')], confirmed: b.ok };
      }
      perf('op_execute', { iter: i, op: 'ensure_panel', msStep: Math.round(performance.now() - panelT0), ok: !!panelRes?.ok, status: panelRes?.ambiguous ? 'AMBIGUOUS' : (panelRes?.ok ? 'COMPLETED' : 'FAILED'), blockers: Array.isArray(panelRes?.errors) ? panelRes.errors : undefined, details: panelRes?.messageId ? { messageId: panelRes.messageId } : undefined });
      if (!panelRes.ok) {
        const ambiguous = panelRes.ambiguous === true || panelRes.writeAttempted === true;
        const b = await blockRequest(message, context, rec, ambiguous
          ? 'Não deu pra confirmar se o painel foi atualizado. Pede ajuda pra alguém da equipe antes de tentar de novo.'
          : 'Não deu pra atualizar o painel de tópicos. Tenta de novo ou pede ajuda pra alguém da equipe.');
        return {
          ok: false,
          status: ambiguous ? 'AMBIGUOUS' : 'BLOCKED',
          reason: ambiguous ? 'panel_ambiguous' : 'panel_falhou',
          errors: panelRes.errors,
          confirmed: b.ok,
        };
      }

      let newCp = withCompleted({ ...cp }, REQUEST_COMPLETED_STEP.PANEL_ENSURED);
      newCp = normalizeNextByCompleted(newCp);
      const postPanelT0 = performance.now();
      const saved = await persistOrBlock(message, context, nextRecord(rec, {
        phase: phaseForCheckpoint(newCp),
        checkpoint: newCp,
        lastReason: 'Painel atualizado. Estou finalizando o pedido.',
      }), 'pos_painel_nao_confirmado');
      perf('postwrite_persist', { iter: i, op: 'ensure_panel', msStep: Math.round(performance.now() - postPanelT0), ok: saved.ok });
      if (!saved.ok) {
        const b = await blockRequest(message, context, rec, 'Não consegui confirmar a atualização do painel. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'AMBIGUOUS', reason: 'confirmacao_pos_painel_falhou', errors: saved.errors, confirmed: b.ok };
      }
      message = saved.message;
      continue;
    }

    if (next.op === 'finalize_approval') {
      const preT0 = performance.now();
      const pre = await ensureSafePreWriteCheckpoint(message, context, rec, 'Estou finalizando o pedido.');
      perf('prewrite_persist', { iter: i, op: 'finalize_approval', msStep: Math.round(performance.now() - preT0), ok: pre.ok });
      if (!pre.ok) return { ok: false, status: 'BLOCKED', reason: 'confirmacao_pre_finalizacao_falhou', errors: pre.errors };
      message = pre.message ?? message;
      rec = pre.record ?? rec;
      cp = baseCheckpoint(rec);

      const finT0 = performance.now();
      const saved = await persistOrBlock(message, context, nextRecord(rec, {
        moderatorId,
        status: REQUEST_STATUS.APPROVED,
        phase: REQUEST_PHASE.APPROVED,
        checkpoint: normalizeNextByCompleted({ ...cp }),
        lastReason: 'Tópico criado! Tudo certo.',
        components: [],
      }), 'aprovacao_final_nao_confirmada');
      perf('postwrite_persist', { iter: i, op: 'finalize_approval', msStep: Math.round(performance.now() - finT0), ok: saved.ok });
      if (!saved.ok) {
        const b = await blockRequest(message, context, rec, 'Não consegui confirmar a aprovação. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'AMBIGUOUS', reason: 'confirmacao_final_falhou', errors: saved.errors, confirmed: b.ok };
      }
      perf('completed', { iter: i, op: 'finalize_approval', ok: true });
      return { ok: true, status: 'COMPLETED', message: saved.message, record: saved.record };
    }

    const writeOps = new Set(['create_role', 'create_category', 'create_general', 'put_topic_overwrite', 'put_moderator_overwrite']);
    if (!writeOps.has(next.op)) {
      return { ok: false, status: 'BLOCKED', reason: 'operacao_desconhecida', op: next.op };
    }

    let effectivePlan = plan;
    if (plan) {
      effectivePlan = resolvePlanForOp(rec, plan, next.op, snapshot, config, botUserId);
      if (planBlocksWrite(rec, effectivePlan, next.op)) {
        const b = await blockRequest(message, context, rec, 'Não deu pra continuar com esse pedido agora. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'BLOCKED', reason: 'plano_invalido', details: { planState: effectivePlan?.state, planReason: effectivePlan?.reason }, confirmed: b.ok };
      }
    } else {
      // Otimização: ops com IDs confirmados não precisam de snapshot/plan completo.
      if (!(cp.roleId && cp.categoryId && ['create_general', 'put_topic_overwrite', 'put_moderator_overwrite'].includes(next.op))) {
        const b = await blockRequest(message, context, rec, 'Não deu pra continuar com esse pedido agora. Pede ajuda pra alguém da equipe.');
        return { ok: false, status: 'BLOCKED', reason: 'plano_indisponivel', confirmed: b.ok };
      }
    }

    // Reconcile read-only before write
    const reconcile = await reconcileProvisioningState({ guild, botUserId, logger }, { plan: effectivePlan, moderatorRoleId: config.moderatorRoleId, checkpoint: cp });
    if (!reconcile.ok) {
      const amb = reconcile.status === 'AMBIGUOUS' || reconcile.blockers.some((/** @type {string} */ b) => b.includes('ambiguous') || b.includes('nao_encontrad') || b.includes('sem_checkpoint_confirmado') || b.includes('duplicados') || b.includes('AMBIGUOUS'));
      const b = await blockRequest(message, context, rec, amb ? 'Deu algo incerto e eu parei pra não bagunçar nada. Pede ajuda pra alguém da equipe.' : 'Não deu pra continuar com esse pedido agora. Pede ajuda pra alguém da equipe.');
      return { ok: false, status: amb ? 'AMBIGUOUS' : 'BLOCKED', reason: 'reconcile_falhou', blockers: reconcile.blockers, confirmed: b.ok };
    }

    // D12: pre-write checkpoint persist+confirm
    const preT0 = performance.now();
    const pre = await ensureSafePreWriteCheckpoint(message, context, rec, 'Estou preparando a próxima etapa.');
    perf('prewrite_persist', { iter: i, op: next.op, msStep: Math.round(performance.now() - preT0), ok: pre.ok });
    if (!pre.ok) return { ok: false, status: 'BLOCKED', reason: 'confirmacao_pre_escrita_falhou', errors: pre.errors };
    message = pre.message ?? message;
    rec = pre.record ?? rec;
    cp = baseCheckpoint(rec);

    const opInput = {
      plan: effectivePlan,
      moderatorRoleId: config.moderatorRoleId,
      ids: { roleId: cp.roleId, categoryId: cp.categoryId, generalChannelId: cp.generalChannelId },
      preFetched: { role: reconcile.role ?? null, category: reconcile.category ?? null, general: reconcile.general ?? null },
    };
    /** @type {any} */
    let opRes;
    const opT0 = performance.now();
    try {
      opRes = await executeProvisioningStep({ guild, botUserId, logger }, next.op, opInput);
    } catch (error) {
      const b = await blockRequest(message, context, rec, 'Deu um erro e eu parei pra não bagunçar nada. Pede ajuda pra alguém da equipe.');
      return {
        ok: false,
        status: 'AMBIGUOUS',
        reason: 'operacao_excecao_inesperada',
        op: next.op,
        errors: [String(/** @type {any} */ (error)?.code ?? /** @type {any} */ (error)?.message ?? 'unknown')],
        confirmed: b.ok,
      };
    }

    perf('op_execute', {
      iter: i,
      op: next.op,
      msStep: Math.round(performance.now() - opT0),
      ok: !!opRes?.ok,
      status: opRes?.status,
      blockers: Array.isArray(opRes?.blockers) ? opRes.blockers : undefined,
      details: opRes?.details ?? undefined,
    });

    if (!opRes.ok) {
      const isCreation = next.op === 'create_role' || next.op === 'create_category' || next.op === 'create_general';
      const postCreateConfirmFail = (opRes.blockers ?? []).some((/** @type {string} */ b) => b.includes('nao_confirmado_pos_criacao') || b.includes('id_invalido_apos_criacao'));
      const explicitAmb = opRes.status === 'AMBIGUOUS' || (opRes.blockers ?? []).some((/** @type {string} */ b) => b.includes('AMBIGUOUS') || b.includes('nao_encontrad') || b.includes('sem_checkpoint_confirmado') || b.includes('duplicados'));
      const amb = explicitAmb || (isCreation && postCreateConfirmFail);
      if (!amb && opRes.status === 'WAITING_MANUAL_P5') {
        const b = await blockRequest(message, context, rec, 'O bot não tem permissão suficiente na categoria desse tópico. Confere as permissões do bot e tenta aprovar de novo.');
        return { ok: false, status: 'BLOCKED', reason: 'p5_bloqueado', errors: opRes.blockers, confirmed: b.ok };
      }
      const status = amb ? 'AMBIGUOUS' : 'BLOCKED';
      const b = await blockRequest(message, context, rec, status === 'AMBIGUOUS'
        ? 'Deu algo incerto e eu parei pra não bagunçar nada. Pede ajuda pra alguém da equipe.'
        : 'Não deu pra continuar com esse pedido agora. Pede ajuda pra alguém da equipe.');
      return { ok: false, status, reason: 'operacao_falhou', op: next.op, blockers: opRes.blockers, confirmed: b.ok };
    }

    // Post-write checkpoint: persist IDs/progress and confirm before next write
    let newCp = baseCheckpoint(rec);
    if (opRes.ids?.roleId) newCp.roleId = opRes.ids.roleId;
    if (opRes.ids?.categoryId) newCp.categoryId = opRes.ids.categoryId;
    if (opRes.ids?.generalChannelId) newCp.generalChannelId = opRes.ids.generalChannelId;
    for (const step of opRes.completed ?? []) {
      if (!newCp.completed.includes(step)) newCp.completed.push(step);
    }
    newCp = normalizeNextByCompleted(newCp);

    const postT0 = performance.now();
    const saved = await persistOrBlock(message, context, nextRecord(rec, {
      phase: phaseForCheckpoint(newCp),
      checkpoint: newCp,
      lastReason: 'Uma etapa foi concluída. Estou seguindo com o pedido.',
    }), 'confirmacao_pos_escrita_falhou');
    perf('postwrite_persist', { iter: i, op: next.op, msStep: Math.round(performance.now() - postT0), ok: saved.ok });
    if (!saved.ok) {
      // Escrita externa já pode ter ocorrido; sem confirmação não avançar.
      const b = await blockRequest(message, context, rec, 'Não consegui confirmar essa etapa. Pede ajuda pra alguém da equipe.');
      return { ok: false, status: 'AMBIGUOUS', reason: 'confirmacao_pos_escrita_falhou', op: next.op, errors: saved.errors, confirmed: b.ok };
    }
    message = saved.message ?? message;
  }

  return { ok: false, status: 'BLOCKED', reason: 'limite_iteracoes' };
}
