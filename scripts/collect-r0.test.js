import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildReportFileStem,
  buildReportPaths,
  collectR0,
  formatErrorMessage,
  isMainModule,
  redactSecrets,
  resolveCollectorConfig,
  waitForClientReady,
} from './collect-r0.js';

/**
 * @returns {Promise<string>}
 */
async function makeTempDir() {
  return mkdtemp(path.join(os.tmpdir(), 'rukia-r0-'));
}

/**
 * @param {Record<string, unknown>} [overrides]
 * @returns {any}
 */
function makeMockClient(overrides = {}) {
  /** @type {Record<string, Function[]>} */
  const listeners = {};
  const client = {
    ready: false,
    loginCalls: /** @type {string[]} */ ([]),
    destroyCalls: 0,
    fetchCalls: /** @type {string[]} */ ([]),
    sentMessages: /** @type {unknown[]} */ ([]),
    guilds: {
      cache: new Map(),
      fetch: async (/** @type {string} */ id) => {
        client.fetchCalls.push(id);
        return client.guilds.cache.get(id) ?? null;
      },
    },
    isReady: () => client.ready,
    once: (/** @type {string} */ event, /** @type {Function} */ fn) => {
      listeners[event] = listeners[event] ?? [];
      listeners[event].push(fn);
      return client;
    },
    off: (/** @type {string} */ event, /** @type {Function} */ fn) => {
      listeners[event] = (listeners[event] ?? []).filter((listener) => listener !== fn);
      return client;
    },
    emit: (/** @type {string} */ event, /** @type {unknown} */ value) => {
      for (const fn of listeners[event] ?? []) fn(value);
    },
    listenerCount: (/** @type {string} */ event) => (listeners[event] ?? []).length,
    login: async (/** @type {string} */ token) => {
      client.loginCalls.push(token);
      client.ready = true;
      queueMicrotask(() => client.emit('clientReady', client));
      return token;
    },
    destroy: async () => {
      client.destroyCalls += 1;
      client.ready = false;
    },
    ...overrides,
  };
  return client;
}

test('resolveCollectorConfig: valida DISCORD_TOKEN e GUILD_ID ausentes', () => {
  const result = resolveCollectorConfig({});
  assert.deepEqual(result, { ok: false, missing: ['DISCORD_TOKEN', 'GUILD_ID'] });

  const partial = resolveCollectorConfig({ DISCORD_TOKEN: 'token' });
  assert.deepEqual(partial, { ok: false, missing: ['GUILD_ID'] });
});

test('resolveCollectorConfig: aceita config vÃ¡lida sem expor valores', () => {
  const result = resolveCollectorConfig({ DISCORD_TOKEN: 'abc', GUILD_ID: '123' }, '/tmp/reports');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.config.token, 'abc');
    assert.equal(result.config.guildId, '123');
    assert.equal(path.isAbsolute(result.config.reportsDir), true);
  }
});

test('buildReportFileStem/buildReportPaths: nomes Ãºnicos e seguros', () => {
  const stem = buildReportFileStem('123456', '2026-12-01T12:34:56.789Z');
  assert.equal(stem, 'r0-123456-2026-12-01T12-34-56-789Z');

  const paths = buildReportPaths('/tmp/reports-r0', '123456', '2026-12-01T12:34:56.789Z');
  assert.equal(paths.jsonPath, path.join(path.resolve('/tmp/reports-r0'), 'r0-123456-2026-12-01T12-34-56-789Z.json'));
  assert.equal(paths.markdownPath, path.join(path.resolve('/tmp/reports-r0'), 'r0-123456-2026-12-01T12-34-56-789Z.md'));
});

