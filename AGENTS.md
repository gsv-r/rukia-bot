# AGENTS.md

Instruções para agentes de IA neste repositório. Leia este arquivo inteiro antes de alterar qualquer coisa.

Precedência: pedido explícito do mantenedor no chat, depois `docs/especificacao.md` (requisitos), depois este arquivo, depois as skills em `.agents/skills/`. Se a especificação e uma skill divergirem, pare e pergunte.

## Projeto

Bot de Discord **Rukia**, exclusivo do servidor LAS NOCHES. Um único fluxo: o membro pede um tópico com `/pedido`, a moderação aprova ou recusa em `#aprovar`, o bot cria cargo, categoria e `#geral`, e cada membro escolhe seus tópicos no painel de `#sua-experiencia`. Não há banco de dados: o Discord é a fonte de verdade.

- Requisitos: `docs/especificacao.md`
- Decisões, pendências e fontes: `docs/decisoes.md`
- Estado atual: fluxo completo implementado em código (bootstrap, `/pedido`, aprovação D12/E5 v2, provisionamento, painel) com testes automatizados; homologação final manual em servidor de teste (Stage 4D) formalizada em `docs/decisoes.md`, pendente de execução e evidência.

## Comandos

```bash
bun install       # instala conforme o bun.lock
bun run check     # tsc --noEmit com checkJs
bun run lint      # ESLint
bun run test      # node --test
bun run verify    # check + lint + test
bun run start     # inicia o bot (lê .env se existir)
bun run deploy    # registra os slash commands no servidor
```

`bun run verify` é a validação padrão antes de declarar uma tarefa pronta. Execute comandos de teste específicos quando quiser feedback rápido, mas relate o resultado do `verify` na entrega final.

## Stack

- JavaScript com ES Modules, sem build. TypeScript só verifica (`checkJs` e JSDoc).
- Node.js LTS (ativo ou de manutenção), mínimo 24. Confirmar o status em nodejs.org antes de trocar de versão.
- discord.js 14.x com versão exata no `package.json`. Não migrar para a v15 sem aprovação.
- `@types/node` com a mesma versão maior do Node alvo (24). Com a 26, o `tsc` falhou em tipos de uma dependência do discord.js.
- Dependência nova exige aprovação.

## Estrutura

```text
las-noches-bot/
├── AGENTS.md
├── CLAUDE.md                 # aponta para este arquivo
├── README.md
├── docs/
│   ├── especificacao.md      # requisitos (fonte de verdade)
│   └── decisoes.md           # decisões, pendências, fontes
├── .agents/skills/           # skills (uma pasta por skill, com SKILL.md)
├── src/
│   ├── commands/             # pedido.js (+ testes)
│   ├── events/               # ready.js, guildCreate.js, interactionCreate.js (+ testes)
│   ├── services/             # bootstrap/setup, tópicos, provisionamento D12, painel, pedidos, locks, cooldowns, canais fixos, inventário (+ testes)
│   └── index.js
├── scripts/                  # scripts auxiliares (ex.: coleta R0/H5)
├── reports/                  # relatórios gerados (quando aplicável)
├── deploy-commands.js
├── eslint.config.js
├── tsconfig.json
├── package.json
├── bun.lock
├── .env.example
└── .gitignore
```

Arquivos de serviço relevantes (nomes podem evoluir, responsabilidades não devem se espalhar):
- `serverSetup.js`: estrutura fixa `SERVIDOR/#sua-experiencia/#aprovar` e permissões.
- `bootstrapGuild.js`: bootstrap idempotente por guild com lock.
- `topicService.js`: normalização, identidade, capacidade e leitura de tópicos.
- `topicProvisioning.js`: planejamento/reconciliação de provisionamento de tópico.
- `discordProvisioningAdapter.js`: operações Discord de provisionamento (inclui passos D12 unitários).
- `approvalProvisioning.js`: orquestrador D12/E5 v2 da aprovação.
- `requestStore.js`: contrato/parse/persistência confirmada de pedidos v2/v1.
- `panelService.js`: painel permanente e seleção de tópicos.
- `guildLock.js`, `cooldowns.js`, `fixedChannels.js`, `inventoryReport.js`: utilitários/serviços de apoio.

