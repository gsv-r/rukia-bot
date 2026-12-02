import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import {
  M_P5_DENY,
  M_P5_ALLOW,
  M_MANAGED,
  ZERO_BITFIELD,
  MODERATOR_ALLOW_EXPECTED,
  PLANNED_TOPIC_ROLE_REF,
  parsePermissionBitfield,
  toDecimalPermissionBitfield,
  composePermissionOverwrite,
  planInitialGeneralChannelPost,
  planTopicRoleGeneralOverwrite,
  planModeratorOverwrite,
  planPrivateCategoryOverwrites,
  checkOverwriteConflicts,
  planTopicProvisioning,
  bindTopicRoleId,
} from './topicProvisioning.js';

/**
 * @param {bigint} bitfield
 * @returns {bigint}
 */
function countBits(bitfield) {
  let count = 0n;
  let current = bitfield;
  while (current > 0n) {
    count += BigInt(current & 1n);
    current >>= 1n;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Constantes Cx3 / P5 / D8 / H3-A
// ---------------------------------------------------------------------------

test('constantes de permissões: M_P5_DENY cobre AttachFiles, EmbedLinks e SendVoiceMessages', () => {
  assert.ok((M_P5_DENY & PermissionFlagsBits.AttachFiles) !== 0n);
  assert.ok((M_P5_DENY & PermissionFlagsBits.EmbedLinks) !== 0n);
  assert.ok((M_P5_DENY & PermissionFlagsBits.SendVoiceMessages) !== 0n);
  assert.equal(M_P5_DENY, PermissionFlagsBits.AttachFiles | PermissionFlagsBits.EmbedLinks | PermissionFlagsBits.SendVoiceMessages);
});

test('constantes de permissões: M_P5_ALLOW cobre ViewChannel, SendMessages e ReadMessageHistory', () => {
  assert.ok((M_P5_ALLOW & PermissionFlagsBits.ViewChannel) !== 0n);
  assert.ok((M_P5_ALLOW & PermissionFlagsBits.SendMessages) !== 0n);
  assert.ok((M_P5_ALLOW & PermissionFlagsBits.ReadMessageHistory) !== 0n);
  assert.equal(M_P5_ALLOW, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.ReadMessageHistory);
});

test('constantes de permissões: M_MANAGED é a união de P5 allow e P5 deny', () => {
  assert.equal(M_MANAGED, M_P5_DENY | M_P5_ALLOW);
});

test('constante ZERO_BITFIELD é zero', () => {
  assert.equal(ZERO_BITFIELD, 0n);
});

test('constante MODERATOR_ALLOW_EXPECTED é o bitfield homologado 68624', () => {
  assert.equal(MODERATOR_ALLOW_EXPECTED, 68624n);
});

// ---------------------------------------------------------------------------
// Parsing e representação decimal canônica
// ---------------------------------------------------------------------------

test('parsePermissionBitfield: aceita string decimal canônica e converte para BigInt', () => {
  assert.equal(parsePermissionBitfield('0'), 0n);
  assert.equal(parsePermissionBitfield('1024'), 1024n);
  assert.equal(parsePermissionBitfield('68624'), 68624n);
  assert.equal(parsePermissionBitfield('70368744226816'), M_P5_DENY);
});

test('parsePermissionBitfield: rejeita null, undefined, Number, string malformada e valores não canônicos', () => {
  assert.throws(() => parsePermissionBitfield(null));
  assert.throws(() => parsePermissionBitfield(undefined));
  assert.throws(() => parsePermissionBitfield(1024));
  assert.throws(() => parsePermissionBitfield(''));
  assert.throws(() => parsePermissionBitfield('0x10'));
  assert.throws(() => parsePermissionBitfield('010'));
  assert.throws(() => parsePermissionBitfield('1e3'));
});

test('toDecimalPermissionBitfield: converte BigInt para string decimal canônica', () => {
  assert.equal(toDecimalPermissionBitfield(0n), '0');
  assert.equal(toDecimalPermissionBitfield(68624n), '68624');
  assert.equal(toDecimalPermissionBitfield(M_P5_ALLOW), '68608');
  assert.equal(toDecimalPermissionBitfield(M_P5_DENY), '70368744226816');
});

// ---------------------------------------------------------------------------
// Composição de allow/deny (Cx3 / P5)
// ---------------------------------------------------------------------------

test('composePermissionOverwrite: compõe o design do PUT do tópico no #geral', () => {
  const result = composePermissionOverwrite({ allow: '68608', deny: '70368744226816' });
  assert.equal(result.ok, true);
  assert.equal(result.errorKind, null);
  assert.equal(result.allow, M_P5_ALLOW);
  assert.equal(result.deny, M_P5_DENY);
});

test('composePermissionOverwrite: rejeita bitfield malformado antes de compor', () => {
  const result = composePermissionOverwrite({ allow: 'abc', deny: '0' });
  assert.equal(result.ok, false);
  assert.equal(result.errorKind, 'invalid_bitfield');
});

test('composePermissionOverwrite: rejeita representação não canônica', () => {
  const result = composePermissionOverwrite({ allow: '010', deny: '0' });
  assert.equal(result.ok, false);
  assert.equal(result.errorKind, 'invalid_bitfield');
});

test('composePermissionOverwrite: detecta colisão entre allow e deny', () => {
  const result = composePermissionOverwrite({ allow: '1024', deny: '1024' });
  assert.equal(result.ok, false);
  assert.equal(result.errorKind, 'allow_deny_collision');
});

test('composePermissionOverwrite: bloqueia P5 quando bit bloqueada está em allow', () => {
  const result = composePermissionOverwrite({ allow: '32768', deny: '0' });
  assert.equal(result.ok, false);
  assert.equal(result.errorKind, 'p5_conflict');
});

test('composePermissionOverwrite: bloqueia P5 quando bit permitido está em deny', () => {
  const result = composePermissionOverwrite({ allow: '65536', deny: '2048' });
  assert.equal(result.ok, false);
  assert.equal(result.errorKind, 'p5_conflict');
});

// ---------------------------------------------------------------------------
// Planos de overwrites
// ---------------------------------------------------------------------------

test('plano POST inicial de #geral: @everyone deny ViewChannel, bot Member allow ViewChannel, sem P5', () => {
  const plan = planInitialGeneralChannelPost('bot-member-1');
  assert.equal(plan.ok, true);
  assert.equal(plan.overwrites.length, 2);
  assert.deepEqual(plan.omitted, ['topicRole', 'moderator']);

  const everyone = plan.overwrites.find((o) => o.subject === '@everyone');
  assert.ok(everyone);
  assert.equal(everyone.allow, '0');
  assert.equal(everyone.deny, '1024');

  const bot = plan.overwrites.find((o) => o.subject === 'member:bot-member-1');
  assert.ok(bot);
  assert.equal(bot.allow, '1024');
  assert.equal(bot.deny, '0');

  const blockedBitsInAllow = plan.overwrites.some((o) => (BigInt(o.allow) & M_P5_DENY) !== 0n);
  assert.equal(blockedBitsInAllow, false);
  const designAllowedInDeny = plan.overwrites.some(
    (o) => o.subject !== '@everyone' && (BigInt(o.deny) & M_P5_ALLOW) !== 0n,
  );
  assert.equal(designAllowedInDeny, false);
});

test('plano POST inicial de #geral: não inclui cargo do tópico nem moderador', () => {
  const plan = planInitialGeneralChannelPost('bot-member-1');
  assert.deepEqual(
    plan.overwrites.map((o) => o.subject).sort(),
    ['@everyone', 'member:bot-member-1'],
  );
});

test('plano PUT do cargo do tópico no #geral: allow design, deny design, sem colisão/P5', () => {
  const plan = planTopicRoleGeneralOverwrite('role-topic-1');
  assert.equal(plan.composition.ok, true);
  assert.equal(plan.composition.errorKind, null);
  assert.ok(plan.overwrite);
  assert.equal(plan.overwrite.subject, 'role:role-topic-1');
  assert.equal(plan.overwrite.allow, '68608');
  assert.equal(plan.overwrite.deny, '70368744226816');

  // Seis bits: 3 permitidos (View/Send/Read) + 3 bloqueados (Attach/Embed/SendVoice).
  assert.equal(countBits(68608n), 3n);
  assert.equal(countBits(70368744226816n), 3n);
});

test('plano PUT do cargo do tópico no #geral: preserva bits não administrados da base', () => {
  const plan = planTopicRoleGeneralOverwrite('role-topic-1', '16', '0');
  assert.equal(plan.composition.ok, true);
  assert.ok(plan.overwrite);
  // 16 = ManageChannels (bit não administrado); permanece preservado no allow final.
  assert.equal(plan.overwrite.allow, '68624');
  assert.equal(plan.overwrite.deny, '70368744226816');
});

test('plano PUT do moderador: allow 68624, deny zero', () => {
  const plan = planModeratorOverwrite();
  assert.equal(plan.composition.ok, true);
  assert.equal(plan.composition.errorKind, null);
  assert.ok(plan.overwrite);
  assert.equal(plan.overwrite.subject, 'moderator');
  assert.equal(plan.overwrite.allow, '68624');
  assert.equal(plan.overwrite.deny, '0');
});

test('plano PUT do moderador: aceita deny base fora do allow do moderador', () => {
  const plan = planModeratorOverwrite('0', '2');
  assert.equal(plan.composition.ok, true);
  assert.ok(plan.overwrite);
  assert.equal(plan.overwrite.deny, '2');
});

test('plano PUT do moderador: preserva bits não administrados do allow base', () => {
  const plan = planModeratorOverwrite('268435456', '0');
  assert.equal(plan.composition.ok, true);
  assert.ok(plan.overwrite);
  assert.equal((BigInt(plan.overwrite.allow) & M_P5_ALLOW), M_P5_ALLOW);
  assert.ok((BigInt(plan.overwrite.allow) & 268435456n) !== 0n);
});

test('plano PUT do moderador: bloqueia colisão entre allow e deny preexistentes', () => {
  const plan = planModeratorOverwrite('268435456', '268435456');
  assert.equal(plan.composition.ok, false);
  assert.equal(plan.composition.errorKind, 'allow_deny_collision');
  assert.equal(plan.overwrite, null);
});

test('plano PUT do moderador: bloqueia deny com permissão obrigatória do design', () => {
  const plan = planModeratorOverwrite('0', '1024');
  assert.equal(plan.composition.ok, false);
  assert.equal(plan.composition.errorKind, 'allow_deny_collision');
  assert.equal(plan.overwrite, null);
});

test('plano PUT do moderador: rejeita bitfield inválido antes de compor', () => {
  const plan = planModeratorOverwrite('abc', '0');
  assert.equal(plan.composition.ok, false);
  assert.equal(plan.composition.errorKind, 'invalid_bitfield');
  assert.equal(plan.overwrite, null);
});

test('plano de categoria privada: sem P5 aplicado e sem concessão manual pendente', () => {
  const plan = planPrivateCategoryOverwrites('role-topic-1', 'bot-member-1');
  assert.equal(plan.ok, true);
  assert.equal(plan.p5Applied, false);
  assert.equal(plan.manualP5GrantPending, false);
  assert.equal(plan.overwrites.length, 4);

  const everyone = plan.overwrites.find((o) => o.subject === '@everyone');
  assert.ok(everyone);
  assert.equal(everyone.allow, '0');
  assert.equal(everyone.deny, '1024');

  const bot = plan.overwrites.find((o) => o.subject === 'member:bot-member-1');
  assert.ok(bot);
  assert.equal(bot.allow, '1024');
  assert.equal(bot.deny, '0');

  const moderator = plan.overwrites.find((o) => o.subject === 'moderator');
  assert.ok(moderator);
  assert.equal(moderator.allow, '68624');
  assert.equal(moderator.deny, '0');

  const topic = plan.overwrites.find((o) => o.subject === 'role:role-topic-1');
  assert.ok(topic);
  assert.equal(topic.allow, '68608');
  assert.equal(topic.deny, '0');
});

test('plano de categoria privada: sem nenhum deny P5 em nenhum overwrite', () => {
  const plan = planPrivateCategoryOverwrites('role-topic-1', 'bot-member-1');
  for (const overwrite of plan.overwrites) {
    assert.equal((BigInt(overwrite.allow) & M_P5_DENY) === 0n, true);
    assert.equal((BigInt(overwrite.deny) & M_P5_DENY) === 0n, true);
  }
});

// ---------------------------------------------------------------------------
// Verificação de conflitos
// ---------------------------------------------------------------------------

test('checkOverwriteConflicts: overwrite do tópico no #geral não conflita', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
  ], 'role-topic-1');
  assert.equal(result.ok, true);
  assert.deepEqual(result.conflicts, []);
});

