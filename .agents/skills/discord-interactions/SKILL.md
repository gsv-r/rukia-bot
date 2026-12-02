---
name: discord-interactions
description: Use quando for criar ou alterar slash commands, botões, componentes interativos, o handler interactionCreate, custom_id, respostas efêmeras ou o registro de comandos com deploy-commands.js.
---

# Interações do Discord (discord.js 14)

## Objetivo

Tratar comandos, botões e menus de forma que continuem funcionando após reinicializações, respondam dentro do prazo e nunca confiem em dados do cliente.

## Quando usar

Qualquer código que receba uma `interaction`. Autorização e permissões em detalhe estão em `permissions-security`.

## Regras obrigatórias

- Intents: somente `GatewayIntentBits.Guilds`. Sem `MessageContent`, `GuildMembers` ou `GuildMessages`. O histórico de `#aprovar` é lido por REST e não exige intent.
- Um único listener de `Events.InteractionCreate`, que roteia por tipo. Use as constantes de `Events` (em 14.28.1, `Events.ClientReady` vale `clientReady`; não escreva o nome do evento como texto).
- Sem `MessageComponentCollector` como mecanismo principal. Coletores vivem na memória e morrem no reinício.
- Primeira verificação de todo tratador: `interaction.guildId === GUILD_ID`. Caso contrário, ignore com log de depuração.
- Prazos: a primeira resposta (`reply`, `deferReply`, `deferUpdate`, `update`) vai em até 3 segundos, antes de qualquer `fetch`, criação de recurso ou varredura de histórico. Depois disso o token vale 15 minutos para `editReply` e `followUp`.
- Resposta privada: `flags: MessageFlags.Ephemeral`. A opção `ephemeral: true` está depreciada.
- Em tratador de erro, cheque `interaction.deferred || interaction.replied` antes de responder: se verdadeiro use `followUp` ou `editReply`, senão `reply`.
- Toda resposta e mensagem do bot leva `allowedMentions: { parse: [] }`. Menções aparecem como texto, sem notificar.
- Textos ao usuário em PT-BR, curtos, sem detalhe técnico e sem stack trace.
- Estreite os tipos com guardas do discord.js: `interaction.isChatInputCommand()`, `isButton()`, `isStringSelectMenu()` e `interaction.inCachedGuild()` (que garante `interaction.member` como `GuildMember`).

## Roteamento

| Tipo | Chave de roteamento | Tratador |
|---|---|---|
| Slash command | `commandName` | `pedido` |
| Botão | prefixo de `customId` | `pedido:aprovar`, `pedido:recusar`, `painel:t:<roleId>` |
| Menu de seleção | prefixo de `customId` | (nenhum no fluxo atual; responder como ação expirada) |

## Padrão de `custom_id`

- Formato `dominio:acao` ou `dominio:acao:argumento`, até 100 caracteres, em minúsculas.
- Estáveis: mensagens antigas continuam com o ID antigo. Mudar um ID exige proposta e plano para mensagens já publicadas.
- Nunca coloque dados sensíveis ou estado do pedido no ID. O estado vem da mensagem (veja `request-approval-flow`).
- Separe o ID por `:` e valide o prefixo e a quantidade de partes. ID desconhecido: responda de forma efêmera que a ação expirou.

## Componentes

- Botão de decisão: depois de decidir, edite a mensagem com `components: []`.
- Botões de tópico no painel público (`ButtonBuilder`): sempre `Secondary`, sem estado personalizado; clique usa `deferReply` efêmero e confirma resultado individual. `custom_id` e `roleId` não são confiáveis (veja `topic-panel`).
- Menu de seleção (`StringSelectMenuBuilder`): no máximo 25 opções. Valores recebidos não são confiáveis.
- Resposta a componente de mensagem do bot: use `deferUpdate()` seguido de `editReply()` para editar a própria mensagem, e `followUp` efêmero para falhas.

## Registro de comandos (`deploy-commands.js`)

- Registre no servidor (`Routes.applicationGuildCommands`), pois o bot é de um servidor só e a atualização é imediata (extensão E8).
- O ID da aplicação depende da pendência P2 em `docs/decisoes.md`. Não invente uma variável de ambiente sem aprovação.
- `setDefaultMemberPermissions` melhora a interface, mas não substitui a checagem de cargo no código.
- O script é executado manualmente (`bun run deploy`), nunca no start do bot.

## Checklist

- A primeira resposta acontece antes de qualquer operação lenta?
- O `custom_id` segue o padrão e está documentado aqui ou na skill do fluxo?
- A autorização é por ID de cargo e roda a cada interação?
- Há tratamento para interação já respondida?
- Nenhum coletor, nenhum estado em variável para sobreviver ao reinício?
- `allowedMentions` presente e texto em PT-BR?

## Erros comuns

- `Unknown interaction` (código 10062): a primeira resposta passou de 3 segundos. Faça `defer` antes de trabalhar.
- `Interaction has already been acknowledged` (código 40060): duas respostas iniciais. Use `editReply` ou `followUp` depois do `defer`.
- Confiar no `value` de um menu como se fosse um ID válido.
- Usar `interaction.member` sem estreitar o tipo: o `tsc` acusa `possibly null`. Use `inCachedGuild()`.

## Referências

- Receiving and Responding: https://docs.discord.com/developers/interactions/receiving-and-responding
- Guia, respostas a slash commands: https://discordjs.guide/legacy/slash-commands/response-methods
- Códigos de erro: https://docs.discord.com/developers/topics/opcodes-and-status-codes
