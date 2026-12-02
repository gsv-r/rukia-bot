---
name: project-architecture
description: Use quando for criar, mover ou renomear arquivos e módulos, decidir onde uma regra deve ficar, ou avaliar se uma abstração, dependência ou funcionalidade nova cabe neste bot.
---

# Arquitetura do projeto

## Objetivo

Manter o bot pequeno, modular e fácil de manter. Cada arquivo tem uma responsabilidade, e nada é criado "para o futuro".

## Quando usar

Antes de criar arquivo, pasta, abstração, dependência ou funcionalidade. Não use para detalhes de discord.js (veja `discord-interactions`) nem de permissões (veja `permissions-security`).

## Estrutura e responsabilidades (estado atual)

| Caminho | Responsabilidade |
|---|---|
| `src/index.js` | Carrega env, valida config, cria cliente, registra handlers e faz login. Sem regra de negócio. |
| `src/events/ready.js` | Ao ficar pronto, dispara bootstrap para guilds configuradas. |
| `src/events/guildCreate.js` | Ao entrar em guild, dispara bootstrap se for `GUILD_ID`. |
| `src/events/interactionCreate.js` | Roteador único de interações: autoriza, defer, lock E2 por mensagem/tópico quando aplicável, chama serviços e responde efêmero com segurança. |
| `src/commands/pedido.js` | Define dados do slash command `/pedido`. |
| `src/services/bootstrapGuild.js` | Bootstrap idempotente por guild com lock. |
| `src/services/serverSetup.js` | Estrutura fixa `SERVIDOR/#sua-experiencia/#aprovar` e permissões previstas. |
| `src/services/topicService.js` | Normalização, identidade, snapshot/leitura, capacidade e helpers de tópico. Sem escrita de provisionamento. |
| `src/services/topicProvisioning.js` | Planejamento/reconciliação de provisionamento de tópico (estado, precondições, P5/Cx3 no plano). |
| `src/services/discordProvisioningAdapter.js` | Operações Discord de provisionamento. Inclui passos D12 unitários (`executeProvisioningStep`) e API legada compatível `executePhaseA/C` (não usar no fluxo D12 de aprovação). |
| `src/services/approvalProvisioning.js` | Orquestrador D12/E5 v2 da aprovação: deriva próxima operação por checkpoint confirmado, pré/pós-confirmação, bloqueio AMBIGUOUS/BLOCKED, retomada segura. |
| `src/services/requestStore.js` | Contrato E5 v2/v1, parse puro, criação/edição/confirmação por releitura de pedidos. |
| `src/services/panelService.js` | Painel permanente, seleção paginada, diff/aplicação de cargos de tópicos. |
| `src/services/guildLock.js` | Lock async em memória por chave; libera em `finally`. |
| `src/services/cooldowns.js` | Cooldown E6 por membro em memória. |
| `src/services/fixedChannels.js` | Localização de canais fixos `#sua-experiencia/#aprovar`. |
| `src/services/inventoryReport.js` | Suporte a inventário/relatórios R0/H5 (somente leitura). |
| `deploy-commands.js` | Registro manual de comandos guild (fora do bot). |

## Regras obrigatórias

- Dependências fluem em um só sentido: `events/commands` -> `services` -> discord.js/infra. Serviço não importa de `events/commands`.
- Sem banco, sem persistência externa, sem estado oculto durável. Estado em memória apenas para locks/cooldowns descartáveis.
- Funções puras separadas de E/S quando possível (parse, normalização, diff, planejamento).
- Configuração/env validada na inicialização; não espalhar `process.env` pelo código.
- O Discord é a fonte de verdade. Checkpoint E5 v2 é confirmado por releitura; `lastReason` não é estado de máquina.
- Não introduzir caminhos paralelos de aprovação fora do orquestrador D12.

## Proibições

- Banco de dados, ORM, JSON de estado, dashboard, framework de comandos, DI pesada.
- Abstração sem necessidade comprovada.
- Dependência nova sem aprovação.
- Alterar formato de checkpoint E5 v2, Cx3, P5, E2, E6 sem decisão aprovada.

## Checklist

- A regra está no serviço correto?
- O fluxo de aprovação usa apenas o caminho D12?
- Há risco de escrita ambígua sem bloqueio AMBIGUOUS?
- Testes e docs foram atualizados?
- A mudança cabe na especificação/decisões aprovadas?