test('collectR0: grava JSON e Markdown, nÃ£o sobrescreve relatÃ³rios anteriores', async () => {
  const reportsDir = await makeTempDir();
  const existingJson = path.join(reportsDir, 'r0-123-2026-12-01T12-34-56-789Z.json');
  const existingMd = path.join(reportsDir, 'r0-123-2026-12-01T12-34-56-789Z.md');
  await writeFile(existingJson, '{"old":true}\n', 'utf8');
  await writeFile(existingMd, '# old\n', 'utf8');

  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123', name: 'RUKIA' });
  /** @type {string[]} */
  const writes = [];

  const result = await collectR0(
    { token: 'secret-token', guildId: '123', reportsDir },
    {
      createClient: () => client,
      fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [{ id: 'c1' }] }),
      generateReport: () => ({ json: '{"ok":true}\n', markdown: '# R0\n' }),
      nowIso: () => '2026-12-01T12:34:56.790Z',
      writeTextFile: async (filePath, content) => {
        writes.push(filePath);
        await writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
      },
      logger: { info: () => {}, error: () => {} },
    },
  );

  const expectedJson = path.join(reportsDir, 'r0-123-2026-12-01T12-34-56-790Z.json');
  const expectedMd = path.join(reportsDir, 'r0-123-2026-12-01T12-34-56-790Z.md');
  assert.equal(result.jsonPath, expectedJson);
  assert.equal(result.markdownPath, expectedMd);
  assert.deepEqual(writes, [expectedJson, expectedMd]);
  assert.equal(await readFile(expectedJson, 'utf8'), '{"ok":true}\n');
  assert.equal(await readFile(expectedMd, 'utf8'), '# R0\n');
  // relatÃ³rios anteriores preservados
  assert.equal(await readFile(existingJson, 'utf8'), '{"old":true}\n');
  assert.equal(await readFile(existingMd, 'utf8'), '# old\n');

  const result2 = await collectR0(
    { token: 'secret-token', guildId: '123', reportsDir },
    {
      createClient: () => makeMockClient({ guilds: { cache: new Map([['123', { id: '123' }]]), fetch: async () => ({ id: '123' }) } }),
      fetchSnapshot: async () => ({ guildId: '123', roles: [], channels: [] }),
      generateReport: () => ({ json: '{"new":true}\n', markdown: '# new\n' }),
      nowIso: () => '2026-12-01T12:35:00.000Z',
      logger: { info: () => {}, error: () => {} },
    },
  );

  const files = (await readdir(reportsDir)).sort();
  assert.equal(files.length, 6);
  assert.ok(files.includes('r0-123-2026-12-01T12-34-56-789Z.json'));
  assert.ok(files.includes('r0-123-2026-12-01T12-34-56-789Z.md'));
  assert.ok(files.includes('r0-123-2026-12-01T12-34-56-790Z.json'));
  assert.ok(files.includes('r0-123-2026-12-01T12-34-56-790Z.md'));
  assert.ok(files.includes('r0-123-2026-12-01T12-35-00-000Z.json'));
  assert.ok(files.includes('r0-123-2026-12-01T12-35-00-000Z.md'));
  assert.notEqual(result.jsonPath, result2.jsonPath);
});

test('collectR0: encerra cliente apÃ³s sucesso', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });

  await collectR0(
    { token: 'secret-token', guildId: '123', reportsDir },
    {
      createClient: () => client,
      fetchSnapshot: async () => ({ guildId: '123', roles: [], channels: [] }),
      generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
      nowIso: () => '2026-12-01T00:00:00.000Z',
      logger: { info: () => {}, error: () => {} },
    },
  );

  assert.equal(client.loginCalls.length, 1);
  assert.equal(client.destroyCalls, 1);
});

test('collectR0: encerra cliente apÃ³s falha e nÃ£o vaza token', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });
  const errors = /** @type {string[]} */ ([]);

  await assert.rejects(
    () => collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => {
          throw new Error('falha com secret-token');
        },
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        logger: { info: () => {}, error: (msg) => errors.push(msg) },
      },
    ),
    /falha com secret-token/,
  );

  assert.equal(client.destroyCalls, 1);
  assert.ok(errors.every((msg) => !msg.includes('secret-token')));
});

