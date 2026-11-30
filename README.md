# LAS NOCHES (bot)

Bot de Discord do servidor LAS NOCHES. Membros pedem tópicos com `/pedido`, a moderação aprova ou recusa em `#aprovar`, e cada pessoa escolhe os tópicos que quer ver no painel de `#experiencia`.

Estado atual: base do projeto (especificação, diretrizes para IA e skills). O código do bot ainda não foi implementado.

## Documentos

- `docs/especificacao.md`: requisitos e escopo
- `docs/decisoes.md`: decisões, pendências e fontes
- `AGENTS.md`: diretrizes para agentes de IA
- `.agents/skills/`: skills de apoio ao desenvolvimento assistido

## Requisitos

- Node.js 24 ou superior (LTS)
- Um servidor Discord de teste e um bot de teste, separados do servidor de produção

## Configuração

```bash
cp .env.example .env   # preencha os quatro valores
bun install
bun run verify
```

Variáveis: `DISCORD_TOKEN`, `GUILD_ID`, `MODERATOR_ROLE_ID`, `MEMBER_ROLE_ID`. O `.env` nunca vai para o Git.

## Execução

```bash
bun run deploy   # registra os slash commands
bun run start    # inicia o bot (uma única instância)
```