test('checkOverwriteConflicts: detecta overwrite que permite AttachFiles ao tópico', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '32768', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: detecta overwrite que nega SendMessages ao tópico', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '1024', deny: '2048' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: @everyone negando ViewChannel não é conflito P5', () => {
  const result = checkOverwriteConflicts([
    { subject: '@everyone', allow: '0', deny: '1024' },
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.conflicts, []);
});

test('checkOverwriteConflicts: rejeita tópico sem um dos três bits obrigatórios de allow', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '67584', deny: '70368744226816' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: rejeita tópico sem um dos três denies P5', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: outro Role não pode reabilitar AttachFiles ao tópico', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
    { subject: 'role:role-outro', allow: '32768', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: outro Role não pode reabilitar EmbedLinks ao tópico', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
    { subject: 'role:role-outro', allow: '16384', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: outro Role não pode reabilitar SendVoiceMessages ao tópico', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
    { subject: 'role:role-outro', allow: '70368744177664', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: Member overwrite não pode reabilitar bit P5 ao tópico', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
    { subject: 'member:member-1', allow: '32768', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: subject desconhecido bloqueia a verificação', () => {
  const result = checkOverwriteConflicts([
    { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
    { subject: 'mystery', allow: '0', deny: '0' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: ID duplicado do cargo do tópico bloqueia', () => {
  const overwrite = { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' };
  const result = checkOverwriteConflicts([overwrite, { ...overwrite }], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

test('checkOverwriteConflicts: overwrite do cargo do tópico ausente bloqueia', () => {
  const result = checkOverwriteConflicts([
    { subject: '@everyone', allow: '0', deny: '1024' },
  ], 'role-topic-1');
  assert.equal(result.ok, false);
  assert.equal(result.conflicts.length, 1);
});

// ---------------------------------------------------------------------------
// Planejamento de provisionamento de tópico
// ---------------------------------------------------------------------------

test('planTopicProvisioning: tópico inválido retorna BLOCKED', () => {
  const plan = planTopicProvisioning({
    topicName: 'INVALID!',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.ok(plan.reason);
  assert.ok(plan.reason.startsWith('topico_invalido:'));
});

test('planTopicProvisioning: novo tópico sem topicRoleId produz READY_TO_CREATE com referência lógica', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.state, 'READY_TO_CREATE');
  assert.equal(plan.topic?.roleId, null);
  assert.equal(plan.topic?.roleRef, 'plannedTopicRole');
  const template = plan.overwrites.find((o) => o.subject === 'role:plannedTopicRole');
  assert.ok(template);
  assert.equal(template.template, true);
  assert.equal(template.allow, '68608');
  assert.equal(template.deny, '70368744226816');
});

test('planTopicProvisioning: tópico novo sem conflitos retorna READY_TO_CREATE', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.state, 'READY_TO_CREATE');
  assert.equal(plan.reason, null);
  assert.deepEqual(plan.needs, [
    'create_topic_role',
    'create_private_category',
    'create_general_channel',
    'topic_overwrite_put',
    'moderator_overwrite_put',
    'post_verifications',
  ]);
  assert.equal(plan.manualP5GrantPending, false);
  assert.equal(plan.overwrites.length, 4);
});

test('planTopicProvisioning: tópico novo planeja overwrites de design e sem P5 antecipado', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  const topicPut = plan.overwrites.find((o) => o.subject === 'role:role-topic-1');
  assert.ok(topicPut);
  assert.equal(topicPut.allow, '68608');
  assert.equal(topicPut.deny, '70368744226816');
  const moderatorPut = plan.overwrites.find((o) => o.subject === 'moderator');
  assert.ok(moderatorPut);
  assert.equal(moderatorPut.allow, '68624');
});

test('planTopicProvisioning: capacidade insuficiente retorna BLOCKED', () => {
  const channels = [];
  for (let i = 0; i < 500; i += 1) {
    channels.push({ id: `channel-${i}`, name: `canal-${i}`, type: 0, parentId: null, position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') });
  }
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.ok(plan.reason);
  assert.ok(plan.reason.startsWith('capacidade_indisponivel:'));
});

test('planTopicProvisioning: cargo isolado retorna BLOCKED', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [{ id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n }], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.equal(plan.reason, 'cargo_isolado');
});

test('planTopicProvisioning: categoria isolada retorna BLOCKED', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [{ id: 'category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') }] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.ok(plan.reason === 'categoria_isolada' || plan.reason === 'topico_com_issue:orphan_category');
});

test('planTopicProvisioning: par existente e válido retorna READY_TO_ADOPT', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-seridor', name: 'SERVIDOR', type: 4, parentId: null, position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.state, 'READY_TO_ADOPT');
  assert.equal(plan.reason, null);
  assert.deepEqual(plan.needs, ['verify_p5', 'adopt_overwrites']);
});

test('planTopicProvisioning: par divergente/conflitante retorna BLOCKED', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1b', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-seridor', name: 'SERVIDOR', type: 4, parentId: null, position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.ok(plan.reason);
  assert.ok(plan.reason.startsWith('topico_com_issue:'));
});

test('planTopicProvisioning: par existente com #geral válido e comprovável retorna NO_OP', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-seridor', name: 'SERVIDOR', type: 4, parentId: null, position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      {
        id: 'channel-general-topic',
        name: 'geral',
        type: 0,
        parentId: 'channel-category-topic',
        position: null,
        obfuscated: false,
        unknown: false,
        unrecognizedType: false,
        inconsistent: false,
        source: /** @type {'rest'} */ ('rest'),
        permissionOverwrites: [
          { subject: '@everyone', allow: '0', deny: '1024' },
          { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
          { subject: 'role:moderator-role-1', allow: '68624', deny: '0' },
        ],
      },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.state, 'NO_OP');
  assert.equal(plan.manualP5GrantPending, false);
  assert.deepEqual(plan.needs, []);
});

test('planTopicProvisioning: #geral existente com overwrites inseguros retorna BLOCKED', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      {
        id: 'channel-general-topic',
        name: 'geral',
        type: 0,
        parentId: 'channel-category-topic',
        position: null,
        obfuscated: false,
        unknown: false,
        unrecognizedType: false,
        inconsistent: false,
        source: /** @type {'rest'} */ ('rest'),
        permissionOverwrites: [
          { subject: '@everyone', allow: '0', deny: '1024' },
          { subject: 'role:role-topic-1', allow: '68608', deny: '0' },
        ],
      },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.equal(plan.reason, 'geral_overwrites_inseguros');
});

test('planTopicProvisioning: #geral existente com metadados de overwrite indisponíveis retorna BLOCKED', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      {
        id: 'channel-general-topic',
        name: 'geral',
        type: 0,
        parentId: 'channel-category-topic',
        position: null,
        obfuscated: false,
        unknown: false,
        unrecognizedType: false,
        inconsistent: false,
        source: /** @type {'rest'} */ ('rest'),
      },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.equal(plan.reason, 'geral_overwrites_indisponiveis');
});

test('planTopicProvisioning: #geral com tipo desconhecido/inconsistente retorna BLOCKED', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      {
        id: 'channel-general-topic',
        name: 'geral',
        type: null,
        parentId: 'channel-category-topic',
        position: null,
        obfuscated: false,
        unknown: true,
        unrecognizedType: false,
        inconsistent: false,
        source: /** @type {'rest'} */ ('rest'),
        permissionOverwrites: [],
      },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.equal(plan.reason, 'geral_inconsistente');
});

test('planTopicProvisioning: não exige concessão manual P5 por tópico no plano', () => {
  const createPlan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(createPlan.manualP5GrantPending, false);
  assert.ok(!createPlan.needs.includes('manual_p5_grant'));

  const adoptSnapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
    ],
  };
  const adoptPlan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: adoptSnapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(adoptPlan.state, 'READY_TO_ADOPT');
  assert.equal(adoptPlan.manualP5GrantPending, false);
  assert.ok(!adoptPlan.needs.includes('manual_p5_grant'));
  assert.ok(adoptPlan.needs.includes('verify_p5'));
});

