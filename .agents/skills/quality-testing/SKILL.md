---
name: quality-testing
description: Use quando for escrever testes, revisar uma mudança, atualizar ou adicionar dependências, validar o bot em um servidor de teste, ou antes de declarar qualquer tarefa concluída.
---

# Qualidade, testes e definição de pronto

## Objetivo

Garantir que o que foi entregue funciona e que o relato do resultado é verdadeiro.

## Quando usar

Ao final de toda tarefa, ao escrever testes, ao revisar e ao mexer em dependências.

## Verificação obrigatória

```bash
npm run verify    # tsc --noEmit, eslint e node --test
```

- Informe o que foi executado e o resultado real. Nunca diga que passou sem ter rodado.
- Se algo não pôde ser verificado (por exemplo, o comportamento no Discord), diga isso explicitamente.

## Testes automatizados

- Executor: `node:test` com `node:assert/strict`. Sem biblioteca de testes e sem rede.
- Arquivo `nome.test.js` ao lado do código. O `tsc` também confere os testes.
- Teste funções puras primeiro; é onde há mais regra e menos custo.
- `normalizeTopicName`: use a tabela de exemplos de `topic-identity`.
- `parseRequest`: mensagem válida, sem marcador, de outro autor, campos faltando, status desconhecido.
- Diferença de cargos do painel: adiciona só o que falta, remove só tópicos válidos desmarcados, preserva cargos fora do sistema, ignora valores fora dos tópicos válidos, restringe à página exibida.
- Roteamento de `custom_id`: ID conhecido, desconhecido, malformado.
- Capacidade do servidor: no limite, abaixo, acima.
- Para serviços com Discord, use objetos falsos pequenos e escritos à mão. Não simule a API inteira.
- Um teste por comportamento, com nome que descreve o resultado esperado. Arrange, act, assert.

## Teste manual no servidor de teste

Use um servidor e um bot de teste, com `.env` próprio. Nunca teste no servidor de produção.

| Critério de aceitação (seção 15) | Como verificar |
|---|---|
| Estrutura criada e sem duplicar | Iniciar duas vezes. Apagar `#aprovar` e a mensagem do painel e reiniciar. |
| Bot sem `Administrator` | Conferir o cargo do bot e a hierarquia (S1). |
| Membro não vê `#aprovar` nem aprova | Testar com uma conta só com `membro`. |
| Aprovar cria cargo, categoria e `#geral` | Aprovar um pedido e conferir nomes e permissões. |
| Duplicatas bloqueadas | Pedir o mesmo nome duas vezes, e um tópico já existente. |
| Retomada após falha | Retirar `ManageChannels` do bot, aprovar, ver `PENDENTE`, devolver a permissão e tentar de novo. |
| Reinício mantém botões | Reiniciar com pedido pendente e aprovar depois. |
| `#geral` sem anexo nem prévia | Enviar anexo e link com conta do tópico. |
| Painel preserva outros cargos | Selecionar e desmarcar tópicos com uma conta que tenha cargos extras. |
| Tópico removido some do painel | Apagar a categoria ou o cargo e abrir o painel. |

## Revisão de mudança

- Está alinhada com a especificação e com `docs/decisoes.md`?
- Segurança: autorização por ID, entrada validada, sem segredo em log, sem permissão nova não aprovada.
- Idempotência e falha parcial: dá para repetir sem duplicar?
- O diff é mínimo? Há código morto, `console.log` de depuração ou abstração sem uso?
- A documentação afetada foi atualizada?

## Dependências

- Adicionar ou trocar exige aprovação, com o motivo e a alternativa sem dependência.
- Versões exatas, `package-lock.json` versionado, `npm audit` depois de atualizar.
- Atualização: ler as notas de versão, rodar `npm run verify`, testar no servidor de teste.
- Mantenha `@types/node` na mesma versão maior do Node alvo.
- Antes de trocar a versão do Node, confirme o status em https://nodejs.org/en/about/previous-releases (use LTS ativo ou de manutenção).
- Não migre para a v15 do discord.js sem aprovação.

## Definição de pronto

- `npm run verify` executado e sem erros, com o resultado relatado.
- Critérios de aceitação afetados conferidos, no teste manual ou com a lacuna declarada.
- Sem segredo nem código morto no diff.
- Documentação atualizada.

## Erros comuns

- Declarar "funciona" depois de ler o código, sem executar.
- Testar só o caminho feliz e esquecer falha parcial e reinício.
- Testar no servidor de produção.
- Testes que dependem de rede ou de relógio real.

## Referências

- Executor de testes do Node: https://nodejs.org/api/test.html
- `docs/especificacao.md`, seção 15