## Como trabalhar

1. Leia a especificação e as skills da tarefa (tabela abaixo) antes de escrever código.
2. Proponha antes de alterar. Para decisão de arquitetura, dependência, permissão, intent ou escopo, descreva a proposta em poucas linhas e espere aprovação.
3. Faça mudanças pequenas, uma preocupação por vez.
4. Rode `bun run verify` antes de dizer que algo está pronto. Relate o resultado real e o que não foi verificado.
5. Se a mudança deixar a especificação ou `docs/decisoes.md` desatualizados, proponha a edição no mesmo trabalho.

## Limites

Sempre:
- Validar a autorização por ID de cargo em cada interação.
- Responder ou adiar (`defer`) toda interação em até 3 segundos.
- Manter configuração do servidor e aprovação idempotentes.
- Identificar os cargos-base por ID (`MEMBER_ROLE_ID`, `MODERATOR_ROLE_ID`), nunca por nome.
- Registrar erros sem token, segredos ou conteúdo de mensagens.

Perguntar antes:
- Adicionar dependência, intent, permissão do bot ou variável de ambiente.
- Criar qualquer persistência (banco, JSON, cache em disco, serviço externo).
- Implementar algo fora de `docs/especificacao.md`.
- Mudar `custom_id` ou o formato do registro de pedido (quebra mensagens já publicadas).

Nunca:
- Conceder `Administrator` ao bot ou a qualquer cargo.
- Criar, renomear, apagar, distribuir ou alterar permissões de `membro` e `moderador`.
- Usar coletores de componentes como mecanismo principal.
- Apagar recursos como rollback automático ou apagar mensagens de pedidos.
- Sobrescrever personalizações manuais das categorias de tópicos.
- Escrever token ou segredo em arquivo versionado, log ou mensagem do Discord.
- Testar no servidor de produção. Use um servidor de teste com outro token.
- Nunca usar npm, npx, yarn ou pnpm. Só bun.

## Convenções

- Instruções e documentação em PT-BR. Identificadores de código em inglês. Textos exibidos no Discord em PT-BR.
- Nomes de domínio da especificação (`pedido`, `sua-experiencia`/`experiencia`, `aprovar`, `geral`, `membro`, `moderador`) aparecem como strings do Discord. No código, use `request`, `topic`, `panel`.
- Comentários só quando explicam o porquê.

## Skills

Leia a SKILL.md completa da área antes de implementar nela.

| Skill | Ler quando a tarefa envolver |
|---|---|
| `project-architecture` | estrutura de pastas, onde colocar uma regra, abstração ou dependência nova |
| `discord-interactions` | slash commands, botões, menus, `interactionCreate`, `custom_id`, deploy de comandos |
| `permissions-security` | permissões, overwrites, autorização, token, hierarquia de cargos |
| `guild-bootstrap` | `ready`, `guildCreate`, categoria `SERVIDOR`, `#sua-experiencia`, `#aprovar` |
| `topic-identity` | nome de tópico, normalização, duplicatas, tópicos válidos e órfãos |
| `request-approval-flow` | `/pedido`, mensagem de pedido, Aprovar e Recusar, retomada após falha |
| `topic-panel` | Embed e menu de `#sua-experiencia`, aplicar e remover cargos de tópicos |
| `resilience-limits` | erros da API, rate limits, falhas parciais, logs, limites do Discord |
| `js-checkjs-typing` | ESM, JSDoc, erros do `tsc` |
| `quality-testing` | testes, revisão, atualização de dependências, definição de pronto |

## Definição de pronto

- `bun run verify` executado e sem erros, com o resultado informado.
- Comportamento conferido contra os critérios de aceitação da seção 15 da especificação.
- Fluxos afetados testados no servidor de teste, ou a lacuna declarada.
- Sem segredo, `console.log` de depuração ou código morto no diff.
- Documentação atualizada quando o comportamento mudou.
