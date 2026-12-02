import { ChannelType, PermissionFlagsBits } from 'discord.js';

import { checkTopicCapacity, findValidTopics, normalizeTopicName } from './topicService.js';

/**
 * Serviço de planejamento de permissões de provisionamento de tópicos (Etapa 3B).
 *
 * Este módulo é puramente de plano: produz e valida composições de overwrites de
 * permissões (`allow`/`deny`) sem executar nenhuma chamada REST ou método de escrita
 * do discord.js. A criação, adoção e verificação de recursos ficam para as etapas
 * seguintes do provisionamento; `topicService.js` continua somente leitura.
 */

// ---------------------------------------------------------------------------
// Constantes de permissões aprovadas (Cx3 / P5 / D8 / H3-A)
// ---------------------------------------------------------------------------

/**
 * Bits bloqueados pelo P5 (`M_P5_DENY`): `AttachFiles`, `EmbedLinks` e `SendVoiceMessages`.
 * Não podem estar presentes em allow.
 *
 * @type {bigint}
 */
export const M_P5_DENY = PermissionFlagsBits.AttachFiles | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.SendVoiceMessages;

/**
 * Bits permitidos pelo design do provisionamento em `#geral` (`M_P5_ALLOW`): `ViewChannel`, `SendMessages` e `ReadMessageHistory`.
 *
 * @type {bigint}
 */
export const M_P5_ALLOW = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.ReadMessageHistory;

/**
 * Bits administrados pelo provisionamento (P5 allow ∪ P5 deny). Bits fora deste
 * conjunto são considerados não administrados e devem ser preservados.
 *
 * @type {bigint}
 */
export const M_MANAGED = M_P5_DENY | M_P5_ALLOW;

/**
 * Bitfield allow zerado (`0n`), sem permissões atribuídas.
 *
 * @type {bigint}
 */
export const ZERO_BITFIELD = 0n;

/** Representação decimal canônica do bitfield zerado. @type {string} */
const ZERO_DECIMAL = '0';

/** Referência lógica do cargo de tópico antes da criação real no Discord. @type {string} */
export const PLANNED_TOPIC_ROLE_REF = 'plannedTopicRole';

/** @type {RegExp} Representação decimal canônica: sem sinal, sem zeros à esquerda e sem prefixo. */
const CANONICAL_DECIMAL_PATTERN = /^(0|[1-9][0-9]*)$/u;

/**
 * Bitfield allow esperado no overwrite do moderador (H3-A homologado): `68624`
 * (`ManageChannels | ViewChannel | SendMessages | ReadMessageHistory`).
 *
 * @type {bigint}
 */
export const MODERATOR_ALLOW_EXPECTED =
  PermissionFlagsBits.ManageChannels |
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.ReadMessageHistory;

// ---------------------------------------------------------------------------
// Subjects identificáveis e tipados (overwrites)
// ---------------------------------------------------------------------------

/** Subject canônico do overwrite do `@everyone`. @type {string} */
const EVERYONE_SUBJECT = '@everyone';

/**
 * Indica que o subject é o overwrite do `@everyone`.
 *
 * @param {string} subject Sujeito do overwrite.
 * @returns {boolean}
 */
function isEveryoneSubject(subject) {
  return subject === EVERYONE_SUBJECT;
}

/**
 * Indica que o subject é um overwrite de cargo (`role:<id>`).
 *
 * @param {string} subject Sujeito do overwrite.
 * @returns {boolean}
 */
function isRoleSubject(subject) {
  return typeof subject === 'string' && subject.startsWith('role:');
}

/**
 * Indica que o subject é um overwrite de Member (`member:<id>`).
 *
 * @param {string} subject Sujeito do overwrite.
 * @returns {boolean}
 */
function isMemberSubject(subject) {
  return typeof subject === 'string' && subject.startsWith('member:');
}

/**
 * Converte allow/deny de um overwrite em BigInt; `null` quando o bitfield é inválido.
 *
 * @param {PermissionOverwrite} overwrite Overwrite com allow e deny em decimal canônica.
 * @returns {{ allow: bigint, deny: bigint } | null}
 */
