import { Client, GatewayIntentBits } from 'discord.js';
import { registerReady } from './events/ready.js';
import { registerGuildCreate } from './events/guildCreate.js';
import { registerInteractionCreate } from './events/interactionCreate.js';
import { registerRoleSync } from './events/roleSync.js';

/**
 * Lê uma variável obrigatória sem expor seu valor.
 *
 * @param {string} name Nome da variável de ambiente.
 * @returns {string} Valor não vazio.
 */
function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Variável de ambiente ausente: ${name}`);
  }
  return value;
}

/**
 * Registra erro sem token, segredo ou conteúdo de mensagem.
 *
 * @param {string} scope Escopo do erro.
 * @param {unknown} error Erro capturado.
 * @returns {void}
 */
function logError(scope, error) {
  const message = error instanceof Error ? error.message : 'Erro desconhecido';
  const token = process.env.DISCORD_TOKEN;
  const safeMessage = token ? message.replaceAll(token, '[REDACTED]') : message;
  console.error(`[erro] [${scope}] ${safeMessage}`);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

let shuttingDown = false;

/**
 * Encerra o cliente uma única vez.
 *
 * @param {string} signal Sinal recebido.
 * @returns {Promise<void>}
 */
async function shutdown(signal) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.info(`[info] [shutdown] ${signal}`);
  try {
    await client.destroy();
  } catch (error) {
    logError('shutdown', error);
    process.exitCode = 1;
  }
}

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});
process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

try {
  const token = requireEnv('DISCORD_TOKEN');
  const config = {
    guildId: requireEnv('GUILD_ID'),
    memberRoleId: requireEnv('MEMBER_ROLE_ID'),
    moderatorRoleId: requireEnv('MODERATOR_ROLE_ID'),
  };

  registerReady(client, config, console);
  registerGuildCreate(client, config, console);
  registerInteractionCreate(client, config, console);
  registerRoleSync(client, config, console);

  await client.login(token);
} catch (error) {
  logError('inicializacao', error);
  try {
    await client.destroy();
  } catch (cleanupError) {
    logError('cleanup-inicializacao', cleanupError);
  } finally {
    process.exitCode = 1;
  }
}
