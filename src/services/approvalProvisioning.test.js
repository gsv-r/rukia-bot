// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { processApprovalProvisioning } from './approvalProvisioning.js';
import {
  REQUEST_STATUS,
  REQUEST_PHASE,
  REQUEST_MARKER_V1,
  REQUEST_MARKER_V2,
  createInitialCheckpoint,
  buildRequestMessage,
  parseRequestMessage,
} from './requestStore.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';
const USER_ID = '100000000000000010';
const APPROVAL_ID = '200000000000000003';
const EXPERIENCE_ID = '200000000000000002';
const CONFIG = { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };

function makePermissions(bitfield = 0n) {
  return {
    bitfield,
    has(bit) {
      const b = typeof bit === 'bigint' ? bit : BigInt(bit);
      return (this.bitfield & b) === b;
    },
  };
}

function makeOverwrite(id, type, allow, deny) {
  return {
    id,
    type,
    allow: makePermissions(typeof allow === 'bigint' ? allow : BigInt(allow)),
    deny: makePermissions(typeof deny === 'bigint' ? deny : BigInt(deny)),
  };
}

function makeChannel({ id, type, name = 'x', parentId = null, overwrites = [], guild }) {
  const map = new Map(overwrites.map((o) => [o.id, o]));
  const cache = {
    get: (k) => map.get(k),
    values: () => map.values(),
    [Symbol.iterator]: () => map.values(),
  };
  const channel = {
    id,
    type,
    name,
    parentId,
    guildId: guild?.id ?? GUILD_ID,
    guild,
    permissionOverwrites: {
      cache,
      edit: async (userOrRole, options, overwriteOptions = {}) => {
        channel.__edits.push({ userOrRole, options, overwriteOptions });
        const targetId = typeof userOrRole === 'string' ? userOrRole : userOrRole?.id;
        const existing = map.get(targetId);
        let allow = existing ? existing.allow.bitfield : 0n;
        let deny = existing ? existing.deny.bitfield : 0n;
        for (const [perm, value] of Object.entries(options)) {
          const bit = /** @type {any} */ (PermissionFlagsBits)[perm];
          if (typeof bit !== 'bigint') continue;
          if (value === true) { allow |= bit; deny &= ~bit; }
          else if (value === false) { deny |= bit; allow &= ~bit; }
          else if (value === null) { allow &= ~bit; deny &= ~bit; }
        }
        const typeVal = overwriteOptions.type ?? existing?.type ?? OverwriteType.Role;
        map.set(targetId, makeOverwrite(targetId, typeVal, allow, deny));
        return channel;
      },
    },
    permissionsFor: (subject) => {
      const subjectId = typeof subject === 'string' ? subject : subject?.id;
      let base = 0n;
      if (subjectId === guild.members?.me?.id) {
        base = guild.members.me.permissions?.bitfield ?? 0n;
      }
      let allow = base;
      let deny = 0n;
      const everyone = map.get(guild.id);
      if (everyone) {
        allow = (allow & ~everyone.deny.bitfield) | everyone.allow.bitfield;
        deny = (deny & ~everyone.allow.bitfield) | everyone.deny.bitfield;
      }
      const specific = map.get(subjectId);
      if (specific) {
        allow = (allow & ~specific.deny.bitfield) | specific.allow.bitfield;
        deny = (deny & ~specific.allow.bitfield) | specific.deny.bitfield;
      }
      return makePermissions(allow & ~deny);
    },
    __edits: [],
  };
  return channel;
}

function makeCollection(entries = []) {
  const map = new Map(entries.map((e) => [e.id, e]));
  return {
    has: (id) => map.has(id),
    get: (id) => map.get(id),
    keys: () => map.keys(),
    values: () => map.values(),
    [Symbol.iterator]: () => map.values(),
  };
}

function normalizeEmbed(embed) {
  if (embed?.data && embed?.fields) return embed;
  if (embed?.toJSON) {
    const json = embed.toJSON();
    return { data: json, footer: json.footer, fields: json.fields ?? [] };
  }
  if (embed?.data?.footer || embed?.data?.fields) {
    return { data: embed.data, footer: embed.data.footer, fields: embed.data.fields ?? [] };
  }
  return embed;
}

function makeRequestMessageObj({ id = '800000000000000099', record, components = [{ type: 1, components: [] }], channel, editImpl, fetchImpl }) {
  const payload = buildRequestMessage(record);
  const embed = normalizeEmbed(payload.embeds[0]);
  const msg = {
    id,
    author: { id: BOT_ID },
    guildId: channel?.guild?.id ?? GUILD_ID,
    channelId: channel?.id ?? APPROVAL_ID,
    channel,
    embeds: [embed],
    components,
  };
  msg.fetch = fetchImpl ?? (async () => msg);
  msg.edit = editImpl ?? (async (p) => {
    if (p.embeds) msg.embeds = p.embeds.map(normalizeEmbed);
    if (p.components !== undefined) msg.components = p.components;
    return msg;
  });
  return msg;
}

function makeGuild({ withCreate = true, roleCreateImpl, categoryCreateImpl, generalCreateImpl, id = GUILD_ID, everyoneRoleId = id, botMemberId = BOT_ID } = {}) {
  let roleSeq = 300;
  let channelSeq = 400;
  const rolesMap = new Map([
    [everyoneRoleId, { id: everyoneRoleId, name: '@everyone', managed: false, editable: false, permissions: { bitfield: 0n } }],
    [MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID, name: 'membro', managed: false, editable: false, permissions: { bitfield: 0n } }],
    [MOD_ID, { id: MOD_ID, name: 'moderador', managed: false, editable: false, permissions: { bitfield: 0n } }],
  ]);
  const channelsMap = new Map();
  const guild = {
    id,
    __createdRoles: [],
    __createdChannels: [],
    client: { user: { id: botMemberId }, rest: { get: async () => [] } },
    members: {
      me: {
        id: botMemberId,
        permissions: makePermissions(PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels),
        roles: { highest: { comparePositionTo: () => 1 } },
      },
      fetch: async (uid) => (uid === botMemberId ? guild.members.me : null),
    },
    roles: {
      cache: makeCollection([...rolesMap.values()]),
      fetch: async (id) => {
        if (id === undefined) return makeCollection([...rolesMap.values()]);
        return rolesMap.get(id) ?? null;
      },
      create: async (opts) => {
        if (roleCreateImpl) return roleCreateImpl(opts, { rolesMap, nextId: () => String(++roleSeq), guild });
        if (!withCreate) throw new Error('no create');
        const role = { id: String(++roleSeq), name: opts.name, permissions: makePermissions(opts.permissions ?? 0n), managed: false, editable: true };
        rolesMap.set(role.id, role);
        guild.roles.cache = makeCollection([...rolesMap.values()]);
        guild.__createdRoles.push(role);
        return role;
      },
    },
    channels: {
      cache: makeCollection([...channelsMap.values()]),
      fetch: async (id) => {
        if (id === undefined) return new Map(channelsMap);
        return channelsMap.get(id) ?? null;
      },
      create: async (opts) => {
        if (opts.type === ChannelType.GuildCategory && categoryCreateImpl) return categoryCreateImpl(opts, { channelsMap, nextId: () => String(++channelSeq), guild });
        if (opts.type === ChannelType.GuildText && generalCreateImpl) return generalCreateImpl(opts, { channelsMap, nextId: () => String(++channelSeq), guild });
        if (!withCreate) throw new Error('no create');
        const id = String(++channelSeq);
        const overwrites = (opts.permissionOverwrites ?? []).map((ow) => makeOverwrite(ow.id, ow.type ?? OverwriteType.Role, ow.allow ?? 0n, ow.deny ?? 0n));
        const channel = makeChannel({ id, type: opts.type, name: opts.name, parentId: opts.parent ?? null, overwrites, guild });
        if (opts.type === ChannelType.GuildText) {
          channel.messages = { fetch: async () => ({ values: () => [][Symbol.iterator]() }) };
          channel.send = async (payload) => ({ id: String(900000000000000000n + BigInt(guild.__sentMessages.length)), author: { id: BOT_ID }, embeds: payload.embeds ?? [], components: payload.components ?? [], edit: async (p) => ({ embeds: p.embeds ?? [], components: p.components ?? [] }) , ...payload });
        }
        channelsMap.set(id, channel);
        guild.channels.cache = makeCollection([...channelsMap.values()]);
        guild.__createdChannels.push(channel);
        return channel;
      },
    },
    __sentMessages: [],
    __rolesMap: rolesMap,
    __channelsMap: channelsMap,
  };
  return guild;
}

