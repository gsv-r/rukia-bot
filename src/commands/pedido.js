import { SlashCommandBuilder } from 'discord.js';

/**
 * Definição do comando slash `/pedido`.
 *
 * Somente a definição é exportada nesta etapa; a execução do comando
 * (validação, publicação em #aprovar, cargos, categorias) fica para etapas
 * posteriores. Reutilizável por `deploy-commands.js`.
 */
export const pedido = new SlashCommandBuilder()
  .setName('pedido')
  .setDescription('Solicitar a criação de um novo tópico.')
  .addStringOption((option) =>
    option
      .setName('tópico')
      .setDescription('Nome do tópico.')
      .setRequired(true),
  );
