# Decisões, pendências e fontes

Registro do que foi aprovado, do que ainda precisa de decisão e do que foi verificado na pesquisa. Atualize este arquivo quando algo mudar.

## Decisões aprovadas

| ID | Decisão |
|---|---|
| D1 | Skills em `.agents/skills/` (convenção entre ferramentas), mais `CLAUDE.md` de uma linha apontando para `AGENTS.md`. |
| D2 | Instruções em PT-BR, identificadores de código em inglês, mensagens do bot em PT-BR. |
| D3 | O repositório inclui `package.json`, `tsconfig.json`, `.gitignore` e `.env.example` (configuração, sem código do bot). |
| D4 | Testes com `node:test` (sem dependência) e ESLint. Prettier fora. |
| D5 | Gerenciador de pacotes apenas `bun`. Proibido `npm`, `npx`, `yarn` e `pnpm`. |
| S1 | Hierarquia de cargos: `moderador` e `membro` acima do cargo do bot, e o cargo do bot acima dos cargos de tópicos. |
| S2 | Nomes de tópico reservados são bloqueados. |
| S3 | Normalização: remove acentos, aceita só `a-z`, `0-9` e hífen, de 2 a 32 caracteres. |
| S4 | Intent `Guilds` apenas. Sem Message Content nem Guild Members. |
| S5 | Limites de cargos e canais do Discord documentados na skill `resilience-limits`. |
| S6 | Valores do menu de seleção são sempre validados contra a lista real de tópicos. |
| P2 | `CLIENT_ID` aprovado como variável de ambiente: Application ID do Discord; adicionado ao `.env.example`. Uso no registro de comandos na Etapa 2; não implementado agora. |
| P3 | O painel é uma mensagem permanente; a lista de tópicos é carregada quando o membro abre a seleção. `ensurePanel` garante que a mensagem existe e está correta sem listar tópicos no Embed. Aprovado; não implementado na Etapa 1. |
| P4 | `strict` habilitado no `tsconfig.json`. Aprovado. |
| P5 | Bloquear anexos, prévias incorporadas e mensagens de voz somente em `#geral`, sem bloquear na categoria; canais extras herdam e a moderação pode liberar. Aprovado. Pré-condição de permissão: usar exclusivamente o cargo existente `LAS NOCHES` do bot, com verificação pelas permissões efetivas na categoria (`permissionsFor`) exigindo `ViewChannel`, `AttachFiles` e `SendVoiceMessages`; sem concessão manual por tópico e sem criação de cargos adicionais. Se algum bit efetivo exigido estiver ausente/negado/indeterminado, bloquear com motivo específico. (Substitui o caminho B de concessão manual por categoria.) |
| P1 | `moderador` recebe `ManageChannels` por overwrite nas categorias de tópicos gerenciadas pelo bot, sem alterar os cargos-base `membro` e `moderador`. Aprovado. |
| D6 | Arquitetura de provisionamento: `topicProvisioning.js` separado de `topicService.js`. `topicService.js` permanece responsável por consulta, identidade e capacidade; `topicProvisioning.js` será responsável por criação/reconciliação de recursos Discord. Aprovado; arquivo não criado nesta etapa documental. |
| D7 | Cargos sem categoria correspondente não devem gerar `orphan_role`. O sistema não deve tratar cargo sem categoria como órfão de tópico reportável por falta de distinção confiável sem banco de dados. Aprovado. |
| D8 | Identidade do bot nos overwrites de permissão: entrada de **Member**, usando o ID do usuário do bot. Aprovado. |
| D9 | Inventário/visibilidade para inspeção: conceder `ViewChannel` mínimo ao bot antes da inspeção, sujeito a escopo controlado e homologação. Aprovado. |
| D10 | Cx3 aprovada: bloquear conflitos nos bits administrados, preencher bits administrados neutros e preservar exatamente os bits não administrados; não corrigir automaticamente estados inconsistentes. Aprovado. |
| D11 | I2 aprovada: exigir confirmação administrativa formal do inventário, com responsável, data e reconciliação. Aprovado. |
| D12 | E5 v2 aprovada: novos pedidos usam marcador `las-noches:pedido:v2` com campos de progresso e checkpoint; leitura compatível com v1 legado; v1 sem checkpoint verificável não pode ser retomado automaticamente; `pedido:aprovar` é reutilizado para aprovação e retomada; E6 conta cooldown de 30s após publicação bem-sucedida; checkpoint inválido/ambíguo bloqueia automação mantendo PENDENTE e exige intervenção administrativa; cada escrita de provisionamento no Discord exige checkpoint confirmado na mensagem antes da próxima escrita. A verificação P5 usa permissões efetivas do cargo do bot (sem intervenção manual por tópico), conforme P5 atualizada. |

## Extensões aprovadas

