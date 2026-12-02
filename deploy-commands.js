import { REST, Routes } from 'discord.js';
import { pedido } from './src/commands/pedido.js';

/**
 * Variáveis de ambiente obrigatórias para o registro do comando.
 * Valores nunca são impressos.
 *
 * @type {string[]}
 */
const REQUIRED_ENV = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID'];

/**
 * Lê uma variável obrigatória sem expor seu valor.
 *
 * @param {string} name Nome da variável de ambiente.
 * @returns {string} Valor não vazio.
 */
function requireEnv(name) {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Variável de ambiente ausente ou vazia: ${name}`);
  }
  return value.trim();
}

/**
 * Remove segredos e identificadores sensíveis de uma mensagem de erro.
 *
 * @param {string} message Mensagem original.
 * @param {string[]} secrets Valores a ocultar.
 * @returns {string} Mensagem sanitizada.
 */
function redact(message, secrets) {
  let safe = message;
  for (const secret of secrets) {
    if (secret.length > 0) {
      safe = safe.replaceAll(secret, '[REDACTED]');
    }
  }
  return safe;
}

/**
 * Lê um campo numérico opcional de um erro desconhecido.
 *
 * @param {unknown} error Erro capturado.
 * @param {string} key Nome do campo.
 * @returns {number | undefined} Valor numérico, se presente.
 */
function readNumber(error, key) {
  if (typeof error === 'object' && error !== null && key in error) {
    const value = /** @type {Record<string, unknown>} */ (error)[key];
    if (typeof value === 'number') {
      return value;
    }
  }
  return undefined;
}

/**
 * Lê o código de erro (número ou string) de um erro desconhecido.
 *
 * @param {unknown} error Erro capturado.
 * @returns {number | string | undefined} Código, se presente.
 */
function readCode(error) {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const value = /** @type {Record<string, unknown>} */ (error).code;
    if (typeof value === 'number' || typeof value === 'string') {
      return value;
    }
  }
  return undefined;
}

/**
 * Registra erro de forma segura, sem token, segredos ou identificadores.
 *
 * @param {unknown} error Erro capturado.
 * @param {string[]} secrets Valores a ocultar.
 * @returns {void}
 */
function logSafeError(error, secrets) {
  const rawMessage = error instanceof Error ? error.message : 'Erro desconhecido';
  const message = redact(rawMessage, secrets);
  const parts = [`[erro] [deploy] Falha ao registrar o comando /${pedido.name}.`, message];

  const status = readNumber(error, 'status');
  if (status !== undefined) {
    parts.push(`status=${status}`);
  }
  const code = readCode(error);
  if (code !== undefined) {
    parts.push(`code=${code}`);
  }

  console.error(parts.join(' '));
}

/**
 * Registra o comando `/pedido` como guild command no servidor de teste.
 *
 * Usa `POST` individual (cria ou atualiza só o comando `pedido`), nunca
 * `PUT` de sobrescrita em lote, não apaga outros comandos e não registra
 * comandos globais. Só é executado manualmente por `bun run deploy`.
 *
 * @returns {Promise<void>}
 */
async function main() {
  const missing = REQUIRED_ENV.filter((name) => {
    const value = process.env[name];
    return value === undefined || value.trim() === '';
  });

  if (missing.length > 0) {
    console.error(
      `[erro] [deploy] Variáveis de ambiente ausentes ou vazias: ${missing.join(', ')}.`,
    );
    console.error(
      '[erro] [deploy] Configure-as no arquivo .env (não versionado). O registro não foi executado.',
    );
    process.exitCode = 1;
    return;
  }

  const token = requireEnv('DISCORD_TOKEN');
  const clientId = requireEnv('CLIENT_ID');
  const guildId = requireEnv('GUILD_ID');
  const secrets = [token, clientId, guildId];

  const rest = new REST({ version: '10' }).setToken(token);

  try {
    await rest.post(Routes.applicationGuildCommands(clientId, guildId), {
      body: pedido.toJSON(),
    });
    console.info(`[info] [deploy] Comando /${pedido.name} registrado como guild command.`);
  } catch (error) {
    logSafeError(error, secrets);
    process.exitCode = 1;
  }
}

await main();
