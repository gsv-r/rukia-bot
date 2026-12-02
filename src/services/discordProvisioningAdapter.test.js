// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';

import {
  channelOverwritesToPlanFormat,
  createDiscordProvisioningAdapter,
  executePhaseA,
  executePhaseC,
  getChannelOverwrites,
  verifyManualP5Grant,
} from './discordProvisioningAdapter.js';
import { M_P5_DENY, planTopicProvisioning } from './topicProvisioning.js';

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
    get: (id) => map.get(id),
    values: () => map.values(),
    [Symbol.iterator]: () => map.values(),
  };
  const channel = {
    id,
    type,
    name,
    parentId,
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
      // cálculo simplificado: base (perms do bot no guild) + everyone + overwrite específica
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
    __edits: /** @type {any[]} */ ([]),
  };
  return channel;
}

function makeGuild({ id = '100000000000000001', botUserId = '100000000000000002' } = {}) {
  const rolesMap = new Map();
  const channelsMap = new Map();
  let roleSeq = 100;
  let channelSeq = 200;
  const guild = {
    id,
    members: {
      me: {
        id: botUserId,
        permissions: makePermissions(PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels),
        roles: { highest: { comparePositionTo: () => 1 } },
      },
      fetch: async (uid) => (uid === botUserId ? guild.members.me : null),
    },
    roles: {
      cache: rolesMap,
      create: async ({ name, permissions }) => {
        const role = { id: String(++roleSeq), name, permissions };
        rolesMap.set(role.id, role);
        guild.__createdRoles.push(role);
        return role;
      },
      fetch: async (id) => rolesMap.get(id) ?? null,
    },
    channels: {
      cache: channelsMap,
      create: async ({ name, type, parent, permissionOverwrites = [] }) => {
        const id = String(++channelSeq);
        const overwrites = permissionOverwrites.map((ow) => makeOverwrite(ow.id, ow.type ?? OverwriteType.Role, ow.allow ?? 0n, ow.deny ?? 0n));
        const channel = makeChannel({ id, type, name, parentId: parent ?? null, overwrites, guild });
        channelsMap.set(id, channel);
        guild.__createdChannels.push(channel);
        return channel;
      },
      fetch: async (id) => channelsMap.get(id) ?? null,
    },
    __createdRoles: /** @type {any[]} */ ([]),
    __createdChannels: /** @type {any[]} */ ([]),
  };
  return guild;
}

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';

function baseCreatePlan() {
  return planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: GUILD_ID, roles: [], channels: [] },
    botMemberId: BOT_ID,
    memberRoleId: MEMBER_ROLE_ID,
    moderatorRoleId: MOD_ID,
  });
}

test('Fase A: cria cargo com permissões neutras e vincula Snowflake', async () => {
  const guild = makeGuild();
  const plan = baseCreatePlan();
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'READY_FOR_GENERAL');
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdRoles[0].name, 'daniela');
  assert.equal(guild.__createdRoles[0].permissions, 0n);
  assert.ok(/^[1-9][0-9]*$/.test(res.ids.roleId));
  assert.equal(res.details.boundTopicRoleId, res.ids.roleId);
});

test('Fase A: cria categoria com 4 subjects corretos e sem bloqueios P5', async () => {
  const guild = makeGuild();
  const plan = baseCreatePlan();
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  const cat = guild.__createdChannels.find((c) => c.type === ChannelType.GuildCategory);
  assert.ok(cat);
  const subjects = [...cat.permissionOverwrites.cache.values()].map((o) => ({ id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield }));
  assert.deepEqual(subjects.find((s) => s.id === GUILD_ID), { id: GUILD_ID, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel });
  assert.deepEqual(subjects.find((s) => s.id === BOT_ID), { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n });
  assert.deepEqual(subjects.find((s) => s.id === MOD_ID), { id: MOD_ID, type: OverwriteType.Role, allow: 68624n, deny: 0n });
  const topic = subjects.find((s) => s.id === res.ids.roleId);
  assert.deepEqual(topic, { id: res.ids.roleId, type: OverwriteType.Role, allow: 68608n, deny: 0n });
  // sem bloqueio P5 na categoria
  for (const s of subjects) {
    assert.equal((s.deny & M_P5_DENY), 0n);
  }
});