function attachFixedChannels(guild, { approvalMessages = [], experienceMessages = [] } = {}) {
  const category = makeChannel({ id: '200000000000000001', type: ChannelType.GuildCategory, name: 'SERVIDOR', parentId: null, guild });
  const experience = makeChannel({ id: EXPERIENCE_ID, type: ChannelType.GuildText, name: 'sua-experiencia', parentId: category.id, guild });
  experience.messages = { fetch: async () => ({ values: () => experienceMessages[Symbol.iterator]() }) };
  experience.send = async (payload) => {
    const msg = {
      id: String(900000000000000000n + BigInt(experienceMessages.length)),
      author: { id: BOT_ID },
      embeds: payload.embeds ?? [],
      components: payload.components ?? [],
      edit: async (p) => { msg.embeds = p.embeds ?? msg.embeds; msg.components = p.components ?? msg.components; return msg; },
    };
    experienceMessages.push(msg);
    guild.__sentMessages.push(msg);
    return msg;
  };

  const approval = makeChannel({ id: APPROVAL_ID, type: ChannelType.GuildText, name: 'aprovar', parentId: category.id, guild });
  approval.messages = {
    fetch: async ({ before } = {}) => {
      let arr = [...approvalMessages].reverse();
      if (before) { const idx = arr.findIndex((m) => m.id === before); arr = idx >= 0 ? arr.slice(idx + 1) : []; }
      return { values: () => arr.slice(0, 100)[Symbol.iterator]() };
    },
  };
  approval.send = async (payload) => {
    const msg = makeRequestMessageObj({ id: String(800000000000000000n + BigInt(approvalMessages.length)), record: { topic: 'x', requesterId: USER_ID, status: REQUEST_STATUS.PENDING }, channel: approval, components: payload.components ?? [] });
    approvalMessages.push(msg);
    return msg;
  };

  guild.__channelsMap.set(category.id, category);
  guild.__channelsMap.set(experience.id, experience);
  guild.__channelsMap.set(approval.id, approval);
  guild.channels.cache = makeCollection([...guild.__channelsMap.values()]);
  guild.channels.fetch = async (id) => {
    if (id === undefined) return new Map(guild.__channelsMap);
    return guild.__channelsMap.get(id) ?? null;
  };
  return { category, experience, approval, approvalMessages, experienceMessages };
}

function baseRecord(overrides = {}) {
  return {
    version: 'v2',
    marker: REQUEST_MARKER_V2,
    topic: 'valorant',
    requesterId: USER_ID,
    status: REQUEST_STATUS.PENDING,
    moderatorId: null,
    phase: REQUEST_PHASE.AWAIT_APPROVAL,
    checkpoint: createInitialCheckpoint(),
    lastReason: null,
    legacy: false,
    automatable: true,
    adminInterventionRequired: false,
    ...overrides,
  };
}

function context() {
  return { botUserId: BOT_ID, guildId: GUILD_ID, approvalChannelId: APPROVAL_ID };
}

async function runProvisioning(guild, msg, config = CONFIG, moderatorId = MOD_ID) {
  return processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId, logger: { info() {}, warn() {}, error() {} } });
}

test('approvalProvisioning: falha na confirmação pré-escrita impede escrita de cargo', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let roleCreates = 0;
  guild.roles.create = async (opts) => { roleCreates++; return { id: '301', name: opts.name, permissions: opts.permissions }; };
  const record = baseRecord();
  const msg = makeRequestMessageObj({
    record,
    channel: approval,
    fetchImpl: async () => { throw new Error('fetch falhou'); },
  });
  // first parse uses message directly; pre-write confirmation will re-read and fail because fetchImpl throws
  const res = await runProvisioning(guild, msg);
  assert.equal(res.ok, false);
  assert.equal(roleCreates, 0);
  assert.match(res.reason ?? '', /confirmacao_pre_escrita_falhou|registro_invalido|confirm/);
});

test('approvalProvisioning: confirmação pré-escrita acontece antes de cada escrita', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const events = [];
  const origRoleCreate = guild.roles.create.bind(guild.roles);
  guild.roles.create = async (opts) => { events.push('create_role'); return origRoleCreate(opts); };
  const origChannelCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => { events.push(opts.type === ChannelType.GuildCategory ? 'create_category' : 'create_general'); return origChannelCreate(opts); };

  const record = baseRecord();
  let msg;
  msg = makeRequestMessageObj({
    record,
    channel: approval,
    editImpl: async (p) => {
      if (p.embeds) msg.embeds = p.embeds.map(normalizeEmbed);
      if (p.components !== undefined) msg.components = p.components;
      events.push('persist');
      return msg;
    },
    fetchImpl: async () => { events.push('reread'); return msg; },
  });

  const res = await runProvisioning(guild, msg);
  // Deve parar em P5 por permissões efetivas insuficientes (retryável), mas ter feito A1,A2 com confirmações antes
  assert.equal(res.status, 'WAITING_MANUAL_P5');
  // para cada escrita deve existir persist+reread antes do create
  const firstRoleIdx = events.indexOf('create_role');
  const beforeRole = events.slice(0, firstRoleIdx);
  assert.ok(beforeRole.includes('persist'));
  assert.ok(beforeRole.includes('reread'));
  const firstCatIdx = events.indexOf('create_category');
  const betweenRoleAndCat = events.slice(firstRoleIdx + 1, firstCatIdx);
  assert.ok(betweenRoleAndCat.includes('persist'));
  assert.ok(betweenRoleAndCat.includes('reread'));
});

