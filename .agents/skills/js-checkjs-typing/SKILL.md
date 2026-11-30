---
name: js-checkjs-typing
description: Use quando for escrever ou revisar JavaScript do projeto, anotar tipos com JSDoc, ajustar imports ESM, ou quando o bun run check (tsc --noEmit) reportar erro.
---

# JavaScript com checagem de tipos (checkJs)

## Objetivo

Escrever JavaScript ESM simples, executado direto pelo Node, com o TypeScript apenas verificando tipos via JSDoc.

## Quando usar

Em qualquer arquivo `.js` do projeto e ao corrigir erros de `bun run check`.

## Regras de ESM

- `package.json` tem `"type": "module"`. Use `import` e `export`. Sem `require`, sem `module.exports`.
- Imports relativos levam a extensão: `import { x } from './topicService.js'`. Com `NodeNext` ela é obrigatória.
- Módulos nativos com prefixo: `node:assert/strict`, `node:test`.
- Caminhos: `import.meta.dirname` no lugar de `__dirname`. `await` no topo do módulo é permitido.
- Exports nomeados. Evite `export default`.

## Regras de tipos

- A configuração é a da especificação: `allowJs`, `checkJs`, `noEmit`, `module` e `moduleResolution` em `NodeNext`, `target` ES2022. Mudar `tsconfig.json` exige aprovação (veja a pendência P4 sobre `strict`).
- Anote com JSDoc `@param`, `@returns`, `@typedef` e `@type`. Tipos de domínio (`TopicRecord`, `RequestRecord`) ficam em `@typedef` no serviço que os usa.
- Importe tipos sem gerar import em tempo de execução: `/** @import { Guild } from 'discord.js' */`.
- Sem `any`. Use `unknown` e estreite com guardas.
- Sem `@ts-ignore`. `@ts-expect-error` só com justificativa em comentário e aprovação.
- Corrija a causa do erro de tipo em vez de silenciá-lo.
- Sem asserção de não nulo. Trate `undefined` e `null` com guardas.
- Falhas esperadas do negócio retornam `{ ok: false, reason }`. Exceções são para o inesperado.

## discord.js: estreitamento de tipos

- `interaction.member` é nulo ou uma união de tipos. Estreite com `interaction.inCachedGuild()` antes de usar `interaction.member.roles.cache`. Sem isso o `tsc` acusa `possibly null` e `Property 'cache' does not exist`.
- Use `isChatInputCommand()`, `isButton()` e `isStringSelectMenu()` para o tipo da interação.
- Para canais, use `channel.isTextBased()` e comparações com `ChannelType`.
- Enumerações vêm do discord.js: `ChannelType`, `PermissionFlagsBits`, `MessageFlags`, `Events`, `GatewayIntentBits`.

## Versões

- `@types/node` com a mesma versão maior do Node alvo (hoje 24). Com `@types/node` 26 o `tsc` falhou em um tipo de `@sapphire/shapeshift`, dependência do discord.js. Não resolva com `skipLibCheck` sem aprovação.
- `bun run check` precisa de ao menos um `.js` em `src/` ou em `deploy-commands.js`. Sem entradas, o `tsc` termina com TS18003.
- TypeScript e discord.js com versão exata. Atualize de propósito, com `bun run verify` depois.

## Estilo (ESLint)

- `const` por padrão, sem variáveis não usadas, sem `console.log` de depuração esquecido.
- Funções curtas (em torno de 40 linhas) e com um propósito. Retorno antecipado em vez de `if` aninhado.
- Nomes em inglês, no domínio do projeto: `topic`, `request`, `panel`, `moderatorRole`.

## Checklist

- `bun run check` e `bun run lint` passam?
- Nenhum `any`, `@ts-ignore` ou asserção de não nulo?
- Imports relativos com `.js`?
- Funções exportadas têm JSDoc com `@param` e `@returns`?
- `interaction.member` só é usado depois de `inCachedGuild()`?

## Erros comuns

- Esquecer `.js` no import e ver `ERR_MODULE_NOT_FOUND` só em execução.
- Usar `__dirname`, que não existe em ESM.
- Copiar exemplo CommonJS de tutorial antigo.
- Escrever o nome do evento como texto em vez de `Events.*`.

## Referências

- Verificação de JS no TypeScript: https://www.typescriptlang.org/tsconfig/#checkJs
- `noEmit`: https://www.typescriptlang.org/tsconfig/#noEmit
- discord.js: https://discord.js.org/docs/packages/discord.js/main