test('Fase A: cria categoria e retorna pronto para verificação P5 efetiva', async () => {
  const guild = makeGuild();
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  assert.equal(res.status, 'READY_FOR_GENERAL');
  assert.equal(res.nextStep, 'verify_manual_p5');
  assert.equal(res.ok, true);
});

test('Fase B: P5 efetivo ausente bloqueia com motivo específico e não cria geral', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, false);
  assert.equal(v.status, 'BLOCKED');
  assert.ok(v.blockers.includes('bot_sem_attach_files_efetivo'));
  assert.ok(v.blockers.includes('bot_sem_send_voice_messages_efetivo'));
  assert.equal(guild.__createdChannels.filter((c) => c.type === ChannelType.GuildText).length, 0);
});

test('Fase B: P5 concedida e verificada permite avançar', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, {
    ViewChannel: true, AttachFiles: true, SendVoiceMessages: true,
  }, { type: OverwriteType.Member });
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, true);
  assert.equal(v.status, 'READY_FOR_GENERAL');
  assert.equal(v.nextStep, 'create_general');
});

test('Fase B: permissões efetivas concedidas pelo cargo existente do bot satisfazem P5 sem overwrite Member', async () => {
  const guild = makeGuild();
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ManageRoles |
    PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.ViewChannel |
    PermissionFlagsBits.AttachFiles |
    PermissionFlagsBits.SendVoiceMessages,
  );
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  const botOw = cat.permissionOverwrites.cache.get(BOT_ID);
  assert.ok(botOw);
  assert.equal((botOw.allow.bitfield & PermissionFlagsBits.AttachFiles), 0n);
  assert.equal((botOw.allow.bitfield & PermissionFlagsBits.SendVoiceMessages), 0n);
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, true);
  assert.equal(v.status, 'READY_FOR_GENERAL');
  assert.equal(v.nextStep, 'create_general');
});

test('Fase C: POST de #geral sem cargo do tópico e sem moderador', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, true);
  const geral = guild.channels.cache.get(c.ids.generalChannelId);
  assert.ok(geral);
  // overwrites iniciais no momento da criação devem ter só @everyone e bot
  // não temos snapshot do POST, mas o estado final deve ter topic+mod após PUT; verificamos que não há outros além dos esperados.
  const ows = channelOverwritesToPlanFormat(geral, GUILD_ID, BOT_ID, a.ids.roleId, MOD_ID);
  const subjects = ows.map((o) => o.subject).sort();
  assert.deepEqual(subjects, ['@everyone', 'member:100000000000000002', 'moderator', `role:${a.ids.roleId}`].sort());
});

test('Fase C: PUT do cargo do tópico e do moderador com bitfields corretos', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, true);
  const geral = guild.channels.cache.get(c.ids.generalChannelId);
  const ows = channelOverwritesToPlanFormat(geral, GUILD_ID, BOT_ID, a.ids.roleId, MOD_ID);
  const topic = ows.find((o) => o.subject === `role:${a.ids.roleId}`);
  const mod = ows.find((o) => o.subject === 'moderator');
  assert.deepEqual({ allow: topic.allow, deny: topic.deny }, { allow: '68608', deny: '70368744226816' });
  assert.deepEqual({ allow: mod.allow, deny: mod.deny }, { allow: '68624', deny: '0' });
});

test('Fase C: pós-verificação de todos os overwrites', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, true);
  assert.equal(c.status, 'COMPLETED');
  assert.ok(c.completed.includes('post_verified'));
  const ows = c.details.overwrites;
  assert.ok(ows.some((o) => o.subject === '@everyone' && o.deny === '1024'));
  assert.ok(ows.some((o) => o.subject === 'member:100000000000000002'));
  assert.ok(ows.some((o) => o.subject === `role:${a.ids.roleId}` && o.allow === '68608' && o.deny === '70368744226816'));
  assert.ok(ows.some((o) => o.subject === 'moderator' && o.allow === '68624'));
});

