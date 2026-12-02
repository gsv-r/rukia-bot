// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType, OverwriteType, PermissionFlagsBits } from 'discord.js';
import { ensureServerSetup, toPermissionOptions, SERVER_CATEGORY_NAME, EXPERIENCE_CHANNEL_NAME, EXPERIENCE_CHANNEL_ID, APPROVAL_CHANNEL_NAME } from './serverSetup.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';

function makeOverwrite(id, type, allow = 0n, deny = 0n) {
  const toBig = (v) => {
    if (typeof v === 'bigint') return v;
    if (Array.isArray(v)) return v.reduce((a, b) => a | b, 0n);
    return BigInt(v || 0);
  };
  return { id, type, allow: { bitfield: toBig(allow) }, deny: { bitfield: toBig(deny) } };
}

function makeChannel({ id, name, type, parentId = null, overwrites = [] }) {
  const map = new Map(overwrites.map((o) => [o.id, o]));
  const channel = {
    id, name, type, parentId,
    permissionOverwrites: {
      cache: { get: (k) => map.get(k) },
      edit: async (targetId, options, opts = {}) => {
        const existing = map.get(targetId) ?? makeOverwrite(targetId, opts.type ?? OverwriteType.Role, 0n, 0n);
        let allow = existing.allow.bitfield;
        let deny = existing.deny.bitfield;
        for (const [k, v] of Object.entries(options)) {
          const bit = PermissionFlagsBits[k];
          if (typeof bit !== 'bigint') continue;
          if (v === true) { allow |= bit; deny &= ~bit; }
          else if (v === false) { deny |= bit; allow &= ~bit; }
          else if (v === null) { allow &= ~bit; deny &= ~bit; }
        }
        map.set(targetId, makeOverwrite(targetId, opts.type ?? existing.type, allow, deny));
      },
    },
    edit: async (data = {}) => {
      if (typeof data.name === 'string') channel.name = data.name;
      if (data.parent !== undefined) channel.parentId = data.parent;
      return channel;
    },
  };
  return channel;
}

function makeGuild({ channels = [], roles = [] } = {}) {
  const channelMap = new Map(channels.map((c) => [c.id, c]));
  const roleMap = new Map(roles.map((r) => [r.id, r]));
  let nextId = 500000000000000000n;
  return {
    id: GUILD_ID,
    channels: {
      fetch: async () => new Map(channelMap),
      create: async ({ name, type, parent, permissionOverwrites = [] }) => {
        const id = String(nextId++);
        const overwrites = permissionOverwrites.map((o) => makeOverwrite(o.id, o.type ?? OverwriteType.Role, o.allow ?? 0n, o.deny ?? 0n));
        const ch = makeChannel({ id, name, type, parentId: parent ?? null, overwrites });
        channelMap.set(id, ch);
        return ch;
      },
    },
    roles: {
      cache: { get: (id) => roleMap.get(id) },
      fetch: async (id) => roleMap.get(id) ?? null,
    },
  };
}

function baseRoles() {
  return [{ id: MEMBER_ROLE_ID, name: 'membro' }, { id: MOD_ID, name: 'moderador' }];
}

function expectedCatOverwrites() {
  return [
    makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
    makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel, 0n),
    makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels, 0n),
  ];
}

function expectedExperienceOverwrites() {
  return [
    makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
    makeOverwrite(MEMBER_ROLE_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.SendMessages | PermissionFlagsBits.CreatePublicThreads | PermissionFlagsBits.CreatePrivateThreads | PermissionFlagsBits.SendMessagesInThreads),
    makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, 0n),
    makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.ReadMessageHistory | PermissionFlagsBits.ViewChannel, 0n),
  ];
}

function expectedApprovalOverwrites() {
  return [
    makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
    makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, 0n),
    makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.ReadMessageHistory, 0n),
  ];
}

function makeExperienceChannel({ id = EXPERIENCE_CHANNEL_ID, name = EXPERIENCE_CHANNEL_NAME, parentId = '100', overwrites = expectedExperienceOverwrites() } = {}) {
  return makeChannel({ id, name, type: ChannelType.GuildText, parentId, overwrites });
}

test('serverSetup: cria estrutura ausente exceto experiencia (ID configurado ausente bloqueia sem criar canal)', async () => {
  const guild = makeGuild({ roles: baseRoles() });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.category.action, 'created');
  assert.equal(res.resources.approval.action, 'created');
  assert.equal(res.resources.experience.ok, false);
  assert.equal(res.resources.experience.action, 'blocked');
  assert.equal(res.resources.experience.reason, 'experience_id_nao_encontrado');
  assert.ok(res.blockers.some((b) => b.includes(`experience_id_nao_encontrado:${EXPERIENCE_CHANNEL_ID}`)));
  const all = await guild.channels.fetch();
  const exps = [...all.values()].filter((c) => c.name === EXPERIENCE_CHANNEL_NAME || c.name === 'experiencia');
  assert.equal(exps.length, 0);
});

