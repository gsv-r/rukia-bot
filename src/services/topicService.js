import { ChannelFlags, ChannelType, Routes } from 'discord.js';

/** @import { RouteLike } from 'discord.js' */

/**
 * Serviço de identidade, validação e capacidade dos tópicos (Etapa 3A).
 *
 * Tudo aqui é somente leitura: nada cria, edita, renomeia, exclui cargos ou
 * canais, nem altera permissões. O Discord é a fonte da verdade; a entrada é
 * um snapshot imutável obtido com `fetchGuildSnapshot`.
 */

// ---------------------------------------------------------------------------
// Tipos (JSDoc)
// ---------------------------------------------------------------------------

/**
 * @typedef {'empty' | 'too_short' | 'too_long' | 'invalid_chars' | 'reserved'} TopicNameRejectReason
 */

/**
 * @typedef {{ ok: true, name: string } | { ok: false, reason: TopicNameRejectReason }} TopicNameResult
 */

/**
 * Cópia somente de leitura dos dados de um cargo usados na identificação.
 *
 * @typedef {Object} SnapshotRole
 * @property {string} id ID do cargo.
 * @property {string} name Nome exato do cargo no Discord.
 * @property {boolean} managed Cargo gerenciado pelo Discord ou por integração externa.
 * @property {boolean} editable `role.editable` do discord.js: editável pelo bot.
 * @property {bigint} permissionsBitfield `role.permissions.bitfield`; 0n = nenhuma permissão.
 */

/**
 * Cópia somente de leitura dos dados de um canal usados na identificação e na capacidade.
 * Consolida HTTP + cache + Gateway; nunca inventa `type`/`parentId`.
 *
 * @typedef {Object} SnapshotChannel
 * @property {string} id ID do canal (real; `id`,`type`,`parentId` não são obfuscados).
 * @property {string | null} name Nome exato, ou null se obfuscado/desconhecido; não se confia nele. Obfuscado = "___hidden___".
 * @property {number | null} type `ChannelType` do discord.js, ou null se desconhecido; NÃO inventa tipo.
 * @property {string | null} parentId ID da categoria-pai, ou null; NÃO inventa `parentId`.
 * @property {number | null} position Posição de ordenação, quando disponível; null se desconhecida.
 * @property {boolean} obfuscated Flag oficial `CHANNEL_OBFUSCATED` (`ChannelFlags.ChannelObfuscated`, `1<<17`); não pelo nome.
 * @property {boolean} unknown Metadados insuficientes: tipo ausente/não determinável; recurso preservado sem inventar tipo.
 * @property {boolean} unrecognizedType Tipo numǸrico presente, mas nǜo reconhecido pelo enum ChannelType da versǜo instalada do discord.js.
 * @property {boolean} inconsistent Só no cache, não no HTTP e NÃO obfuscado: inconsistência; não forma tópico; conta capacidade conservadora.
 * @property {'rest' | 'cache' | 'both' | 'unknown'} source Origem comprovável do canal no snapshot: `rest` = registro encontrado na resposta REST; `cache` = registro encontrado no cache do discord.js; `both` = registro encontrado nas duas fontes; `unknown` = origem indeterminável. A presença no cache não comprova, isoladamente, recebimento pelo Gateway.
 */

/**
 * Snapshot somente de leitura dos cargos e canais de um servidor.
 *
 * @typedef {Object} GuildSnapshot
 * @property {string} guildId ID do servidor.
 * @property {SnapshotRole[]} roles Todos os cargos, incluindo o cargo everyone.
 * @property {SnapshotChannel[]} channels Todos os canais não-thread, incluindo categorias.
 */

/**
 * Fonte mínima para montar o snapshot. Um `Guild` do discord.js satisfaz esta forma.
 *
 * @typedef {Object} RoleSource
 * @property {string} id
 * @property {string} name
 * @property {boolean} managed
 * @property {boolean} editable
 * @property {{ bitfield: bigint }} permissions
 */

/**
 * @typedef {Object} ChannelSource
 * @property {string} id
 * @property {string | null} name
 * @property {number | null} type
 * @property {string | null} parentId
 * @property {number | null} [position] Posição de ordenação.
 * @property {number | { has: (bit: number) => boolean, bitfield?: number } | null} [flags] `ChannelFlagsBitField`; API `flags`.
 * @property {string | null} [parent_id] API REST bruta; `parentId` = `parent_id`. (cache discord.js usa `parentId`.)
 */