test('collectR0: somente leitura - sem operaÃ§Ãµes de escrita no Discord', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });
  client.channels = { create: () => { throw new Error('write'); } };
  client.guilds.create = () => { throw new Error('write'); };

  /** @type {any} */
  const guild = client.guilds.cache.get('123');
  guild.channels = { create: () => { throw new Error('write'); }, edit: () => { throw new Error('write'); } };
  guild.roles = { create: () => { throw new Error('write'); }, edit: () => { throw new Error('write'); } };

  const result = await collectR0(
    { token: 'secret-token', guildId: '123', reportsDir },
    {
      createClient: () => client,
      fetchSnapshot: async (g) => {
        assert.equal(g, guild);
        return { guildId: '123', roles: [], channels: [] };
      },
      generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
      nowIso: () => '2026-12-01T00:00:00.000Z',
      logger: { info: () => {}, error: () => {} },
    },
  );

  assert.equal(result.channelCount, 0);
  assert.equal(client.destroyCalls, 1);
});

test('isMainModule: nÃ£o marca importaÃ§Ã£o como execuÃ§Ã£o direta', () => {
  assert.equal(isMainModule('/some/other.js', 'file:///repo/scripts/collect-r0.js'), false);
  assert.equal(isMainModule(undefined, 'file:///repo/scripts/collect-r0.js'), false);
});

test('redactSecrets/formatErrorMessage: remove token', () => {
  assert.equal(redactSecrets('erro secret-token aqui', 'secret-token'), 'erro [REDACTED] aqui');
  assert.equal(formatErrorMessage(new Error('x secret-token y'), 'secret-token'), 'x [REDACTED] y');
});

test('collectR0: falha no login encerra cliente e propaga erro redigÃ­vel', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.login = async (/** @type {string} */ token) => {
    client.loginCalls.push(token);
    throw new Error(`login falhou secret-token`);
  };

  await assert.rejects(
    () => collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        timeoutMs: 50,
        logger: { info: () => {}, error: () => {} },
      },
    ),
    /login falhou/,
  );

  assert.equal(client.destroyCalls, 1);
});

test('collectR0: falha na gravaÃ§Ã£o encerra cliente', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });

  await assert.rejects(
    () => collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        writeTextFile: async () => {
          throw new Error('falha gravaÃ§Ã£o secret-token');
        },
        nowIso: () => '2026-12-01T00:00:00.000Z',
        logger: { info: () => {}, error: () => {} },
      },
    ),
    /falha gravaÃ§Ã£o/,
  );

  assert.equal(client.destroyCalls, 1);
});

test('collectR0: falha no destroy é logada sem vazar token e resulta em falha controlada', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });
  client.destroy = async () => {
    client.destroyCalls += 1;
    throw new Error('destroy secret-token');
  };
  const errors = /** @type {string[]} */ ([]);

  await assert.rejects(
    () => collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        logger: { info: () => {}, error: (msg) => errors.push(msg) },
      },
    ),
    /Encerramento incompleto/,
  );

  assert.equal(client.destroyCalls, 1);
  assert.ok(errors.some((msg) => msg.includes('[REDACTED]')));
  assert.ok(errors.every((msg) => !msg.includes('secret-token')));
});

test('waitForClientReady: timeout evita espera indefinida', async () => {
  const client = makeMockClient();
  client.login = async () => 'ok'; // nunca fica ready
  await assert.rejects(
    () => waitForClientReady(client, 20),
    /Tempo limite/,
  );
});

test('collectR0: falha no login cancela espera por ClientReady imediatamente (sem timer/listeners pendentes)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    client.login = async (/** @type {string} */ token) => {
      client.loginCalls.push(token);
      throw new Error('login falhou');
    };

    await assert.rejects(
      () => collectR0(
        { token: 'secret-token', guildId: '123', reportsDir },
        {
          createClient: () => client,
          fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
          generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
          nowIso: () => '2026-12-01T00:00:00.000Z',
          timeoutMs: 30_000,
          logger: { info: () => {}, error: () => {} },
        },
      ),
      /login falhou/,
    );

    assert.equal(client.listenerCount('clientReady'), 0);
    assert.equal(client.listenerCount('error'), 0);

    // Se o timer de 30s ainda estivesse ativo, avanÃ§ar o relÃ³gio faria o reject pendente vazar.
    mock.timers.tick(30_000);
    await Promise.resolve();
    await Promise.resolve();
  } finally {
    mock.timers.reset();
  }
});

