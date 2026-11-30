---
name: resilience-limits
description: Use quando for tratar erros da API do Discord, rate limits, falhas parciais, logs, limites de servidor, desligamento, ou o comportamento do bot depois de um reinício.
---

# Resiliência e limites

## Objetivo

Falhar sem deixar o servidor inconsistente, recuperar sem duplicar e saber, antes de criar algo, se o Discord vai aceitar.

## Quando usar

Em qualquer chamada à API que crie, edite ou apague algo, e ao definir mensagens de erro e logs.

## Limites do Discord

| Limite | Valor |
|---|---|
| Primeira resposta a uma interação | 3 segundos |
| Validade do token da interação | 15 minutos |
| Opções por menu de seleção | 25 |
| `custom_id` | 100 caracteres |
| Canais por servidor (inclui categorias) | 500 |
| Canais por categoria | 50 |
| Categorias por servidor | 50 |
| Cargos por servidor | 250 |
| Nome de cargo | 100 caracteres |
| Requisições por segundo, globais | 50 |
| Requisições inválidas (401, 403, 429) | 10.000 a cada 10 minutos, depois bloqueio temporário |

Consequência prática: cada tópico usa 1 categoria, 1 cargo e pelo menos 1 canal. Com 1 categoria fixa (`SERVIDOR`), o teto é de 49 tópicos.

## Capacidade antes de criar (E1)

Antes de publicar um pedido e antes de criar recursos na aprovação, confira se há espaço para 1 categoria, 1 cargo e 1 canal. Sem espaço, pare com mensagem clara para a moderação e mantenha o pedido `PENDENTE`.

## Rate limits

- O discord.js já enfileira e repete requisições limitadas. Não reimplemente isso.
- Faça operações em sequência (`await` uma de cada vez). Não dispare criações em paralelo.
- Respeite `retry_after` se tratar 429 por conta própria. Erros 401, 403 e 429 em laço contam para o bloqueio: não repita automaticamente uma chamada que falhou por permissão.
- Não busque dados em laço. Busque uma vez e reutilize na operação.

## Erros da API: o que fazer

| Código | Significado | Ação |
|---|---|---|
| 50013 | Sem permissão | Registrar qual permissão ou posição de cargo falta. Avisar a moderação. |
| 50001 | Sem acesso | Mesmo tratamento. |
| 10003, 10011, 10008 | Canal, cargo ou mensagem inexistente | Reler o estado e seguir como "recurso ausente". |
| 30005 | Limite de cargos | Parar, manter `PENDENTE`, avisar a moderação. |
| 30013 | Limite de canais | Idem. |
| 10062 | Interação expirada | Registrar. Não dá para responder. |
| 40060 | Interação já respondida | Usar `editReply` ou `followUp`. |

Confira a tabela completa antes de depender de um código: https://docs.discord.com/developers/topics/opcodes-and-status-codes

## Falhas parciais

- Verificar e criar cada recurso individualmente, em ordem fixa (cargo, categoria, canal, painel).
- Sem rollback automático. Nunca apague o que foi criado para "desfazer".
- O pedido só muda de estado depois de tudo concluído.
- Duas mensagens de erro: uma ao membro, curta e sem detalhe; outra à moderação, dizendo qual recurso falhou.

## Reinício e instância única

- No reinício: o setup roda de novo (idempotente), botões antigos continuam válidos (tratados por `interactionCreate`), travas e intervalos em memória somem, e isso é aceitável porque a mensagem relida é a referência.
- Rode uma única instância sob um supervisor (systemd, Docker com política de reinício ou pm2). Ao trocar de versão, pare a antiga antes de iniciar a nova.
- `SIGTERM` e `SIGINT`: registrar e chamar `client.destroy()`.
- Envolva cada tratador de evento em `try/catch` para não gerar rejeição sem tratamento. Mantenha o comportamento padrão do Node para erro fatal (encerrar), e deixe o supervisor reiniciar.

## Logs

- `console` com nível e escopo: `[erro] [aprovacao] mensagem id=...`.
- Inclua IDs (servidor, mensagem, usuário), `code`, `status` e `message` do erro.
- Nunca inclua token, variáveis de ambiente, conteúdo de mensagens de usuários ou objetos de requisição completos.
- Sem canal de logs, conforme a especificação.

## Escala

- A varredura de `#aprovar` percorre o histórico inteiro. Se começar a ficar lenta, **não** crie índice, arquivo ou banco por conta própria: leve a decisão ao mantenedor.
- Antes de qualquer otimização, meça e registre o número de requisições por operação.

## Checklist

- Há checagem de capacidade antes de criar?
- Cada passo da criação pode ser repetido sem duplicar?
- Nenhum 401, 403 ou 429 é repetido em laço?
- Erros mostram à moderação o que falhou e ao membro só uma frase curta?
- Os logs estão limpos de segredos e de conteúdo de mensagens?

## Referências

- Rate limits: https://docs.discord.com/developers/topics/rate-limits
- Limites do servidor: https://support.discord.com/hc/en-us/articles/33694251638295
- Meu bot está sendo limitado: https://support-dev.discord.com/hc/en-us/articles/6223003921559
