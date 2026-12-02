import { ChannelType } from 'discord.js';

export const SERVER_CATEGORY_NAME = 'SERVIDOR';
export const EXPERIENCE_CHANNEL_NAME = 'sua-experiencia';
export const EXPERIENCE_CHANNEL_ID = '1577610131187826699';
export const APPROVAL_CHANNEL_NAME = 'aprovar';

/**
 * @param {any} guild
 */
export async function fetchGuildChannels(guild) {
  const fetched = await guild.channels.fetch();
  return Array.isArray(fetched) ? fetched.filter(Boolean) : [...fetched.values()].filter(Boolean);
}

/**
 * @param {any[]} channels
 * @param {string} name
 */
export function findServerTextChannel(channels, name) {
  const categories = channels.filter((c) => c?.type === ChannelType.GuildCategory && c?.name === SERVER_CATEGORY_NAME);
  if (categories.length !== 1) return { ok: false, channel: null, reason: 'categoria_servidor_ambigua_ou_ausente' };
  const category = categories[0];
  const matches = channels.filter((c) => c?.type === ChannelType.GuildText && c?.name === name && c?.parentId === category.id);
  if (matches.length !== 1) return { ok: false, channel: null, reason: `${name}_ambiguous_or_missing` };
  return { ok: true, channel: matches[0], reason: null };
}
