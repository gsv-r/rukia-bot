import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import { fetchGuildSnapshot } from '../src/services/topicService.js';
import { generateInventoryReport } from '../src/services/inventoryReport.js';

/** @import { GuildSnapshot } from '../src/services/topicService.js' */

const DEFAULT_REPORTS_DIR = path.resolve(process.cwd(), 'reports', 'r0');

/**
 * @typedef {Object} CollectorConfig
 * @property {string} token
 * @property {string} guildId
 * @property {string} reportsDir
 */

/**
 * @typedef {Object} CollectorLogger
 * @property {(message: string) => void} info
 * @property {(message: string) => void} error
 */

/**
 * @typedef {Object} CollectorDependencies
 * @property {() => Client} createClient
 * @property {(guild: unknown) => Promise<GuildSnapshot>} fetchSnapshot
 * @property {(snapshot: GuildSnapshot, metadata: { collectedAt: string }) => { json: string, markdown: string }} generateReport
 * @property {(dir: string) => Promise<void>} ensureDir
 * @property {(filePath: string, content: string) => Promise<void>} writeTextFile
 * @property {() => string} nowIso
 * @property {number} timeoutMs
 * @property {number} destroyTimeoutMs
 * @property {CollectorLogger} logger
 */

/**
 * @typedef {Object} CollectorResult
 * @property {string} guildId
 * @property {string} collectedAt
 * @property {string} jsonPath
 * @property {string} markdownPath
 * @property {number} channelCount
 */

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [reportsDir]
 * @returns {{ ok: true, config: CollectorConfig } | { ok: false, missing: string[] }}
 */
export function resolveCollectorConfig(env = process.env, reportsDir = DEFAULT_REPORTS_DIR) {
  /** @type {string[]} */
  const missing = [];
  const token = typeof env.DISCORD_TOKEN === 'string' ? env.DISCORD_TOKEN.trim() : '';
  const guildId = typeof env.GUILD_ID === 'string' ? env.GUILD_ID.trim() : '';
  if (token === '') missing.push('DISCORD_TOKEN');
  if (guildId === '') missing.push('GUILD_ID');
  if (missing.length > 0) {
    return { ok: false, missing };
  }
  return {
    ok: true,
    config: {
      token,
      guildId,
      reportsDir: path.resolve(reportsDir),
    },
  };
}

/**
 * @param {string} guildId
 * @param {string} collectedAt
 * @returns {string}
 */
export function buildReportFileStem(guildId, collectedAt) {
  const safeGuildId = guildId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeTimestamp = collectedAt.replace(/[:.]/g, '-');
  return `r0-${safeGuildId}-${safeTimestamp}`;
}

/**
 * @param {string} reportsDir
 * @param {string} guildId
 * @param {string} collectedAt
 * @returns {{ jsonPath: string, markdownPath: string }}
 */
export function buildReportPaths(reportsDir, guildId, collectedAt) {
  const stem = buildReportFileStem(guildId, collectedAt);
  const dir = path.resolve(reportsDir);
  return {
    jsonPath: path.join(dir, `${stem}.json`),
    markdownPath: path.join(dir, `${stem}.md`),
  };
}

/**
 * @param {string} message
 * @param {string | undefined} token
 * @returns {string}
 */
export function redactSecrets(message, token) {
  if (!token) return message;
  return message.replaceAll(token, '[REDACTED]');
}

/**
 * @param {unknown} error
 * @param {string | undefined} token
 * @returns {string}
 */
export function formatErrorMessage(error, token) {
  const message = error instanceof Error ? error.message : 'Erro desconhecido';
  return redactSecrets(message, token);
}

/**
 * @returns {Client}
 */
export function createCollectorClient() {
  return new Client({
    intents: [GatewayIntentBits.Guilds],
  });
}