test('approvalProvisioning: falha na persistência pós-escrita impede próxima operação', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let categoryCreates = 0;
  const origChannelCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    if (opts.type === ChannelType.GuildCategory) categoryCreates++;
    return origChannelCreate(opts);
  };
  const record = baseRecord();
  let msg;
  let edits = 0;
  msg = makeRequestMessageObj({
    record,
    channel: approval,
    editImpl: async (p) => {
      edits++;
      if (p.embeds) msg.embeds = p.embeds.map(normalizeEmbed);
      if (p.components !== undefined) msg.components = p.components;
      if (edits === 2) { msg.__failNextReread = true; }
      return msg;
    },
    fetchImpl: async () => {
      if (msg.__failNextReread) {
        msg.__failNextReread = false;
        const bad = makeRequestMessageObj({ record: { ...baseRecord(), lastReason: 'divergente', checkpoint: { ...createInitialCheckpoint(), next: 'blocked' } }, channel: approval });
        return bad;
      }
      return msg;
    },
  });
  const res = await runProvisioning(guild, msg);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'AMBIGUOUS');
  assert.equal(categoryCreates, 0);
});

test('approvalProvisioning: P5 efetivo ausente bloqueia com motivo específico e não executa C1-C3', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const record = baseRecord();
  const msg = makeRequestMessageObj({ record, channel: approval });
  const res = await runProvisioning(guild, msg);
  assert.equal(res.status, 'WAITING_MANUAL_P5');
  assert.equal(res.reason, 'p5_bloqueado');
  assert.ok(Array.isArray(res.errors));
  assert.ok(res.errors.some((e) => e.includes('attach_files') || e.includes('send_voice_messages')));
  // nenhum canal geral criado
  const gerais = guild.__createdChannels.filter((c) => c.type === ChannelType.GuildText && c.name === 'geral');
  assert.equal(gerais.length, 0);
});

test('approvalProvisioning: permissões efetivas do cargo existente permitem prosseguir automaticamente sem intervenção manual por tópico', async () => {
  const guild = makeGuild();
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ManageRoles |
    PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.AttachFiles |
    PermissionFlagsBits.SendVoiceMessages,
  );
  const { approval } = attachFixedChannels(guild);
  const record = baseRecord();
  const msg = makeRequestMessageObj({ record, channel: approval });
  const res = await runProvisioning(guild, msg);
  assert.equal(res.status, 'COMPLETED');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildCategory).length, 1);
  assert.equal(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildText && c.name === 'geral').length, 1);
  const final = parseRequestMessage(msg, context());
  assert.equal(final.ok, true);
  assert.equal(final.record.status, REQUEST_STATUS.APPROVED);
  assert.deepEqual(msg.components, []);
});

test('approvalProvisioning: após correção de permissões efetivas do cargo, retoma e conclui sem repetir A1/A2', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const record = baseRecord();
  const msg = makeRequestMessageObj({ record, channel: approval });
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.status, 'WAITING_MANUAL_P5');
  assert.equal(r1.reason, 'p5_bloqueado');
  const roleCreatesAfterA = guild.__createdRoles.length;
  const catCreatesAfterA = guild.__createdChannels.filter((c) => c.type === ChannelType.GuildCategory).length;
  assert.equal(roleCreatesAfterA, 1);
  assert.equal(catCreatesAfterA, 1);

  // Simula concessão única no cargo existente do bot (sem overwrite manual por categoria)
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ManageRoles |
    PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.AttachFiles |
    PermissionFlagsBits.SendVoiceMessages,
  );

  const r2 = await runProvisioning(guild, msg);
  assert.equal(r2.status, 'COMPLETED');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildCategory).length, 1);
  assert.equal(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildText && c.name === 'geral').length, 1);
  const final = parseRequestMessage(msg, context());
  assert.equal(final.ok, true);
  assert.equal(final.record.status, REQUEST_STATUS.APPROVED);
  assert.deepEqual(msg.components, []);
});

test('approvalProvisioning: falha de confirmação pós-escrita em criação bloqueia como AMBIGUOUS sem duplicar', async () => {
  const steps = ['create_role', 'create_category', 'create_general'];
  for (const interruptAfter of steps) {
    const guild = makeGuild();
    const { approval } = attachFixedChannels(guild);
    const topic = `t-${interruptAfter.slice(7, 12)}`;
    let msg = makeRequestMessageObj({ record: baseRecord({ topic }), channel: approval });

    // Auto-grant P5 when category is created so create_general is reachable
    const origChCreate = guild.channels.create.bind(guild.channels);
    guild.channels.create = async (opts) => {
      const ch = await origChCreate(opts);
      if (opts.type === ChannelType.GuildCategory) {
        await ch.permissionOverwrites.edit(BOT_ID, {
          ViewChannel: true,
          AttachFiles: true,
          EmbedLinks: true,
          SendVoiceMessages: true,
          ManageChannels: true,
          SendMessages: true,
          ReadMessageHistory: true,
        }, { type: OverwriteType.Member });
      }
      return ch;
    };

    const stepMap = { create_role: 'role_created', create_category: 'category_created', create_general: 'general_created' };
    const origEdit = msg.edit.bind(msg);
    msg.edit = async (p) => {
      const res = await origEdit(p);
      const lastReasonField = msg.embeds[0]?.data?.fields?.find((f) => f.name === 'Último motivo');
      const lr = lastReasonField?.value ?? '';
      const cpField = msg.embeds[0]?.data?.fields?.find((f) => f.name === 'Checkpoint')?.value ?? '';
      if (lr.includes('Uma etapa foi concluída') && cpField.includes(`"${stepMap[interruptAfter]}"`)) {
        msg.__failNextReread = true;
      }
      return res;
    };
    const origFetch = msg.fetch.bind(msg);
    msg.fetch = async () => {
      if (msg.__failNextReread) {
        msg.__failNextReread = false;
        return makeRequestMessageObj({ record: baseRecord({ topic, lastReason: 'corrompido', checkpoint: { ...createInitialCheckpoint(), next: 'blocked' } }), channel: approval });
      }
      return origFetch();
    };

    const r1 = await runProvisioning(guild, msg);
    assert.equal(r1.status, 'AMBIGUOUS', `interruptAfter=${interruptAfter} status=${r1.status} reason=${r1.reason}`);
    assert.ok(guild.__createdRoles.length <= 1);
    assert.ok(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildCategory).length <= 1);
    assert.ok(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildText && c.name === 'geral').length <= 1);
  }
});