test('serverSetup: estrutura já existente e correta é idempotente', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  let createCount = 0;
  let editCount = 0;
  guild.channels.create = async () => { createCount++; throw new Error('should not create'); };
  const origEditExp = exp.edit.bind(exp);
  const origEditAppr = appr.edit.bind(appr);
  const origEditCat = cat.edit.bind(cat);
  cat.edit = async (...a) => { editCount++; return origEditCat(...a); };
  exp.edit = async (...a) => { editCount++; return origEditExp(...a); };
  appr.edit = async (...a) => { editCount++; return origEditAppr(...a); };
  const r2 = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(r2.ok, true);
  assert.equal(createCount, 0);
  assert.equal(editCount, 0);
  assert.equal(r2.resources.category.action, 'adopted');
  assert.equal(r2.resources.experience.action, 'adopted');
  assert.equal(r2.resources.approval.action, 'adopted');
});

test('serverSetup: duplicidade detectada, adota mais antigo e não exclui', async () => {
  const cat1 = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const cat2 = makeChannel({ id: '200', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat1, cat2] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.category.ok, false);
  assert.equal(res.resources.category.action, 'blocked');
  assert.equal(res.resources.category.reason, 'categoria_servidor_duplicada');
  assert.deepEqual(res.resources.category.details.candidateIds, ['100', '200']);
  assert.ok(res.blockers.some((b) => b.includes('categoria_servidor_duplicada')));
  assert.ok(res.blockers.some((b) => b.includes('intervencao_administrativa')));
});

test('serverSetup: canal de experiencia com ID configurado em pai errado bloqueia sem criar duplicado', async () => {
  const otherCat = makeChannel({ id: '50', name: 'OUTRA', type: ChannelType.GuildCategory, overwrites: [] });
  const wrong = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: 'experiencia', parentId: '50', overwrites: [] });
  const guild = makeGuild({ roles: baseRoles(), channels: [otherCat, wrong] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.experience.ok, false);
  assert.equal(res.resources.experience.reason, 'canal_fora_da_categoria_servidor');
  assert.ok(res.blockers.some((b) => b.includes(`${EXPERIENCE_CHANNEL_NAME}_fora_da_categoria`)));
  const all = await guild.channels.fetch();
  const exps = [...all.values()].filter((c) => c.type === 0 && (c.name === EXPERIENCE_CHANNEL_NAME || c.name === 'experiencia'));
  assert.equal(exps.length, 1);
  assert.equal(exps[0].id, EXPERIENCE_CHANNEL_ID);
});

test('serverSetup: falha parcial preserva resultado estruturado', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ parentId: '100' });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp] });
  const orig = guild.channels.create;
  guild.channels.create = async (opts) => {
    if (opts.name === APPROVAL_CHANNEL_NAME) { const e = new Error('Missing Access'); e.code = 50001; throw e; }
    return orig(opts);
  };
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.category.ok, true);
  assert.equal(res.resources.experience.ok, true);
  assert.equal(res.resources.approval.ok, false);
  assert.ok(res.blockers.some((b) => b.includes('aprovar')));
});

test('serverSetup: não usa permissionOverwrites.set', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  for (const ch of (await guild.channels.fetch()).values()) {
    assert.equal(ch.permissionOverwrites.set, undefined);
  }
});


test('serverSetup: divergência de permissão é corrigida por edit', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  // experience sem overwrite do bot
  const exp = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: EXPERIENCE_CHANNEL_NAME, parentId: '100', overwrites: [
    makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
    makeOverwrite(MEMBER_ROLE_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.SendMessages | PermissionFlagsBits.CreatePublicThreads | PermissionFlagsBits.CreatePrivateThreads | PermissionFlagsBits.SendMessagesInThreads),
    makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, 0n),
  ] });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  const botOw = exp.permissionOverwrites.cache.get(BOT_ID);
  assert.ok(botOw);
  assert.equal((botOw.allow.bitfield & PermissionFlagsBits.ViewChannel) === PermissionFlagsBits.ViewChannel, true);
});

