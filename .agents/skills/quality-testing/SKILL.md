---
name: quality-testing
description: Use quando for escrever testes, revisar uma mudança, atualizar ou adicionar dependências, validar o bot em um servidor de teste, ou antes de declarar qualquer tarefa concluída.
---

# Qualidade, testes e definição de pronto

## Objetivo

Garantir que o que foi entregue funciona e que o relato do resultado é verdadeiro.

## Quando usar

Ao final de toda tarefa, ao escrever testes, ao revisar, ao mexer em dependências e ao preparar/registrar homologação manual.

## Verificação obrigatória

```bash
bun run verify    # tsc --noEmit, eslint e node --test
```

- Informe o que foi executado e o resultado real. Nunca diga que passou sem ter rodado.
- Se algo não pôde ser verificado (comportamento Discord real, P5, permissão efetiva), declare explicitamente.

## Testes automatizados

- Executor: `node:test` com `node:assert/strict`. Sem rede real.
- Arquivo `nome.test.js` ao lado do código. `tsc` confere testes.
- Priorize funções puras e contratos (parse, normalização, diff, planejamento, classificação D12).
- Para Discord, use fakes/mocks pequenos escritos à mão. Não simule a API inteira.
- Cubra caminhos felizes, falhas parciais, ambiguidades D12, retomada, idempotência e autorização.
- Um teste por comportamento, nome descritivo, Arrange/Act/Assert.

## Revisão de mudança

- Alinhada com `docs/especificacao.md` e `docs/decisoes.md`?
- Segurança: autorização por ID, entrada validada, sem segredo em log, sem permissão nova não aprovada.
- Idempotência/falha parcial: repetir não duplica?
- D12/E5 v2: escrita externa com confirmação; ambíguo não avança nem repete cegamente.
- Diff mínimo, sem código morto/debug/abstração sem uso.
- Docs/skills atualizadas quando comportamento mudou.

## Homologação manual (Stage 4D) — pendente

Usar servidor e bot de teste separados de produção. Não declarar concluído sem evidência. Registrar para cada caso: pré-condições, procedimento, resultado esperado, evidência (IDs/timestamps/logs/screenshots seguros), resultado real e condição de interrupção.

### Critérios-base

- Seção 15 de `docs/especificacao.md`.
- Bloqueios H1-H4 em `docs/decisoes.md` (H5 permanece referência administrativa parcial).
- Testes manuais abaixo.

### Sequência mínima verificável

1. **Setup idempotente e recuperação da estrutura fixa**
   - Pré: bot no servidor de teste com permissões mínimas; `SERVIDOR/#sua-experiencia/#aprovar` ausentes ou parcialmente ausentes.
   - Procedimento: iniciar bot duas vezes; apagar `#aprovar` e/ou mensagem do painel; reiniciar.
   - Esperado: recursos fixos recriados/reparados sem duplicação; painel único.
   - Interromper se: duplicatas criadas, recursos de tópico afetados, ou erro de permissão não diagnosticado.

2. **Hierarquia e permissões do bot, membro e moderador**
   - Pré: cargos `membro`/`moderador` existentes, bot sem Administrator.
   - Procedimento: inspecionar cargos/permissões; tentar ações com conta membro.
   - Esperado: membro sem acesso a `#aprovar` e sem ações de moderação; bot com menor privilégio.
   - Interromper se: bot com Administrator ou cargos-base alterados.

3. **Fluxo `/pedido`, aprovação, recusa e bloqueio de duplicatas**
   - Pré: estrutura fixa ok.
   - Procedimento: criar pedido válido; repetir mesmo nome; recusar/aprovar conforme caso; validar cooldown E6.
   - Esperado: pedido v2 publicado, duplicatas/pedidos pendentes bloqueados, recusa marca RECUSADO sem criar recursos, aprovação segue D12.
   - Interromper se: duplicata criada, pedido aprovado sem recursos confirmados, ou interação sem resposta.

4. **Criação e privacidade de cargo, categoria e `#geral`**
   - Pré: pedido aprovado com sucesso.
   - Procedimento: validar cargo lowercase sem perms, categoria UPPERCASE privada, `#geral` lowercase.
   - Esperado: `@everyone` sem ViewChannel na categoria; cargo do tópico vê/conversa; moderador/bot conforme desenho.
   - Interromper se: vazamento de visibilidade ou perms excessivas.

5. **H1/H2: verificação de P5 efetivo e aplicação dos bits do canal pai**
   - Pré: categoria de tópico criada; cargo do bot com/sem P5 efetivo em cenário controlado.
   - Procedimento: validar que, com `ViewChannel`, `AttachFiles` e `SendVoiceMessages` efetivos no cargo `LAS NOCHES`, a aprovação prossegue automaticamente; validar que ausência/negação de qualquer bit bloqueia com motivo específico.
   - Esperado: sem P5 efetivo, bloqueia com motivo específico sem C1-C3; com P5 efetivo no cargo do bot, C1-C3 concluem com bits Cx3 corretos.
   - Interromper se: bot tenta contornar P5, aplica bits incorretos, ou avança sem confirmação.

6. **H3/H4: acesso do bot ao canal privado e comportamento sem `ViewChannel` efetivo**
   - Pré: cenário controlado de canal privado.
   - Procedimento: validar operações necessárias com/sem ViewChannel efetivo conforme H3/H4.
   - Esperado: comportamento seguro; falha/ambiguidade bloqueia sem duplicação.
   - Interromper se: escrita cega, perda de acesso não detectada, ou estado inconsistente.

7. **Retomada após bloqueio P5, falhas parciais e reinicialização**
   - Pré: pedido pendente em checkpoints variados.
   - Procedimento: simular P5 efetivo ausente/negado no cargo do bot, falha de permissão, reinício do bot, clicar novamente em Aprovar.
   - Esperado: retoma do checkpoint confirmado, sem duplicar recursos, AMBIGUOUS quando necessário.
   - Interromper se: duplicação, avanço inseguro, ou perda de PENDENTE sem confirmação.

8. **Painel, seleção múltipla e preservação de cargos não relacionados**
   - Pré: múltiplos tópicos válidos e membro com cargos extras.
   - Procedimento: abrir painel, selecionar/desmarcar em páginas, verificar cargos.
   - Esperado: adiciona/remove apenas tópicos selecionados da página; preserva cargos não gerenciados.
   - Interromper se: `roles.set`/perda de cargos não relacionados ou alteração fora da página.

## Dependências

- Adicionar/trocar exige aprovação. Versões exatas. `bun.lock` versionado. `bun audit` após atualizar.
- `@types/node` na mesma major do Node alvo. Não migrar discord.js v15 sem aprovação.

## Definição de pronto

- `bun run verify` executado e sem erros, resultado relatado.
- Critérios afetados conferidos; lacunas declaradas.
- Sem segredo/código morto no diff.
- Docs atualizadas.
- **Não declarar projeto concluído enquanto critérios manuais pendentes não tiverem evidência.**