test('collectR0: login pendente nÃ£o mantÃ©m processo indefinidamente (deadline total)', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {Array<unknown>} */
  const unhandled = [];
  /** @param {unknown} reason */
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    client.login = () => new Promise(() => {}); // nunca resolve

    const p = collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        timeoutMs: 30_000,
        logger: { info: () => {}, error: () => {} },
      },
    );
    void p.catch(() => {});

    mock.timers.tick(30_000);
    await assert.rejects(p, /Tempo limite na conexão com o Discord/);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(client.destroyCalls, 1);
    assert.equal(client.listenerCount('clientReady'), 0);
    assert.equal(client.listenerCount('error'), 0);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    mock.timers.reset();
  }
});

test('collectR0: timeout antes de ClientReady encerra cliente e remove listeners/timers', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    client.login = async (/** @type {string} */ token) => {
      client.loginCalls.push(token);
      return token; // login resolve, mas ready nunca chega
    };

    const p = collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        timeoutMs: 30_000,
        logger: { info: () => {}, error: () => {} },
      },
    );
    void p.catch(() => {});

    mock.timers.tick(30_000);
    await assert.rejects(p, /Tempo limite na conexão com o Discord/);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(client.destroyCalls, 1);
    assert.equal(client.listenerCount('clientReady'), 0);
    assert.equal(client.listenerCount('error'), 0);
  } finally {
    mock.timers.reset();
  }
});

test('collectR0: destroy pendente além do prazo conclui fluxo com falha controlada e aviso explícito', async () => {
  /** @type {Array<unknown>} */
  const unhandled = [];
  /** @param {unknown} reason */
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    let destroyCalls = 0;
    client.destroy = () => {
      destroyCalls += 1;
      return new Promise(() => {}); // nunca resolve
    };
    const errors = /** @type {string[]} */ ([]);

    await assert.rejects(
      () => collectR0(
        { token: 'secret-token', guildId: '123', reportsDir },
        {
          createClient: () => client,
          fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
          generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
          nowIso: () => '2026-12-01T00:00:00.000Z',
          destroyTimeoutMs: 50,
          logger: { info: () => {}, error: (msg) => errors.push(msg) },
        },
      ),
      /Encerramento incompleto/,
    );

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(destroyCalls, 1);
    assert.ok(errors.some((msg) => msg.includes('não concluiu em 50ms')));
    assert.ok(errors.some((msg) => /recursos de rede podem continuar ativos/i.test(msg)));
    assert.ok(errors.some((msg) => msg.includes('Não foi confirmado o encerramento do socket')));
    assert.ok(errors.every((msg) => !msg.includes('socket foi cancelado') && !msg.includes('socket foi encerrado')));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('collectR0: destroy concluindo antes do prazo permite sucesso', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });
  let destroyCalls = 0;
  client.destroy = async () => {
    destroyCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.ready = false;
  };

  const result = await collectR0(
    { token: 'secret-token', guildId: '123', reportsDir },
    {
      createClient: () => client,
      fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
      generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
      nowIso: () => '2026-12-01T00:00:00.000Z',
      destroyTimeoutMs: 500,
      logger: { info: () => {}, error: () => {} },
    },
  );

  assert.equal(result.guildId, '123');
  assert.equal(destroyCalls, 1);
});