test('serverSetup: retomada sem duplicação após falha parcial', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ parentId: '100' });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp] });
  let failApproval = true;
  const orig = guild.channels.create;
  guild.channels.create = async (opts) => {
    if (failApproval && opts.name === APPROVAL_CHANNEL_NAME) { const e = new Error('fail'); e.code = 50001; throw e; }
    return orig(opts);
  };
  const r1 = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(r1.ok, false);
  assert.equal(r1.resources.category.ok, true);
  assert.equal(r1.resources.experience.ok, true);
  failApproval = false;
  const r2 = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(r2.ok, true);
  const all = await guild.channels.fetch();
  const approvals = [...all.values()].filter((c) => c.name === APPROVAL_CHANNEL_NAME);
  assert.equal(approvals.length, 1);
});

test('serverSetup: categoria SERVIDOR duplicada bloqueia sem qualquer escrita', async () => {
  let createCount = 0;
  let editCount = 0;
  const cat1 = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const cat2 = makeChannel({ id: '200', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const origEdit1 = cat1.permissionOverwrites.edit;
  const origEdit2 = cat2.permissionOverwrites.edit;
  cat1.permissionOverwrites.edit = async (...a) => { editCount++; return origEdit1(...a); };
  cat2.permissionOverwrites.edit = async (...a) => { editCount++; return origEdit2(...a); };
  const guild = makeGuild({ roles: baseRoles(), channels: [cat1, cat2] });
  guild.channels.create = async () => { createCount++; throw new Error('should not create'); };
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(createCount, 0);
  assert.equal(editCount, 0);
  assert.deepEqual(res.resources.category.details.candidateIds.sort(), ['100', '200']);
});

test('serverSetup: experiencia duplicado por nome dentro da categoria bloqueia sem modificar candidatos', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const e1 = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: 'experiencia', parentId: '100', overwrites: [] });
  const e2 = makeChannel({ id: '102', name: EXPERIENCE_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: [] });
  let edits = 0;
  for (const c of [e1, e2]) { const o = c.permissionOverwrites.edit; c.permissionOverwrites.edit = async (...a) => { edits++; return o(...a); }; }
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, e1, e2] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.experience.ok, false);
  assert.ok(res.blockers.some((b) => b.includes(`${EXPERIENCE_CHANNEL_NAME}_duplicado`)));
  assert.equal(edits, 0);
});

test('serverSetup: aprovar duplicado dentro da categoria bloqueia', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const e = makeExperienceChannel({ parentId: '100' });
  const a1 = makeChannel({ id: '103', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: [] });
  const a2 = makeChannel({ id: '104', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: [] });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, e, a1, a2] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.approval.reason, 'aprovar_duplicado');
  assert.deepEqual(res.resources.approval.details.candidateIds, ['103', '104']);
});

test('serverSetup: ID configurado de experiencia ausente bloqueia sem criar canal duplicado', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, appr] });
  let createCount = 0;
  const origCreate = guild.channels.create;
  guild.channels.create = async (opts) => { createCount++; return origCreate(opts); };
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.experience.reason, 'experience_id_nao_encontrado');
  assert.ok(res.blockers.some((b) => b.includes(`experience_id_nao_encontrado:${EXPERIENCE_CHANNEL_ID}`)));
  assert.equal(createCount, 0);
});

test('serverSetup: falha no edit retorna blocker', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ name: 'experiencia', parentId: '100', overwrites: [] });
  exp.permissionOverwrites.edit = async () => { const e = new Error('Missing Access'); e.code = 50001; throw e; };
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.experience.ok, false);
  assert.ok(res.blockers.some((b) => b.includes(`${EXPERIENCE_CHANNEL_NAME}_permissoes_falhou`) || b.includes(`${EXPERIENCE_CHANNEL_NAME}_rename_falhou`)));
});

test('serverSetup: falha no fetch posterior retorna blocker', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res1 = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res1.ok, true);
  const orig = guild.channels.fetch;
  let n = 0;
  guild.channels.fetch = async (id) => { n++; if (n >= 2) throw new Error('fetch failed'); return orig(id); };
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.ok(res.blockers.some((b) => b.includes('verificacao_final_falhou')));
  assert.equal(res.resources.category.ok, false);
});

test('serverSetup: divergência após edição retorna ok:false', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ name: 'experiencia', parentId: '100', overwrites: [] });
  exp.permissionOverwrites.edit = async () => {};
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, false);
  assert.equal(res.resources.experience.ok, false);
  assert.ok(res.blockers.some((b) => b.includes(`${EXPERIENCE_CHANNEL_NAME}_permissoes_divergentes`)));
});