/**
 * @typedef {Object} GuildSnapshotSource
 * @property {string} id
 * @property {{ fetch: (id?: undefined, options?: { cache?: boolean, force?: boolean }) => Promise<{ values: () => Iterable<RoleSource> }> }} roles
 * @property {{ cache?: Iterable<[string, ChannelSource]> }} channels
 * @property {{ rest: { get: (route: RouteLike) => Promise<unknown> } }} client Cliente do discord.js; canais via REST bruto `guild.client.rest.get(Routes.guildChannels(...))`.
 */

/**
 * @typedef {Object} TopicIdentityOptions
 * @property {string} memberRoleId ID do cargo-base `membro` (MEMBER_ROLE_ID).
 * @property {string} moderatorRoleId ID do cargo-base `moderador` (MODERATOR_ROLE_ID).
 */

/**
 * Tópico válido: categoria UPPERCASE + cargo lowercase, exatamente um de cada.
 *
 * @typedef {Object} ValidTopic
 * @property {string} name Nome normalizado do tópico (n).
 * @property {string} categoryName Nome da categoria (n.toUpperCase()).
 * @property {string} categoryId ID da categoria.
 * @property {string} roleId ID do cargo.
 */

/**
 * @typedef {'orphan_category' | 'duplicate_category' | 'duplicate_role' | 'role_managed' | 'role_permissions' | 'role_not_editable' | 'role_excluded' | 'not_a_pair'} TopicIssueKind
 */

/**
 * Diagnóstico somente leitura para registro em log pela integração futura.
 *
 * @typedef {Object} TopicIssue
 * @property {TopicIssueKind} kind Categoria do problema.
 * @property {string} name Nome candidato do tópico (nome normalizado), quando derivável.
 * @property {string[]} ids IDs dos recursos envolvidos, ordenados.
 * @property {string} detail Descrição em português para log.
 */

/**
 * @typedef {Object} TopicIdentification
 * @property {ValidTopic[]} topics Tópicos válidos, ordenados por nome.
 * @property {TopicIssue[]} issues Diagnósticos, ordenados deterministicamente.
 */

/**
 * @typedef {Object} CapacityDimension
 * @property {number} current Quantidade atual do recurso no servidor.
 * @property {number} limit Limite do Discord.
 * @property {number} available Quantidade ainda disponível (nunca negativa).
 * @property {number} needed Quantidade que a operação precisa criar.
 * @property {boolean} ok Se cabe dentro do limite.
 * @property {boolean} indeterminate Se a incerteza pode afetar este limite (conservador).
 */

/**
 * @typedef {'roles' | 'categories' | 'channels' | 'channelsInCategory'} CapacityBlockReason
 */

/**
 * Recursos que ainda faltam ser criados. Padrões = criação completa de um novo
 * tópico: 1 cargo + 1 categoria + 1 canal `#geral` (categoria também consome
 * uma vaga global de canal: 2 no total).
 *
 * @typedef {Object} CapacityNeeds
 * @property {number} [roles=1] Cargos a criar.
 * @property {number} [categories=1] Categorias a criar.
 * @property {number} [channels=2] Canais a criar no limite global (categoria + canal interno, ou só o que falta).
 * @property {string | null} [categoryId=null] Categoria já existente que receberá canais novos; ativa o limite por categoria.
 * @property {number | null} [channelsInCategory=null] Canais a criar dentro da categoria existente; padrão 1 quando `categoryId` está definido.
 */

/**
 * @typedef {Object} CapacityResult
 * @property {boolean} ok Se a operação cabe em todos os limites.
 * @property {CapacityDimension} roles
 * @property {CapacityDimension} categories
 * @property {CapacityDimension} channels Limite global de canais (inclui categorias).
 * @property {CapacityDimension & { applies: boolean }} channelsInCategory `applies` false quando não há categoria existente.
 * @property {CapacityBlockReason[]} blockedBy Limites que impedem a operação.
 * @property {number} unknownChannels Canais preservados como desconhecidos (contam no global, não como categoria).
 * @property {number} obfuscatedChannels Canais com `CHANNEL_OBFUSCATED` (contam na capacidade; não formam tópico).
 * @property {boolean} indeterminate Há incerteza que pode afetar algum limite; resultado conservador.
 */