test('planTopicProvisioning: não executa operações de escrita no Discord', () => {
  const writeMethod = () => {
    throw new Error('write method should not be called');
  };
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n, create: writeMethod, edit: writeMethod, delete: writeMethod },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      {
        id: 'channel-category-topic',
        name: 'DANIELA',
        type: 4,
        parentId: 'guild-1',
        position: null,
        obfuscated: false,
        unknown: false,
        unrecognizedType: false,
        inconsistent: false,
        source: /** @type {'rest'} */ ('rest'),
        create: writeMethod,
        edit: writeMethod,
        delete: writeMethod,
        permissionOverwrites: /** @type {any} */ ({ create: writeMethod, edit: writeMethod, delete: writeMethod }),
      },
    ],
  };

  assert.doesNotThrow(() => {
    planTopicProvisioning({
      topicName: 'daniela',
      snapshot,
      botMemberId: 'bot-member-1',
      memberRoleId: 'member-role-1',
      moderatorRoleId: 'moderator-role-1',
      topicRoleId: 'role-topic-1',
    });
  });
});

test('planTopicProvisioning: novo tópico usa referência lógica sem inventar Snowflake', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  assert.equal(plan.state, 'READY_TO_CREATE');
  assert.equal(plan.topic?.roleId, null);
  assert.equal(plan.topic?.roleRef, PLANNED_TOPIC_ROLE_REF);
  assert.equal(plan.overwrites.some((o) => /^role:[0-9]+$/.test(o.subject)), false);
  assert.ok(plan.overwrites.some((o) => o.subject === `role:${PLANNED_TOPIC_ROLE_REF}` && o.template === true));
});