test('serverSetup: bit esperado não representável bloqueia', async () => {
  assert.throws(() => toPermissionOptions({ allow: [123456789n] }), /bit_nao_representavel/);

  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: [] });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat] });
  const origEntries = Object.entries;
  // @ts-ignore
  Object.entries = (obj) => obj === PermissionFlagsBits ? origEntries(obj).filter(([k]) => k !== 'ViewChannel') : origEntries(obj);
  try {
    const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
    assert.equal(res.ok, false);
    assert.ok(res.blockers.some((b) => b.includes('bit_nao_representavel') || b.includes('permissoes_falhou')));
  } finally {
    // @ts-ignore
    Object.entries = origEntries;
  }
});

test('serverSetup: bits não administrados do mesmo overwrite são preservados', async () => {
  const extra = PermissionFlagsBits.ManageMessages;
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: [
    makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
    makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | extra, 0n),
    makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels, 0n),
  ] });
  const exp = makeExperienceChannel({ parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  const modOw = cat.permissionOverwrites.cache.get(MOD_ID);
  assert.equal((modOw.allow.bitfield & extra) === extra, true);
});

test('serverSetup: outros subjects não são alterados', async () => {
  const otherId = '999000000000000001';
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: [
    makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
    makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel, 0n),
    makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels, 0n),
    makeOverwrite(otherId, OverwriteType.Role, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks),
  ] });
  const exp = makeExperienceChannel({ parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  const other = cat.permissionOverwrites.cache.get(otherId);
  assert.ok(other);
  assert.equal((other.allow.bitfield & PermissionFlagsBits.SendMessages) === PermissionFlagsBits.SendMessages, true);
  assert.equal((other.deny.bitfield & PermissionFlagsBits.EmbedLinks) === PermissionFlagsBits.EmbedLinks, true);
});

test('serverSetup: adota canal de experiencia pelo ID configurado e preserva ID', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: 'experiencia', parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.resources.experience.id, EXPERIENCE_CHANNEL_ID);
  assert.equal(res.resources.experience.ok, true);
  const all = await guild.channels.fetch();
  const expAfter = [...all.values()].find((c) => c.id === EXPERIENCE_CHANNEL_ID);
  assert.ok(expAfter);
  assert.equal(expAfter.id, EXPERIENCE_CHANNEL_ID);
});

test('serverSetup: renomeia canal de experiencia para sua-experiencia preservando ID', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: 'experiencia', parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  let renameCalls = 0;
  const origEdit = exp.edit.bind(exp);
  exp.edit = async (data) => { if (data?.name) renameCalls++; return origEdit(data); };
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(res.resources.experience.id, EXPERIENCE_CHANNEL_ID);
  assert.equal(renameCalls, 1);
  assert.equal(exp.name, EXPERIENCE_CHANNEL_NAME);
  assert.equal(exp.id, EXPERIENCE_CHANNEL_ID);
});

test('serverSetup: renome de experiencia é idempotente quando nome já está correto', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: EXPERIENCE_CHANNEL_NAME, parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  let renameCalls = 0;
  const origEdit = exp.edit.bind(exp);
  exp.edit = async (data) => { if (data?.name) renameCalls++; return origEdit(data); };
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(renameCalls, 0);
  assert.equal(res.resources.experience.action, 'adopted');
  assert.equal(exp.id, EXPERIENCE_CHANNEL_ID);
  assert.equal(exp.name, EXPERIENCE_CHANNEL_NAME);
});

test('serverSetup: não cria canal de experiencia duplicado quando ID configurado existe', async () => {
  const cat = makeChannel({ id: '100', name: SERVER_CATEGORY_NAME, type: ChannelType.GuildCategory, overwrites: expectedCatOverwrites() });
  const exp = makeExperienceChannel({ id: EXPERIENCE_CHANNEL_ID, name: 'experiencia', parentId: '100' });
  const appr = makeChannel({ id: '102', name: APPROVAL_CHANNEL_NAME, type: ChannelType.GuildText, parentId: '100', overwrites: expectedApprovalOverwrites() });
  const guild = makeGuild({ roles: baseRoles(), channels: [cat, exp, appr] });
  let createCount = 0;
  const origCreate = guild.channels.create;
  guild.channels.create = async (opts) => { createCount++; return origCreate(opts); };
  const res = await ensureServerSetup({ guild, botUserId: BOT_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID });
  assert.equal(res.ok, true);
  assert.equal(createCount, 0);
  const all = await guild.channels.fetch();
  const exps = [...all.values()].filter((c) => c.type === ChannelType.GuildText && (c.name === EXPERIENCE_CHANNEL_NAME || c.name === 'experiencia'));
  assert.equal(exps.length, 1);
  assert.equal(exps[0].id, EXPERIENCE_CHANNEL_ID);
});
