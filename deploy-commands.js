// @ts-nocheck
import { REST, Routes } from 'discord.js';
import { pedido } from './src/commands/pedido.js';

const COMMANDS = [pedido];
const RETIRED_COMMAND_NAMES = new Set(['personalizar']);

const REQUIRED_ENV = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID'];

function requireEnv(name) {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Variável de ambiente ausente ou vazia: ${name}`);
  }
  return value.trim();
}

function redact(message, secrets) {
  let safe = message;
  for (const secret of secrets) {
    if (secret.length > 0) {
      safe = safe.replaceAll(secret, '[REDACTED]');
    }
  }
  return safe;
}

function readNumber(error, key) {
  if (typeof error === 'object' && error !== null && key in error) {
    const value = /** @type {Record<string, unknown>} */ (error)[key];
    if (typeof value === 'number') return value;
  }
  return undefined;
}

function readCode(error) {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const value = /** @type {Record<string, unknown>} */ (error).code;
    if (typeof value === 'number' || typeof value === 'string') return value;
  }
  return undefined;
}

function logSafeError(error, secrets) {
  const rawMessage = error instanceof Error ? error.message : 'Erro desconhecido';
  const message = redact(rawMessage, secrets);
  const parts = ['[erro] [deploy] Falha ao registrar comandos.', message];
  const status = readNumber(error, 'status');
  if (status !== undefined) parts.push(`status=${status}`);
  const code = readCode(error);
  if (code !== undefined) parts.push(`code=${code}`);
  console.error(parts.join(' '));
}

async function main() {
  const missing = REQUIRED_ENV.filter((name) => {
    const value = process.env[name];
    return value === undefined || value.trim() === '';
  });

  if (missing.length > 0) {
    console.error(`[erro] [deploy] Variáveis de ambiente ausentes ou vazias: ${missing.join(', ')}.`);
    console.error('[erro] [deploy] Configure-as no arquivo .env (não versionado). O registro não foi executado.');
    process.exitCode = 1;
    return;
  }

  const token = requireEnv('DISCORD_TOKEN');
  const clientId = requireEnv('CLIENT_ID');
  const guildId = requireEnv('GUILD_ID');
  const secrets = [token, clientId, guildId];

  const rest = new REST({ version: '10' }).setToken(token);

  try {
    for (const command of COMMANDS) {
      await rest.post(Routes.applicationGuildCommands(clientId, guildId), {
        body: command.toJSON(),
      });
      console.info(`[info] [deploy] Comando /${command.name} registrado como guild command.`);
    }

    // Remoção preparada: comandos aposentados são removidos apenas no deploy autorizado.
    const existing = await rest.get(Routes.applicationGuildCommands(clientId, guildId));
    if (Array.isArray(existing)) {
      for (const cmd of existing) {
        if (cmd && RETIRED_COMMAND_NAMES.has(cmd.name) && typeof cmd.id === 'string') {
          await rest.delete(Routes.applicationGuildCommand(clientId, guildId, cmd.id));
          console.info(`[info] [deploy] Comando aposentado /${cmd.name} removido.`);
        }
      }
    }
  } catch (error) {
    logSafeError(error, secrets);
    process.exitCode = 1;
  }
}

await main();