test('planTopicProvisioning: adoção sem ID real produz BLOCKED', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.equal(plan.reason, 'topic_role_id_ausente');
});

test('planTopicProvisioning: NO_OP sem IDs reais produz BLOCKED', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
      {
        id: 'channel-general-topic',
        name: 'geral',
        type: 0,
        parentId: 'channel-category-topic',
        position: null,
        obfuscated: false,
        unknown: false,
        unrecognizedType: false,
        inconsistent: false,
        source: /** @type {'rest'} */ ('rest'),
        permissionOverwrites: [
          { subject: '@everyone', allow: '0', deny: '1024' },
          { subject: 'role:role-topic-1', allow: '68608', deny: '70368744226816' },
        ],
      },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.state, 'BLOCKED');
  assert.equal(plan.reason, 'topic_role_id_ausente');
});

test('bindTopicRoleId: vinculação válida substitui referência lógica em #geral e categoria e preserva Cx3/P5', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  const bound = bindTopicRoleId(plan, '123456789012345678');
  assert.equal(bound.state, 'READY_TO_CREATE');
  assert.equal(bound.topic?.roleId, '123456789012345678');
  assert.equal(bound.topic?.roleRef, undefined);

  const geralTopic = bound.overwrites.find((o) => o.subject === 'role:123456789012345678');
  assert.ok(geralTopic);
  assert.equal(geralTopic.allow, '68608');
  assert.equal(geralTopic.deny, '70368744226816');
  assert.equal(geralTopic.template, undefined);

  const categoryTopic = bound.categoryOverwrites.find((o) => o.subject === 'role:123456789012345678');
  assert.ok(categoryTopic);
  assert.equal(categoryTopic.allow, '68608');
  assert.equal(categoryTopic.deny, '0');

  const allOverwrites = [...bound.overwrites, ...bound.categoryOverwrites];
  assert.equal(allOverwrites.some((o) => o.subject === `role:${PLANNED_TOPIC_ROLE_REF}`), false);
  assert.equal(allOverwrites.some((o) => o.template === true), false);
});

