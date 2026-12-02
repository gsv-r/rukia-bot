---
name: guild-bootstrap
description: Use quando for criar ou alterar a rotina que prepara a categoria SERVIDOR, os canais experiencia e aprovar e a mensagem do painel, ou os eventos ready e guildCreate.
---

# Configuração automática do ambiente

## Objetivo

Garantir, a cada início e ao entrar no servidor, que a estrutura fixa existe e está correta, sem duplicar recursos, sem sobrescrever personalizações de tópicos e sem avançar cegamente diante de duplicidade/ambiguidade.

## Quando usar

Em `src/services/serverSetup.js`, `src/services/bootstrapGuild.js`, `src/events/ready.js`, `src/events/guildCreate.js`. Painel: `topic-panel`. Permissões: `permissions-security`.

## Fluxo atual

- Entrada operacional: `bootstrapGuild({ guild, config, logger })`.
- `bootstrapGuild` só age no `GUILD_ID` configurado e usa lock por guild (`withGuildLock`/`withKeyLock`) para evitar execução simultânea.
- Chama `ensureServerSetup(...)`; se setup falhar/bloquear, retorna blockers/warnings e não tenta corrigir painel em estado inválido.
- Se setup ok, localiza `#sua-experiencia` e chama `ensurePanel(...)`.

## `serverSetup` (estrutura fixa)

- Idempotente: segunda execução sem divergência não deve fazer escrita desnecessária.
- Busca estado atual por fetch (não confiar só no cache).
- Identifica categoria/canais por tipo e nome dentro do pai correto. Nome igual em outro pai não conta.
- **Duplicidade:** se houver candidatos duplicados para `SERVIDOR`, `experiencia` ou `aprovar` no escopo correto, **não apagar e não escrever**. Reportar blocker/aviso para intervenção administrativa; adotar comportamento conservador (manter mais antigo apenas onde a regra já implementada permitir sem escrita destrutiva, e nunca excluir duplicatas automaticamente).
- Cria/repara apenas recursos fixos ausentes ou divergentes previstos. Não recria tópicos removidos pela moderação.
- Falhas parciais: registrar passo/causa, retornar resultado estruturado; não derrubar processo.

## Painel em bootstrap

- `ensurePanel` localiza mensagem por marcador `las-noches:painel:v1` no histórico de `#sua-experiencia`.
- Duplicados: manter mais antigo, avisar, não apagar.
- Se `ensurePanel` falhar após tentativa de escrita, resultado pode ser ambíguo (`ambiguous/writeAttempted`); bootstrap deve tratar como blocker e não assumir sucesso.

## O que nunca fazer

- Recriar cargo/categoria/canal de tópico. Tópico removido continua removido.
- Mexer em permissões de categorias de tópicos ou cargos-base `membro`/`moderador`.
- Apagar duplicatas automaticamente.
- Enviar segunda mensagem de painel quando já existe uma válida.
- Assumir sucesso quando houve escrita possivelmente aplicada sem confirmação.

## Checklist

- Duas chamadas simultâneas na mesma guild resultam em execução serializada?
- Servidor diferente de `GUILD_ID` é ignorado?
- Duplicidade de recurso fixo bloqueia com segurança e não apaga nada?
- Falha no painel após tentativa de escrita é reportada como blocker/ambígua conforme aplicável?
- Reinício repara estrutura fixa ausente sem tocar em tópicos?

## Referências

- `docs/especificacao.md` seções 4, 10
- `docs/decisoes.md` H5 (inventário parcial)