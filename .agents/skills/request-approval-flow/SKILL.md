---
name: request-approval-flow
description: Use quando for implementar ou alterar o comando /pedido, a mensagem de pedido em #aprovar, os botões Aprovar e Recusar, a criação de cargo, categoria e canal geral, ou a retomada de uma aprovação que falhou.
---

# Fluxo de pedido e aprovação

## Objetivo

Registrar cada pedido na própria mensagem de `#aprovar`, decidir sem banco de dados e retomar com segurança usando checkpoint E5 v2 confirmado (D12/O1), sem duplicar recursos.

## Quando usar

Em `pedido.js`, `events/interactionCreate.js`, `services/approvalProvisioning.js`, `services/discordProvisioningAdapter.js`, `services/requestStore.js` e `services/topicProvisioning.js`. Normalização/identidade em `topic-identity`; respostas/prazos em `discord-interactions`; permissões/P5/Cx3 em `permissions-security`.

## Registro do pedido (E5 v2, O1)

Fonte de verdade: mensagem do bot em `#aprovar`. Sem banco de dados.

| Parte | Conteúdo |
|---|---|
| Rodapé | `las-noches:pedido:v2` (novos) ou `las-noches:pedido:v1` (legado, somente leitura) |
| `Tópico` | nome normalizado, imutável |
| `Solicitante` | `<@ID>`, imutável |
| `Status` | `PENDENTE`, `APROVADO`, `RECUSADO` |
| `Moderador` | `<@ID>` ou `-` |
| `Progresso` | fase interna fechada |
| `Checkpoint` | JSON compacto/canônico: `version:1`, `roleId/categoryId/generalChannelId` (Snowflake ou `null`), `next`, `completed[]` |
| `Último motivo` | texto curto e seguro |

- `parseRequestMessage`/`requestStore`: aceita só mensagem do bot esperado, guild/canal corretos, marcador válido e campos/IDs válidos. Mensagem inválida/adulterada não automatiza.
- v1 legado: identificável, leitura compatível, **não converter silenciosamente**. Sem checkpoint verificável não pode ser retomado automaticamente; se PENDENTE, bloquear automação e exigir intervenção administrativa.
- Ao editar, preserve marcador e campos imutáveis. Toda escrita de checkpoint/status deve ser confirmada por releitura antes de considerar persistida.
- Mensagens de pedido não são apagadas.

## `/pedido`

1. Autorizar (`MEMBER_ROLE_ID` ou `MODERATOR_ROLE_ID`) e aplicar cooldown E6 (30s por membro, memória).
2. `deferReply` efêmero.
3. Normalizar/validar nome. Inválido: explicar e parar.
4. Tópico válido já existe: avisar e parar.
5. Conferir capacidade E1.
6. Trava em memória por nome normalizado do tópico (E2), liberar em `finally`.
7. Varrer histórico de `#aprovar` (páginas 100, `before`, até esgotar) por mesmo tópico `PENDENTE`. Falha de leitura não conta como ausência.
8. Publicar pedido E5 v2 com checkpoint inicial, `allowedMentions` vazio.
9. Responder efêmero ao solicitante.

## Aprovar / retomar (D12)

`pedido:aprovar` é usado para aprovação e retomada. Botões estáveis; sem coletores.

1. Autorizar por `MODERATOR_ROLE_ID`.
2. `deferUpdate()`.
3. Lock por ID da mensagem (`request:<guildId>:<messageId>`), liberar em `finally`.
4. Reler mensagem por REST e confirmar `PENDENTE`, marcador/shape esperado. v1 legado pendente: bloquear para intervenção administrativa.
5. Verificar duplicata pendente por tópico (outra mensagem). Se houver, não aprovar.
6. Executar `processApprovalProvisioning` (orquestrador D12):
   - deriva próxima operação por `phase/next/completed/IDs` confirmados (O1); **nunca** por `lastReason`.
   - antes de cada escrita externa: persistir/confirmação pré-escrita de checkpoint.
   - `executeProvisioningStep` executa **no máximo 1 escrita Discord** por chamada (create role/category/general, put topic overwrite, put moderator overwrite; verify P5 é read-only).
   - após escrita externa: persistir IDs/progresso e confirmar por releitura antes da próxima escrita.
   - falha de confirmação ou exceção onde escrita possa ter ocorrido sem prova confiável => **AMBIGUOUS**, bloquear admin quando possível, não avançar, não repetir cegamente.
   - P5 efetivo verificado por `permissionsFor` na categoria (`ViewChannel`, `AttachFiles`, `SendVoiceMessages`); se ausente/negado/indeterminado, bloquear com motivo específico (sem C1-C3).
   - garantir painel (`ensurePanel`) antes da finalização.
   - só finalizar (`APROVADO`, remover componentes) após confirmação de todas as etapas.
7. Responder `followUp` efêmero seguro conforme resultado (`COMPLETED`, `AMBIGUOUS`, `BLOCKED`, `NOOP`, ou outro status seguro aplicável).

Falha inesperada no handler: responder efêmero seguro sem dupla resposta; lock liberado em `finally`.

## Recusar

Autorizar moderador, `deferUpdate`, lock por mensagem, reler e confirmar `PENDENTE` v2 automatizável. Editar para `RECUSADO`, `Moderador=<@id>`, `components: []`, confirmar por releitura. Não cria recurso.

## Retomada e ambiguidades

- Retomar apenas com checkpoint E5 v2 válido/confirmado. v1 sem checkpoint verificável: não retomar automaticamente.
- Estado ambíguo: manter seguro, bloquear intervenção administrativa, não repetir criação/adotar por nome.
- Conflito Cx3 efetivamente verificado: bloquear (não corrigir). Falha de verificação pós-escrita sem conflito verificado: AMBIGUOUS.
- Sem rollback destrutivo. Recursos válidos existentes podem ser reaproveitados com segurança.

## Checklist

- Estado vem da mensagem relida e confirmada?
- Cada escrita externa tem pré/pós-confirmação conforme D12?
- Exceção/falha pós-escrita ambígua => AMBIGUOUS, sem avanço?
- Travas por tópico/mensagem liberadas em `finally`?
- Sem coletores, sem persistência externa, sem `lastReason` como estado?

## Referências

- `docs/especificacao.md` seções 5, 6, 11, 14, 15
- `docs/decisoes.md` D12, E5, H1-H4