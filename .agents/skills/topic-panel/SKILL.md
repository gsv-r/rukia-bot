---
name: topic-panel
description: Use quando for criar ou alterar o Embed permanente de #experiencia, o botão ESCOLHER TÓPICOS, o menu de seleção múltipla, a paginação do menu ou a aplicação e remoção de cargos de tópicos de um membro.
---

# Painel de tópicos

## Objetivo

Permitir que cada membro escolha os tópicos que quer ver, mudando só cargos de tópico e preservando todo o resto.

## Quando usar

Em `panelService.js` e nos tratadores `painel:abrir` e `painel:selecionar`. A criação da mensagem na inicialização está em `guild-bootstrap`.

## Mensagem permanente

- Uma única mensagem do bot em `#experiencia`, com Embed e um botão.
- Título `PERSONALIZE SUA EXPERIÊNCIA`. Descrição: "Escolha os tópicos que deseja acompanhar no LAS NOCHES. Os canais dos tópicos escolhidos aparecerão para você. Você pode alterar suas escolhas quando quiser." Botão `ESCOLHER TÓPICOS` com `custom_id` `painel:abrir`.
- Rodapé com o marcador `las-noches:painel:v1`, usado para localizar a mensagem.
- `ensurePanel()` é idempotente: localiza, edita só se o conteúdo diferir, cria se faltar e nunca duplica. Se existir mais de uma, mantenha a mais antiga, registre aviso e não apague.
- Pendência P3: o menu é montado no clique a partir do estado real do servidor, então o Embed não lista tópicos. Se o mantenedor decidir listar, a edição acontece em `ensurePanel()`.

## Ao clicar em `painel:abrir`

1. Autorizar (`MEMBER_ROLE_ID` ou `MODERATOR_ROLE_ID`).
2. `deferReply` efêmero.
3. Calcular os tópicos válidos naquele instante (veja `topic-identity`), ordenados com `localeCompare('pt-BR')`.
4. Sem nenhum tópico: responder que ainda não há tópicos disponíveis.
5. Responder com um `StringSelectMenuBuilder` de `custom_id` `painel:selecionar`: `setMinValues(0)`, `setMaxValues(n)`, uma opção por tópico com `value` igual ao ID do cargo, rótulo igual ao nome do cargo e `default: true` para os que o membro já tem.

## Ao receber `painel:selecionar` (S6)

1. Autorizar e `deferUpdate()`.
2. Recalcular os tópicos válidos agora. Os `values` do menu **nunca** são confiáveis: descarte qualquer valor fora desse conjunto e avise que o tópico não está mais disponível.
3. Calcular a diferença com uma função pura. `toAdd` são os selecionados que o membro não tem. `toRemove` são os tópicos válidos que o membro tem e não foram selecionados.
4. Aplicar com `member.roles.add(toAdd, motivo)` e `member.roles.remove(toRemove, motivo)`. **Nunca** `member.roles.set`, que apagaria `membro`, `moderador` e outros cargos.
5. Só IDs de cargos de tópicos válidos entram em `add` ou `remove`. `MEMBER_ROLE_ID`, `MODERATOR_ROLE_ID` e cargos fora do sistema nunca aparecem.
6. Responder com `editReply`, em PT-BR, o que foi adicionado e removido. Se uma das operações falhar, informe o que deu certo e o que não deu.

Adicionar cargo que já existe ou remover cargo que não existe é inofensivo, então repetir a operação é seguro.

## Mais de 25 tópicos

O menu aceita no máximo 25 opções. Implemente paginação só quando houver mais de 25 tópicos. O teto prático é baixo: o servidor aceita 50 categorias, uma é `SERVIDOR`, então são no máximo 49 tópicos e 2 páginas.

- Páginas de 25 com botões Anterior e Próxima, `custom_id` `painel:pagina:N`, tudo sem estado em memória.
- A diferença considera **só os tópicos da página exibida**: desmarcar na página 1 não pode remover cargos da página 2.

## Checklist

- O menu é montado a partir do estado atual, sem lista guardada?
- `values` validados contra os tópicos válidos?
- Só `add` e `remove` com IDs de tópico, nunca `set`?
- `membro`, `moderador` e outros cargos preservados em todos os caminhos?
- Reiniciar o bot e usar o botão do painel antigo funciona?
- Tópico apagado entre abrir o menu e enviar a escolha é tratado sem erro?

## Erros comuns

- Usar o nome do tópico como `value` e depois procurar cargo por nome sem validar.
- Esquecer `default` e fazer o menu parecer vazio para quem já tem cargos.
- Remover cargos de outra página ao paginar.
- Cargo do tópico acima do bot: `add` falha com `Missing Permissions`. Veja `permissions-security`.

## Referências

- `docs/especificacao.md`, seção 8
- Select menus no guia: https://discordjs.guide/legacy/interactive-components/select-menus