test('approvalProvisioning: interrupção antes de cada escrita retoma sem repetir confirmadas', async () => {
  const ops = ['create_role','create_category','create_general','put_topic_overwrite','put_moderator_overwrite'];
  for (const interruptOp of ops) {
    const guild = makeGuild();
    const { approval } = attachFixedChannels(guild);
    const topic = ['int0','int1','int2','int3','int4'][ops.indexOf(interruptOp)];
    const origChCreate = guild.channels.create.bind(guild.channels);
    guild.channels.create = async (opts) => {
      const ch = await origChCreate(opts);
      if (opts.type === ChannelType.GuildCategory) {
        await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
      }
      return ch;
    };
    let msg = makeRequestMessageObj({ record: baseRecord({ topic }), channel: approval });
    const expectedCompleted = {
      create_role: [],
      create_category: ['role_created'],
      create_general: ['role_created','category_created','p5_verified'],
      put_topic_overwrite: ['role_created','category_created','p5_verified','general_created'],
      put_moderator_overwrite: ['role_created','category_created','p5_verified','general_created','topic_overwrite_applied'],
    };
    const origEdit = msg.edit.bind(msg);
    msg.edit = async (p) => {
      const res = await origEdit(p);
      const lr = msg.embeds[0]?.data?.fields?.find((f)=>f.name==='Último motivo')?.value ?? '';
      const cpField = msg.embeds[0]?.data?.fields?.find((f)=>f.name==='Checkpoint')?.value ?? '';
      const exp = expectedCompleted[interruptOp] ?? [];
      const hasAll = exp.every((s) => cpField.includes(`"${s}"`));
      const stepMap = { create_role:'role_created', create_category:'category_created', create_general:'general_created', put_topic_overwrite:'topic_overwrite_applied', put_moderator_overwrite:'moderator_overwrite_applied' };
      const notYet = !cpField.includes(`"${stepMap[interruptOp]}"`);
      if (lr.includes('Estou preparando a próxima etapa') && hasAll && notYet) { msg.__failNextFetch = true; }
      return res;
    };
    const origFetch = msg.fetch.bind(msg);
    msg.fetch = async () => { if (msg.__failNextFetch) { msg.__failNextFetch = false; throw new Error('fetch fail'); } return origFetch(); };
    const r1 = await runProvisioning(guild, msg);
    assert.equal(r1.ok, false, `pre ${interruptOp}`);
    msg.fetch = origFetch;
    const r2 = await runProvisioning(guild, msg);
    assert.equal(r2.status, 'COMPLETED', `resume ${interruptOp} got ${r2.status} ${r2.reason}`);
    assert.equal(guild.__createdRoles.length, 1);
    assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildCategory).length, 1);
    assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
  }
});

test('approvalProvisioning: interrupção após cada escrita confirmada retoma sem repetir confirmadas', async () => {
  const ops = ['create_role','create_category','create_general','put_topic_overwrite','put_moderator_overwrite'];
  for (const interruptAfter of ops) {
    const guild = makeGuild();
    const { approval } = attachFixedChannels(guild);
    const topic = ['aft0','aft1','aft2','aft3','aft4'][ops.indexOf(interruptAfter)];
    const origChCreate = guild.channels.create.bind(guild.channels);
    guild.channels.create = async (opts) => {
      const ch = await origChCreate(opts);
      if (opts.type === ChannelType.GuildCategory) {
        await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
      }
      return ch;
    };
    let msg = makeRequestMessageObj({ record: baseRecord({ topic }), channel: approval });
    const origEdit = msg.edit.bind(msg);
    let armed = false;
    const stepMap = { create_role: 'role_created', create_category: 'category_created', create_general: 'general_created', put_topic_overwrite: 'topic_overwrite_applied', put_moderator_overwrite: 'moderator_overwrite_applied' };
    msg.edit = async (p) => {
      if (armed) { armed = false; throw new Error('crash after confirmed'); }
      const res = await origEdit(p);
      const lr = msg.embeds[0]?.data?.fields?.find((f)=>f.name==='Último motivo')?.value ?? '';
      const cpField = msg.embeds[0]?.data?.fields?.find((f)=>f.name==='Checkpoint')?.value ?? '';
      if (lr.includes('Uma etapa foi concluída') && cpField.includes(`"${stepMap[interruptAfter]}"`)) { armed = true; }
      return res;
    };
    await runProvisioning(guild, msg);
    msg.edit = origEdit;
    const r2 = await runProvisioning(guild, msg);
    assert.equal(r2.status, 'COMPLETED', `resume after ${interruptAfter} got ${r2.status} ${r2.reason}`);
    assert.equal(guild.__createdRoles.length, 1);
    assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildCategory).length, 1);
    assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
  }
});

test('approvalProvisioning: reconciliação detecta geral existente sem checkpoint confirmado e bloqueia como AMBIGUOUS', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const role = await guild.roles.create({ name: 'valorant', permissions: 0n });
  const cat = await guild.channels.create({ name: 'Valorant', type: ChannelType.GuildCategory, permissionOverwrites: [] });
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
  await guild.channels.create({ name: 'geral', type: ChannelType.GuildText, parent: cat.id, permissionOverwrites: [] });
  const record = baseRecord({
    phase: REQUEST_PHASE.WAITING_MANUAL_P5,
    checkpoint: { version:1, roleId: role.id, categoryId: cat.id, generalChannelId: null, next: 'verify_manual_p5', completed: ['role_created','category_created'] },
  });
  const msg = makeRequestMessageObj({ record, channel: approval });
  const res = await runProvisioning(guild, msg);
  assert.equal(res.ok, false);
  assert.ok(['AMBIGUOUS','BLOCKED'].includes(res.status));
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
});

test('approvalProvisioning: painel e aprovação final seguem D12', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const events = [];
  let msg = makeRequestMessageObj({ record: baseRecord(), channel: approval });
  msg.edit = async (p) => { if (p.embeds) msg.embeds = p.embeds.map(normalizeEmbed); if (p.components !== undefined) msg.components = p.components; const lr=msg.embeds[0]?.data?.fields?.find(f=>f.name==='Último motivo')?.value??''; events.push(`persist:${lr.slice(0,50)}`); return msg; };
  msg.fetch = async () => { events.push('reread'); return msg; };
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => { const ch = await origChCreate(opts); if (opts.type === ChannelType.GuildCategory) await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member }); return ch; };
  const res = await runProvisioning(guild, msg);
  assert.equal(res.status, 'COMPLETED');
  assert.ok(events.some(e=>e.toLowerCase().includes('garantindo painel') || e.toLowerCase().includes('painel')));
  assert.ok(events.some(e=>e.toLowerCase().includes('painel garantido') || e.toLowerCase().includes('finalizando')));
  const final = parseRequestMessage(msg, context());
  assert.equal(final.record.status, REQUEST_STATUS.APPROVED);
});