Pontos que a especificação não cobre e que as skills já tratam. Aprovados pelo proprietário. Status abaixo reflete evidência em código/testes automatizados nesta data; **não** substitui homologação Discord real.

| ID | Extensão | Skill | Status |
|---|---|---|---|
| E1 | Checar capacidade do servidor (categorias, cargos, canais) antes de publicar e antes de aprovar. | `resilience-limits` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E2 | Trava em memória por nome de tópico durante `/pedido`, para duas solicitações simultâneas do mesmo nome. | `request-approval-flow` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E3 | Cargo de tópico só é válido se não tiver nenhuma permissão e estiver abaixo do cargo do bot. | `topic-identity` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E4 | Nomes reservados incluem também `everyone` e `here`. | `topic-identity` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E5 | Contrato do registro de pedido: E5 v2 aprovado (rodapé `las-noches:pedido:v2`, campos Tópico/Solicitante/Status/Moderador/Progresso/Checkpoint/Último motivo); leitura compatível com v1 legado (`las-noches:pedido:v1`), sem retomada automática de v1 sem checkpoint verificável. | `request-approval-flow` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E6 | Intervalo entre pedidos do mesmo membro: 30 segundos, em constante configurável. | `request-approval-flow` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E7 | Em `#sua-experiencia`, negar a `membro` também criar threads e enviar mensagens em threads. | `permissions-security` | Implementada no código e testes automatizados; homologação Discord real pendente. |
| E8 | Comandos slash registrados só no servidor (guild commands), com atualização imediata. | `discord-interactions` | Implementada no código e testes automatizados; homologação Discord real pendente. |

## Pendências para decisão

Nenhuma pendência de decisão do mantenedor aberta para a Etapa 3B nesta rodada; as oito decisões registradas acima estão aprovadas.

## Bloqueios de homologação (Etapa 3B)

Estas pendências são técnicas/homologação, não decisões de produto a reabrir:

| ID | Bloqueio | Observação |
|---|---|---|
| H1 | Q1: verificação de P5 por permissões efetivas do cargo existente `LAS NOCHES` do bot na categoria (sem concessão manual por tópico) | Superseded pelo P5 atualizado. Ainda requer validação em homologação Discord real de que o cargo `LAS NOCHES` concede efetivamente `ViewChannel`, `AttachFiles` e `SendVoiceMessages` nas categorias de tópico. |
| H2 | Q2: uso efetivo dos bits do canal pai na edição dos overwrites de `#geral` | Regra "guild or parent channel (if applicable)" é documentalmente plausível; validar cenário real. |
| H3 | Acesso efetivo do bot após criar `#geral` fechado | Confirmar leitura/edição/PUT com `@everyone -ViewChannel` e overwrite do bot como Member (ID do usuário do bot). |
| H4 | Operações relevantes sem `ViewChannel` efetivo | Homologar GET/PATCH/PUT/POST nos cenários de provisionamento. |
| H5 | Inventário de canais ocultos ou inacessíveis | Confirmação administrativa I2 recebida em 01/12/2026: inventário H5 aceito como referência administrativa parcial, sem divergências relatadas nos 10 recursos observados. Limitações técnicas permanecem: não inclui threads; canais inacessíveis ao bot podem não aparecer; não é possível provar completude absoluta apenas pela coleta. |

## Confirmação administrativa I2 (H5)

- **Data da confirmação**: 01/12/2026
- **Responsável**: Administrador/mantenedor do servidor
- **Método de confirmação**: confirmação direta nesta conversa, com base na reconciliação dos relatórios H5 gerados (`reports/r0/r0-306239487153930251-2026-12-01T15-14-42-142Z.json` e `.md`).
- **Resultado**: os 10 recursos relacionados no inventário H5 correspondem à estrutura do Discord LAS NOCHES; não foram relatadas divergências na reconciliação.
- **Decisão**: inventário aceito como referência administrativa parcial.
- **Ressalvas/limitações preservadas**: permanecem válidas todas as limitações descritas no relatório H5, especialmente a ausência de threads no escopo, a possibilidade técnica de canais inacessíveis ao bot e a impossibilidade de provar completude absoluta apenas pela coleta.
- **Tipo não reconhecido**: o recurso `server-hub`, ID `1569584015411904591`, permanece registrado como tipo numérico 20 / `Unknown(20)`, sem interpretação técnica especulativa.

## Stage 4D — Preparação e execução de homologação controlada

**Status:** preparação formalizada; **não concluída**. Execução depende de ambiente Discord de teste real, credenciais de teste e evidência registrada. Sem evidência, não declarar homologado.

### Base de critérios (obrigatória)

- Critérios de aceitação da seção 15 de `docs/especificacao.md`.
- Bloqueios H1-H4 deste documento (permanecem pendentes até homologação real).
- H5 permanece aceito como referência administrativa parcial, com limitações preservadas.
- Critérios manuais de `quality-testing` skill.