test('Perda de ViewChannel bloqueia', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  // remove acesso do bot
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: false }, { type: OverwriteType.Member });
  await cat.permissionOverwrites.edit(GUILD_ID, { ViewChannel: false }, { type: OverwriteType.Role });
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, false);
  assert.equal(v.status, 'BLOCKED');
  assert.ok(v.blockers.includes('bot_sem_view_channel_na_categoria'));
});

test('403 / Missing Permissions tratado explicitamente', async () => {
  const guild = makeGuild();
  guild.roles.create = async () => { const e = new Error('Missing Permissions'); e.code = 50013; throw e; };
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'BLOCKED');
  assert.ok(res.blockers.some((b) => b.includes('50013')));
});

test('Erro de hierarquia bloqueia antes de criar categoria', async () => {
  const guild = makeGuild();
  guild.members.me.roles.highest.comparePositionTo = () => 0;
  // cria role fake existente que será retornado no cache
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  // role criado, mas ao criar categoria hierarquia pode bloquear se o role estiver no cache
  // força o role no cache para simular
  if (res.ids.roleId) {
    guild.roles.cache.set(res.ids.roleId, { id: res.ids.roleId, position: 10 });
    // reexecutar com checkpoint
    const res2 = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID, checkpoint: { roleId: res.ids.roleId, completed: ['role_created'] } });
    assert.equal(res2.ok, false);
    assert.ok(res2.blockers.includes('hierarquia_cargo_insuficiente'));
  } else {
    assert.equal(res.ok, false);
  }
});

test('Falha depois de criação do cargo preserva roleId e não faz rollback', async () => {
  const guild = makeGuild();
  guild.channels.create = async () => { const e = new Error('Missing Access'); e.code = 50001; throw e; };
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'BLOCKED');
  assert.ok(res.ids.roleId);
  assert.equal(res.ids.categoryId, null);
  assert.ok(res.completed.includes('role_created'));
  assert.equal(guild.__createdRoles.length, 1);
  // nenhum delete chamado
  assert.equal(guild.roles.delete, undefined);
});

test('Falha depois de criação da categoria preserva recursos', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  assert.equal(a.ok, true);
  // simula falha na fase C após criar geral? melhor: falha no PUT do tópico
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  // forçar falha no edit do geral no primeiro PUT do tópico
  const originalCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await originalCreate(opts);
    if (opts.type === ChannelType.GuildText) {
      const originalEdit = ch.permissionOverwrites.edit.bind(ch.permissionOverwrites);
      ch.permissionOverwrites.edit = async (userOrRole, options, owOpts) => {
        if (String(userOrRole) === String(a.ids.roleId)) {
          const e = new Error('Missing Permissions'); e.code = 50013; throw e;
        }
        return originalEdit(userOrRole, options, owOpts);
      };
    }
    return ch;
  };
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, false);
  assert.ok(c.ids.generalChannelId);
  assert.ok(c.ids.roleId);
  assert.ok(c.ids.categoryId);
  // recursos preservados
  assert.ok(guild.channels.cache.get(c.ids.generalChannelId));
});

test('Resposta perdida após criação (ID inválido) retorna AMBIGUOUS', async () => {
  const guild = makeGuild();
  guild.roles.create = async () => ({ name: 'daniela', permissions: 0n }); // sem id
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'AMBIGUOUS');
  assert.ok(res.blockers.includes('role_id_invalido_apos_criacao'));
});