// ---------------------------------------------------------------------------
// Normalização de nomes
// ---------------------------------------------------------------------------

const MIN_TOPIC_NAME_LENGTH = 2;
const MAX_TOPIC_NAME_LENGTH = 32;
const TOPIC_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/u;
const COMBINING_MARKS_PATTERN = /\p{M}/gu;
const WHITESPACE_PATTERN = /\s+/gu;

/** Nomes reservados (S2, E4): colidem com estrutura fixa, cargos-base ou menções. @type {readonly string[]} */
const RESERVED_TOPIC_NAMES = Object.freeze([
  'servidor',
  'experiencia',
  'aprovar',
  'membro',
  'moderador',
  'everyone',
  'here',
]);

/**
 * Normaliza um nome de tópico. Função pura e determinística; nunca lança.
 *
 * Ordem fixa (documentada por testes):
 *   1. remove espaços excedentes nas pontas (trim);
 *   2. converte para minúsculas;
 *   3. decompõe Unicode com NFD;
 *   4. remove marcas diacríticas (\p{M});
 *   5. troca cada sequência de espaços por um único hífen;
 *   6. valida contra ^[a-z0-9]+(-[a-z0-9]+)*$ (rejeita; não remove silenciosamente);
 *   7. exige 2 a 32 caracteres;
 *   8. rejeita nomes reservados.
 *
 * @param {string} rawName Nome digitado pelo membro.
 * @returns {TopicNameResult} `{ ok: true, name }` ou `{ ok: false, reason }`.
 */
export function normalizeTopicName(rawName) {
  if (typeof rawName !== 'string') {
    return { ok: false, reason: 'empty' };
  }
  const trimmed = rawName.trim();
  const lowered = trimmed.toLowerCase();
  const decomposed = lowered.normalize('NFD');
  const withoutMarks = decomposed.replace(COMBINING_MARKS_PATTERN, '');
  const hyphenated = withoutMarks.replace(WHITESPACE_PATTERN, '-');

  if (hyphenated === '') {
    return { ok: false, reason: 'empty' };
  }
  if (!TOPIC_NAME_PATTERN.test(hyphenated)) {
    return { ok: false, reason: 'invalid_chars' };
  }
  if (hyphenated.length < MIN_TOPIC_NAME_LENGTH) {
    return { ok: false, reason: 'too_short' };
  }
  if (hyphenated.length > MAX_TOPIC_NAME_LENGTH) {
    return { ok: false, reason: 'too_long' };
  }
  if (RESERVED_TOPIC_NAMES.includes(hyphenated)) {
    return { ok: false, reason: 'reserved' };
  }
  return { ok: true, name: hyphenated };
}

// ---------------------------------------------------------------------------
// Leitura do servidor (snapshot somente de leitura)
// ---------------------------------------------------------------------------

/**
 * Obtém um snapshot atual dos cargos e canais. Só leitura; um único ponto de
 * coleta para reutilizar em identificação e capacidade.
 *
 * CANAIS — dados HTTP realmente atualizados + consolidação com Gateway:
 *   NÃO usa `guild.channels.fetch()` (que pode retornar objeto cache existente
 *   sem `_patch`, com `cache:false`, e chama `guild.channels._add`).
 *   Usa diretamente `guild.client.rest.get(Routes.guildChannels(guild.id))`
 *   (`GET /guilds/{id}/channels`, canais não-thread; HTTP omite não-visualizáveis).
 *   NÃO usa `client.channels._add`, `_patch` nem outros internos. Resposta REST
 *   bruta normalizada para `ChannelSource` (`parent_id`→`parentId`). Sem mutação de cache.
 *   Consolida HTTP + `guild.channels.cache` por ID; HTTP bruto tem prioridade;
 *   canal obfuscado só-Gateway conta; canal só-cache não-obfuscado→`inconsistent`.
 *
 * CARGOS — `guild.roles.fetch(undefined, { cache: false })`: `RoleManager.fetch`
 *   no-id usa `Routes.guildRoles`; `CachedManager._add(cache=false)` retorna
 *   clone `_patch`-ed ou novo, sem `cache.set`; não muta `guild.roles.cache`.
 *   Identidade dos cargos inalterada; não modifica cargos reais.
 *
 * @param {GuildSnapshotSource} guild Servidor (um `Guild` do discord.js satisfaz).
 * @returns {Promise<GuildSnapshot>} Snapshot somente de leitura.
 */