test('bindTopicRoleId: vinculação duplicada é rejeitada', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  const bound = bindTopicRoleId(plan, '123456789012345678');
  assert.throws(() => bindTopicRoleId(bound, '223456789012345678'), /duplicada|sem referência/i);
});

test('bindTopicRoleId: ID inválido é rejeitado (vazio, espaço, letras, negativo, zero, não canônico, ausência, ref lógica)', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  const invalid = ['', '   ', 'abc', '-1', '0', '01', '1a', PLANNED_TOPIC_ROLE_REF, null, undefined, 123];
  for (const value of invalid) {
    assert.throws(() => bindTopicRoleId(plan, /** @type {any} */ (value)), /inválido/i);
  }
});

test('planTopicProvisioning: READY_TO_CREATE inclui overwrites da categoria com referência lógica e sem P5', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  assert.equal(plan.state, 'READY_TO_CREATE');
  const cat = plan.categoryOverwrites;
  assert.ok(Array.isArray(cat));
  assert.deepEqual(cat.find((o) => o.subject === '@everyone'), { subject: '@everyone', allow: '0', deny: '1024' });
  assert.deepEqual(cat.find((o) => o.subject === 'member:bot-member-1'), { subject: 'member:bot-member-1', allow: '1024', deny: '0' });
  assert.deepEqual(cat.find((o) => o.subject === 'moderator'), { subject: 'moderator', allow: '68624', deny: '0' });
  const topicCat = cat.find((o) => o.subject === `role:${PLANNED_TOPIC_ROLE_REF}`);
  assert.deepEqual(topicCat, { subject: `role:${PLANNED_TOPIC_ROLE_REF}`, allow: '68608', deny: '0', template: true });
  assert.equal(plan.manualP5GrantPending, false);
});