test('approvalProvisioning: finalização persiste moderatorId no registro e no embed', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ moderatorId: null }), channel: approval });
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) {
      await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    }
    return ch;
  };
  const res = await runProvisioning(guild, msg, CONFIG, MOD_ID);
  assert.equal(res.status, 'COMPLETED');
  assert.equal(res.record?.moderatorId, MOD_ID);
  const parsed = parseRequestMessage(msg, context());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.record.status, REQUEST_STATUS.APPROVED);
  assert.equal(parsed.record.moderatorId, MOD_ID);
  const moderatorField = msg.embeds[0]?.data?.fields?.find((f) => f.name === 'Moderador');
  assert.equal(moderatorField?.value, `<@${MOD_ID}>`);
});

test('approvalProvisioning: aprovação sem moderador autorizado é bloqueada', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord(), channel: approval });
  const res = await runProvisioning(guild, msg, CONFIG, null);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'BLOCKED');
  assert.equal(res.reason, 'moderador_invalido');
  const res2 = await runProvisioning(guild, msg, CONFIG, 'abc');
  assert.equal(res2.ok, false);
  assert.equal(res2.reason, 'moderador_invalido');
});

test('approvalProvisioning: retomada após P5 registra moderador que conclui aprovação', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const mod2 = '100000000000000099';
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    return ch;
  };
  let msg = makeRequestMessageObj({ record: baseRecord({ moderatorId: null }), channel: approval });
  const r1 = await runProvisioning(guild, msg, CONFIG, MOD_ID);
  assert.equal(r1.status, 'WAITING_MANUAL_P5');
  const parsedWait = parseRequestMessage(msg, context());
  assert.equal(parsedWait.record.status, REQUEST_STATUS.PENDING);
  assert.equal(parsedWait.record.moderatorId, null);

  const cat = guild.__createdChannels.find((c) => c.type === ChannelType.GuildCategory);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
  const r2 = await runProvisioning(guild, msg, CONFIG, mod2);
  assert.equal(r2.status, 'COMPLETED');
  assert.equal(r2.record?.moderatorId, mod2);
  const parsedDone = parseRequestMessage(msg, context());
  assert.equal(parsedDone.record.moderatorId, mod2);
  const moderatorField = msg.embeds[0]?.data?.fields?.find((f) => f.name === 'Moderador');
  assert.equal(moderatorField?.value, `<@${mod2}>`);
});


test('approvalProvisioning: C2/C3 preserva bits não administrados e bloqueia conflito em bits administrados', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'cxtest' }), channel: approval });
  // Auto-grant P5 and inject unmanaged bit on moderator overwrite after general created
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) {
      await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    }
    if (opts.type === ChannelType.GuildText && opts.name === 'geral') {
      // add unmanaged bit (ManageWebhooks) to moderator overwrite before C2/C3 runs
      await ch.permissionOverwrites.edit(MOD_ID, { ManageWebhooks: true }, { type: OverwriteType.Role });
    }
    return ch;
  };
  const res = await runProvisioning(guild, msg);
  assert.equal(res.status, 'COMPLETED');
  const geral = guild.__createdChannels.find(c=>c.type===ChannelType.GuildText && c.name==='geral');
  const modOw = geral.permissionOverwrites.cache.get(MOD_ID);
  assert.ok(modOw);
  assert.equal((modOw.allow.bitfield & PermissionFlagsBits.ManageWebhooks) === PermissionFlagsBits.ManageWebhooks, true);
});

test('approvalProvisioning: conflito em bits administrados do moderador bloqueia sem corrigir automaticamente', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'cxconf' }), channel: approval });
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) {
      await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    }
    if (opts.type === ChannelType.GuildText && opts.name === 'geral') {
      // conflict: ViewChannel in deny for moderator (managed allow expected)
      await ch.permissionOverwrites.edit(MOD_ID, { ViewChannel: false }, { type: OverwriteType.Role });
    }
    return ch;
  };
  const res = await runProvisioning(guild, msg);
  assert.equal(res.ok, false);
  assert.ok(['BLOCKED','AMBIGUOUS'].includes(res.status));
});


test('A2/A5: criação com efeito externo seguido de exceção retorna AMBIGUOUS e retomada não duplica', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'ambcreate' }), channel: approval });
  const origCreate = guild.roles.create.bind(guild.roles);
  let threw = false;
  guild.roles.create = async (opts) => {
    await origCreate(opts);
    threw = true;
    const err = new Error('network');
    err.code = 500;
    throw err;
  };
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 'AMBIGUOUS');
  assert.equal(threw, true);
  assert.equal(guild.__createdRoles.length, 1);
  // Retomada: sem checkpoint confirmado do cargo, planner deve bloquear cargo isolado/conflito; não duplica
  guild.roles.create = origCreate;
  const r2 = await runProvisioning(guild, msg);
  assert.notEqual(r2.status, 'COMPLETED');
  assert.ok(['AMBIGUOUS','BLOCKED','WAITING_MANUAL_P5','NOOP'].includes(r2.status));
  assert.equal(guild.__createdRoles.length, 1);
});

test('A1/A5: falha na confirmação pós-escrita do painel retorna AMBIGUOUS sem avanço inseguro', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'panelamb' }), channel: approval });
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    return ch;
  };
  const origEdit = msg.edit.bind(msg);
  msg.edit = async (p) => {
    const res = await origEdit(p);
    const lr = msg.embeds[0]?.data?.fields?.find((f)=>f.name==='Último motivo')?.value ?? '';
    if (lr.includes('Painel atualizado. Estou finalizando o pedido.')) { msg.__failNextFetch = true; }
    return res;
  };
  const origFetch = msg.fetch.bind(msg);
  msg.fetch = async () => { if (msg.__failNextFetch) { msg.__failNextFetch = false; return makeRequestMessageObj({ record: baseRecord({ topic:'panelamb', lastReason:'corrompido', checkpoint:{...createInitialCheckpoint(), next:'blocked'} }), channel: approval }); } return origFetch(); };
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.status, 'AMBIGUOUS');
  assert.equal(r1.reason, 'confirmacao_pos_painel_falhou');
  const parsed = parseRequestMessage(msg, context());
  assert.notEqual(parsed.record?.status, REQUEST_STATUS.APPROVED);
  // retomada segura: sem avanço inseguro/duplicação
  msg.fetch = origFetch;
  const r2 = await runProvisioning(guild, msg);
  assert.notEqual(r2.status, 'COMPLETED');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildCategory).length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
});

