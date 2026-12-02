# Rukia (bot)

Bot de Discord **Rukia** do servidor **LAS NOCHES**. Membros pedem tópicos com `/pedido`, a moderação aprova ou recusa em `#aprovar`, o bot cria cargo/categoria/`#geral`, e cada membro escolhe tópicos no painel de `#sua-experiencia`.

O Discord é a fonte de verdade. Não há banco de dados.

## Estado atual

Implementação do fluxo principal em código e testes automatizados, incluindo:
- bootstrap idempotente da estrutura fixa `SERVIDOR/#sua-experiencia/#aprovar`;
- `/pedido` com normalização, E1 (capacidade), E2 (lock por tópico), E6 (cooldown por membro) e checagem de duplicata pendente;
- registro de pedido E5 v2 no `#aprovar` (compatível com leitura de v1 legado, sem retomada automática de v1 sem checkpoint verificável);
- aprovação/recusa com autorização por ID de cargo, `deferUpdate`, lock por mensagem e confirmação por releitura;
- provisionamento de tópico com orquestração D12/E5 v2 (operações unitárias, checkpoint confirmado antes/depois de escrita, retomada segura, bloqueio AMBIGUOUS quando aplicável);
- P5 verificada por permissões efetivas do cargo do bot na categoria (sem concessão manual por tópico), Cx3 preservando bits não administrados e bloqueando conflito em bits administrados;
- painel permanente em `#sua-experiencia` com seleção múltipla paginada, preservando cargos não relacionados.

**Homologação Discord real (H1-H4 e critérios manuais da seção 15) ainda pendente.** Não declarar projeto concluído sem evidência.

## Documentos

- `docs/especificacao.md`: requisitos e escopo (fonte de verdade)
- `docs/decisoes.md`: decisões, pendências, bloqueios de homologação e Stage 4D
- `AGENTS.md`: diretrizes para agentes de IA
- `.agents/skills/`: skills de apoio ao desenvolvimento

## Requisitos

- Node.js 24+ (LTS ativo ou manutenção)
- Bun
- Servidor Discord de teste e bot de teste separados de produção

## Configuração

```bash
cp .env.example .env   # preencha os valores
bun install
bun run verify
```

Variáveis em `.env` (nunca versionar):
- `DISCORD_TOKEN`: token do bot de teste
- `CLIENT_ID`: Application ID do app Discord
- `GUILD_ID`: servidor de teste alvo
- `MODERATOR_ROLE_ID`: ID do cargo moderador
- `MEMBER_ROLE_ID`: ID do cargo membro

## Comandos

```bash
bun install
bun run check     # tsc --noEmit com checkJs
bun run lint      # ESLint
bun run test      # node --test
bun run verify    # check + lint + test
bun run deploy    # registra comandos slash no servidor GUILD_ID
bun run start     # inicia o bot (uma única instância)
```

## Inicialização e deploy

- `bun run start` carrega `.env` (se existir), valida config e inicia o cliente Discord.js com intent `Guilds`.
- O bootstrap da estrutura fixa roda no `ready` e no `guildCreate`, apenas para `GUILD_ID`, com lock por guild e idempotência.
- `bun run deploy` é **manual** e **não** roda no start. Registra comandos como **guild commands** em `GUILD_ID` (rota `applicationGuildCommands(CLIENT_ID, GUILD_ID)`), sem sobrescrita em lote de outros comandos.
- Use sempre servidor/bot de teste. Não execute deploy/start com credenciais de produção.

## Fluxo atual (resumo)

1. **Setup/bootstrap**: garante `SERVIDOR`, `#sua-experiencia`, `#aprovar`, permissões e painel.
2. **`/pedido tópico:<tópico>`**: autoriza membro/moderador, aplica cooldown E6, normaliza/valida nome, verifica tópico existente e capacidade E1, usa lock E2, verifica duplicata pendente em `#aprovar`, publica pedido E5 v2.
3. **Aprovar/Recusar**: apenas moderador; `deferUpdate`; lock por mensagem; releitura REST da mensagem; recusa atualiza para `RECUSADO`; aprovação executa orquestrador D12.
4. **D12/E5 v2**: cada escrita externa tem pré-confirmação e confirmação pós-escrita por releitura quando aplicável; falha ambígua bloqueia como `AMBIGUOUS`; retomada deriva de `phase/next/completed/IDs`; sem duplicação cega.
5. **P5/Cx3**: P5 verificada antes de C1-C3; conflitos Cx3 em bits administrados bloqueiam; bits não administrados são preservados.
6. **Painel**: lista tópicos válidos no momento da abertura; seleção múltipla por página; aplica apenas diffs de tópicos exibidos; nunca usa `roles.set`.

## Limitações e pendências

- H1-H4 (homologação Discord real de P5/canal pai/acesso do bot/ViewChannel efetivo) permanecem pendentes.
- H5 é referência administrativa parcial (limitações preservadas).
- Sem banco de dados, sem rollback destrutivo, sem coleta de conteúdo de mensagens.
- Uma instância ativa por vez.
- O projeto não deve ser declarado concluído sem execução e evidência dos critérios manuais da seção 15 e Stage 4D.
