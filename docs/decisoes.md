# Decisões, pendências e fontes

Registro do que foi aprovado, do que ainda precisa de decisão e do que foi verificado na pesquisa. Atualize este arquivo quando algo mudar.

## Decisões aprovadas

| ID | Decisão |
|---|---|
| D1 | Skills em `.agents/skills/` (convenção entre ferramentas), mais `CLAUDE.md` de uma linha apontando para `AGENTS.md`. |
| D2 | Instruções em PT-BR, identificadores de código em inglês, mensagens do bot em PT-BR. |
| D3 | O repositório inclui `package.json`, `tsconfig.json`, `.gitignore` e `.env.example` (configuração, sem código do bot). |
| D4 | Testes com `node:test` (sem dependência) e ESLint. Prettier fora. |
| D5 | Gerenciador de pacotes apenas `bun`. Proibido `npm`, `npx`, `yarn` e `pnpm`. |
| S1 | Hierarquia de cargos: `moderador` e `membro` acima do cargo do bot, e o cargo do bot acima dos cargos de tópicos. |
| S2 | Nomes de tópico reservados são bloqueados. |
| S3 | Normalização: remove acentos, aceita só `a-z`, `0-9` e hífen, de 2 a 32 caracteres. |
| S4 | Intent `Guilds` apenas. Sem Message Content nem Guild Members. |
| S5 | Limites de cargos e canais do Discord documentados na skill `resilience-limits`. |
| S6 | Valores do menu de seleção são sempre validados contra a lista real de tópicos. |

## Extensões propostas nas skills (aguardam confirmação)

Pontos que a especificação não cobre e que as skills já tratam. Se discordar de algum, a skill correspondente deve ser ajustada antes da implementação.

| ID | Extensão | Skill |
|---|---|---|
| E1 | Checar capacidade do servidor (categorias, cargos, canais) antes de publicar e antes de aprovar. | `resilience-limits` |
| E2 | Trava em memória por nome de tópico durante `/pedido`, para duas solicitações simultâneas do mesmo nome. | `request-approval-flow` |
| E3 | Cargo de tópico só é válido se não tiver nenhuma permissão e estiver abaixo do cargo do bot. | `topic-identity` |
| E4 | Nomes reservados incluem também `everyone` e `here`. | `topic-identity` |
| E5 | Contrato do registro de pedido: campos do Embed e marcador no rodapé. | `request-approval-flow` |
| E6 | Intervalo entre pedidos do mesmo membro: 30 segundos, em constante configurável. | `request-approval-flow` |
| E7 | Em `#experiencia`, negar a `membro` também criar threads e enviar mensagens em threads. | `permissions-security` |
| E8 | Comandos slash registrados só no servidor (guild commands), com atualização imediata. | `discord-interactions` |

## Pendências para decisão

| ID | Pergunta | Recomendação |
|---|---|---|
| P1 | Quem dá a `moderador` o poder de gerenciar canais: o dono no próprio cargo, ou o bot por overwrite nas categorias? A especificação proíbe o bot de alterar o cargo. | Overwrite `ManageChannels` do `moderador` em cada categoria criada pelo bot. |
| P2 | `deploy-commands.js` precisa do ID da aplicação, que não está nas variáveis da especificação. | Adicionar `CLIENT_ID` ao `.env`. |
| P3 | O Embed de `#experiencia` tem texto fixo e o menu é montado no clique. O que significa "atualizar o painel" após aprovar? | Tratar como "garantir que a mensagem existe e está correta", sem listar tópicos no Embed. |
| P4 | Ativar `strict` no `tsconfig.json`? A especificação lista só seis opções. | Ativar desde o primeiro arquivo. |
| P5 | Onde ficam os bloqueios de anexo e prévia: na categoria ou só em `#geral`? A especificação diz que canais extras herdam a categoria. | Só em `#geral`, para a moderação liberar anexos em canais extras. |

## Limites conhecidos do desenho

- Um tópico criado à mão entre o pedido e a aprovação é adotado pela aprovação, porque recursos já existentes e válidos são reaproveitados (necessário para retomar falhas parciais).
- Cargos sem categoria correspondente não podem ser identificados como "tópicos órfãos", pois não há como distingui-los de outros cargos sem banco de dados. Só categorias sem cargo são reportadas.
- O histórico de `#aprovar` é varrido por inteiro para achar pedidos pendentes. Se ficar lento, a decisão sobre índice ou persistência volta ao mantenedor.
- Se mensagens de pedido forem apagadas, o histórico daquele pedido se perde.

## O que foi verificado na pesquisa

| Item | Resultado | Fonte |
|---|---|---|
| discord.js estável | 14.28.1, `engines.node >= 18`. A linha 15 está em pré-lançamento. | `bun info discord.js` e discordjs.guide/v15 |
| Evento de início | Em 14.28.1, `Events.ClientReady` vale `clientReady`. Usar a constante. | teste local |
| `ephemeral` em respostas | Depreciado. Usar `flags: MessageFlags.Ephemeral`. | discordjs.guide |
| Prazos de interação | 3 s para a primeira resposta, 15 min de token depois. | docs.discord.com, Receiving and Responding |
| Hierarquia de cargos | O bot só concede e edita cargos abaixo do seu mais alto. Fora isso, permissões não seguem a hierarquia. | docs.discord.com, Permissions |
| Overwrites | Exigem `MANAGE_ROLES`. O bot só pode permitir ou negar permissões que ele mesmo tem, salvo overwrite de `MANAGE_ROLES` no canal. | docs.discord.com, Channel |
| 2FA | `Manage Channels` e `Manage Roles` exigem 2FA do dono se o servidor exigir 2FA para moderação. | discord.com/moderation, Permissions on Discord |
| Limites do servidor | 500 canais (inclui categorias), 50 por categoria, 50 categorias, 250 cargos, nome de cargo com 100 caracteres. | support.discord.com, Account Caps and Server Caps |
| Rate limits | 50 requisições por segundo globais. 10.000 requisições inválidas (401, 403, 429) em 10 min geram bloqueio temporário. | docs.discord.com, Rate Limits |
| Menu de seleção | Máximo de 25 opções. | especificação e guias de componentes |
| Node.js | Node 24 em manutenção desde outubro de 2026, suporte até abril de 2028. Node 26 previsto para LTS em 28 de outubro de 2026. Confirmar em nodejs.org. | nodesource.com e nodejs.org |
| `tsc` com `@types/node` 26 | Falha em tipo de `@sapphire/shapeshift` (dependência do discord.js). Com `@types/node` 24 passa. | teste local |
| `tsc` sem arquivos | Erro TS18003. Precisa de ao menos um `.js` em `src/`. | teste local |
| Formato de skill | `SKILL.md` com `name` (minúsculas e hífens, igual à pasta) e `description` de até 1024 caracteres. | agentskills.io/specification |
| AGENTS.md | Markdown livre, sem campos obrigatórios. Comandos primeiro e limites claros. | agents.md |

As skills não foram testadas com agentes em cenários de pressão. A primeira implementação deve servir de teste: se um agente errar algo que uma skill cobre, ajuste a skill.