export async function fetchGuildSnapshot(guild) {
  // Cópia do cache ANTES de qualquer leitura; nunca modificamos `guild.channels.cache`.
  const cachedChannels = snapshotCacheChannels(guild.channels.cache ?? []);

  const [roleIterable, rawHttpChannels] = await Promise.all([
    guild.roles.fetch(undefined, { cache: false }),
    // REST bruto, sem discord.js _add/_patch/cache. Canais via Routes.guildChannels.
    guild.client.rest.get(Routes.guildChannels(guild.id)),
  ]);

  /** @type {SnapshotRole[]} */
  const roles = [];
  for (const role of roleIterable.values()) {
    roles.push({
      id: role.id,
      name: role.name,
      managed: role.managed,
      editable: role.editable,
      permissionsBitfield: role.permissions.bitfield,
    });
  }

  /** @type {Map<string, ChannelSource>} */
  const httpById = new Map();
  for (const raw of rawChannelList(rawHttpChannels)) {
    const normalized = normalizeRawChannel(raw);
    if (normalized !== null) {
      httpById.set(normalized.id, normalized);
    }
  }

  /** @type {string[]} */
  const ids = [];
  const seenIds = new Set();
  /**
   * @param {string} id
   * @returns {void}
   */
  const addId = (id) => {
    if (!seenIds.has(id)) {
      seenIds.add(id);
      ids.push(id);
    }
  };
  for (const id of httpById.keys()) addId(id);
  for (const id of cachedChannels.keys()) addId(id);

  /** @type {SnapshotChannel[]} */
  const channels = [];
  for (const id of ids) {
    const httpRaw = httpById.get(id) ?? null;
    const cacheRaw = cachedChannels.get(id) ?? null;
    const merged = mergeChannel(id, httpRaw, cacheRaw, httpById.has(id));
    if (isThreadType(merged.type)) {
      continue; // threads não contam.
    }
    channels.push(merged);
  }

  roles.sort(compareById);
  channels.sort(compareById);

  return { guildId: guild.id, roles, channels };
}

/**
 * @param {unknown} value
 * @returns {unknown[]}
 */
function rawChannelList(value) {
  if (Array.isArray(value)) {
    return value;
  }
  return [];
}

/**
 * Normaliza objeto REST bruto para `ChannelSource`, considerando `parent_id`. Sem inventar metadados.
 *
 * @param {unknown} raw
 * @returns {ChannelSource | null}
 */
