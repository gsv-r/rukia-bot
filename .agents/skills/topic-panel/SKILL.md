---
name: topic-panel
description: Use quando for criar ou alterar o painel permanente de #sua-experiencia, os botões públicos de seleção de tópicos, mensagens adicionais do painel, ou a aplicação e remoção de cargos de tópicos de um membro.
---

# Painel de tópicos

## Objetivo

Permitir que cada membro escolha os tópicos que quer ver, mudando só cargos de tópico e preservando todo o resto.

## Quando usar

Em `panelService.js` e no tratador `painel:t:<roleId>` em `interactionCreate.js`. A criação/atualização do painel na inicialização e após aprovações está em `guild-bootstrap`/`approvalProvisioning`.

## Mensagem permanente

- Mensagens permanentes do bot em `#sua-experiencia`, com Embed e botões de tópicos. Até 25 botões por mensagem; se houver mais, mensagens permanentes adicionais no próprio canal. Sem navegação compartilhada.
- Título `PERSONALIZE SUA EXPERIÊNCIA`. Rodapé contém o marcador `las-noches:painel:v1` (com sufixo de página quando houver múltiplas mensagens).
- Botões públicos sempre `Secondary` (neutros), pois são compartilhados entre membros. Nunca exibir estado personalizado por membro na mensagem pública.
- `ensurePanel()` é idempotente: localiza mensagens do painel, edita só se diferirem, cria as necessárias e remove excedentes identificados como painel do bot. Nunca duplica.

## Ao clicar em `painel:t:<roleId>`

1. `deferReply` efêmero imediatamente (prazo de 3s). Não usar `deferUpdate` para resultado individual.
2. Validar autorização (`MEMBER_ROLE_ID` ou `MODERATOR_ROLE_ID`).
3. Serializar por membro com lock `panel:${guildId}:${userId}` (cada usuário tem seu próprio lock).
4. Recalcular tópicos válidos no instante. Validar `roleId` contra tópicos válidos; se inválido, responder efêmero com segurança sem alterar cargos.
5. Fazer `guild.members.fetch({ user: userId, force: true })` antes de decidir add/remove. Decidir com base no estado efetivo.
6. Aplicar apenas o tópico clicado com `member.roles.add`/`member.roles.remove`. **Nunca** `member.roles.set`.
7. Refazer fetch forçado e confirmar estado efetivo. Não confiar no cache da interação.
8. Responder efêmero informando adição/remoção. Se estado não confirmado, não apresentar sucesso nem cor presumida.

## Mais de 25 tópicos

- Mensagens permanentes adicionais no próprio `#sua-experiencia`, cada uma com até 25 botões. Sem navegação compartilhada.

## Checklist

- Interface montada a partir do estado atual, sem estado compartilhado?
- `roleId` validado contra tópicos válidos e página exibida?
- Só `add` e `remove` com IDs de tópico, nunca `set`?
- Refetch do membro no Discord após alteração?
- Cliques do mesmo membro serializados?
- Aparência atualizada imediatamente após cada clique?
- Tópico apagado entre abrir e clicar tratado sem erro?

## Erros comuns

- Confiar no cache de cargos da interação/member após add/remove.
- Atualizar UI antes de confirmar estado efetivo no Discord.
- Permitir cliques concorrentes do mesmo membro causarem estado invertido.
- Cargo do tópico acima do bot: `add`/`remove` falha com `Missing Permissions`. Veja `permissions-security`.

## Referências

- `docs/especificacao.md`, seção 8
- Buttons: https://discordjs.guide/legacy/interactive-components/buttons
