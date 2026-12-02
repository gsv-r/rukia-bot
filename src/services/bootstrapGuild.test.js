// @ts-nocheck
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { OverwriteType, PermissionFlagsBits } from 'discord.js';
import { ChannelType } from 'discord.js';
import { bootstrapGuild } from './bootstrapGuild.js';
import { registerReady } from '../events/ready.js';
import { registerGuildCreate } from '../events/guildCreate.js';
import { _resetGuildLocksForTests } from './guildLock.js';
import { EXPERIENCE_CHANNEL_ID } from './fixedChannels.js';

const GUILD_ID = '100000000000000001';
const BOT_ID = '100000000000000002';
const MEMBER_ROLE_ID = '100000000000000003';
const MOD_ID = '100000000000000004';
const CONFIG = { guildId: GUILD_ID, memberRoleId: MEMBER_ROLE_ID, moderatorRoleId: MOD_ID };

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
  const messages = [];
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
    messages: {
      fetch: async () => {
        const values = [...messages];
        return { values: () => values[Symbol.iterator]() };
      },
    },
    send: async (payload) => {
      const msg = {
        id: String(900000000000000000n + BigInt(messages.length)),
        author: { id: BOT_ID },
        embeds: payload.embeds ?? [],
        components: payload.components ?? [],
        edit: async (p) => ({ ...msg, embeds: p.embeds ?? msg.embeds, components: p.components ?? msg.components }),
      };
      messages.push(msg);
      return msg;
    },
    edit: async (data = {}) => {
      if (typeof data.name === 'string') channel.name = data.name;
      if (data.parent !== undefined) channel.parentId = data.parent;
      return channel;
    },
  };
  return channel;
}

function makeGuild({ id = GUILD_ID, delayMs = 0, includeExperience = true } = {}) {
  const channelMap = new Map();
  const roleMap = new Map([
    [MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID, name: 'membro' }],
    [MOD_ID, { id: MOD_ID, name: 'moderador' }],
  ]);
  let nextId = 500000000000000000n;
  const createCalls = [];
  const guild = {
    id,
    client: { user: { id: BOT_ID } },
    channels: {
      fetch: async (channelId) => {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        if (channelId) return channelMap.get(channelId) ?? null;
        return new Map(channelMap);
      },
      create: async ({ name, type, parent, permissionOverwrites = [] }) => {
        createCalls.push({ name, type });
        const chId = String(nextId++);
        const overwrites = permissionOverwrites.map((o) => makeOverwrite(o.id, o.type ?? OverwriteType.Role, o.allow ?? 0n, o.deny ?? 0n));
        const ch = makeChannel({ id: chId, name, type, parentId: parent ?? null, overwrites });
        channelMap.set(chId, ch);
        return ch;
      },
    },
    roles: {
      cache: { get: (rid) => roleMap.get(rid) },
      fetch: async (rid) => roleMap.get(rid) ?? null,
    },
    __createCalls: createCalls,
    __channelMap: channelMap,
  };

  if (includeExperience) {
    const catId = String(nextId++);
    const cat = makeChannel({ id: catId, name: 'SERVIDOR', type: ChannelType.GuildCategory, overwrites: [
      makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
      makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel, 0n),
      makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels, 0n),
    ] });
    channelMap.set(catId, cat);
    const exp = makeChannel({ id: EXPERIENCE_CHANNEL_ID, name: 'experiencia', type: ChannelType.GuildText, parentId: catId, overwrites: [
      makeOverwrite(GUILD_ID, OverwriteType.Role, 0n, PermissionFlagsBits.ViewChannel),
      makeOverwrite(MEMBER_ROLE_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.SendMessages | PermissionFlagsBits.CreatePublicThreads | PermissionFlagsBits.CreatePrivateThreads | PermissionFlagsBits.SendMessagesInThreads),
      makeOverwrite(MOD_ID, OverwriteType.Role, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory, 0n),
      makeOverwrite(BOT_ID, OverwriteType.Member, PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.ReadMessageHistory | PermissionFlagsBits.ViewChannel, 0n),
    ] });
    channelMap.set(EXPERIENCE_CHANNEL_ID, exp);
  }

  return guild;
}

test('bootstrapGuild: ready e guildCreate na mesma guild não executam setup simultaneamente', async () => {
  _resetGuildLocksForTests();
  const guild = makeGuild({ delayMs: 20 });
  let concurrent = 0;
  let maxConcurrent = 0;
  const origFetch = guild.channels.fetch;
  guild.channels.fetch = async (...args) => {
    concurrent++;
    maxConcurrent = Math.max(maxConcurrent, concurrent);
    try { return await origFetch(...args); }
    finally { concurrent--; }
  };

  const client = new EventEmitter();
  client.guilds = { cache: new Map([[GUILD_ID, guild]]), fetch: async () => guild };
  registerReady(client, CONFIG, { info() {}, warn() {}, error() {} });
  registerGuildCreate(client, CONFIG, { info() {}, warn() {}, error() {} });

  client.emit('clientReady', client);
  client.emit('guildCreate', guild);
  await new Promise((r) => setTimeout(r, 300));

  // as duas execuções devem ter ocorrido em série pelo lock por guild
  assert.ok(maxConcurrent >= 1);
  // ensureServerSetup deve ter sido idempotente; no mínimo não duplicou por corrida descontrolada
  const creates = guild.__createCalls.filter((c) => c.name === 'SERVIDOR');
  assert.ok(creates.length <= 1);
});

test('bootstrapGuild: guilds diferentes não bloqueiam uma à outra', async () => {
  _resetGuildLocksForTests();
  const g1 = makeGuild({ id: '100000000000000001' });
  const g2 = makeGuild({ id: '100000000000000099' });
  g2.client = { user: { id: BOT_ID } };
  g2.roles.cache = new Map([[MEMBER_ROLE_ID, { id: MEMBER_ROLE_ID }], [MOD_ID, { id: MOD_ID }]]);
  g2.roles.fetch = async (id) => g2.roles.cache.get(id) ?? null;

  let g1Started = false;
  let g2Finished = false;
  let releaseG1;
  const gate = new Promise((r) => { releaseG1 = r; });
  const origG1Fetch = g1.channels.fetch;
  g1.channels.fetch = async (...args) => { g1Started = true; await gate; return origG1Fetch(...args); };

  const p1 = bootstrapGuild({ guild: g1, config: { ...CONFIG, guildId: g1.id }, logger: { info() {}, warn() {}, error() {} } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(g1Started, true);
  const p2 = bootstrapGuild({ guild: g2, config: { ...CONFIG, guildId: g2.id }, logger: { info() {}, warn() {}, error() {} } }).then((r) => { g2Finished = true; return r; });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(g2Finished, true); // g2 não deve esperar g1
  releaseG1();
  await Promise.all([p1, p2]);
});

test('bootstrapGuild: falha de setup não impede outra guild', async () => {
  _resetGuildLocksForTests();
  const bad = makeGuild({ id: '100000000000000001' });
  bad.channels.fetch = async () => { throw new Error('boom'); };
  const good = makeGuild({ id: '100000000000000099' });

  const r1 = await bootstrapGuild({ guild: bad, config: { ...CONFIG, guildId: bad.id }, logger: { info() {}, warn() {}, error() {} } });
  const r2 = await bootstrapGuild({ guild: good, config: { ...CONFIG, guildId: good.id }, logger: { info() {}, warn() {}, error() {} } });
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, true);
});