### Regras de execução

- Usar servidor e bot de teste separados de produção. Nunca produção.
- Não usar credenciais reais em logs/evidências; redigir tokens/segredos.
- Registrar por caso: data/hora, responsável, pré-condições, procedimento executado, resultado esperado, resultado real, evidência (IDs, screenshots/logs redigidos), pass/fail, observações.
- **Condição de interrupção geral:** qualquer duplicação indevida, avanço inseguro, vazamento de permissão, alteração de cargos-base, perda de PENDENTE sem confirmação, ou escrita ambígua sem bloqueio => interromper Stage 4D, registrar incidente e abrir correção antes de continuar.

### Sequência verificável

1. **Setup idempotente e recuperação da estrutura fixa**
   - Pré-condições: bot com permissões mínimas necessárias; `GUILD_ID`/cargos-base válidos; acesso ao servidor de teste.
   - Procedimento: iniciar bot; confirmar `SERVIDOR/#sua-experiencia/#aprovar/painel`; iniciar novamente; apagar `#aprovar` e mensagem do painel; reiniciar.
   - Esperado: sem duplicação; recursos fixos reparados; painel único; tópicos não afetados.
   - Evidência: logs `[setup/bootstrap]`, IDs de canais/mensagens antes/depois, screenshots.
   - Interrupção: duplicata criada, tópico alterado, ou setup em loop/escrita cega.

2. **Hierarquia e permissões do bot, membro e moderador**
   - Pré-condições: cargos-base existentes; bot instalado.
   - Procedimento: inspecionar hierarquia e permissões efetivas; testar conta membro em `#sua-experiencia` e tentativa de acesso a `#aprovar`.
   - Esperado: bot sem Administrator; bot acima dos cargos de tópico e abaixo de moderador/membro conforme S1; membro não vê `#aprovar`.
   - Evidência: screenshots de roles/perms, teste de visibilidade.
   - Interrupção: Administrator detectado, cargos-base alterados, ou membro acessa `#aprovar`.

3. **Fluxo `/pedido`, aprovação, recusa e bloqueio de duplicatas**
   - Pré-condições: estrutura fixa ok; contas membro e moderador de teste.
   - Procedimento: enviar `/pedido` válido; repetir mesmo tópico; testar cooldown E6; recusar pedido; criar novo pedido e aprovar.
   - Esperado: pedido v2 criado com checkpoint; duplicata pendente bloqueada; recusa marca RECUSADO sem criar recursos; aprovação só conclui com confirmação.
   - Evidência: mensagens em `#aprovar`, IDs, logs, timestamps.
   - Interrupção: duplicata aceita, recurso criado em recusa, ou aprovação marcada sem provisionamento confirmado.

4. **Criação e privacidade de cargo, categoria e `#geral`**
   - Pré-condições: pedido aprovado até criar recursos.
   - Procedimento: inspecionar cargo/categoria/canal; testar visibilidade com membro sem cargo do tópico e com cargo do tópico.
   - Esperado: categoria UPPERCASE, cargo lowercase, canal `geral`; privacidade efetiva; overwrites conforme matriz/Cx3.
   - Evidência: screenshots de overwrites, testes de acesso.
   - Interrupção: vazamento de visibilidade ou permissão administrativa indevida.

5. **H1 e H2: verificação de P5 efetivo e aplicação dos bits do canal pai**
   - Pré-condições: pedido pendente com categoria criada ou cargo do bot sem algum bit P5 efetivo em cenário controlado.
   - Procedimento: validar que, com `ViewChannel`, `AttachFiles` e `SendVoiceMessages` efetivos no cargo `LAS NOCHES`, a aprovação prossegue automaticamente sem intervenção manual por tópico; validar que ausência/negação de qualquer bit bloqueia com motivo específico.
   - Esperado: P5 efetivo suficiente permite C1-C3 automaticamente; P5 ausente/negado/indeterminado bloqueia com motivo específico; bits Cx3 corretos.
   - Evidência: estado do pedido antes/depois, overwrites, logs.
   - Interrupção: avanço sem P5 efetivo, escrita de overwrite incorreta, ou ambiguidade não bloqueada.

6. **H3 e H4: acesso do bot ao canal privado e comportamento sem `ViewChannel` efetivo**
   - Pré-condições: ambiente controlado para remover/limitar ViewChannel efetivo conforme cenários.
   - Procedimento: validar operações previstas H3/H4; observar bloqueio/ambiguidade.
   - Esperado: sem escrita cega; erro classificado com segurança; pedido permanece recuperável conforme regra.
   - Evidência: logs, estado do checkpoint, resultado da interação.
   - Interrupção: duplicação, escrita sem confirmação, ou falso sucesso.