function parseOverwriteBitfields(overwrite) {
  try {
    return { allow: parsePermissionBitfield(overwrite.allow), deny: parsePermissionBitfield(overwrite.deny) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Tipos (JSDoc)
// ---------------------------------------------------------------------------

/**
 * @typedef {'invalid_bitfield' | 'allow_deny_collision' | 'p5_conflict'} PermissionErrorKind
 */

/**
 * @typedef {Object} PermissionComposition
 * @property {boolean} ok
 * @property {PermissionErrorKind | null} errorKind
 * @property {string | null} error
 * @property {bigint} allow
 * @property {bigint} deny
 */

/**
 * @typedef {Object} PermissionOverwriteInput
 * @property {string} allow Bitfield allow em representação decimal canônica (antes do preenchimento do design).
 * @property {string} deny Bitfield deny em representação decimal canônica (antes do preenchimento do design).
 */

/**
 * @typedef {Object} PermissionOverwrite
 * @property {string} subject Sujeito do overwrite: `@everyone`, `role:<id>`, `member:<id>` ou `role:plannedTopicRole` (template).
 * @property {string} allow Bitfield allow em representação decimal canônica.
 * @property {string} deny Bitfield deny em representação decimal canônica.
 * @property {boolean} [template] True quando o overwrite depende de ID real ainda não conhecido.
 */

/**
 * @typedef {Object} GeneralChannelPostPlan
 * @property {boolean} ok
 * @property {PermissionOverwrite[]} overwrites Overwrites propostas para o POST inicial de um novo `#geral`.
 * @property {string[]} omitted Sujeitos intencionalmente omitidos neste plano (ex.: `topicRole`, `moderator`).
 */

/**
 * @typedef {Object} TopicRoleGeneralOverwritePlan
 * @property {PermissionComposition} composition Composição de allow/deny com validação Cx3/P5 e preservação de bits não administrados.
 * @property {PermissionOverwrite | null} overwrite Overwrite resultante (null quando a composição falha).
 */

/**
 * @typedef {Object} ModeratorOverwritePlan
 * @property {PermissionComposition} composition Composição de allow/deny validada (Cx3/P5).
 * @property {PermissionOverwrite | null} overwrite Overwrite resultante (null quando a composição falha).
 */

/**
 * @typedef {Object} PrivateCategoryPlan
 * @property {boolean} ok
 * @property {PermissionOverwrite[]} overwrites Overwrites propostos para a categoria privada.
 * @property {boolean} p5Applied
 * @property {boolean} manualP5GrantPending
 */

/**
 * @typedef {Object} OverwriteConflictCheck
 * @property {boolean} ok
 * @property {PermissionOverwrite[]} conflicts Overwrites que conflitam com o design P5.
 */

/**
 * @typedef {'READY_TO_CREATE' | 'READY_TO_ADOPT' | 'BLOCKED' | 'NO_OP'} TopicProvisioningState
 */

/**
 * @typedef {Object} PlannedTopic
 * @property {string} name
 * @property {string} categoryName
 * @property {string | null} categoryId
 * @property {string | null} roleId ID real do cargo; null quando ainda não criado.
 * @property {string} [roleRef] Referência lógica quando o cargo ainda não existe (ex.: `plannedTopicRole`).
 */

/**
 * @typedef {Object} TopicProvisioningPlan
 * @property {boolean} ok
 * @property {TopicProvisioningState} state
 * @property {PlannedTopic | null} topic
 * @property {string | null} reason
 * @property {string[]} needs
 * @property {PermissionOverwrite[]} overwrites Overwrites planejados para #geral (POST/PUT conforme estado).
 * @property {PermissionOverwrite[]} categoryOverwrites Overwrites planejados/necessários para a categoria privada.
 * @property {boolean} manualP5GrantPending
 */

/**
 * @typedef {Object} ProvisioningRole
 * @property {string} id
 * @property {string} name
 * @property {boolean} managed
 * @property {boolean} editable
 * @property {bigint} permissionsBitfield
 */

/**
 * @typedef {Object} ProvisioningChannel
 * @property {string} id
 * @property {string | null} name
 * @property {number | null} type
 * @property {string | null} parentId
 * @property {number | null} position
 * @property {boolean} obfuscated
 * @property {boolean} unknown
 * @property {boolean} unrecognizedType
 * @property {boolean} inconsistent
 * @property {'rest' | 'cache' | 'both' | 'unknown'} source
 * @property {PermissionOverwrite[] | null} [permissionOverwrites] Overwrites do canal; ausente/null quando metadados indisponíveis.
 */

/**
 * @typedef {Object} ProvisioningSnapshot
 * @property {string} guildId
 * @property {ProvisioningRole[]} roles
 * @property {ProvisioningChannel[]} channels
 */

// ---------------------------------------------------------------------------
// Bitfields: parsing, decimal canônica e composição
// ---------------------------------------------------------------------------

/**
 * Converte um bitfield REST em BigInt usando somente representação decimal canônica.
 * Aceita somente string decimal canônica (ex.: `"1024"`); rejeita `null`, `undefined`,
 * `Number`, string malformada, valores negativos e representações não canônicas.
 *
 * @param {unknown} value Bitfield em string decimal canônica.
 * @returns {bigint} Bitfield como BigInt.
 */
export function parsePermissionBitfield(value) {
  if (typeof value !== 'string' || !CANONICAL_DECIMAL_PATTERN.test(value)) {
    throw new Error('Bitfield de permissão inválido: representação decimal canônica esperada (ex.: "1024").');
  }
  const bitfield = BigInt(value);
  if (bitfield < 0n) {
    throw new Error('Bitfield de permissão inválido: valor negativo não é permitido.');
  }
  return bitfield;
}

/**
 * Converte um BigInt de bitfield para sua representação decimal canônica (string).
 *
 * @param {bigint} bitfield Bitfield como BigInt.
 * @returns {string} Representação decimal canônica.
 */
export function toDecimalPermissionBitfield(bitfield) {
  return bitfield.toString();
}

/**
 * Valida e compõe um overwrite de permissões (`allow`/`deny`) no design do provisionamento.
 *
 * Segue o desenho consolidado (§11.1 da especificação):
 *   - `((A0 & M_P5_DENY) | (D0 & M_P5_ALLOW)) == 0n` sem violação de design;
 *   - `A1 = (A0 & ~M_MANAGED) | M_P5_ALLOW` e `D1 = (D0 & ~M_MANAGED) | M_P5_DENY`;
 *   - `A1` contém o design permitido e `D1` contém o design negado.
 *
 * @param {PermissionOverwriteInput} input Entrada com allow e deny em representação decimal canônica.
 * @returns {PermissionComposition} Composição com `ok`, `errorKind`, `error`, `allow` e `deny`.
 */
export function composePermissionOverwrite(input) {
  const { allow, deny } = input;

  /** @type {bigint} */
  let allowBitfield;
  /** @type {bigint} */
  let denyBitfield;

  try {
    allowBitfield = parsePermissionBitfield(allow);
    denyBitfield = parsePermissionBitfield(deny);
  } catch {
    return { ok: false, errorKind: 'invalid_bitfield', error: 'Bitfield de permissão inválido.', allow: ZERO_BITFIELD, deny: ZERO_BITFIELD };
  }

  if ((allowBitfield & denyBitfield) !== 0n) {
    return { ok: false, errorKind: 'allow_deny_collision', error: 'Colisão entre allow e deny: mesmos bits não podem estar em ambos.', allow: allowBitfield, deny: denyBitfield };
  }

  const designViolation = (allowBitfield & M_P5_DENY) | (denyBitfield & M_P5_ALLOW);
  if (designViolation !== 0n) {
    return { ok: false, errorKind: 'p5_conflict', error: 'P5: composição viola o design do #geral (bit bloqueado presente em allow ou bit permitido presente em deny).', allow: allowBitfield, deny: denyBitfield };
  }

  const finalAllow = (allowBitfield & ~M_MANAGED) | M_P5_ALLOW;
  const finalDeny = (denyBitfield & ~M_MANAGED) | M_P5_DENY;

  const designAllowSatisfied = (finalAllow & M_P5_ALLOW) === M_P5_ALLOW;
  const designDenySatisfied = (finalDeny & M_P5_DENY) === M_P5_DENY;
  if (!designAllowSatisfied || !designDenySatisfied) {
    return { ok: false, errorKind: 'p5_conflict', error: 'P5: composição final não satisfaz o design do #geral.', allow: finalAllow, deny: finalDeny };
  }

  return { ok: true, errorKind: null, error: null, allow: finalAllow, deny: finalDeny };
}

// ---------------------------------------------------------------------------
// Planos de overwrites
// ---------------------------------------------------------------------------

/**
 * Plano do POST inicial de um novo `#geral`: `@everyone` deny somente `ViewChannel`;
 * bot Member allow somente `ViewChannel`; sem P5; sem overwrites de cargo do tópico
 * ou moderador. O canal permanece inacessível aos demais sujeitos até o PUT.
 *
 * @param {string} botMemberId ID do Member do bot (User) em overwrite de tipo Member.
 * @returns {GeneralChannelPostPlan}
 */
export function planInitialGeneralChannelPost(botMemberId) {
  const overwrites = [
    {
      subject: '@everyone',
      allow: ZERO_DECIMAL,
      deny: toDecimalPermissionBitfield(PermissionFlagsBits.ViewChannel),
    },
    {
      subject: `member:${botMemberId}`,
      allow: toDecimalPermissionBitfield(PermissionFlagsBits.ViewChannel),
      deny: ZERO_DECIMAL,
    },
  ];
  /** @type {string[]} */
  const omitted = ['topicRole', 'moderator'];

  return { ok: true, overwrites, omitted };
}

/**
 * Plano do PUT do cargo do tópico no `#geral`: allow = design allow (`M_P5_ALLOW`) com
 * bits não administrativos preservados da base; deny = design deny (`M_P5_DENY`) com
 * bits não administrativos preservados da base; validação Cx3/P5.
 *
 * @param {string} roleId ID do cargo do tópico.
 * @param {string} [baseAllow='0'] Bitfield allow base (bits não administrativos preservados).
 * @param {string} [baseDeny='0'] Bitfield deny base (bits não administrativos preservados).
 * @returns {TopicRoleGeneralOverwritePlan}
 */
export function planTopicRoleGeneralOverwrite(roleId, baseAllow = ZERO_DECIMAL, baseDeny = ZERO_DECIMAL) {
  const designAllow = M_P5_ALLOW;
  const designDeny = M_P5_DENY;
  const allowA0 = designAllow | (parsePermissionBitfield(baseAllow) & ~M_MANAGED);
  const denyA0 = designDeny | (parsePermissionBitfield(baseDeny) & ~M_MANAGED);
  const composition = composePermissionOverwrite({
    allow: toDecimalPermissionBitfield(allowA0),
    deny: toDecimalPermissionBitfield(denyA0),
  });

  const overwrite = composition.ok
    ? {
        subject: `role:${roleId}`,
        allow: toDecimalPermissionBitfield(composition.allow),
        deny: toDecimalPermissionBitfield(composition.deny),
      }
    : null;

  return { composition, overwrite };
}

/**
 * Plano do PUT do moderador: allow = design obrigatório (`MODERATOR_ALLOW_EXPECTED` = 68624)
 * com bits não administrados preservados da base; deny = denies preexistentes da base.
 * P5 é verificado pelas permissões efetivas do bot na categoria (sem concessão manual por tópico).
 *
 * Para um overwrite novo, os bitfields iniciais são zero (`baseAllow`/`baseDeny` padrão);
 * para adoção de overwrite existente, os valores são repassados pela camada de estado.
 *
 * @param {string} [baseAllow='0'] Bitfield allow base (bits não administrativos preservados).
 * @param {string} [baseDeny='0'] Bitfield deny base (bits não administrados preservados).
 * @returns {ModeratorOverwritePlan}
 */
export function planModeratorOverwrite(baseAllow = ZERO_DECIMAL, baseDeny = ZERO_DECIMAL) {
  const designAllow = MODERATOR_ALLOW_EXPECTED;

  /** @type {bigint} */
  let allowA0;
  /** @type {bigint} */
  let denyA0;

  try {
    allowA0 = designAllow | (parsePermissionBitfield(baseAllow) & ~M_MANAGED);
    denyA0 = parsePermissionBitfield(baseDeny);
  } catch {
    return {
      composition: { ok: false, errorKind: 'invalid_bitfield', error: 'Bitfield de permissão inválido.', allow: ZERO_BITFIELD, deny: ZERO_BITFIELD },
      overwrite: null,
    };
  }

  /** @type {PermissionErrorKind | null} */
  let errorKind = null;
  /** @type {string | null} */
  let error = null;
  if ((allowA0 & denyA0) !== 0n) {
    errorKind = 'allow_deny_collision';
    error = 'Colisão entre allow e deny: mesmos bits não podem estar em ambos.';
  } else if (((allowA0 & M_P5_DENY) | (denyA0 & M_P5_ALLOW)) !== 0n) {
    errorKind = 'p5_conflict';
    error = 'P5: composição viola o design do provisionamento (bit bloqueado presente em allow ou bit permitido presente em deny).';
  }

  const ok = errorKind === null;
  /** @type {PermissionComposition} */
  const composition = { ok, errorKind, error, allow: allowA0, deny: denyA0 };
  const overwrite = ok
    ? { subject: 'moderator', allow: toDecimalPermissionBitfield(allowA0), deny: toDecimalPermissionBitfield(denyA0) }
    : null;

  return { composition, overwrite };
}

/**
 * Plano da categoria privada de provisionamento: `@everyone` deny somente `ViewChannel`;
 * bot Member allow somente `ViewChannel`; moderador recebe o conjunto P1; cargo do tópico
 * recebe o design allow (`M_P5_ALLOW`); sem bloqueio P5 aplicado na categoria.
 * A verificação de P5 usa permissões efetivas do bot na categoria. O acesso do cargo do tópico não carrega bloqueio P5:
 * o bloqueio aplicado posteriormente no canal filho é decisão do provisionamento do tópico.
 *
 * @param {string} topicRoleId ID do cargo do tópico.
 * @param {string} botMemberId ID do Member do bot (User) em overwrite de tipo Member.
 * @returns {PrivateCategoryPlan}
 */
export function planPrivateCategoryOverwrites(topicRoleId, botMemberId) {
  const overwrites = [
    {
      subject: '@everyone',
      allow: ZERO_DECIMAL,
      deny: toDecimalPermissionBitfield(PermissionFlagsBits.ViewChannel),
    },
    {
      subject: `member:${botMemberId}`,
      allow: toDecimalPermissionBitfield(PermissionFlagsBits.ViewChannel),
      deny: ZERO_DECIMAL,
    },
    {
      subject: 'moderator',
      allow: toDecimalPermissionBitfield(MODERATOR_ALLOW_EXPECTED),
      deny: ZERO_DECIMAL,
    },
    {
      subject: `role:${topicRoleId}`,
      allow: toDecimalPermissionBitfield(M_P5_ALLOW),
      deny: ZERO_DECIMAL,
    },
  ];

  return { ok: true, overwrites, p5Applied: false, manualP5GrantPending: false };
}

// ---------------------------------------------------------------------------
// Verificação de conflitos
// ---------------------------------------------------------------------------

/**
 * Detecta overwrites que reabilitam bits bloqueados pelo P5 (`AttachFiles`, `EmbedLinks`,
 * `SendVoiceMessages`), ou que violem o design do allow, para membros do cargo do tópico.
 *
 * Subjects identificáveis e tipados: `@everyone`, `role:<id>` (cargos) e `member:<id>` (Member).
 * O overwrite do cargo do tópico é localizado por `topicRoleId` e deve satisfazer o design do
 * PUT do tópico no `#geral`: `allow` com os três bits de design (`M_P5_ALLOW`) e sem bit bloqueado;
 * `deny` com os três bits bloqueados (`M_P5_DENY`).
 *
 * O overwrite de `@everyone` não é tratado como equivalente ao do cargo do tópico: o deny de
 * `ViewChannel` (privacidade) é esperado e não é classificado como conflito P5.
 *
 * Subjects desconhecidos, IDs duplicados ou overwrite ausente não são assumidos: bloqueiam a
 * verificação (nunca aprovar por presunção).
 *
 * @param {PermissionOverwrite[]} overwrites Overwrites candidatas à verificação.
 * @param {string | null} [topicRoleId] ID do cargo do tópico; quando informado, localiza o overwrite `role:<topicRoleId>`.
 * @returns {OverwriteConflictCheck} Resultado com `ok` e lista de `conflicts`.
 */
export function checkOverwriteConflicts(overwrites, topicRoleId = null) {
  const conflicts = [];
  const topicSubject = topicRoleId === null ? null : `role:${topicRoleId}`;

  /** @type {PermissionOverwrite[]} */
  const topicOverwrites = [];

  /** @type {Set<string>} */
  const seenRoleIds = new Set();

  for (const overwrite of overwrites) {
    const bits = parseOverwriteBitfields(overwrite);

    if (isEveryoneSubject(overwrite.subject)) {
      if (bits === null) {
        conflicts.push(overwrite);
        continue;
      }
      if ((bits.allow & M_P5_DENY) !== 0n) {
        conflicts.push(overwrite);
      }
      continue;
    }

    const isModerator = overwrite.subject === 'moderator';
    if (!isEveryoneSubject(overwrite.subject) && !isRoleSubject(overwrite.subject) && !isMemberSubject(overwrite.subject) && !isModerator) {
      conflicts.push(overwrite);
      continue;
    }

    if (isRoleSubject(overwrite.subject)) {
      const roleId = overwrite.subject.slice('role:'.length);
      if (seenRoleIds.has(roleId)) {
        conflicts.push(overwrite);
      }
      seenRoleIds.add(roleId);
      if (topicSubject === overwrite.subject) {
        topicOverwrites.push(overwrite);
      }
    }

    if (bits === null) {
      conflicts.push(overwrite);
      continue;
    }

    if (topicSubject === overwrite.subject) {
      const designAllowSatisfied = (bits.allow & M_P5_ALLOW) === M_P5_ALLOW;
      const designAllowClean = (bits.allow & M_P5_DENY) === 0n;
      const designDenyClean = (bits.deny & M_P5_ALLOW) === 0n;
      const designDenySatisfied = (bits.deny & M_P5_DENY) === M_P5_DENY;
      if (!designAllowSatisfied || !designAllowClean || !designDenyClean || !designDenySatisfied) {
        conflicts.push(overwrite);
      }
      continue;
    }

    if ((bits.allow & M_P5_DENY) !== 0n) {
      conflicts.push(overwrite);
    }
  }

  if (topicSubject !== null && topicOverwrites.length === 0) {
    conflicts.push({ subject: topicSubject, allow: ZERO_DECIMAL, deny: ZERO_DECIMAL });
  }

  return { ok: conflicts.length === 0, conflicts };
}

// ---------------------------------------------------------------------------
// Planejamento de provisionamento de tópico
// ---------------------------------------------------------------------------

/** Snapshot mínimo para planos; ausência de snapshot não é tratada como vazio por convenção do chamador. @type {ProvisioningSnapshot} */
const EMPTY_SNAPSHOT = Object.freeze({ guildId: '', roles: [], channels: [] });

/**
 * Valida um ID real de recurso Discord.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidDiscordId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Valida um ID real de cargo de tópico para uso no plano.
 * Rejeita ausência, tipo inválido, string vazia/espaços e a referência lógica planejada.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidTopicRoleId(value) {
  return isValidDiscordId(value) && value !== PLANNED_TOPIC_ROLE_REF;
}

/**
 * Valida Snowflake Discord como string decimal positiva canônica.
 * Sem tamanho fixo arbitrário; rejeita não-canônicos, zero, negativos, letras e espaços.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isCanonicalSnowflakeId(value) {
  return typeof value === 'string' && /^(?:[1-9][0-9]*)$/.test(value);
}

/**
 * Planeja o provisionamento de um tópico a partir de um snapshot existente (somente leitura).
 *
 * Estados:
 * - `READY_TO_CREATE`: tópico novo, capacidade válida, pré-condições atendidas; plano de criação.
 * - `READY_TO_ADOPT`: par cargo/categoria existente e válido, sem conflito conhecido; plano de adoção.
 * - `BLOCKED`: tópico inválido, ID ausente/inválido, recurso parcial, divergente, categoria/cargo isolados, capacidade insuficiente ou overwrites indisponíveis.
 * - `NO_OP`: estado já satisfeito, sem operação necessária, quando comprovado.
 *
 * Contrato de `topicRoleId`:
 * - READY_TO_CREATE: opcional; se ausente, usa referência lógica `plannedTopicRole` e templates não materializados.
 * - READY_TO_ADOPT/NO_OP: obrigatório, real e consistente com os recursos existentes.
 *
 * @param {{ topicName: string, snapshot: ProvisioningSnapshot, botMemberId: string, memberRoleId: string, moderatorRoleId: string, topicRoleId?: string | null }} request
 * @returns {TopicProvisioningPlan}
 */
export function planTopicProvisioning(request) {
  const { topicName, snapshot, botMemberId, memberRoleId, moderatorRoleId, topicRoleId } = request ?? {};

  const plan = /** @type {TopicProvisioningPlan} */ ( {
    ok: false,
    state: 'BLOCKED',
    topic: null,
    reason: null,
    needs: [],
    overwrites: [],
    categoryOverwrites: [],
    manualP5GrantPending: false,
  } );

  const normalized = normalizeTopicName(topicName);
  if (!normalized.ok) {
    return { ...plan, reason: `topico_invalido:${normalized.reason}` };
  }

  const topicRoleIdProvided = topicRoleId !== undefined && topicRoleId !== null;
  if (topicRoleIdProvided && !isValidTopicRoleId(topicRoleId)) {
    return { ...plan, reason: 'topic_role_id_invalido' };
  }
  const hasRealTopicRoleId = topicRoleIdProvided && isValidTopicRoleId(topicRoleId);

  const provisioningSnapshot = snapshot ?? EMPTY_SNAPSHOT;
  const identification = findValidTopics(provisioningSnapshot, { memberRoleId, moderatorRoleId });
  const existing = identification.topics.find((t) => t.name === normalized.name) ?? null;

  if (!existing) {
    const nameIssues = identification.issues.filter((issue) => issue.name === normalized.name).map((issue) => issue.kind);
    if (nameIssues.length > 0) {
      return { ...plan, reason: `topico_com_issue:${nameIssues.join('|')}` };
    }
  }

  if (existing) {
    const issues = identification.issues.filter((issue) => issue.name === normalized.name).map((issue) => issue.kind);
    const topic = {
      name: existing.name,
      categoryName: existing.categoryName,
      categoryId: existing.categoryId,
      roleId: existing.roleId,
    };
    if (issues.length > 0) {
      return { ...plan, topic, reason: `topico_com_issue:${issues.join('|')}` };
    }
    if (!hasRealTopicRoleId) {
      return { ...plan, topic, reason: 'topic_role_id_ausente' };
    }
    if (topicRoleId !== existing.roleId) {
      return { ...plan, topic, reason: 'topic_role_id_inconsistente' };
    }

    const generalChannel = provisioningSnapshot.channels.find(
      /** @type {(channel: ProvisioningChannel) => boolean} */ ((channel) => channel.parentId === existing.categoryId && channel.name === 'geral'),
    );
    if (generalChannel) {
      if (!isValidDiscordId(existing.categoryId) || !isValidDiscordId(existing.roleId) || !isValidDiscordId(generalChannel.id)) {
        return { ...plan, topic, reason: 'ids_reais_ausentes' };
      }
      if (generalChannel.unknown || generalChannel.unrecognizedType || generalChannel.inconsistent || generalChannel.type !== ChannelType.GuildText) {
        return { ...plan, topic, reason: 'geral_inconsistente' };
      }
      if (!Array.isArray(generalChannel.permissionOverwrites)) {
        return { ...plan, topic, reason: 'geral_overwrites_indisponiveis' };
      }
      const overwriteCheck = checkOverwriteConflicts(generalChannel.permissionOverwrites, existing.roleId);
      if (!overwriteCheck.ok) {
        return { ...plan, topic, reason: 'geral_overwrites_inseguros' };
      }
      return /** @type {TopicProvisioningPlan} */ ({ ok: true, state: 'NO_OP', topic, reason: null, needs: [], overwrites: [], categoryOverwrites: [], manualP5GrantPending: false });
    }

    const topicPut = planTopicRoleGeneralOverwrite(existing.roleId);
    const moderatorPut = planModeratorOverwrite('0', '0');
    const overwrites = [
      ...(topicPut.overwrite ? [topicPut.overwrite] : []),
      ...(moderatorPut.overwrite ? [moderatorPut.overwrite] : []),
    ];
    const categoryPlan = planPrivateCategoryOverwrites(existing.roleId, botMemberId);
    return /** @type {TopicProvisioningPlan} */ ({
      ok: true,
      state: 'READY_TO_ADOPT',
      topic,
      reason: null,
      needs: ['verify_p5', 'adopt_overwrites'],
      overwrites,
      categoryOverwrites: categoryPlan.overwrites,
      manualP5GrantPending: false,
    });
  }

  const isolatedCargo = provisioningSnapshot.roles.some(
    /** @type {(role: ProvisioningRole) => boolean} */ ((role) => role.name === normalized.name && !role.managed && role.permissionsBitfield === 0n && role.editable),
  );
  if (isolatedCargo) {
    return { ...plan, reason: 'cargo_isolado' };
  }

  const isolatedCategory = provisioningSnapshot.channels.some(
    /** @type {(channel: ProvisioningChannel) => boolean} */ ((channel) => channel.type === ChannelType.GuildCategory && channel.name === normalized.name.toUpperCase()),
  );
  if (isolatedCategory) {
    return { ...plan, reason: 'categoria_isolada' };
  }

  const capacity = checkTopicCapacity(provisioningSnapshot);
  if (!capacity.ok) {
    return { ...plan, reason: `capacidade_indisponivel:${capacity.blockedBy.join('|')}` };
  }

  const plannedRoleRef = PLANNED_TOPIC_ROLE_REF;
  const topic = {
    name: normalized.name,
    categoryName: normalized.name.toUpperCase(),
    categoryId: null,
    roleId: hasRealTopicRoleId ? /** @type {string} */ (topicRoleId) : null,
    ...(!hasRealTopicRoleId ? { roleRef: plannedRoleRef } : {}),
  };
  const postPlan = planInitialGeneralChannelPost(botMemberId);
  const topicOverwriteSubjectId = hasRealTopicRoleId ? /** @type {string} */ (topicRoleId) : plannedRoleRef;
  const topicPut = planTopicRoleGeneralOverwrite(topicOverwriteSubjectId);
  const moderatorPut = planModeratorOverwrite('0', '0');
  const topicOverwrite = topicPut.overwrite
    ? { ...topicPut.overwrite, ...(hasRealTopicRoleId ? {} : { template: true }) }
    : null;
  const overwrites = [
    ...postPlan.overwrites,
    ...(topicOverwrite ? [topicOverwrite] : []),
    ...(moderatorPut.overwrite ? [moderatorPut.overwrite] : []),
  ];
  const categoryPlan = planPrivateCategoryOverwrites(topicOverwriteSubjectId, botMemberId);
  const categoryOverwrites = categoryPlan.overwrites.map((overwrite) => (
    !hasRealTopicRoleId && overwrite.subject === `role:${plannedRoleRef}`
      ? { ...overwrite, template: true }
      : { ...overwrite }
  ));
  const needs = [
    'create_topic_role',
    'create_private_category',
    'create_general_channel',
    'topic_overwrite_put',
    'moderator_overwrite_put',
    'post_verifications',
  ];

  return /** @type {TopicProvisioningPlan} */ ({
    ok: true,
    state: 'READY_TO_CREATE',
    topic,
    reason: null,
    needs,
    overwrites,
    categoryOverwrites,
    manualP5GrantPending: false,
  });
}

/**
 * Vincula o ID real do cargo de tópico a um plano READY_TO_CREATE previamente produzido.
 * Não executa REST. Valida ID, substitui somente a referência lógica planejada,
 * gera overwrites tipados para o cargo correto e preserva Cx3/P5.
 *
 * @param {TopicProvisioningPlan} plan
 * @param {string} topicRoleId
 * @returns {TopicProvisioningPlan}
 */
export function bindTopicRoleId(plan, topicRoleId) {
  if (!plan || plan.state !== 'READY_TO_CREATE') {
    throw new Error('A vinculação só é suportada para planos READY_TO_CREATE.');
  }
  if (!plan.topic || plan.topic.roleRef !== PLANNED_TOPIC_ROLE_REF || plan.topic.roleId !== null) {
    throw new Error('Vinculação duplicada ou plano sem referência lógica planejada.');
  }
  if (!isCanonicalSnowflakeId(topicRoleId) || topicRoleId === PLANNED_TOPIC_ROLE_REF) {
    throw new Error('ID de cargo de tópico inválido para vinculação.');
  }

  const logicalSubject = `role:${PLANNED_TOPIC_ROLE_REF}`;
  const realSubject = `role:${topicRoleId}`;
  let replaced = 0;
  /**
   * @param {PermissionOverwrite} overwrite
   * @returns {PermissionOverwrite}
   */
  const bindOverwrite = (overwrite) => {
    if (overwrite.subject === logicalSubject) {
      replaced += 1;
      return {
        subject: realSubject,
        allow: overwrite.allow,
        deny: overwrite.deny,
      };
    }
    return { ...overwrite };
  };

  const overwrites = plan.overwrites.map(bindOverwrite);
  const categoryOverwrites = Array.isArray(plan.categoryOverwrites) ? plan.categoryOverwrites.map(bindOverwrite) : [];
  if (replaced === 0) {
    throw new Error('Plano sem template de cargo planejado para vincular.');
  }
  const hasLogicalRef = [...overwrites, ...categoryOverwrites].some((overwrite) => overwrite.subject === logicalSubject);
  if (hasLogicalRef) {
    throw new Error('Referência lógica remanescente após vinculação.');
  }

  const topicRest = { ...plan.topic };
  delete topicRest.roleRef;
  return {
    ...plan,
    topic: {
      ...topicRest,
      roleId: topicRoleId,
    },
    overwrites,
    categoryOverwrites,
  };
}