test('A1/A5: falha na confirmação pós-escrita da finalização retorna AMBIGUOUS e não marca concluído sem confirmação', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'finalamb' }), channel: approval });
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    return ch;
  };
  const origEdit = msg.edit.bind(msg);
  msg.edit = async (p) => {
    const res = await origEdit(p);
    const lr = msg.embeds[0]?.data?.fields?.find((f)=>f.name==='Último motivo')?.value ?? '';
    if (lr.includes('Tópico criado! Tudo certo.')) { msg.__failNextFetch = true; }
    return res;
  };
  const origFetch = msg.fetch.bind(msg);
  msg.fetch = async () => { if (msg.__failNextFetch) { msg.__failNextFetch = false; return makeRequestMessageObj({ record: baseRecord({ topic:'finalamb', lastReason:'corrompido', checkpoint:{...createInitialCheckpoint(), next:'blocked'} }), channel: approval }); } return origFetch(); };
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.status, 'AMBIGUOUS');
  assert.equal(r1.reason, 'confirmacao_final_falhou');
  // Retomada: mensagem ficou bloqueada/ambígua; não deve duplicar recursos nem marcar aprovado silenciosamente
  msg.fetch = origFetch;
  const r2 = await runProvisioning(guild, msg);
  assert.notEqual(r2.status, 'COMPLETED');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildCategory).length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
});


test('A3/A5: falha de verificação após PUT retorna AMBIGUOUS e retomada não avança inseguro', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'putamb' }), channel: approval });
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    if (opts.type === ChannelType.GuildText && opts.name === 'geral') {
      const origEdit = ch.permissionOverwrites.edit.bind(ch.permissionOverwrites);
      let tampered = false;
      ch.permissionOverwrites.edit = async (...args) => {
        const r = await origEdit(...args);
        tampered = true;
        return r;
      };
      const origFetch = guild.channels.fetch.bind(guild.channels);
      guild.channels.fetch = async (id) => {
        const fetched = await origFetch(id);
        if (tampered && id === ch.id) {
          const clone = Object.create(fetched);
          const realCache = fetched.permissionOverwrites.cache;
          clone.permissionOverwrites = {
            ...fetched.permissionOverwrites,
            cache: {
              get: (k) => k === guild.__createdRoles[0]?.id ? undefined : realCache.get(k),
              values: () => [...realCache.values()].filter(o=>o.id!==guild.__createdRoles[0]?.id),
              [Symbol.iterator]: function*(){ for (const v of realCache.values()) if (v.id!==guild.__createdRoles[0]?.id) yield v; }
            },
            edit: fetched.permissionOverwrites.edit,
          };
          return clone;
        }
        return fetched;
      };
    }
    return ch;
  };
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 'AMBIGUOUS');
  // retomada: sem avanço inseguro/duplicação
  const r2 = await runProvisioning(guild, msg);
  assert.notEqual(r2.status, 'COMPLETED');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildCategory).length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
});


test('Robustez: ensurePanel ambíguo (send falhou após tentativa) bloqueia como AMBIGUOUS sem avançar', async () => {
  const guild = makeGuild();
  const { approval, experience } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'panelthrow' }), channel: approval });
  const origChCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await origChCreate(opts);
    if (opts.type === ChannelType.GuildCategory) await ch.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true, ManageChannels:true, SendMessages:true, ReadMessageHistory:true }, { type: OverwriteType.Member });
    return ch;
  };
  experience.send = async () => { const e = new Error('timeout'); e.code = 'ETIMEDOUT'; throw e; };
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 'AMBIGUOUS');
  assert.equal(r1.reason, 'panel_ambiguous');
  // retomada: sem avanço inseguro/duplicação de recursos; painel continua ambíguo enquanto send falhar
  const r2 = await runProvisioning(guild, msg);
  assert.notEqual(r2.status, 'COMPLETED');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildCategory).length, 1);
  assert.equal(guild.__createdChannels.filter(c=>c.type===ChannelType.GuildText && c.name==='geral').length, 1);
});

test('Robustez: exceção inesperada no executeProvisioningStep é tratada como AMBIGUOUS (sem avanço inseguro)', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  let msg = makeRequestMessageObj({ record: baseRecord({ topic: 'stepex' }), channel: approval });
  const realMembers = guild.members;
  let membersAccess = 0;
  Object.defineProperty(guild, 'members', {
    configurable: true,
    get() {
      membersAccess++;
      // 1a: reconcileProvisioningState/checkPreconditions, 2a: executeProvisioningStep/checkPreconditions
      if (membersAccess >= 2) throw new Error('boom');
      return realMembers;
    },
  });
  const r1 = await runProvisioning(guild, msg);
  assert.equal(r1.ok, false);
  assert.equal(r1.status, 'AMBIGUOUS');
  assert.equal(r1.reason, 'operacao_excecao_inesperada');
  Object.defineProperty(guild, 'members', { configurable: true, value: realMembers, writable: true });
  const r2 = await runProvisioning(guild, msg);
  assert.notEqual(r2.status, 'COMPLETED');
});

const RECOVERY_TARGET = {
  guildId: '306239487153930251',
  requestMessageId: '1577640275386564649',
  topic: 'teste-moderador-id-20261202',
  roleId: '1577640329283244096',
  categoryId: '1577640338065981580',
  generalChannelId: '1577640347390058586',
};

function makeRecoveryGuild() {
  const guild = makeGuild({ id: RECOVERY_TARGET.guildId, everyoneRoleId: RECOVERY_TARGET.guildId, botMemberId: BOT_ID });
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MEMBER_ROLE_ID, name: 'membro', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
  guild.members.me.roles = { highest: { comparePositionTo: () => 1 } };
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.ManageRoles |
    PermissionFlagsBits.SendMessages |
    PermissionFlagsBits.ReadMessageHistory |
    PermissionFlagsBits.AttachFiles |
    PermissionFlagsBits.EmbedLinks |
    PermissionFlagsBits.SendVoiceMessages
  );
  guild.client = { user: { id: BOT_ID }, rest: { get: async () => [] } };
  return guild;
}