test('Tentativa de repetição ambígua com checkpoint não encontrado retorna AMBIGUOUS', async () => {
  const guild = makeGuild();
  const res = await executePhaseA({ guild, botUserId: BOT_ID }, {
    plan: baseCreatePlan(),
    moderatorRoleId: MOD_ID,
    checkpoint: { roleId: '999', completed: ['role_created'] },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'AMBIGUOUS');
  assert.ok(res.blockers.includes('cargo_checkpoint_nao_encontrado'));
});

test('Nenhuma operação externa real nos testes (sanidade do mock)', async () => {
  const guild = makeGuild();
  const adapter = createDiscordProvisioningAdapter({ guild, botUserId: BOT_ID });
  const plan = baseCreatePlan();
  const a = await adapter.executePhaseA({ plan, moderatorRoleId: MOD_ID });
  assert.equal(a.ok, true);
  // tudo ocorreu nos mocks em memória
  assert.equal(guild.__createdRoles.length, 1);
  assert.equal(guild.__createdChannels.length, 1);
  assert.equal(typeof globalThis.fetch, 'function'); // não usado, mas não verificamos patch global; o importante é que mocks receberam chamadas
  assert.ok(guild.roles.cache.get(a.ids.roleId));
});

test('getChannelOverwrites consulta overwrites atuais', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const got = await getChannelOverwrites({ guild, botUserId: BOT_ID }, a.ids.categoryId, { topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(got.ok, true);
  assert.ok(Array.isArray(got.details.overwrites));
  assert.ok(got.details.overwrites.length >= 4);
});


test('bloqueio de plannedTopicRole em overwriteToDiscordData', async () => {
  const { overwriteToDiscordData } = await import('./discordProvisioningAdapter.js');
  assert.throws(() => overwriteToDiscordData({ subject: 'role:plannedTopicRole', allow: '68608', deny: '0' }, GUILD_ID, BOT_ID, '101', MOD_ID), /plannedTopicRole/);
});

test('bloqueio de template em overwriteToDiscordData', async () => {
  const { overwriteToDiscordData } = await import('./discordProvisioningAdapter.js');
  assert.throws(() => overwriteToDiscordData({ subject: 'role:101', allow: '68608', deny: '0', template: true }, GUILD_ID, BOT_ID, '101', MOD_ID), /template/);
});

test('bloqueio de subject desconhecido em overwriteToDiscordData', async () => {
  const { overwriteToDiscordData } = await import('./discordProvisioningAdapter.js');
  assert.throws(() => overwriteToDiscordData({ subject: 'unknown:123', allow: '0', deny: '0' }, GUILD_ID, BOT_ID, '101', MOD_ID), /não suportado|invalido|inválido/i);
});

test('moderador sem ID real bloqueia overwriteToDiscordData', async () => {
  const { overwriteToDiscordData } = await import('./discordProvisioningAdapter.js');
  assert.throws(() => overwriteToDiscordData({ subject: 'moderator', allow: '68624', deny: '0' }, GUILD_ID, BOT_ID, '101', ''), /moderador/);
  assert.throws(() => overwriteToDiscordData({ subject: 'moderator', allow: '68624', deny: '0' }, GUILD_ID, BOT_ID, '101', 'mod-1'), /moderador/);
});

test('IDs inválidos em cada conversão relevante bloqueiam', async () => {
  const { overwriteToDiscordData } = await import('./discordProvisioningAdapter.js');
  assert.throws(() => overwriteToDiscordData({ subject: '@everyone', allow: '0', deny: '1024' }, 'guild-1', BOT_ID, '101', MOD_ID), /guild/i);
  assert.throws(() => overwriteToDiscordData({ subject: 'member:abc', allow: '0', deny: '0' }, GUILD_ID, BOT_ID, '101', MOD_ID), /member/i);
  assert.throws(() => overwriteToDiscordData({ subject: 'role:abc', allow: '0', deny: '0' }, GUILD_ID, BOT_ID, '101', MOD_ID), /cargo|role|inválido/i);
  assert.throws(() => overwriteToDiscordData({ subject: 'role:01', allow: '0', deny: '0' }, GUILD_ID, BOT_ID, '101', MOD_ID), /inválido|invalido/i);
});

test('preservação de bit não administrado no overwrite do tópico (Cx3)', async () => {
  const guild = makeGuild();
  const plan = baseCreatePlan();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan, moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const MANAGE_THREADS = PermissionFlagsBits.ManageThreads;
  const topicId = a.ids.roleId;
  const general = await guild.channels.create({
    name: 'geral', type: ChannelType.GuildText, parent: a.ids.categoryId,
    permissionOverwrites: [
      { id: GUILD_ID, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel },
      { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
      { id: topicId, type: OverwriteType.Role, allow: 68608n | MANAGE_THREADS, deny: 70368744226816n },
      { id: MOD_ID, type: OverwriteType.Role, allow: 68624n, deny: 0n },
    ],
  });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: topicId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: general.id, completed: ['general_created'] } });
  assert.equal(c.ok, true, JSON.stringify(c.blockers));
  const ow = general.permissionOverwrites.cache.get(topicId);
  assert.ok((ow.allow.bitfield & MANAGE_THREADS) === MANAGE_THREADS);
  assert.equal((ow.allow.bitfield & 68608n), 68608n);
  assert.equal((ow.deny.bitfield & 70368744226816n), 70368744226816n);
});

