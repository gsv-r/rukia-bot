---
name: topic-identity
description: Use quando for normalizar ou validar o nome de um tópico, identificar quais tópicos existem, checar duplicatas, validar o cargo de um tópico ou tratar categoria sem cargo correspondente.
---

# Identidade dos tópicos

## Objetivo

Definir, sem banco de dados, o que é um tópico e como um nome digitado vira nome de cargo, categoria e canal.

## Quando usar

Em `topicService.js` e em qualquer código que compare nomes de tópico, liste tópicos ou valide recursos de um tópico.

## Normalização (S3)

Função pura `normalizeTopicName(input)`, nesta ordem (a ordem importa):

1. Remover espaços das pontas e reduzir qualquer sequência de espaços a um só.
2. Decompor com `normalize('NFD')` e remover marcas (`/\p{M}/gu`). "ação" vira "acao".
3. Converter para minúsculas. Fazer depois do passo 2 evita surpresas com letras como `İ`.
4. Trocar cada espaço por hífen.
5. Validar contra `^[a-z0-9]+(-[a-z0-9]+)*$` e tamanho de 2 a 32 caracteres.
6. Rejeitar se estiver na lista de reservados.

Se o passo 5 falhar, **rejeite** e explique. Não remova caracteres em silêncio: "c++" viraria "c" e mudaria o sentido.

Retorno: `{ ok: true, name }` ou `{ ok: false, reason }`, com `reason` em `empty`, `too_short`, `too_long`, `invalid_chars`, `reserved`. Quem chama traduz o motivo em PT-BR.

Nomes derivados do nome normalizado `n`:

| Recurso | Nome |
|---|---|
| Cargo | `n` |
| Categoria | `n.toUpperCase()` |
| Canal inicial | `geral` |

Os limites do Discord (100 caracteres para nome de cargo e de canal) ficam folgados com 32.

## Nomes reservados (S2, E4)

`servidor`, `experiencia`, `aprovar`, `membro`, `moderador`, `everyone`, `here`. Eles colidem com a estrutura fixa, com os cargos-base ou com menções.

## O que é um tópico válido

Existem juntos, e só então aparecem no painel:

- uma categoria (`GuildCategory`) cujo nome é `N` em MAIÚSCULAS, com `N` diferente de `SERVIDOR`;
- exatamente um cargo com nome `n` em minúsculas, que não seja `@everyone`, não seja gerenciado (bot ou integração), não seja `MEMBER_ROLE_ID` nem `MODERATOR_ROLE_ID`;
- o cargo não tem nenhuma permissão (E3), pois serve só para liberar a categoria;
- o cargo está abaixo do cargo mais alto do bot (`role.editable`).

Se a categoria e o cargo existem mas o cargo tem permissões ou não é editável, o tópico **não é oferecido** e o motivo vai para o log. Isso impede que um cargo com permissões extras seja distribuído pelo painel.

O canal `#geral` não faz parte da identidade. A moderação pode renomear ou apagar canais internos.

## Duplicatas

- `/pedido` rejeita quando já existe um tópico válido com o mesmo nome.
- Recursos parciais (só o cargo, ou só a categoria) não bloqueiam o pedido. A aprovação os reaproveita se passarem nas validações acima, e falha com aviso à moderação se não passarem (veja `request-approval-flow`).
- Dois cargos com o mesmo nome contam como anomalia: registre e não ofereça o tópico.

## Órfãos

- Categoria (que não seja `SERVIDOR`) sem cargo de mesmo nome: registre em log para a moderação corrigir. Não recrie.
- Cargo sem categoria: não há como distinguir de um cargo comum sem banco de dados. Não reporte, e documente como limite conhecido.

## Exemplos para testes

| Entrada | Resultado |
|---|---|
| ` Valorant ` | `valorant` |
| `Counter Strike` | `counter-strike` |
| `CS2` | `cs2` |
| `ação` | `acao` |
| `Minecraft!` | rejeitado: `invalid_chars` |
| `a` | rejeitado: `too_short` |
| `Servidor` | rejeitado: `reserved` |
| `a--b` | rejeitado: `invalid_chars` |
| 33 letras | rejeitado: `too_long` |

## Checklist

- Todo lugar que compara nomes usa a função de normalização?
- A categoria é comparada em maiúsculas e o cargo em minúsculas?
- Um cargo com permissões é ignorado no painel?
- Nada recria recurso de tópico removido?

## Erros comuns

- Comparar nomes sem normalizar e deixar passar `Valorant` e `valorant`.
- Usar `toUpperCase` em texto com acento e obter categoria diferente da esperada.
- Tratar `#geral` como obrigatório.

## Referências

- `docs/especificacao.md`, seções 5 e 9
- Permissões e cargos: https://docs.discord.com/developers/topics/permissions
