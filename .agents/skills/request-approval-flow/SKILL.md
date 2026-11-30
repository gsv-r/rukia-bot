---
name: request-approval-flow
description: Use quando for implementar ou alterar o comando /pedido, a mensagem de pedido em #aprovar, os botões Aprovar e Recusar, a criação de cargo, categoria e canal geral, ou a retomada de uma aprovação que falhou.
---

# Fluxo de pedido e aprovação

## Objetivo

Registrar cada pedido na própria mensagem de `#aprovar`, decidir sem banco de dados e poder retomar qualquer falha sem duplicar recursos.

## Quando usar

Em `pedido.js`, nos tratadores de `pedido:aprovar` e `pedido:recusar` e em `topicService.js`. Normalização e validade de tópico estão em `topic-identity`; respostas e prazos em `discord-interactions`.

## Registro do pedido (E5)

A mensagem do bot em `#aprovar` é a fonte de verdade. Contrato, versão 1:

| Parte | Conteúdo |
|---|---|
| Rodapé do Embed | `las-noches:pedido:v1` (marcador) |
| Campo `Tópico` | nome normalizado |
| Campo `Solicitante` | menção `<@ID>`; o ID é lido pelos dígitos |
| Campo `Status` | `PENDENTE`, `APROVADO` ou `RECUSADO` |
| Campo `Moderador` | `<@ID>` de quem decidiu, só depois da decisão |
| Botões (só pendente) | `pedido:aprovar`, `pedido:recusar` |

- `parseRequest(message)`: função pura que devolve o registro ou `null`. Aceita só mensagem cujo autor é o bot, com marcador e campos válidos.
- Ao editar, parta do Embed existente (`EmbedBuilder.from`) e altere só `Status` e `Moderador`, preservando o rodapé.
- Mensagens de pedido não são apagadas, nem pelo bot nem pela moderação.

## `/pedido`

1. Autorizar (`MEMBER_ROLE_ID` ou `MODERATOR_ROLE_ID`) e aplicar o intervalo entre pedidos (E6): 30 segundos por membro, em constante configurável, guardado em memória.
2. `deferReply` efêmero.
3. Normalizar. Nome inválido: explicar o motivo e parar.
4. Tópico válido já existe: avisar e parar.
5. Conferir capacidade do servidor (E1, veja `resilience-limits`).
6. Adquirir a trava em memória pelo nome do tópico (E2) e soltá-la em `finally`.
7. Varrer o histórico de `#aprovar` (páginas de 100, `before`, até esgotar) procurando registro do bot com o mesmo tópico em `PENDENTE`. Se achar: avisar e parar.
8. Publicar o pedido em `#aprovar`, com `allowedMentions` vazio.
9. Responder ao solicitante, em PT-BR, que o pedido foi enviado.

## Aprovar

1. Autorizar por `MODERATOR_ROLE_ID`. Se negar: resposta efêmera e nada mais.
2. `deferUpdate()`.
3. Adquirir a trava em memória pelo ID da mensagem. Se já estiver travada: `followUp` efêmero "em andamento".
4. Reler a mensagem por REST e confirmar que ainda está `PENDENTE`. A trava some no reinício, então a mensagem é a referência.
5. Conferir se existe **outro** pedido `PENDENTE` com o mesmo tópico. Se existir: avisar a moderação para recusar um deles e parar.
6. Garantir cada recurso em ordem, cada um verificado individualmente e criado só se faltar:
   1. cargo (sem cor personalizada, sem permissões, sem `hoist`, não mencionável);
   2. categoria, criada já com os overwrites;
   3. canal `geral` dentro da categoria, criado já com os overwrites.
7. Recurso existente e válido é reaproveitado. Existente e inválido (cargo com permissões, tipo errado) aborta com aviso à moderação, sem alterar nada.
8. Garantir o painel (`ensurePanel`, veja `topic-panel`).
9. Só então editar a mensagem: `Status = APROVADO`, `Moderador = <@id>`, `components: []`, via `editReply`.
10. Em `finally`, soltar a trava.

Falha em qualquer passo: registrar o passo e a causa, avisar a moderação por `followUp` efêmero, sem detalhe técnico para membros, e **manter `PENDENTE` com os botões**. Sem rollback. Uma nova tentativa retoma de onde parou.

O solicitante não recebe o cargo. Ele escolhe o tópico no painel como qualquer pessoa.

## Recusar

Autorizar, `deferUpdate`, travar, reler e confirmar `PENDENTE`, editar para `Status = RECUSADO`, `Moderador = <@id>`, `components: []`. Não cria recurso algum.

## Limite conhecido

Um tópico criado à mão entre o pedido e a aprovação é adotado pela aprovação, porque recursos válidos já existentes são reaproveitados. É o preço da retomada segura sem banco de dados.

## Checklist

- O estado vem da mensagem relida, e não de variável ou do clique antigo?
- Cada recurso é verificado antes de criar?
- Falhou no meio: o pedido continua `PENDENTE` e os botões continuam lá?
- A trava é liberada em `finally`?
- Nenhum coletor, nenhum arquivo de estado?
- Reiniciar o bot e clicar em um pedido antigo funciona?

## Erros comuns

- Marcar `APROVADO` antes de concluir cargo, categoria, canal e painel.
- Confiar no conteúdo da mensagem do clique sem reler.
- Apagar recurso parcial "para limpar".
- Varrer só a primeira página do histórico.
- Duplicar categoria porque dois cliques passaram pela mesma checagem sem trava.

## Referências

- `docs/especificacao.md`, seções 5, 6, 11 e 14
- Interações: https://docs.discord.com/developers/interactions/receiving-and-responding