test('planTopicProvisioning: cargo do tópico presente nos planos da categoria e de #geral', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  const geralTopic = plan.overwrites.find((o) => o.subject === `role:${PLANNED_TOPIC_ROLE_REF}`);
  const catTopic = plan.categoryOverwrites.find((o) => o.subject === `role:${PLANNED_TOPIC_ROLE_REF}`);
  assert.ok(geralTopic);
  assert.ok(catTopic);
  assert.equal(geralTopic.template, true);
  assert.equal(catTopic.template, true);
});

test('planTopicProvisioning: READY_TO_ADOPT contempla overwrites necessários da categoria', () => {
  const snapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
    ],
  };
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(plan.state, 'READY_TO_ADOPT');
  assert.ok(Array.isArray(plan.categoryOverwrites));
  assert.ok(plan.categoryOverwrites.some((o) => o.subject === '@everyone' && o.deny === '1024'));
  assert.ok(plan.categoryOverwrites.some((o) => o.subject === 'member:bot-member-1' && o.allow === '1024'));
  assert.ok(plan.categoryOverwrites.some((o) => o.subject === 'moderator' && o.allow === '68624'));
  assert.ok(plan.categoryOverwrites.some((o) => o.subject === 'role:role-topic-1' && o.allow === '68608' && o.deny === '0'));
});