test('preservação de bit não administrado no overwrite do moderador (Cx3)', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const EXTRA = PermissionFlagsBits.UseExternalEmojis;
  const general = await guild.channels.create({
    name: 'geral', type: ChannelType.GuildText, parent: a.ids.categoryId,
    permissionOverwrites: [
      { id: GUILD_ID, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel },
      { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
      { id: a.ids.roleId, type: OverwriteType.Role, allow: 68608n, deny: 70368744226816n },
      { id: MOD_ID, type: OverwriteType.Role, allow: 68624n | EXTRA, deny: 0n },
    ],
  });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: general.id, completed: ['general_created'] } });
  assert.equal(c.ok, true, JSON.stringify(c.blockers));
  const ow = general.permissionOverwrites.cache.get(MOD_ID);
  assert.ok((ow.allow.bitfield & EXTRA) === EXTRA);
  assert.equal((ow.allow.bitfield & 68624n), 68624n);
});

test('bit não representável/desconhecido é preservado por mecanismo seguro', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const UNKNOWN = 1n << 60n;
  const general = await guild.channels.create({
    name: 'geral', type: ChannelType.GuildText, parent: a.ids.categoryId,
    permissionOverwrites: [
      { id: GUILD_ID, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel },
      { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
      { id: a.ids.roleId, type: OverwriteType.Role, allow: 68608n | UNKNOWN, deny: 70368744226816n },
      { id: MOD_ID, type: OverwriteType.Role, allow: 68624n, deny: 0n },
    ],
  });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: general.id, completed: ['general_created'] } });
  assert.equal(c.ok, true, JSON.stringify(c.blockers));
  const ow = general.permissionOverwrites.cache.get(a.ids.roleId);
  assert.ok((ow.allow.bitfield & UNKNOWN) === UNKNOWN);
});

test('ausência de overwrite inicia com base zero', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, true);
  const general = guild.channels.cache.get(c.ids.generalChannelId);
  const topicOw = general.permissionOverwrites.cache.get(a.ids.roleId);
  assert.equal(topicOw.allow.bitfield, 68608n);
  assert.equal(topicOw.deny.bitfield, 70368744226816n);
});

test('P5: ausência de AttachFiles efetivo bloqueia com motivo específico', async () => {
  const guild = makeGuild();
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendVoiceMessages,
  );
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, false);
  assert.equal(v.status, 'BLOCKED');
  assert.ok(v.blockers.includes('bot_sem_attach_files_efetivo'));
});

test('P5: ausência de SendVoiceMessages efetivo bloqueia com motivo específico', async () => {
  const guild = makeGuild();
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ViewChannel | PermissionFlagsBits.AttachFiles,
  );
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, false);
  assert.equal(v.status, 'BLOCKED');
  assert.ok(v.blockers.includes('bot_sem_send_voice_messages_efetivo'));
});

