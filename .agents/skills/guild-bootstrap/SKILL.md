---
name: guild-bootstrap
description: Use quando for criar ou alterar a rotina que prepara a categoria SERVIDOR, os canais experiencia e aprovar e a mensagem do painel, ou os eventos ready e guildCreate.
---

# Configuração automática do ambiente

## Objetivo

Garantir, a cada início e ao entrar no servidor, que a estrutura fixa existe e está correta, sem duplicar nada e sem sobrescrever personalizações da moderação.

## Quando usar

Em `serverSetup.js`, `ready.js` e `guildCreate.js`. A mensagem do painel em si está em `topic-panel`; as permissões em `permissions-security`.

## Regras obrigatórias

- Uma função de entrada, `ensureServerSetup(client)`, chamada por `Events.ClientReady` e `Events.GuildCreate`. Ela só age quando o servidor é o de `GUILD_ID`.
- Sem execução simultânea: guarde a promessa em andamento em variável de módulo e, se chamada de novo, devolva a mesma promessa.
- Idempotente: a segunda execução seguida não faz nenhuma escrita na API e registra "nada a fazer".
- Antes de tudo, confira que `MEMBER_ROLE_ID` e `MODERATOR_ROLE_ID` existem no servidor. Se não existirem, registre o nome da variável e pare a rotina.
- Busque dados atuais (`guild.channels.fetch()`), sem depender do cache.
- Falha em um passo não derruba o processo. Registre o passo e a causa e pule só o que depende dele.

## Sequência (seção 10 da especificação)

1. Identificar o servidor por `GUILD_ID`.
2. Categoria `SERVIDOR`: procurar por tipo `GuildCategory` e nome exato. Criar se faltar.
3. `experiencia` e `aprovar`: procurar canais de texto com esses nomes dentro da categoria. Criar só os que faltam.
4. Aplicar as permissões da matriz de `permissions-security` com `edit` por ID, só nas entradas previstas.
5. Mensagem do painel em `#experiencia`: localizar por marcador e editar, ou criar.
6. Reportar categorias de tópico sem cargo correspondente (veja `topic-identity`).
7. Registrar em log tudo que não foi possível corrigir.

## Como localizar

- Canal ou categoria: por tipo e nome dentro do pai correto. Nome igual em outro pai não conta.
- Painel: mensagem do próprio bot em `#experiencia` cujo rodapé contém o marcador `las-noches:painel:v1`. Leia o histórico por REST (`messages.fetch`, página de 100, com `before`) até achar ou esgotar.
- Mais de um resultado: use o mais antigo (menor ID), registre aviso e não apague nada.

## O que nunca fazer aqui

- Recriar cargo, categoria ou canal de tópico. Tópico removido pela moderação continua removido.
- Mexer nas permissões de categorias de tópico ou de `membro` e `moderador`.
- Apagar duplicatas automaticamente.
- Enviar uma segunda mensagem de painel quando a primeira existe.

## Padrões de log

Prefixo `[setup]`, um evento por linha, com IDs e sem segredos. Exemplos: `[setup] categoria SERVIDOR criada id=...`, `[setup] painel atualizado`, `[setup] sem permissão ManageChannels, canal aprovar não corrigido`.

## Checklist

- Rodar duas vezes seguidas produz só "nada a fazer" na segunda?
- Duas chamadas simultâneas resultam em uma execução?
- Servidor diferente de `GUILD_ID` é ignorado?
- Apagar `#aprovar` e reiniciar recria o canal, com permissões corretas, sem tocar nos tópicos?
- Apagar a mensagem do painel e reiniciar cria uma nova, só uma?

## Erros comuns

- Procurar canal pelo nome em todo o servidor e achar um homônimo em outra categoria.
- Chamar a rotina em `ready` e em `guildCreate` sem trava e duplicar o painel.
- Usar cache desatualizado e achar que o canal não existe.

## Referências

- `docs/especificacao.md`, seções 4 e 10
- GuildChannelManager: https://discord.js.org/docs/packages/discord.js/main/GuildChannelManager%3AClass
