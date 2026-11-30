---
name: project-architecture
description: Use quando for criar, mover ou renomear arquivos e módulos, decidir onde uma regra deve ficar, ou avaliar se uma abstração, dependência ou funcionalidade nova cabe neste bot.
---

# Arquitetura do projeto

## Objetivo

Manter o bot pequeno, modular e fácil de manter. Cada arquivo tem uma responsabilidade, e nada é criado "para o futuro".

## Quando usar

Antes de criar arquivo, pasta, abstração, dependência ou funcionalidade. Não use para detalhes de discord.js (veja `discord-interactions`) nem de permissões (veja `permissions-security`).

## Estrutura e responsabilidades

| Caminho | Responsabilidade |
|---|---|
| `src/index.js` | Cria o cliente, registra eventos e faz login. Sem regra de negócio. |
| `src/events/*.js` | Ligam um evento do Discord a um serviço. Sem regra de negócio. |
| `src/commands/pedido.js` | Define o comando `/pedido` e chama o serviço. |
| `src/services/serverSetup.js` | Estrutura fixa: categoria `SERVIDOR`, canais e mensagem do painel. |
| `src/services/topicService.js` | Normalização, identificação de tópicos, criação de recursos, pedidos. |
| `src/services/panelService.js` | Embed do painel, menu de seleção, aplicação de cargos. |
| `deploy-commands.js` | Registra os slash commands. Roda fora do bot. |

## Regras obrigatórias

- Dependências fluem em um só sentido: `events` e `commands` chamam `services`, que chamam o discord.js. Serviço nunca importa de `events` ou `commands`. Sem ciclos.
- Serviços são módulos de funções que recebem `guild`, `client` e configuração por parâmetro. Sem classes, sem singletons escondidos.
- Funções puras (normalização, leitura do registro de pedido, cálculo de diferença de cargos) ficam separadas da E/S, para testar sem Discord. Se `topicService.js` passar de cerca de 300 linhas, extraia as funções puras para um arquivo próprio e proponha a mudança.
- Variáveis de ambiente são lidas e validadas uma única vez, na inicialização, em um objeto de configuração congelado. Se criar `src/config.js` para isso, peça aprovação, pois o arquivo não está na árvore da especificação.
- Eventos e comandos são importados de forma explícita no `index.js`. Sem varredura dinâmica de pastas para um comando e três eventos.
- O Discord é a fonte de verdade. Estado em memória só existe para travas e intervalo entre pedidos, e deve ser descartável a qualquer reinício.
- Uma instância ativa por vez. Nada no código pode assumir que outra instância dividirá o trabalho.
- Escopo fechado: antes de implementar algo, confira a seção 13 da especificação. O que não estiver lá vira proposta ao mantenedor, não código.

## Proibições

- Banco de dados, ORM, JSON de estado, dashboard, canal de logs, framework de comandos, injeção de dependência.
- Camadas "repository", "manager" ou "controller" sem necessidade comprovada.
- Abstração com menos de três usos reais.
- Dependência nova sem aprovação (veja `quality-testing`, seção de dependências).

## Padrões

Fluxo de uma interação, do evento ao Discord:

```text
interactionCreate.js (roteia e autoriza)
  -> pedido.js ou tratador de botão/menu
    -> topicService / panelService (regra de negócio)
      -> discord.js (E/S)
```

Contrato de retorno dos serviços para falhas esperadas: `{ ok: true, ... }` ou `{ ok: false, reason: 'codigo' }`. Quem chama traduz `reason` em texto PT-BR. Exceções ficam para falhas inesperadas.

## Checklist

- O arquivo novo está na árvore da especificação ou foi aprovado?
- A regra mora em `services`, e não em `events` ou `commands`?
- A parte pura pode ser testada sem importar o cliente do Discord em execução?
- Há estado novo em memória? Ele sobrevive a um reinício sem causar erro?
- A mudança cabe na seção 13 da especificação?

## Erros comuns

- Colocar regra de negócio em `interactionCreate.js` porque "é só um if".
- Criar `utils.js` genérico. Prefira funções no serviço que as usa.
- Ler `process.env` espalhado pelo código.
- Guardar em variável de módulo algo que deveria ser consultado no Discord.

## Referências

- `docs/especificacao.md`, seções 12 e 13
- Guia do discord.js: https://discordjs.guide