test('P5: ausência de ViewChannel efetivo bloqueia com motivo específico', async () => {
  const guild = makeGuild();
  guild.members.me.permissions = makePermissions(
    PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.AttachFiles | PermissionFlagsBits.SendVoiceMessages,
  );
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  // remove ViewChannel overwrite do bot para que o deny de @everyone prevaleça sem base ViewChannel
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: null }, { type: OverwriteType.Member });
  const v = await verifyManualP5Grant({ guild, botUserId: BOT_ID }, { categoryId: a.ids.categoryId, topicRoleId: a.ids.roleId, moderatorRoleId: MOD_ID });
  assert.equal(v.ok, false);
  assert.equal(v.status, 'BLOCKED');
  assert.ok(v.blockers.includes('bot_sem_view_channel_na_categoria') || v.blockers.includes('bot_sem_view_channel_efetivo'));
});

test('canal de checkpoint em categoria errada bloqueia', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const wrongCat = await guild.channels.create({ name: 'outra', type: ChannelType.GuildCategory, permissionOverwrites: [] });
  const wrongGeneral = await guild.channels.create({ name: 'geral', type: ChannelType.GuildText, parent: wrongCat.id, permissionOverwrites: [] });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: wrongGeneral.id, completed: ['general_created'] } });
  assert.equal(c.ok, false);
  assert.ok(c.blockers.includes('geral_checkpoint_categoria_incompativel') || c.blockers.some((b) => b.includes('parent')));
});

test('canal de checkpoint de tipo errado bloqueia', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const wrongType = await guild.channels.create({ name: 'geral', type: ChannelType.GuildVoice, parent: a.ids.categoryId, permissionOverwrites: [] });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: wrongType.id, completed: ['general_created'] } });
  assert.equal(c.ok, false);
  assert.ok(c.blockers.some((b) => b.includes('tipo')));
});

test('POST inicial de #geral não inclui cargo do tópico nem moderador', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const createPayloads = [];
  const originalCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => { createPayloads.push(opts); return originalCreate(opts); };
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, true);
  const geralPayload = createPayloads.find((p) => p.type === ChannelType.GuildText);
  const ids = geralPayload.permissionOverwrites.map((o) => o.id);
  assert.ok(!ids.includes(a.ids.roleId));
  assert.ok(!ids.includes(MOD_ID));
  assert.ok(ids.includes(GUILD_ID));
  assert.ok(ids.includes(BOT_ID));
});

test('falha depois de criar #geral e antes dos PUTs preserva estado', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const originalCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await originalCreate(opts);
    if (opts.type === ChannelType.GuildText) {
      ch.permissionOverwrites.edit = async () => { const e = new Error('Missing Permissions'); e.code = 50013; throw e; };
    }
    return ch;
  };
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c.ok, false);
  assert.ok(c.ids.generalChannelId);
  assert.ok(c.completed.includes('general_created'));
  assert.ok(guild.channels.cache.get(c.ids.generalChannelId));
});

test('retomada após falha parcial não recria #geral existente', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const originalCreate = guild.channels.create.bind(guild.channels);
  guild.channels.create = async (opts) => {
    const ch = await originalCreate(opts);
    if (opts.type === ChannelType.GuildText) {
      const origEdit = ch.permissionOverwrites.edit.bind(ch.permissionOverwrites);
      let calls = 0;
      ch.permissionOverwrites.edit = async (...args) => { calls++; if (calls === 2) { const e = new Error('fail'); e.code = 50013; throw e; } return origEdit(...args); };
    }
    return ch;
  };
  const c1 = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID });
  assert.equal(c1.ok, false);
  const createdBefore = guild.__createdChannels.length;
  const c2 = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: c1.ids.generalChannelId, completed: c1.completed } });
  assert.equal(c2.ok, true, JSON.stringify(c2.blockers));
  assert.equal(guild.__createdChannels.length, createdBefore);
});