function makeRecoveryChannels(guild) {
  const everyoneId = guild.id;
  const category = makeChannel({
    id: RECOVERY_TARGET.categoryId,
    type: ChannelType.GuildCategory,
    name: 'TESTE-MODERADOR-ID-20261202',
    guild,
    overwrites: [
      makeOverwrite(everyoneId, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
      makeOverwrite(RECOVERY_TARGET.roleId, OverwriteType.Role, 68608n, 0n),
      makeOverwrite(MOD_ID, OverwriteType.Role, 68624n, 0n),
      makeOverwrite(BOT_ID, OverwriteType.Member, 1024n, 0n),
    ],
  });
  const general = makeChannel({
    id: RECOVERY_TARGET.generalChannelId,
    type: ChannelType.GuildText,
    name: 'geral',
    parentId: RECOVERY_TARGET.categoryId,
    guild,
    overwrites: [
      makeOverwrite(everyoneId, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
      makeOverwrite(RECOVERY_TARGET.roleId, OverwriteType.Role, 68608n, 70368744226816n),
      makeOverwrite(MOD_ID, OverwriteType.Role, 68624n, 0n),
      makeOverwrite(BOT_ID, OverwriteType.Member, 1024n, 0n),
    ],
  });
  const server = makeChannel({ id: '200000000000000001', type: ChannelType.GuildCategory, name: 'SERVIDOR', guild });
  const experience = makeChannel({ id: EXPERIENCE_ID, type: ChannelType.GuildText, name: 'sua-experiencia', parentId: server.id, guild });
  const approval = makeChannel({ id: APPROVAL_ID, type: ChannelType.GuildText, name: 'aprovar', parentId: server.id, guild });
  for (const ch of [experience, approval]) {
    const store = new Map();
    ch.messages = {
      fetch: async (opts = {}) => {
        const arr = [...store.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
        const limit = opts.limit ?? 50;
        const before = opts.before;
        let filtered = arr;
        if (before) { const idx = arr.findIndex((m) => m.id === before); filtered = idx >= 0 ? arr.slice(idx + 1) : []; }
        const page = filtered.slice(0, limit);
        return makeCollection(page);
      },
    };
    ch.send = async (payload) => {
      const msg = {
        id: `9${store.size + 1}`.padEnd(18, '0'),
        author: { id: BOT_ID },
        guildId: guild.id,
        channelId: ch.id,
        channel: ch,
        embeds: (payload.embeds ?? []).map(normalizeEmbed),
        components: payload.components ?? [],
      };
      msg.fetch = async () => msg;
      msg.edit = async (p) => { if (p.embeds) msg.embeds = p.embeds.map(normalizeEmbed); if (p.components !== undefined) msg.components = p.components; return msg; };
      store.set(msg.id, msg);
      return msg;
    };
    ch.__messageStore = store;
  }
  const channels = new Map([[server.id, server], [category.id, category], [general.id, general], [experience.id, experience], [approval.id, approval]]);
  guild.channels.cache = makeCollection([...channels.values()]);
  guild.channels.fetch = async (id) => { if (id === undefined) return new Map(channels); return channels.get(id) ?? null; };
  guild.__channelsMap = channels;
  return { server, category, general, experience, approval };
}

function makeRecoveryRecord(overrides = {}) {
  return baseRecord({
    topic: RECOVERY_TARGET.topic,
    status: REQUEST_STATUS.PENDING,
    phase: REQUEST_PHASE.BLOCKED,
    checkpoint: {
      version: 1,
      roleId: RECOVERY_TARGET.roleId,
      categoryId: RECOVERY_TARGET.categoryId,
      generalChannelId: RECOVERY_TARGET.generalChannelId,
      next: 'blocked',
      completed: ['role_created', 'category_created', 'p5_verified', 'general_created', 'topic_overwrite_applied'],
    },
    lastReason: 'Estado ambíguo após operação. Intervenção administrativa necessária.',
    ...overrides,
  });
}

test('admin recovery: pedido-alvo com overwrite correto reutiliza etapa sem PUT e continua até aprovação', async () => {
  const guild = makeRecoveryGuild();
  const { approval, general } = makeRecoveryChannels(guild);
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MEMBER_ROLE_ID, name: 'membro', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
    { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;

  let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(res.status, 'COMPLETED');
  assert.equal(general.__edits.filter((e) => String(e.userOrRole) === MOD_ID).length, 0);
  const parsed = parseRequestMessage(msg, { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.record.status, REQUEST_STATUS.APPROVED);
  assert.equal(parsed.record.moderatorId, MOD_ID);
  assert.ok(parsed.record.checkpoint.completed.includes('moderator_overwrite_applied'));
  assert.ok(parsed.record.checkpoint.completed.includes('panel_ensured'));
});

test('admin recovery: overwrite moderador ausente mantém bloqueado sem corrigir', async () => {
  const guild = makeRecoveryGuild();
  const { approval, general } = makeRecoveryChannels(guild);
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
    { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
  // remove moderator overwrite
  general.permissionOverwrites.cache = makeCollection([...general.permissionOverwrites.cache].filter((o) => o.id !== MOD_ID));
  const origEdit = general.permissionOverwrites.edit;
  let editCalls = 0;
  general.permissionOverwrites.edit = async (...args) => { editCalls++; return origEdit(...args); };

  let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(res.ok, false);
  assert.equal(editCalls, 0);
  const parsed = parseRequestMessage(msg, { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID });
  assert.equal(parsed.record.status, REQUEST_STATUS.PENDING);
  assert.equal(parsed.record.phase, REQUEST_PHASE.BLOCKED);
  assert.ok(!parsed.record.checkpoint.completed.includes('moderator_overwrite_applied'));
});

test('admin recovery: overwrite moderador divergente ou conflito Cx3/P5 mantém bloqueado', async () => {
  const guild = makeRecoveryGuild();
  const { approval, general } = makeRecoveryChannels(guild);
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
    { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
  // divergent moderator overwrite
  const owMap = new Map([...general.permissionOverwrites.cache].map((o) => [o.id, o]));
  owMap.set(MOD_ID, makeOverwrite(MOD_ID, OverwriteType.Role, 0n, 0n));
  general.permissionOverwrites.cache = makeCollection([...owMap.values()]);

  let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(res.ok, false);
  const parsed = parseRequestMessage(msg, { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID });
  assert.equal(parsed.record.phase, REQUEST_PHASE.BLOCKED);
  assert.ok(!parsed.record.checkpoint.completed.includes('moderator_overwrite_applied'));
});

test('admin recovery: recusa pedido não-alvo bloqueado', async () => {
  const guild = makeGuild();
  const { approval } = attachFixedChannels(guild);
  const record = baseRecord({
    topic: 'outro-topico',
    status: REQUEST_STATUS.PENDING,
    phase: REQUEST_PHASE.BLOCKED,
    checkpoint: { version: 1, roleId: '301', categoryId: '401', generalChannelId: '501', next: 'blocked', completed: ['role_created','category_created','p5_verified','general_created','topic_overwrite_applied'] },
    lastReason: 'Estado ambíguo após operação. Intervenção administrativa necessária.',
  });
  let msg = makeRequestMessageObj({ id: '999000000000000001', record, channel: approval });
  const res = await runProvisioning(guild, msg);
  assert.equal(res.ok, false);
  assert.equal(res.status, 'BLOCKED');
  const parsed = parseRequestMessage(msg, context());
  assert.equal(parsed.record.status, REQUEST_STATUS.PENDING);
  assert.ok(!parsed.record.checkpoint.completed.includes('moderator_overwrite_applied'));
});

test('admin recovery: recusa alvo com identidade/IDs/checkpoint divergentes, legado ou mensagem alterada', async () => {
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const ctx = { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID };
  const cases = [
    { name: 'topic', mutate: (r) => ({ ...r, topic: 'outro' }), msgId: RECOVERY_TARGET.requestMessageId },
    { name: 'roleId', mutate: (r) => ({ ...r, checkpoint: { ...r.checkpoint, roleId: '999' } }), msgId: RECOVERY_TARGET.requestMessageId },
    { name: 'completed', mutate: (r) => ({ ...r, checkpoint: { ...r.checkpoint, completed: ['role_created'] } }), msgId: RECOVERY_TARGET.requestMessageId },
    { name: 'legacy', mutate: (r) => ({ ...r, version: 'v1', marker: REQUEST_MARKER_V1, legacy: true }), msgId: RECOVERY_TARGET.requestMessageId },
    { name: 'status', mutate: (r) => ({ ...r, status: REQUEST_STATUS.REJECTED, phase: REQUEST_PHASE.REJECTED }), msgId: RECOVERY_TARGET.requestMessageId },
    { name: 'messageId', mutate: (r) => r, msgId: '999000000000000099' },
  ];
  for (const c of cases) {
    const guild = makeRecoveryGuild();
    const { approval } = makeRecoveryChannels(guild);
    guild.roles.cache = makeCollection([
      { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
      { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
      { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
    ]);
    guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
    let msg;
    if (c.name === 'legacy') {
      msg = {
        id: c.msgId,
        author: { id: BOT_ID },
        guildId: RECOVERY_TARGET.guildId,
        channelId: APPROVAL_ID,
        channel: approval,
        embeds: [{ data: { footer: { text: REQUEST_MARKER_V1 }, fields: [
          { name: 'Tópico', value: RECOVERY_TARGET.topic },
          { name: 'Solicitante', value: `<@${USER_ID}>` },
          { name: 'Status', value: 'PENDENTE' },
          { name: 'Moderador', value: '-' },
        ] }, footer: { text: REQUEST_MARKER_V1 }, fields: [
          { name: 'Tópico', value: RECOVERY_TARGET.topic },
          { name: 'Solicitante', value: `<@${USER_ID}>` },
          { name: 'Status', value: 'PENDENTE' },
          { name: 'Moderador', value: '-' },
        ] }],
        components: [],
        fetch: async () => msg,
        edit: async (p) => { if (p.embeds) msg.embeds = p.embeds.map(normalizeEmbed); if (p.components !== undefined) msg.components = p.components; return msg; },
      };
    } else {
      const rec = c.mutate(makeRecoveryRecord());
      msg = makeRequestMessageObj({ id: c.msgId, record: rec, channel: approval });
    }
    const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
    assert.equal(res.status !== 'COMPLETED', true, c.name);
    const parsed = parseRequestMessage(msg, { ...ctx, approvalChannelId: APPROVAL_ID });
    if (parsed.ok) {
      assert.ok(!parsed.record.checkpoint?.completed?.includes('moderator_overwrite_applied'), c.name);
    }
  }
});

test('admin recovery: falha D12 pré-recuperação não avança checkpoint', async () => {
  const guild = makeRecoveryGuild();
  const { approval } = makeRecoveryChannels(guild);
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
    { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
  let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
  msg.fetch = async () => { throw new Error('fetch falhou'); };
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(res.ok, false);
  // sem confirmação, não deve ter avançado para moderator_overwrite_applied
  const cp = msg.embeds?.[0]?.data?.fields?.find((f) => f.name === 'Checkpoint')?.value ?? '';
  assert.ok(!cp.includes('moderator_overwrite_applied'));
});

test('admin recovery: falha D12 pós-recuperação mantém estado seguro', async () => {
  const guild = makeRecoveryGuild();
  const { approval } = makeRecoveryChannels(guild);
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
    { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
  let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
  let edits = 0;
  const origEdit = msg.edit;
  msg.edit = async (p) => { edits++; if (edits === 2) { await origEdit(p); throw new Error('post falhou'); } return origEdit(p); };
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(res.ok, false);
  // não deve ter finalizado aprovação
  const parsed = parseRequestMessage(msg, { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID });
  assert.notEqual(parsed.record.status, REQUEST_STATUS.APPROVED);
});

test('admin recovery: concorrência em duas tentativas não duplica escrita nem corrompe estado', async () => {
  const guild = makeRecoveryGuild();
  const { approval } = makeRecoveryChannels(guild);
  guild.roles.cache = makeCollection([
    { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
    { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
    { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
  ]);
  guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
  let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const [r1, r2] = await Promise.all([
    processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } }),
    processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } }),
  ]);
  // pelo menos uma deve concluir ou bloquear com segurança; estado final não pode ser corrompido
  const parsed = parseRequestMessage(msg, { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID });
  assert.equal(parsed.ok, true);
  assert.ok([REQUEST_STATUS.PENDING, REQUEST_STATUS.APPROVED].includes(parsed.record.status));
  assert.ok(r1.status === 'COMPLETED' || r2.status === 'COMPLETED' || r1.ok === false || r2.ok === false);
});

test('admin recovery: recursos ausentes ou conflito Cx3 no moderador mantém bloqueado', async () => {
  const config = { guildId: RECOVERY_TARGET.guildId, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };
  const ctx = { botUserId: BOT_ID, guildId: RECOVERY_TARGET.guildId, approvalChannelId: APPROVAL_ID };
  // conflito Cx3: deny contém bit administrado do moderador
  {
    const guild = makeRecoveryGuild();
    const { approval, general } = makeRecoveryChannels(guild);
    guild.roles.cache = makeCollection([
      { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
      { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
      { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
    ]);
    guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
    const owMap = new Map([...general.permissionOverwrites.cache].map((o) => [o.id, o]));
    owMap.set(MOD_ID, makeOverwrite(MOD_ID, OverwriteType.Role, 68624n, 68624n));
    general.permissionOverwrites.cache = makeCollection([...owMap.values()]);
    let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
    const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
    assert.equal(res.ok, false);
    const parsed = parseRequestMessage(msg, ctx);
    assert.ok(!parsed.record.checkpoint.completed.includes('moderator_overwrite_applied'));
  }
  // recurso ausente
  {
    const guild = makeRecoveryGuild();
    const { approval } = makeRecoveryChannels(guild);
    guild.roles.cache = makeCollection([
      { id: guild.id, name: '@everyone', managed: false, permissions: makePermissions(0n) },
      { id: MOD_ID, name: 'moderador', managed: false, permissions: makePermissions(0n) },
      { id: RECOVERY_TARGET.roleId, name: RECOVERY_TARGET.topic, managed: false, permissions: makePermissions(0n) },
    ]);
    guild.roles.fetch = async (id) => guild.roles.cache.get(id) ?? null;
    guild.channels.fetch = async (id) => { if (id === undefined) return new Map(guild.__channelsMap); if (id === RECOVERY_TARGET.generalChannelId) return null; return guild.__channelsMap.get(id) ?? null; };
    let msg = makeRequestMessageObj({ id: RECOVERY_TARGET.requestMessageId, record: makeRecoveryRecord(), channel: approval });
    const res = await processApprovalProvisioning({ guild, config, requestMessage: msg, moderatorId: MOD_ID, logger: { info() {}, warn() {}, error() {} } });
    assert.equal(res.ok, false);
    const parsed = parseRequestMessage(msg, ctx);
    assert.ok(!parsed.record.checkpoint.completed.includes('moderator_overwrite_applied'));
  }
});