/**
 * @param {Client} client
 * @param {number} [timeoutMs=30000]
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function waitForClientReady(client, timeoutMs = 30_000, signal) {
  if (client.isReady()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      client.off(Events.ClientReady, onReady);
      client.off('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };

    /** @param {Error} error */
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onAbort = () => {
      const reason = signal?.reason;
      cleanup();
      reject(reason instanceof Error ? reason : new Error('Espera por ClientReady cancelada.'));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Tempo limite ao aguardar conexão do cliente (${timeoutMs}ms).`));
      }, timeoutMs);
    }
    client.once(Events.ClientReady, onReady);
    client.once('error', onError);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * @param {Partial<CollectorDependencies>} [overrides]
 * @returns {CollectorDependencies}
 */
export function createDefaultDependencies(overrides = {}) {
  return {
    createClient: overrides.createClient ?? createCollectorClient,
    fetchSnapshot: overrides.fetchSnapshot ?? (async (guild) => fetchGuildSnapshot(/** @type {any} */ (guild))),
    generateReport: overrides.generateReport ?? ((snapshot, metadata) => generateInventoryReport(snapshot, metadata)),
    ensureDir: overrides.ensureDir ?? (async (dir) => {
      await mkdir(dir, { recursive: true });
    }),
    writeTextFile: overrides.writeTextFile ?? (async (filePath, content) => {
      await writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
    }),
    nowIso: overrides.nowIso ?? (() => new Date().toISOString()),
    timeoutMs: overrides.timeoutMs ?? 30_000,
    destroyTimeoutMs: overrides.destroyTimeoutMs ?? 5_000,
    logger: overrides.logger ?? {
      info: (message) => console.info(message),
      error: (message) => console.error(message),
    },
  };
}

/**
 * @param {CollectorConfig} config
 * @param {Partial<CollectorDependencies>} [overrides]
 * @returns {Promise<CollectorResult>}
 */
export async function collectR0(config, overrides = {}) {
  const deps = createDefaultDependencies(overrides);
  const client = deps.createClient();
  const collectedAt = deps.nowIso();
  /** @type {Promise<'ok' | 'error'> | undefined} */
  let destroyPromise;
  const safeDestroy = () => {
    if (destroyPromise) return destroyPromise;
    destroyPromise = (async () => {
      try {
        await client.destroy();
        return /** @type {const} */ ('ok');
      } catch (error) {
        deps.logger.error(`[r0] erro ao encerrar cliente: ${formatErrorMessage(error, config.token)}`);
        return /** @type {const} */ ('error');
      }
    })();
    return destroyPromise;
  };

  /** @type {CollectorResult | undefined} */
  let result;
  /** @type {unknown} */
  let primaryError;
  try {
    const ac = new AbortController();
    const readyPromise = waitForClientReady(client, deps.timeoutMs, ac.signal);
    const loginPromise = Promise.resolve(client.login(config.token));
    void readyPromise.catch(() => {});
    void loginPromise.catch(() => {});

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timeoutId;
    /** @type {Promise<never>} */
    const deadline = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        const err = new Error(`Tempo limite na conexão com o Discord (${deps.timeoutMs}ms).`);
        ac.abort(err);
        void safeDestroy();
        reject(err);
      }, deps.timeoutMs);
    });

    const connection = Promise.all([loginPromise, readyPromise]);
    void connection.catch(() => {});

    try {
      await Promise.race([connection, deadline]);
    } catch (error) {
      if (!ac.signal.aborted) ac.abort(error);
      throw error;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    const guild = client.guilds.cache.get(config.guildId) ?? await client.guilds.fetch(config.guildId).catch(() => null);
    if (!guild) {
      throw new Error(`Servidor não encontrado para o GUILD_ID configurado: ${config.guildId}`);
    }

    const snapshot = await deps.fetchSnapshot(guild);
    const report = deps.generateReport(snapshot, { collectedAt });
    const { jsonPath, markdownPath } = buildReportPaths(config.reportsDir, config.guildId, collectedAt);

    await deps.ensureDir(config.reportsDir);
    await deps.writeTextFile(jsonPath, report.json);
    await deps.writeTextFile(markdownPath, report.markdown);

    deps.logger.info(`[r0] coletado guildId=${config.guildId} canais=${snapshot.channels.length}`);
    deps.logger.info(`[r0] json=${jsonPath}`);
    deps.logger.info(`[r0] markdown=${markdownPath}`);

    result = {
      guildId: config.guildId,
      collectedAt,
      jsonPath,
      markdownPath,
      channelCount: snapshot.channels.length,
    };
  } catch (error) {
    primaryError = error;
  } finally {
    const destroyDone = safeDestroy();
    void destroyDone.catch(() => {}); // safeDestroy já normaliza; defesa extra contra unhandled rejection
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let destroyTimer;
    const destroyOutcome = await Promise.race([
      destroyDone.then(
        (status) => /** @type {const} */ ({ kind: 'done', status }),
        () => /** @type {const} */ ({ kind: 'done', status: 'error' }),
      ),
      new Promise((resolve) => {
        destroyTimer = setTimeout(() => resolve(/** @type {const} */ ({ kind: 'timeout' })), deps.destroyTimeoutMs);
      }),
    ]);
    if (destroyTimer) clearTimeout(destroyTimer);

    if (destroyOutcome.kind === 'timeout') {
      const msg = primaryError
        ? `[r0] aviso: coleta falhou, mas client.destroy() não concluiu em ${deps.destroyTimeoutMs}ms; recursos de rede podem continuar ativos. Não foi confirmado o encerramento do socket.`
        : `[r0] aviso: coleta concluída, mas client.destroy() não concluiu em ${deps.destroyTimeoutMs}ms; encerramento não confirmado. Recursos de rede podem continuar ativos. Não foi confirmado o encerramento do socket.`;
      deps.logger.error(msg);
      if (!primaryError) {
        primaryError = new Error(
          `Encerramento incompleto: coleta concluída, mas client.destroy() não concluiu em ${deps.destroyTimeoutMs}ms; encerramento não confirmado. Recursos de rede podem continuar ativos.`,
        );
      }
    } else if (destroyOutcome.status === 'error') {
      const msg = primaryError
        ? '[r0] aviso: coleta falhou e client.destroy() também falhou; encerramento não confirmado. O erro original da coleta foi preservado.'
        : '[r0] aviso: coleta concluída, mas client.destroy() falhou; encerramento não confirmado.';
      deps.logger.error(msg);
      if (!primaryError) {
        primaryError = new Error(
          'Encerramento incompleto: coleta concluída, mas client.destroy() falhou; encerramento não confirmado.',
        );
      }
    }
  }

  if (primaryError) throw primaryError;
  return /** @type {CollectorResult} */ (result);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {Partial<CollectorDependencies>} [overrides]
 * @returns {Promise<number>}
 */
export async function runCollectR0Cli(env = process.env, overrides = {}) {
  const configResult = resolveCollectorConfig(env);
  if (!configResult.ok) {
    console.error(`[r0] Variáveis de ambiente ausentes: ${configResult.missing.join(', ')}`);
    return 1;
  }

  try {
    await collectR0(configResult.config, overrides);
    return 0;
  } catch (error) {
    console.error(`[r0] falha na coleta: ${formatErrorMessage(error, configResult.config.token)}`);
    return 1;
  }
}

/**
 * @param {string | undefined} argv1
 * @param {string} metaUrl
 * @returns {boolean}
 */
export function isMainModule(argv1 = process.argv[1], metaUrl = import.meta.url) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  return pathToFileURL(path.resolve(argv1)).href === metaUrl;
}

if (isMainModule(process.argv[1], import.meta.url)) {
  const exitCode = await runCollectR0Cli(process.env);
  process.exitCode = exitCode;
}