function normalizeRawChannel(raw) {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const record = /** @type {Record<string, unknown>} */ (raw);
  const id = typeof record.id === 'string' ? record.id : null;
  if (id === null) {
    return null;
  }
  const parentId = readOptionalString(record.parent_id) ?? readOptionalString(record.parentId) ?? null;
  /** @type {ChannelSource['flags']} */
  const flags = readChannelFlags(record.flags);
  return {
    id,
    name: typeof record.name === 'string' ? record.name : null,
    type: typeof record.type === 'number' ? record.type : null,
    parentId,
    position: typeof record.position === 'number' && Number.isFinite(record.position) ? record.position : null,
    parent_id: readOptionalString(record.parent_id),
    flags,
  };
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function readOptionalString(value) {
  return typeof value === 'string' ? value : null;
}

/**
 * @param {unknown} flags
 * @returns {ChannelSource['flags']}
 */
function readChannelFlags(flags) {
  if (typeof flags === 'number') return flags;
  if (flags !== null && typeof flags === 'object') {
    const f = /** @type {{ bitfield?: unknown }} */ (flags);
    if (typeof f.bitfield === 'number') return f.bitfield; // ChannelFlagsBitField-like
  }
  return null;
}

/**
 * Snapshot imutável dos canais do cache, sem mutar; ignora threads; filtra nulos.
 *
 * @param {Iterable<[string, ChannelSource]>} cache
 * @returns {Map<string, ChannelSource>}
 */
function snapshotCacheChannels(cache) {
  /** @type {Map<string, ChannelSource>} */
  const map = new Map();
  for (const entry of cache) {
    const id = typeof entry[0] === 'string' ? entry[0] : null;
    const channel = entry[1];
    if (id === null || channel === null || channel === undefined) {
      continue;
    }
    if (isThreadType(typeof channel.type === 'number' ? channel.type : null)) {
      continue;
    }
    map.set(id, channel);
  }
  return map;
}

/**
 * Mescla entrada HTTP (bruta normalizada) com o cache, sem inventar metadados.
 * HTTP bruto tem prioridade quando o canal está presente; senão cache (Gateway).
 * Canal só-cache NÃO-obfuscado e ausente no HTTP → `inconsistent` (não forma
 * tópico; conta capacidade conservadora). Canal obfuscado só-Gateway preservado.
 *
 * @param {string} id ID real.
 * @param {ChannelSource | null} httpRaw HTTP normalizado (null se ausente).
 * @param {ChannelSource | null} cacheRaw Canal no cache (Gateway), se houver.
 * @param {boolean} [httpPresent=false] Há entrada HTTP para este id.
 * @returns {SnapshotChannel}
 */
function mergeChannel(id, httpRaw, cacheRaw, httpPresent = false) {
  const http = httpRaw === null || httpRaw === undefined ? null : httpRaw;
  const cache = cacheRaw === null || cacheRaw === undefined ? null : cacheRaw;
  const chosen = http ?? cache ?? null;
  const source = http && cache ? 'both' : http ? 'rest' : cache ? 'cache' : 'unknown';

  if (chosen === null) {
    // sem metadados suficientes: recurso preservado como desconhecido; não inventa tipo/categoria.
    return {
      id,
      name: null,
      type: null,
      parentId: null,
      position: null,
      obfuscated: false,
      unknown: true,
      unrecognizedType: false,
      inconsistent: !httpPresent,
      source,
    };
  }

  const type = typeof chosen.type === 'number' ? chosen.type : null;
  const name = typeof chosen.name === 'string' ? chosen.name : null;
  const parentId =
    typeof chosen.parentId === 'string' ? chosen.parentId : typeof chosen.parent_id === 'string' ? chosen.parent_id : null;
  const position = typeof chosen.position === 'number' && Number.isFinite(chosen.position) ? chosen.position : null;
  const obfuscated = isObfuscated(chosen);
  const unrecognizedType = type !== null && ChannelType[type] === undefined;
  const chosenIsHttp = http !== null;
  // só-cache + não-obfuscado + ausente no HTTP => inconsistência (não confiável p/ tópico; conta capacidade).
  const inconsistent = !chosenIsHttp && !httpPresent && !obfuscated;

  return {
    id,
    name,
    type,
    parentId,
    position,
    obfuscated,
    unknown: type === null,
    unrecognizedType,
    inconsistent,
    source,
  };
}

/**
 * Detecta canal obfuscado pela flag oficial `CHANNEL_OBFUSCATED`, nunca pelo nome.
 *
 * @param {ChannelSource} channel
 * @returns {boolean}
 */
function isObfuscated(channel) {
  const flags = channel.flags;
  if (flags === null || flags === undefined) return false;
  if (typeof flags === 'number') return (flags & CHANNEL_OBFUSCATED_FLAG) !== 0;
  if (typeof flags.has === 'function' && flags.has(CHANNEL_OBFUSCATED_FLAG)) return true;
  if (typeof flags.bitfield === 'number') return (flags.bitfield & CHANNEL_OBFUSCATED_FLAG) !== 0;
  return false;
}

/**
 * @param {number | null} type
 * @returns {boolean}
 */
function isThreadType(type) {
  return type === ChannelType.AnnouncementThread || type === ChannelType.PublicThread || type === ChannelType.PrivateThread;
}

/** Flag oficial `CHANNEL_OBFUSCATED` (1 << 17), verificada na versão instalada de discord.js. */
const CHANNEL_OBFUSCATED_FLAG = ChannelFlags.ChannelObfuscated;

/**
 * @param {{ id: string }} a
 * @param {{ id: string }} b
 * @returns {number}
 */
function compareById(a, b) {
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

// ---------------------------------------------------------------------------
// Identificação de tópicos válidos
// ---------------------------------------------------------------------------

/** Categoria fixa de infraestrutura do bot. */
const FIXED_CATEGORY_NAME = 'SERVIDOR';

/**
 * @param {SnapshotRole} role
 * @param {GuildSnapshot} snapshot
 * @param {TopicIdentityOptions} options
 * @returns {boolean} Se o cargo é o cargo everyone ou um cargo-base excluído por ID.
 */
function isExcludedRole(role, snapshot, options) {
  return (
    role.id === snapshot.guildId ||
    role.id === options.memberRoleId ||
    role.id === options.moderatorRoleId
  );
}

/**
 * @param {SnapshotRole} role
 * @returns {boolean} Se o cargo pode identificar um tópico (E3 + requisitos 4.1).
 */
function isIdentifiableRole(role) {
  return !role.managed && role.permissionsBitfield === 0n && role.editable;
}

/**
 * @param {SnapshotChannel} channel
 * @returns {boolean} Se é uma categoria que pode representar tópico (não é a infraestrutura SERVIDOR).
 */
function isTopicCategory(channel) {
  return (
    channel.type === ChannelType.GuildCategory &&
    channel.name !== null &&
    channel.name !== FIXED_CATEGORY_NAME &&
    !channel.obfuscated && // canais obfuscados não formam tópico válido
    !channel.unknown && // canais desconhecidos não formam tópico válido
    !channel.inconsistent // só-cache não-obfuscado e ausente no HTTP: inconsistência; não forma tópico
  );
}

/**
 * Nome candidato normalizado a partir de um nome existente no Discord; null se não derivável.
 *
 * @param {string | null} name
 * @returns {string | null}
 */
function looseKey(name) {
  if (name === null) {
    return null;
  }
  const result = normalizeTopicName(name);
  return result.ok ? result.name : null;
}

/**
 * Identifica tópicos válidos no snapshot, sem qualquer escrita no Discord.
 *
 * Um tópico válido exige, para um nome normalizado `n`:
 *   - exatamente uma categoria de nome `n.toUpperCase()` (não `SERVIDOR`);
 *   - exatamente um cargo de nome `n`, não o cargo everyone, não `membro`, não `moderador`
 *     (por ID: MEMBER_ROLE_ID / MODERATOR_ROLE_ID), não gerenciado, sem nenhuma
 *     permissão atribuída, e editável pelo bot (`role.editable`);
 *   - `n` fora da lista de nomes reservados.
 * `#geral` não é exigido. Pares ambíguos não aparecem na lista de tópicos.
 *
 * @param {GuildSnapshot} snapshot Snapshot obtido por `fetchGuildSnapshot`.
 * @param {TopicIdentityOptions} options IDs dos cargos-base.
 * @returns {TopicIdentification} Tópicos válidos + diagnósticos de órfãos, duplicatas e cargos incompatíveis.
 */
export function findValidTopics(snapshot, options) {
  const categories = snapshot.channels.filter(isTopicCategory);

  /** @type {string[]} */
  const keys = [];
  const seen = new Set();

  /**
   * @param {string | null} key
   * @returns {void}
   */
  const addKey = (key) => {
    if (key !== null && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  };

  for (const category of categories) {
    addKey(looseKey(category.name));
  }
  for (const role of snapshot.roles) {
    if (role.id !== snapshot.guildId) {
      addKey(looseKey(role.name));
    }
  }

  /** @type {ValidTopic[]} */
  const topics = [];
  /** @type {TopicIssue[]} */
  const issues = [];

  for (const key of keys) {
    const categoryName = key.toUpperCase();

    const strictCategories = categories.filter((category) => category.name === categoryName);
    const nameExactRoles = snapshot.roles.filter(
      (role) => role.name === key && !isExcludedRole(role, snapshot, options),
    );
    const excludedNameExactRoles = snapshot.roles.filter(
      (role) => role.name === key && isExcludedRole(role, snapshot, options),
    );
    const looseCategories = categories.filter((category) => looseKey(category.name) === key);
    const looseRoles = snapshot.roles.filter(
      (role) => !isExcludedRole(role, snapshot, options) && looseKey(role.name) === key,
    );

    // Diagnósticos por cargo candidato (nome exato `n`, não excluído).
    for (const role of nameExactRoles) {
      if (role.managed) {
        issues.push({
          kind: 'role_managed',
          name: key,
          ids: [role.id],
          detail: `Cargo "${key}" (id=${role.id}) é gerenciado pelo Discord ou por integração externa.`,
        });
      }
      if (role.permissionsBitfield !== 0n) {
        issues.push({
          kind: 'role_permissions',
          name: key,
          ids: [role.id],
          detail: `Cargo "${key}" (id=${role.id}) possui permissões atribuídas.`,
        });
      }
      if (!role.editable) {
        issues.push({
          kind: 'role_not_editable',
          name: key,
          ids: [role.id],
          detail: `Cargo "${key}" (id=${role.id}) não é editável pelo bot (role.editable).`,
        });
      }
    }

    for (const role of excludedNameExactRoles) {
      issues.push({
        kind: 'role_excluded',
        name: key,
        ids: [role.id],
        detail: `Cargo "${key}" (id=${role.id}) é @everyone ou um cargo-base excluído por ID.`,
      });
    }

    if (strictCategories.length > 1) {
      issues.push({
        kind: 'duplicate_category',
        name: key,
        ids: strictCategories.map((category) => category.id).sort(compareStrings),
        detail: `Mais de uma categoria com o identificador "${categoryName}".`,
      });
    }

    if (nameExactRoles.length > 1) {
      issues.push({
        kind: 'duplicate_role',
        name: key,
        ids: nameExactRoles.map((role) => role.id).sort(compareStrings),
        detail: `Mais de um cargo com o identificador "${key}".`,
      });
    }

    const validRoles = nameExactRoles.filter(isIdentifiableRole);
    const hasCategory = strictCategories.length === 1;
    const hasSingleRole = nameExactRoles.length === 1;
    const isValidPair = hasCategory && hasSingleRole && validRoles.length === 1;

    if (isValidPair) {
      const category = strictCategories[0];
      const role = validRoles[0];
      if (category !== undefined && role !== undefined) {
        topics.push({
          name: key,
          categoryName: category.name ?? categoryName,
          categoryId: category.id,
          roleId: role.id,
        });
      }
    }

    // Órfãos: recurso presente sem o par correspondente válido.
    // D7: cargo sem categoria correspondente não gera orphan_role (sem distinção confiável sem BD).
    if (strictCategories.length >= 1 && validRoles.length === 0) {
      issues.push({
        kind: 'orphan_category',
        name: key,
        ids: strictCategories.map((category) => category.id).sort(compareStrings),
        detail: `Categoria "${categoryName}" sem cargo "${key}" válido correspondente.`,
      });
    }

    // Candidatos com identificador próximo que não satisfazem a forma exata do par.
    const looseOnlyCategories = looseCategories.filter((category) => category.name !== categoryName);
    for (const category of looseOnlyCategories) {
      issues.push({
        kind: 'not_a_pair',
        name: key,
        ids: [category.id],
        detail: `Categoria "${category.name}" não tem nome UPPERCASE exato "${categoryName}".`,
      });
    }
    for (const role of looseRoles) {
      if (role.name !== key) {
        issues.push({
          kind: 'not_a_pair',
          name: key,
          ids: [role.id],
          detail: `Cargo "${role.name}" não tem nome lowercase exato "${key}".`,
        });
      }
    }
  }

  topics.sort((a, b) => compareStrings(a.name, b.name));
  issues.sort(compareIssues);

  return { topics, issues };
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareStrings(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * @param {TopicIssue} a
 * @param {TopicIssue} b
 * @returns {number}
 */
function compareIssues(a, b) {
  return (
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.name, b.name) ||
    compareStrings(a.ids.join(','), b.ids.join(','))
  );
}

// ---------------------------------------------------------------------------
// Capacidade dinâmica
// ---------------------------------------------------------------------------

/** Limites de referência da documentação atual do Discord (seção 6 da Etapa 3A). */
const DISCORD_LIMITS = Object.freeze({
  roles: 250,
  categories: 50,
  totalChannels: 500,
  channelsPerCategory: 50,
});

/**
 * @param {number | null | undefined} value
 * @param {number} fallback
 * @returns {number} Inteiro >= 0.
 */
function toCount(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value));
}

/**
 * @param {number} current
 * @param {number} limit
 * @param {number} needed
 * @param {boolean} [indeterminate=false]
 * @returns {CapacityDimension}
 */
function buildDimension(current, limit, needed, indeterminate = false) {
  return {
    current,
    limit,
    available: Math.max(0, limit - current),
    needed,
    ok: current + needed <= limit && !indeterminate,
    indeterminate,
  };
}

/**
 * Verifica se o servidor tem espaço para um novo tópico, considerando o estado
 * atual do snapshot e quantos recursos ainda precisam ser criados.
 *
 * Avalia independentemente: cargos (250), categorias (50), canais totais
 * incluindo categorias (500), e canais dentro de uma categoria já existente
 * (50) quando `categoryId` é informado. Uma criação completa consome 1 cargo +
 * 1 categoria + 1 canal `#geral`, isto é 1 + 2 canais no limite global; a
 * recuperação parcial informa só o que falta. Nada é criado nem modificado;
 * a API do Discord continua sendo a autoridade final.
 *
 * @param {GuildSnapshot} snapshot Snapshot obtido por `fetchGuildSnapshot`.
 * @param {CapacityNeeds} [needs] Recursos ainda a criar; padrões = tópico novo completo.
 * @returns {CapacityResult}
 */
export function checkTopicCapacity(snapshot, needs = {}) {
  const rolesNeeded = toCount(needs.roles, 1);
  const categoriesNeeded = toCount(needs.categories, 1);
  const channelsNeeded = toCount(needs.channels, 2);

  const categoryId = typeof needs.categoryId === 'string' ? needs.categoryId : null;
  const categoryChannelsApplies = categoryId !== null;

  const currentRoles = snapshot.roles.length;
  // canais não-thread já filtrados em fetchGuildSnapshot; unknown conta no global, não como categoria.
  const currentCategories = snapshot.channels.filter(
    (channel) => channel.type === ChannelType.GuildCategory,
  ).length;
  const currentChannels = snapshot.channels.length; // inclui categorias + obfuscados + unknown
  const unknownChannels = snapshot.channels.filter((channel) => channel.unknown).length;
  const obfuscatedChannels = snapshot.channels.filter((channel) => channel.obfuscated).length;
  const inconsistentChannels = snapshot.channels.filter((channel) => channel.inconsistent).length;

  const currentInCategory = categoryChannelsApplies
    ? snapshot.channels.filter((channel) => channel.parentId === categoryId).length
    : 0;

  const channelsInCategoryNeeded =
    needs.channelsInCategory === null || needs.channelsInCategory === undefined
      ? categoryChannelsApplies
        ? 1
        : 0
      : toCount(needs.channelsInCategory, 0);

  // Incerteza conservadora: não declarar capacidade quando pode afetar o limite.
  const channelsUncertain = unknownChannels > 0 || inconsistentChannels > 0;
  const categoriesUncertain = unknownChannels > 0 || inconsistentChannels > 0; // pode ser categoria; não presume, mas não libera vaga
  const insideUncertain = categoryChannelsApplies && (unknownChannels > 0 || inconsistentChannels > 0); // parentId desconhecido pode estar dentro

  const roles = buildDimension(currentRoles, DISCORD_LIMITS.roles, rolesNeeded);
  const categories = buildDimension(currentCategories, DISCORD_LIMITS.categories, categoriesNeeded, categoriesUncertain);
  const channels = buildDimension(currentChannels, DISCORD_LIMITS.totalChannels, channelsNeeded, channelsUncertain);
  const channelsInCategory = {
    ...buildDimension(
      currentInCategory,
      DISCORD_LIMITS.channelsPerCategory,
      channelsInCategoryNeeded,
      insideUncertain,
    ),
    applies: categoryChannelsApplies,
  };

  /** @type {CapacityBlockReason[]} */
  const blockedBy = [];
  if (!roles.ok) blockedBy.push('roles');
  if (!categories.ok) blockedBy.push('categories');
  if (!channels.ok) blockedBy.push('channels');
  if (channelsInCategory.applies && !channelsInCategory.ok) blockedBy.push('channelsInCategory');

  const indeterminate = channelsUncertain || categoriesUncertain || insideUncertain; // inconsistência cache/HTTP conta

  return {
    ok: blockedBy.length === 0 && !indeterminate,
    roles,
    categories,
    channels,
    channelsInCategory,
    blockedBy,
    unknownChannels,
    obfuscatedChannels,
    indeterminate,
  };
}