test('nenhum PUT descarta permissões não administradas do tópico', async () => {
  const guild = makeGuild();
  const a = await executePhaseA({ guild, botUserId: BOT_ID }, { plan: baseCreatePlan(), moderatorRoleId: MOD_ID });
  const cat = guild.channels.cache.get(a.ids.categoryId);
  await cat.permissionOverwrites.edit(BOT_ID, { ViewChannel: true, AttachFiles: true, SendVoiceMessages: true }, { type: OverwriteType.Member });
  const MANAGE_WEBHOOKS = PermissionFlagsBits.ManageWebhooks;
  const general = await guild.channels.create({ name: 'geral', type: ChannelType.GuildText, parent: a.ids.categoryId, permissionOverwrites: [
    { id: GUILD_ID, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel },
    { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
    { id: a.ids.roleId, type: OverwriteType.Role, allow: MANAGE_WEBHOOKS, deny: 0n },
  ] });
  const c = await executePhaseC({ guild, botUserId: BOT_ID }, { topicRoleId: a.ids.roleId, categoryId: a.ids.categoryId, moderatorRoleId: MOD_ID, checkpoint: { generalChannelId: general.id, completed: ['general_created'] } });
  assert.equal(c.ok, true, JSON.stringify(c.blockers));
  const ow = general.permissionOverwrites.cache.get(a.ids.roleId);
  assert.ok((ow.allow.bitfield & MANAGE_WEBHOOKS) === MANAGE_WEBHOOKS);
});


test('A3/A5: falha de verificação após PUT retorna AMBIGUOUS (sem conflito Cx3 verificado)', async () => {
  const guild = makeGuild();
  const { executeProvisioningStep } = await import('./discordProvisioningAdapter.js');
  // setup: create role+category+general manually
  const role = await guild.roles.create({ name: 'xput', permissions: 0n });
  const category = await guild.channels.create({ name: 'XPUT', type: ChannelType.GuildCategory, permissionOverwrites: [
    { id: guild.id, type: OverwriteType.Role, allow: 0n, deny: PermissionFlagsBits.ViewChannel },
    { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
    { id: role.id, type: OverwriteType.Role, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
  ]});
  await category.permissionOverwrites.edit(BOT_ID, { ViewChannel:true, AttachFiles:true, EmbedLinks:true, SendVoiceMessages:true }, { type: OverwriteType.Member });
  const general = await guild.channels.create({ name: 'geral', type: ChannelType.GuildText, parent: category.id, permissionOverwrites: [
    { id: BOT_ID, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel, deny: 0n },
  ]});

  // Make post-write verification ambiguous: after edit, fetch returns channel with overwrite missing
  const origFetch = guild.channels.fetch.bind(guild.channels);
  let afterPut = false;
  const origEdit = general.permissionOverwrites.edit.bind(general.permissionOverwrites);
  general.permissionOverwrites.edit = async (...args) => {
    const r = await origEdit(...args);
    afterPut = true;
    return r;
  };
  guild.channels.fetch = async (id) => {
    const ch = await origFetch(id);
    if (afterPut && id === general.id) {
      // return a channel where the target overwrite is missing -> verification fails
      const clone = Object.create(ch);
      const realCache = ch.permissionOverwrites.cache;
      clone.permissionOverwrites = {
        ...ch.permissionOverwrites,
        cache: { get: (k) => k === role.id ? undefined : realCache.get(k), values: () => [...realCache.values()].filter(o=>o.id!==role.id), [Symbol.iterator]: function*(){ for (const v of realCache.values()) if (v.id!==role.id) yield v; } },
        edit: ch.permissionOverwrites.edit,
      };
      return clone;
    }
    return ch;
  };

  const res = await executeProvisioningStep({ guild, botUserId: BOT_ID }, 'put_topic_overwrite', {
    moderatorRoleId: MOD_ID,
    ids: { roleId: role.id, categoryId: category.id, generalChannelId: general.id },
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'AMBIGUOUS');
});