test('bindTopicRoleId: aceita Snowflake decimal positivo canônico sem tamanho fixo arbitrário', () => {
  const plan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  const id = '123456789012345678901234567890';
  const bound = bindTopicRoleId(plan, id);
  assert.equal(bound.topic?.roleId, id);
  assert.ok(bound.overwrites.some((o) => o.subject === `role:${id}`));
  assert.ok(bound.categoryOverwrites.some((o) => o.subject === `role:${id}`));
});

test('planTopicProvisioning: P5 não exige concessão manual por tópico nos estados aplicáveis', () => {
  const createPlan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: { guildId: 'guild-1', roles: [], channels: [] },
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
  });
  assert.equal(createPlan.manualP5GrantPending, false);
  assert.ok(!createPlan.needs.includes('manual_p5_grant'));

  const adoptSnapshot = {
    guildId: 'guild-1',
    roles: [
      { id: 'guild-1', name: '@everyone', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'member-role-1', name: 'membro', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'moderator-role-1', name: 'moderador', managed: false, editable: true, permissionsBitfield: 0n },
      { id: 'role-topic-1', name: 'daniela', managed: false, editable: true, permissionsBitfield: 0n },
    ],
    channels: [
      { id: 'channel-category-topic', name: 'DANIELA', type: 4, parentId: 'guild-1', position: null, obfuscated: false, unknown: false, unrecognizedType: false, inconsistent: false, source: /** @type {'rest'} */ ('rest') },
    ],
  };
  const adoptPlan = planTopicProvisioning({
    topicName: 'daniela',
    snapshot: adoptSnapshot,
    botMemberId: 'bot-member-1',
    memberRoleId: 'member-role-1',
    moderatorRoleId: 'moderator-role-1',
    topicRoleId: 'role-topic-1',
  });
  assert.equal(adoptPlan.state, 'READY_TO_ADOPT');
  assert.equal(adoptPlan.manualP5GrantPending, false);
  assert.ok(!adoptPlan.needs.includes('manual_p5_grant'));
  assert.ok(adoptPlan.needs.includes('verify_p5'));
});