test('collectR0: destroy rejeitado após coleta bem-sucedida retorna falha controlada', async () => {
  /** @type {Array<unknown>} */
  const unhandled = [];
  /** @param {unknown} reason */
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    let destroyCalls = 0;
    client.destroy = async () => {
      destroyCalls += 1;
      throw new Error('destroy falhou');
    };
    const errors = /** @type {string[]} */ ([]);

    await assert.rejects(
      () => collectR0(
        { token: 'secret-token', guildId: '123', reportsDir },
        {
          createClient: () => client,
          fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
          generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
          nowIso: () => '2026-12-01T00:00:00.000Z',
          destroyTimeoutMs: 50,
          logger: { info: () => {}, error: (msg) => errors.push(msg) },
        },
      ),
      /Encerramento incompleto: coleta concluída, mas client\.destroy\(\) falhou; encerramento não confirmado/,
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(destroyCalls, 1);
    assert.ok(errors.some((msg) => msg.includes('erro ao encerrar cliente')));
    assert.ok(errors.some((msg) => msg.includes('coleta concluída, mas client.destroy() falhou; encerramento não confirmado')));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('collectR0: destroy rejeitado após falha de coleta preserva erro original', async () => {
  /** @type {Array<unknown>} */
  const unhandled = [];
  /** @param {unknown} reason */
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    let destroyCalls = 0;
    client.destroy = async () => {
      destroyCalls += 1;
      throw new Error('destroy falhou');
    };
    const errors = /** @type {string[]} */ ([]);

    await assert.rejects(
      () => collectR0(
        { token: 'secret-token', guildId: '123', reportsDir },
        {
          createClient: () => client,
          fetchSnapshot: async () => { throw new Error('falha coleta original'); },
          generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
          nowIso: () => '2026-12-01T00:00:00.000Z',
          destroyTimeoutMs: 50,
          logger: { info: () => {}, error: (msg) => errors.push(msg) },
        },
      ),
      /falha coleta original/,
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(destroyCalls, 1);
    assert.ok(errors.some((msg) => msg.includes('coleta falhou e client.destroy() também falhou')));
    assert.ok(errors.some((msg) => msg.includes('erro ao encerrar cliente')));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('collectR0: destroy rejeitando após timeout não gera unhandled rejection', async () => {
  /** @type {Array<unknown>} */
  const unhandled = [];
  /** @param {unknown} reason */
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    let destroyCalls = 0;
    /** @type {(e: Error) => void} */
    let rejectDestroy = () => {};
    client.destroy = () => {
      destroyCalls += 1;
      return new Promise((_, reject) => { rejectDestroy = reject; });
    };

    await assert.rejects(
      () => collectR0(
        { token: 'secret-token', guildId: '123', reportsDir },
        {
          createClient: () => client,
          fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
          generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
          nowIso: () => '2026-12-01T00:00:00.000Z',
          destroyTimeoutMs: 50,
          logger: { info: () => {}, error: () => {} },
        },
      ),
      /Encerramento incompleto/,
    );

    rejectDestroy(new Error('destroy tardio'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(destroyCalls, 1);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('collectR0: erro original da coleta é preservado quando destroy excede prazo', async () => {
  const reportsDir = await makeTempDir();
  const client = makeMockClient();
  client.guilds.cache.set('123', { id: '123' });
  let destroyCalls = 0;
  client.destroy = () => {
    destroyCalls += 1;
    return new Promise(() => {}); // nunca resolve
  };
  const errors = /** @type {string[]} */ ([]);

  await assert.rejects(
    () => collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => { throw new Error('falha coleta original'); },
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        destroyTimeoutMs: 50,
        logger: { info: () => {}, error: (msg) => errors.push(msg) },
      },
    ),
    /falha coleta original/,
  );

  assert.equal(destroyCalls, 1);
  assert.ok(errors.some((msg) => msg.includes('não concluiu em 50ms')));
});

test('collectR0: não faz chamadas duplicadas a destroy() quando deadline de conexão e finally ocorrem', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const reportsDir = await makeTempDir();
    const client = makeMockClient();
    client.guilds.cache.set('123', { id: '123' });
    let destroyCalls = 0;
    client.destroy = async () => {
      destroyCalls += 1;
      client.ready = false;
    };
    client.login = () => new Promise(() => {}); // nunca resolve, dispara deadline conexão

    const p = collectR0(
      { token: 'secret-token', guildId: '123', reportsDir },
      {
        createClient: () => client,
        fetchSnapshot: async () => /** @type {any} */ ({ guildId: '123', roles: [], channels: [] }),
        generateReport: () => ({ json: '{}\n', markdown: '#\n' }),
        nowIso: () => '2026-12-01T00:00:00.000Z',
        timeoutMs: 30_000,
        destroyTimeoutMs: 5_000,
        logger: { info: () => {}, error: () => {} },
      },
    );
    void p.catch(() => {});

    mock.timers.tick(30_000);
    await assert.rejects(p, /Tempo limite na conexão com o Discord/);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(destroyCalls, 1);
  } finally {
    mock.timers.reset();
  }
});
