---
name: permissions-security
description: Use quando for definir permissões do bot ou de canais, montar permissionOverwrites, checar quem pode executar uma ação, mexer em cargos, lidar com token e variáveis de ambiente, ou revisar qualquer mudança sensível.
---

# Permissões e segurança

## Objetivo

Aplicar o menor privilégio. Cada cargo recebe só o necessário, e nenhuma ação sensível depende apenas de um canal ser privado.

## Quando usar

Ao criar ou editar canais, categorias e cargos, ao autorizar uma ação, ao tratar segredos ou ao revisar código que toca em permissões.

## Permissões do bot

- Nunca `Administrator`.
- Conjunto base: `ViewChannel`, `SendMessages`, `EmbedLinks`, `ReadMessageHistory`, `ManageChannels`, `ManageRoles`.
- A API só deixa o bot permitir ou negar, em um overwrite, permissões que ele mesmo tem (salvo se tiver overwrite de `ManageRoles` no canal). Para negar `AttachFiles` e `SendVoiceMessages` em `#geral`, o bot pode precisar tê-las. Valide no servidor de teste e peça aprovação antes de ampliar o conjunto.
- Escopos do convite: `bot` e `applications.commands`.
- `ManageChannels` e `ManageRoles` exigem 2FA do dono se o servidor exigir 2FA para moderação. Avise o mantenedor.
- Verifique as permissões na inicialização (`guild.members.me.permissions`) e registre em log as que faltam, sem expor segredos.

## Hierarquia de cargos (S1)

Ordem do topo para a base: `moderador`, `membro`, cargo do bot, cargos de tópicos, `@everyone`.

- O bot só concede e edita cargos abaixo do seu mais alto. Com `moderador` e `membro` acima dele, o próprio Discord impede que o bot os altere. O código reforça isso: nunca use `MEMBER_ROLE_ID` ou `MODERATOR_ROLE_ID` como alvo de `add`, `remove`, `edit` ou `delete`.
- Não passe `position` ao criar cargos de tópico. O padrão os coloca logo acima de `@everyone`, abaixo do bot.
- Fora da hierarquia de cargos, permissões e overwrites não a seguem. Overwrites para cargos acima do bot funcionam. Confirme no servidor de teste.

## Overwrites

- Sempre por ID (cargo, bot), nunca por nome.
- Na criação, passe os overwrites na própria chamada, para o recurso não existir aberto por um instante. Passe o conjunto completo desejado. Não presuma herança da categoria: valide no servidor de teste.
- Em recursos existentes, ajuste uma entrada por vez com `permissionOverwrites.edit(id, ...)`. Nunca use `permissionOverwrites.set` em categoria de tópico ou na categoria `SERVIDOR`, pois apagaria personalizações da moderação.

Matriz inicial (permitir `+`, negar `-`; entradas não listadas ficam como estão):

| Recurso | `@everyone` | `membro` | cargo do tópico | `moderador` | bot |
|---|---|---|---|---|---|
| Categoria `SERVIDOR` | `- ViewChannel` | nada | n/a | `+ ViewChannel` | `+ ViewChannel`, `ManageChannels` |
| `#sua-experiencia` | herda | `+ ViewChannel`, `ReadMessageHistory`; `- SendMessages`, `CreatePublicThreads`, `CreatePrivateThreads`, `SendMessagesInThreads` (E7) | n/a | `+ ViewChannel`, `ReadMessageHistory` | `+ SendMessages`, `EmbedLinks`, `ReadMessageHistory` |
| `#aprovar` | `- ViewChannel` | nada (já não vê por causa de `@everyone`) | n/a | `+ ViewChannel`, `ReadMessageHistory` | `+ ViewChannel`, `SendMessages`, `EmbedLinks`, `ReadMessageHistory` |
| Categoria de tópico | `- ViewChannel` | nada | `+ ViewChannel`, `SendMessages`, `ReadMessageHistory` | `+ ViewChannel`, `SendMessages`, `ReadMessageHistory` (e `ManageChannels` se P1 aprovar) | `+ ViewChannel`, `SendMessages`, `ReadMessageHistory`, `ManageChannels` |
| `#geral` | herda | nada | `- AttachFiles`, `EmbedLinks`, `SendVoiceMessages` (P5) | sem restrição | herda |

Com P5 aprovada, os bloqueios ficam só em `#geral`, e a moderação pode liberar anexos em canais extras. A verificação P5 usa permissões efetivas do bot na categoria (`ViewChannel`, `AttachFiles`, `SendVoiceMessages`) concedidas pelo cargo existente `LAS NOCHES`, sem concessão manual por tópico. Um `Deny` em `SendMessages` já nega implicitamente `AttachFiles` e `EmbedLinks`, por isso `#geral` bloqueia só esses dois e deixa `SendMessages` liberado.

## Autorização

Valide por ID de cargo, com os dados da própria interação, a cada interação:

| Ação | Quem |
|---|---|
| `/pedido`, abrir e usar o painel | `MEMBER_ROLE_ID` ou `MODERATOR_ROLE_ID` |
| Aprovar e recusar pedido | `MODERATOR_ROLE_ID` |

- A checagem acontece antes de qualquer efeito colateral, mesmo que o canal já seja privado.
- Confie só em mensagens do bot: `message.author.id === client.user.id` e marcador esperado. Nunca interprete texto digitado por usuário como registro de pedido.
- Dado vindo do usuário (nome do tópico, valores de menu) é entrada não confiável: valide antes de usar (veja `topic-identity` e `topic-panel`).

## Segredos

- `DISCORD_TOKEN` só em variável de ambiente. `.env` fica no `.gitignore`. `.env.example` fica sem valores.
- Valide as variáveis na inicialização e falhe citando só os nomes ausentes, nunca os valores.
- Não registre `process.env`, o objeto do cliente nem requisições completas. Registre `code`, `status` e `message` do erro.
- Token vazado: gere outro no Developer Portal e revogue o antigo imediatamente.

## Dependências

- Versões exatas e `bun.lock` versionado. Rode `bun audit` ao atualizar.
- Sem scripts de instalação de pacotes desconhecidos. Dependência nova exige aprovação.

## Checklist

- O bot ganhou alguma permissão nova? Foi aprovada e registrada em `docs/decisoes.md`?
- Algum código toca `membro` ou `moderador` além de ler o ID?
- Os overwrites foram criados na criação do recurso e por ID?
- A autorização é por ID e acontece em toda interação?
- Algum log pode conter token, ID de aplicação com segredo ou conteúdo de mensagem?
- Testado no servidor de teste com um membro comum, um moderador e o bot?

## Erros comuns

- Confiar no canal privado como autorização.
- `permissionOverwrites.set` apagando ajustes manuais.
- Procurar cargo por nome em vez de ID.
- Criar o canal e só depois aplicar overwrites.

## Referências

- Permissões: https://docs.discord.com/developers/topics/permissions
- Edit Channel Permissions: https://docs.discord.com/developers/resources/channel
- Permissions on Discord (2FA): https://discord.com/moderation/1500000176222-201:-Permissions-on-Discord