7. **Retomada após bloqueio P5, falhas parciais e reinicialização**
   - Pré-condições: pedido pendente em checkpoints variados.
   - Procedimento: simular P5 efetivo ausente/negado no cargo do bot; reiniciar bot; retomar após corrigir permissão do cargo; simular falha parcial controlada (permissão/condição segura) e retomar.
   - Esperado: retoma por checkpoint confirmado; sem duplicação; AMBIGUOUS quando escrita incerta; PENDENTE preservado quando aplicável.
   - Evidência: histórico de edições do pedido, IDs de recursos, logs.
   - Interrupção: recurso duplicado, checkpoint avançado sem confirmação, ou pedido finalizado indevidamente.

8. **Painel, seleção múltipla e preservação de cargos não relacionados**
   - Pré-condições: vários tópicos válidos; membro com cargos extras não gerenciados.
   - Procedimento: abrir painel; selecionar/desmarcar em múltiplas páginas; validar cargos.
   - Esperado: apenas tópicos da página exibida são alterados; cargos não relacionados preservados; tópicos removidos/inválidos não causam alteração indevida.
   - Evidência: screenshots do painel, lista de cargos antes/depois.
   - Interrupção: perda de cargo não relacionado, alteração fora da página, ou erro de interação sem resposta.

### Encerramento da Stage 4D

Somente após execução completa, evidências anexadas e revisão dos resultados. H1-H4 só podem ser marcados como homologados com evidência real de teste Discord.

## Limites conhecidos do desenho

- Um tópico criado à mão entre o pedido e a aprovação é adotado pela aprovação, porque recursos já existentes e válidos são reaproveitados (necessário para retomar falhas parciais).
- Cargos sem categoria correspondente não devem gerar `orphan_role` e não devem ser tratados como órfãos de tópico reportáveis, pois não há como distingui-los de outros cargos sem banco de dados. Só categorias sem cargo correspondente são reportadas como órfãs.
- O histórico de `#aprovar` é varrido por inteiro para achar pedidos pendentes. Se ficar lento, a decisão sobre índice ou persistência volta ao mantenedor.
- Se mensagens de pedido forem apagadas, o histórico daquele pedido se perde.

## O que foi verificado na pesquisa

| Item | Resultado | Fonte |
|---|---|---|
| discord.js estável | 14.28.1, `engines.node >= 18`. A linha 15 está em pré-lançamento. | `bun info discord.js` e discordjs.guide/v15 |
| Evento de início | Em 14.28.1, `Events.ClientReady` vale `clientReady`. Usar a constante. | teste local |
| `ephemeral` em respostas | Depreciado. Usar `flags: MessageFlags.Ephemeral`. | discordjs.guide |
| Prazos de interação | 3 s para a primeira resposta, 15 min de token depois. | docs.discord.com, Receiving and Responding |
| Hierarquia de cargos | O bot só concede e edita cargos abaixo do seu mais alto. Fora isso, permissões não seguem a hierarquia. | docs.discord.com, Permissions |
| Overwrites | Exigem `MANAGE_ROLES`. O bot só pode permitir ou negar permissões que ele mesmo tem, salvo overwrite de `MANAGE_ROLES` no canal. | docs.discord.com, Channel |
| 2FA | `Manage Channels` e `Manage Roles` exigem 2FA do dono se o servidor exigir 2FA para moderação. | discord.com/moderation, Permissions on Discord |
| Limites do servidor | 500 canais (inclui categorias), 50 por categoria, 50 categorias, 250 cargos, nome de cargo com 100 caracteres. | support.discord.com, Account Caps and Server Caps |
| Rate limits | 50 requisições por segundo globais. 10.000 requisições inválidas (401, 403, 429) em 10 min geram bloqueio temporário. | docs.discord.com, Rate Limits |
| Menu de seleção | Máximo de 25 opções. | especificação e guias de componentes |
| Node.js | Node 24 em manutenção desde outubro de 2026, suporte até abril de 2028. Node 26 previsto para LTS em 28 de outubro de 2026. Confirmar em nodejs.org. | nodesource.com e nodejs.org |
| `tsc` com `@types/node` 26 | Falha em tipo de `@sapphire/shapeshift` (dependência do discord.js). Com `@types/node` 24 passa. | teste local |
| `tsc` sem arquivos | Erro TS18003. Precisa de ao menos um `.js` em `src/`. | teste local |
| Formato de skill | `SKILL.md` com `name` (minúsculas e hífens, igual à pasta) e `description` de até 1024 caracteres. | agentskills.io/specification |
| AGENTS.md | Markdown livre, sem campos obrigatórios. Comandos primeiro e limites claros. | agents.md |

As skills não foram testadas com agentes em cenários de pressão. A primeira implementação deve servir de teste: se um agente errar algo que uma skill cobre, ajuste a skill.
