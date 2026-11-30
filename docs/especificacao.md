# Especificação do projeto: LAS NOCHES

## 1. Identidade e objetivo

**Nome do bot: `LAS NOCHES`.**

O bot será desenvolvido exclusivamente para o servidor **LAS NOCHES**. Seu objetivo atual é permitir que os membros solicitem novos tópicos, que a moderação aprove esses pedidos e que cada pessoa escolha quais tópicos deseja visualizar.

O projeto deve permanecer pequeno e fácil de manter. Não será um bot genérico nem multiuso. Novas funcionalidades só devem ser adicionadas quando houver uma necessidade real no servidor.

O servidor do Discord já precisa existir. O bot não cria um servidor novo; ele prepara e mantém a estrutura de canais necessária dentro do servidor LAS NOCHES.

## 2. Stack definida

- **JavaScript** com **ES Modules** (`import` e `export`).
- **discord.js** para integração com o Discord.
- **TypeScript somente como verificador estático**, executado com `tsc --noEmit`.
- Opção `checkJs` habilitada para verificar os arquivos `.js`.
- Sem compilação e sem build: o bot executa diretamente os arquivos JavaScript.
- JSDoc pode ser usado quando ajudar o verificador a entender tipos e contratos.
- O `package.json` deve declarar `"type": "module"` e disponibilizar um script como `"check": "tsc --noEmit"`.
- TypeScript será uma dependência de desenvolvimento, usada somente para verificação.

Configuração essencial esperada no `tsconfig.json`:

```json
{
  "compilerOptions": {
    "allowJs": true,
    "checkJs": true,
    "noEmit": true,
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "target": "ES2022"
  },
  "include": ["src/**/*.js", "deploy-commands.js"]
}
```

A versão de Node.js deve ser compatível com a versão de discord.js escolhida durante a implementação.

## 3. Cargos existentes e níveis de acesso

O servidor já possui dois cargos-base, que serão reutilizados pelo projeto:

- `membro`: cargo comum dos participantes.
- `moderador`: cargo da equipe responsável por aprovar pedidos e administrar a estrutura do servidor.

O bot **não deve criar, renomear, excluir, distribuir ou alterar permissões desses dois cargos-base**. Ele criará somente os cargos específicos dos tópicos, como `valorant`, `cs2` e `minecraft`.

O proprietário do servidor mantém as permissões nativas do Discord. Dentro do funcionamento do bot, o cargo `moderador` será a referência para as ações da equipe.

### Responsabilidades

| Ação | `membro` | `moderador` | Bot |
|---|---:|---:|---:|
| Ver `#experiencia` | Sim | Sim | Sim |
| Usar o painel de tópicos | Sim | Sim | Processa as escolhas |
| Solicitar um tópico com `/pedido` | Sim | Sim | Recebe e registra o pedido |
| Ver `#aprovar` | Não | Sim | Sim |
| Aprovar ou recusar pedidos | Não | Sim | Executa a decisão |
| Criar, editar ou excluir canais manualmente | Não | Sim | Cria os recursos previstos |
| Criar ou administrar cargos manualmente | Não | Sim | Administra somente os cargos de tópicos que criou |
| Alterar permissões de canais | Não | Sim | Configura as permissões previstas |

Membros comuns não poderão gerenciar canais, categorias, cargos ou permissões. A criação manual de canais adicionais dentro dos tópicos ficará restrita à moderação.

## 4. Estrutura do servidor

Ao ser adicionado ao servidor LAS NOCHES e também sempre que iniciar, o bot deverá garantir a existência desta estrutura fixa:

```text
📁 SERVIDOR
├── # experiencia
└── # aprovar
```

- `#experiencia`: canal visível aos membros. Contém uma única mensagem permanente do bot, apresentada como Embed e acompanhada de um componente interativo. Membros podem visualizar e interagir com o painel, mas não enviar mensagens comuns.
- `#aprovar`: canal privado, visível somente ao cargo `moderador` e ao bot. Recebe os pedidos de criação.

O bot cria a categoria `SERVIDOR`, os dois canais e o Embed caso estejam ausentes. Ao iniciar novamente, verifica a estrutura para evitar duplicações e garantir as permissões esperadas.

A categoria `SERVIDOR` é infraestrutura fixa do bot. Membros comuns não podem apagá-la, editá-la ou modificar seus canais. O cargo `moderador` e o proprietário do servidor são os responsáveis autorizados a administrar essa estrutura. O bot também deve verificar se a estrutura continua existindo e reparar recursos ausentes.

Os nomes seguem esta padronização:

- Categorias: **UPPERCASE**, por exemplo `SERVIDOR`, `VALORANT` e `MINECRAFT`.
- Cargos: **lowercase**, por exemplo `valorant`, `cs2` e `minecraft`.
- Todos os canais: **lowercase**, por exemplo `experiencia`, `aprovar` e `geral`.

## 5. Solicitação de um tópico

Qualquer membro com o cargo `membro` poderá utilizar o comando:

```text
/pedido nome: valorant
```

O bot deverá normalizar o nome informado antes de verificar duplicatas e criar os recursos. A normalização deverá remover espaços excedentes, converter o nome para lowercase e transformar espaços entre palavras em hífens. A categoria será criada em UPPERCASE a partir desse mesmo nome normalizado.

Antes de publicar o pedido, o bot verifica:

1. Se já existe um tópico correspondente no servidor.
2. Se já existe uma solicitação pendente com o mesmo nome em `#aprovar`.

Se houver duplicata, o bot informa ao solicitante e não publica outro pedido. Se o nome for inválido ou não puder ser usado pelo Discord, o bot explica o problema sem criar recursos.

Se estiver disponível, o bot publica em `#aprovar` uma mensagem permanente com o nome solicitado, o ID do solicitante e o status `PENDENTE`, acompanhada de dois botões: **Aprovar** e **Recusar**. Essa mensagem no próprio Discord será o registro do pedido; não haverá tabela, arquivo ou banco de dados separado para solicitações.

## 6. Aprovação e criação automática

Somente membros com o cargo `moderador` podem aprovar ou recusar solicitações. Essa autorização deve ser validada no código em cada interação; não basta o canal ser privado.

### 6.1 A própria mensagem é o registro do pedido

Não será utilizado banco de dados, arquivo JSON ou armazenamento externo para guardar o estado das solicitações. A mensagem publicada em `#aprovar` será a fonte de verdade de cada pedido e deverá conter dados estruturados no Embed:

- Nome normalizado do tópico.
- ID do usuário solicitante.
- Status: `PENDENTE`, `APROVADO` ou `RECUSADO`.
- ID do moderador que tomou a decisão, quando houver.

Os botões terão `custom_id` estáveis, por exemplo `pedido:aprovar` e `pedido:recusar`. O manipulador global de `interactionCreate` identificará a ação, lerá os dados da própria mensagem recebida na interação e executará a decisão. Não usar coletores de componentes vinculados a uma sessão/mensagem que deixem de funcionar depois que o processo reiniciar.

Quando o moderador aprovar ou recusar, o bot editará a mesma mensagem, atualizará o status, registrará quem decidiu e removerá os botões. A mensagem permanecerá no canal como histórico. Portanto, o estado do pedido continua disponível depois de reinicializações. Como esse histórico será a única persistência dos pedidos, mensagens de solicitação não devem ser apagadas pela moderação. Se uma mensagem for apagada, o registro daquele pedido será perdido; se o canal `#aprovar` for excluído, o bot poderá recriar o canal, mas não conseguirá recuperar o histórico apagado.

Antes de publicar um novo pedido, o bot consultará o histórico de `#aprovar` e verificará se já existe uma mensagem do próprio bot com o mesmo tópico no status `PENDENTE`. A consulta deverá percorrer páginas do histórico quando necessário. Solicitações com status `APROVADO` ou `RECUSADO` não contam como pendentes.

Para impedir duas aprovações simultâneas na mesma execução, o bot manterá um bloqueio temporário em memória por ID da mensagem. O projeto deverá operar com uma única instância ativa. O bloqueio em memória não é armazenamento persistente: após uma reinicialização, a mensagem e seu status continuam sendo a referência.

A mensagem só será marcada como `APROVADO` depois que a criação/validação dos recursos e a atualização do painel forem concluídas. Se ocorrer uma falha no meio, ela continuará `PENDENTE`; uma nova tentativa verificará os recursos já existentes e continuará sem duplicá-los. A recusa atualiza o status para `RECUSADO` e remove os botões sem criar recursos.

Quando um pedido for aprovado, o bot cria:

1. Um cargo com o nome do tópico em lowercase e cor padrão do Discord, sem cor personalizada.
2. Uma categoria com o nome do tópico em UPPERCASE.
3. Um canal de texto chamado `#geral` em lowercase dentro da categoria.

Exemplo:

```text
📁 VALORANT
└── # geral
```

O bot não criará automaticamente `#compartilhamentos` nem outros canais. Depois da criação, a moderação poderá personalizar a categoria e criar, renomear ou excluir canais adicionais manualmente, conforme fizer sentido para o tópico. Todos os nomes de canais devem permanecer em lowercase.

Membros comuns não poderão criar canais extras nem cargos. Os cargos dos tópicos serão criados e administrados pelo bot; a moderação poderá administrar manualmente os canais.

Depois de concluir a criação, o bot atualiza o painel em `#experiencia` para incluir o novo tópico. Em seguida, edita a própria mensagem do pedido para registrar `APROVADO`, identificar o moderador responsável e remover os botões.

O solicitante **não recebe o cargo automaticamente**. Depois da aprovação, o tópico aparece no painel e o solicitante precisa selecioná-lo, como qualquer outro membro.

Se o pedido for recusado, o bot edita a própria mensagem para registrar `RECUSADO`, identifica o moderador responsável e remove os botões, sem criar cargo, categoria ou canal.

Se ocorrer uma falha durante a criação ou atualização do painel, o pedido permanece `PENDENTE` e os botões continuam disponíveis para nova tentativa. O bot verifica cada recurso individualmente e cria somente o que estiver faltando, sem duplicar os recursos já criados. A equipe recebe uma resposta informando a falha, sem expor detalhes técnicos desnecessários aos membros.

## 7. Matriz de permissões e segurança

As permissões são um requisito central do projeto. O bot deve aplicar o princípio do menor privilégio: cada cargo recebe somente as permissões necessárias para sua função.

### 7.1 Permissões do bot

O bot precisa das permissões necessárias para:

- Visualizar canais e ler o histórico de mensagens relevantes.
- Enviar mensagens, incorporar Embeds e atualizar suas próprias mensagens.
- Gerenciar canais e categorias.
- Gerenciar os cargos de tópicos que criou.
- Processar comandos slash e componentes interativos.

O bot **não deve receber `Administrator`**. Seu cargo precisa ficar acima dos cargos de tópicos que administra, mas não deve modificar os cargos-base `membro` e `moderador`.

### 7.2 Permissões do cargo `membro`

O cargo `membro` poderá:

- Visualizar `#experiencia` e interagir com o painel.
- Utilizar `/pedido`.
- Visualizar e conversar nas categorias dos tópicos para os quais recebeu o cargo correspondente.
- Enviar mensagens de texto em `#geral`, sem anexar arquivos ou publicar prévias de mídia.

O cargo `membro` não poderá:

- Visualizar `#aprovar`.
- Aprovar ou recusar solicitações.
- Criar, excluir ou editar canais e categorias.
- Criar, excluir ou administrar cargos.
- Alterar permissões de canais.

### 7.3 Permissões do cargo `moderador`

O cargo `moderador` poderá:

- Visualizar e utilizar `#aprovar`.
- Aprovar ou recusar solicitações.
- Visualizar e administrar as categorias e canais dos tópicos.
- Criar, editar e excluir canais adicionais dentro dos tópicos.
- Administrar a estrutura fixa `SERVIDOR`.
- Corrigir permissões e remover tópicos inadequados.

O cargo `moderador` é a autorização administrativa usada pelo bot. Não será criado um terceiro cargo de administrador para este projeto. O proprietário do servidor continua tendo a autoridade nativa do Discord.

### 7.4 Permissões dos cargos de tópicos

Cada tópico terá um cargo próprio, sem permissões administrativas. Esse cargo servirá apenas para liberar a visualização e a participação na categoria correspondente.

Exemplo para a categoria `VALORANT`:

| Cargo | Visualizar | Conversar | Gerenciar canais/permissões |
|---|---:|---:|---:|
| `@everyone` | Não | Não | Não |
| `membro` | Não, por padrão | Não | Não |
| `valorant` | Sim | Sim | Não |
| `moderador` | Sim | Sim | Sim, conforme permissões da equipe |
| Bot | Sim | Sim | Sim, somente para suas funções |

O canal `#geral` deverá permitir mensagens de texto, mas bloquear anexos e prévias incorporadas de links. Um link pode ser enviado como texto simples, sem prévia. A configuração deverá bloquear também o envio de mensagens de voz, se esse recurso estiver disponível para o tipo de canal utilizado.

Os canais adicionais criados pela moderação deverão permanecer dentro da categoria do tópico e herdar suas permissões. A moderação deve evitar canais com permissões dessincronizadas que exponham o conteúdo a quem não possui o cargo correspondente.

### 7.5 Proteção da categoria `SERVIDOR`

- `#experiencia` é visível aos membros, mas somente o bot publica ou atualiza a mensagem do painel.
- `#aprovar` é privado para `moderador` e bot.
- Membros comuns não podem excluir, mover ou editar a categoria `SERVIDOR` nem seus canais.
- O bot verifica a existência da categoria e dos canais fixos e repara recursos ausentes.
- O bot não deve conceder `Administrator` a si mesmo nem aos membros.

Nenhuma configuração consegue impedir o proprietário ou alguém com `Administrator` de modificar o servidor. A proteção se destina a impedir alterações por membros comuns.

## 8. Painel de personalização em `#experiencia`

O canal `#experiencia` deverá conter **uma única mensagem permanente do bot**, apresentada como Embed. O Embed será curto, bonito e autoexplicativo, com um botão ou componente logo abaixo para abrir a seleção de tópicos.

Texto inicial sugerido:

**Título:** `PERSONALIZE SUA EXPERIÊNCIA`

**Descrição:**

> Escolha os tópicos que deseja acompanhar no LAS NOCHES.  
> Os canais dos tópicos escolhidos aparecerão para você.  
> Você pode alterar suas escolhas quando quiser.

**Botão:** `ESCOLHER TÓPICOS`

Ao clicar no botão, o membro receberá uma interface privada com um menu de seleção múltipla. O menu mostrará somente tópicos válidos existentes no servidor e permitirá selecionar ou desmarcar vários tópicos.

Ao confirmar as escolhas:

- O bot adiciona os cargos dos tópicos selecionados.
- O bot remove somente os cargos de tópicos que o membro possuía e desmarcou.
- O bot preserva os cargos-base `membro` e `moderador` e todos os outros cargos que não pertencem ao sistema de tópicos.

O painel será atualizado automaticamente quando um tópico for aprovado e também quando o bot iniciar. A mensagem existente deverá ser localizada e editada, nunca duplicada. Se não existir, o bot cria uma nova mensagem.

O Discord limita cada menu de seleção a 25 opções. Se houver mais de 25 tópicos, a seleção deverá ser dividida em páginas ou grupos. Essa paginação só será implementada quando necessária.

## 9. Identificação dos tópicos sem banco de dados

Não será utilizado banco de dados nem arquivo JSON para cadastrar tópicos. O próprio Discord será a fonte de informação.

Um tópico válido será identificado pela combinação de:

- Uma categoria com o nome em UPPERCASE.
- Um cargo com o mesmo nome-base em lowercase.

Exemplo: categoria `VALORANT` e cargo `valorant` representam o mesmo tópico. O canal `#geral` é criado inicialmente, mas não será usado como identificador obrigatório, pois a moderação poderá personalizar os canais da categoria.

Os nomes da categoria e do cargo são identificadores do tópico e devem permanecer correspondentes. A moderação poderá alterar livremente os canais internos, mas não deverá renomear a categoria ou o cargo sem também atualizar o outro de forma correspondente.

Se a categoria ou o cargo de um tópico for excluído, o tópico deixa de aparecer no painel. O bot não deve recriar automaticamente um tópico que a moderação pode ter decidido remover. Se sobrar um recurso sem o correspondente, o bot registra o problema para a moderação corrigir.

As solicitações pendentes, aprovadas e recusadas serão representadas pelas mensagens em `#aprovar`. O status será registrado no Embed da própria mensagem e os botões só existirão enquanto o pedido estiver pendente. Os componentes serão tratados pelo evento global `interactionCreate`, usando `custom_id` estáveis; não usar `MessageComponentCollector` como mecanismo principal, pois coletores em memória não sobrevivem à reinicialização. Quando o bot reiniciar, o Discord continuará armazenando as mensagens e seus componentes, e o bot poderá processar novos cliques normalmente. Para verificar pedidos duplicados, ele consultará o histórico do canal e examinará apenas mensagens próprias de solicitação ainda marcadas como `PENDENTE`.

O painel permanente será localizado no histórico de `#experiencia` por um identificador estável no Embed ou na mensagem. O bot deverá editar essa mensagem em vez de publicar uma nova a cada inicialização.

## 10. Configuração automática do ambiente

A equipe não precisará criar previamente a categoria `SERVIDOR`, os canais `#experiencia` e `#aprovar` nem a mensagem inicial do painel.

O processo deverá funcionar assim:

1. O bot é convidado para o servidor LAS NOCHES com as permissões necessárias.
2. Ao iniciar, identifica o servidor definido em `GUILD_ID`.
3. Procura a categoria `SERVIDOR` e cria se estiver ausente.
4. Procura os canais `#experiencia` e `#aprovar` dentro dessa categoria e cria somente os que estiverem faltando.
5. Configura as permissões previstas: `#experiencia` visível aos membros, sem mensagens comuns; `#aprovar` privado para `moderador` e bot.
6. Localiza e atualiza o Embed permanente ou cria a mensagem caso ainda não exista.
7. Atualiza o painel para refletir os tópicos válidos já existentes.
8. Registra no log qualquer recurso ou permissão que não conseguiu corrigir.

A mesma rotina deve ser chamada no evento `ready` e no evento `guildCreate`, mas deve agir somente no servidor identificado por `GUILD_ID`. As chamadas devem ser protegidas contra execução simultânea duplicada.

A configuração automática deve ser idempotente: executá-la repetidamente não cria duplicatas. A categoria `SERVIDOR` e seus dois canais são infraestrutura protegida e podem ter recursos ausentes reparados pelo bot. As categorias de tópicos, por outro lado, não devem ter suas personalizações manuais sobrescritas.

O servidor do Discord precisa existir antes da instalação. O bot apenas prepara sua estrutura interna.

## 11. Tratamento de erros e proteção contra duplicações

A implementação deve ser pequena, mas não pode deixar o servidor em estado inconsistente quando uma operação falhar.

- Verificar duplicatas tanto ao receber `/pedido` quanto imediatamente antes de aprovar.
- Impedir que dois moderadores aprovem simultaneamente o mesmo pedido na mesma instância, usando um bloqueio temporário em memória por ID da mensagem. Operar com uma única instância do bot.
- Usar a mensagem de `#aprovar` como registro persistente do pedido: tópico, ID do solicitante, status e moderador responsável.
- Criar e verificar cada recurso individualmente. Se a criação falhar no meio, a mensagem permanece `PENDENTE` e uma nova tentativa continua verificando o que já existe, sem duplicar recursos.
- Só editar o pedido para `APROVADO` depois que cargo, categoria, canal inicial, permissões e atualização do painel tiverem sido tratados com sucesso.
- Ao recusar, editar a mesma mensagem para `RECUSADO` e remover os botões. Não apagar o histórico de pedidos.
- Responder ou adiar interações dentro do prazo exigido pelo Discord, usando `deferReply()` ou `deferUpdate()` quando necessário.
- Aplicar um intervalo simples entre pedidos do mesmo membro para reduzir spam.
- Registrar erros no console sem expor o token ou outros segredos.
- Não excluir automaticamente recursos parcialmente criados como tentativa de rollback; primeiro verificar o estado e permitir recuperação segura.

## 12. Estrutura de código recomendada

A estrutura deve ser modular, mas sem camadas ou arquivos desnecessários:

```text
discord-bot/
├── src/
│   ├── commands/
│   │   └── pedido.js
│   ├── events/
│   │   ├── ready.js
│   │   ├── guildCreate.js
│   │   └── interactionCreate.js
│   ├── services/
│   │   ├── serverSetup.js
│   │   ├── topicService.js
│   │   └── panelService.js
│   └── index.js
├── deploy-commands.js
├── tsconfig.json
├── .env
├── .gitignore
└── package.json
```

Responsabilidades:

- `index.js`: configura e inicia o cliente Discord.js.
- `ready.js`: executa a configuração automática quando o bot inicia.
- `guildCreate.js`: executa a mesma configuração quando o bot é adicionado ao servidor autorizado.
- `serverSetup.js`: garante a categoria `SERVIDOR`, seus canais fixos, as permissões e a mensagem Embed.
- `pedido.js`: define o comando `/pedido` e publica a solicitação.
- `interactionCreate.js`: trata aprovações, recusas e interações do painel por meio de um manipulador global, sem coletores temporários em memória.
- `topicService.js`: normaliza nomes, verifica duplicatas e cria cargos, categorias e o canal `#geral` com as permissões corretas; também permite retomar uma criação parcialmente concluída.
- `panelService.js`: identifica os tópicos existentes, cria ou atualiza o Embed e aplica os cargos escolhidos.
- `deploy-commands.js`: registra os comandos slash no Discord.
- `tsconfig.json`: configura somente a verificação estática dos arquivos JavaScript.
- `.env`: guarda token e identificadores do servidor e do cargo moderador. Nunca deve ser enviado ao GitHub.

Variáveis de ambiente esperadas:

```env
DISCORD_TOKEN=
GUILD_ID=
MODERATOR_ROLE_ID=
MEMBER_ROLE_ID=
```

Os IDs dos cargos são preferíveis ao nome para conferir autorização, pois continuam estáveis mesmo que alguém altere o nome visual do cargo. O bot não deve guardar tokens ou IDs secretos em arquivos versionados.

Não adicionar banco de dados, ORM, dashboard web, sistema de logs em canal separado, painel administrativo próprio ou arquitetura genérica sem necessidade real.

## 13. Limites do escopo

- Um comando para solicitar tópicos: `/pedido`.
- Uma categoria fixa `SERVIDOR`, com `#experiencia` e `#aprovar`.
- Um cargo em lowercase por tópico, com cor padrão do Discord.
- Uma categoria em UPPERCASE por tópico.
- Um único canal inicial `#geral` em lowercase por tópico.
- Canais adicionais são criados manualmente pela moderação.
- O painel é um único Embed com um componente interativo de seleção múltipla.
- O painel é atualizado após aprovações e durante a inicialização.
- Cada pedido é registrado na própria mensagem de `#aprovar`; o status e a decisão continuam disponíveis após reinicializações, sem banco de dados.
- Os botões de aprovação e recusa são tratados por `interactionCreate` e permanecem funcionais após reinicializações enquanto estiverem presentes na mensagem.
- O solicitante não recebe o cargo automaticamente; precisa escolher o tópico no painel `#experiencia`.
- Não há banco de dados nem JSON de tópicos.
- A equipe pode personalizar os canais internos, sem alterar a correspondência entre o nome da categoria e o cargo.
- O bot não deve apagar nem sobrescrever personalizações manuais das categorias de tópicos.
- Não implementar funcionalidades fora desse fluxo sem necessidade e aprovação.

## 14. Decisões fechadas sobre pedidos e cargos

- O solicitante não recebe o cargo automaticamente após a aprovação. Ele deverá selecionar o tópico no painel `#experiencia`, como qualquer outro membro.
- A mensagem em `#aprovar` é o registro do pedido e da decisão. O status será `PENDENTE`, `APROVADO` ou `RECUSADO`.
- Ao aprovar ou recusar, o bot atualiza a mesma mensagem e remove os botões. Mensagens antigas permanecem como histórico.
- Não haverá banco de dados, JSON de solicitações ou armazenamento externo. O Discord será a fonte de verdade para os pedidos e para os tópicos existentes.

## 15. Critérios de aceitação

O projeto estará pronto quando:

- Ao iniciar ou ser adicionado ao LAS NOCHES, o bot cria apenas os recursos fixos ausentes em `SERVIDOR`, incluindo `#experiencia`, `#aprovar` e o Embed único.
- A rotina de configuração é idempotente e não duplica categorias, canais ou mensagens.
- O bot não recebe `Administrator` e não altera os cargos-base `membro` e `moderador`.
- Membros comuns conseguem usar `/pedido` e o painel, mas não conseguem visualizar `#aprovar`, aprovar pedidos, criar cargos ou administrar canais.
- Somente o cargo `moderador` pode aprovar ou recusar solicitações.
- A aprovação cria o cargo em lowercase, a categoria em UPPERCASE e o canal textual `#geral` em lowercase.
- O bot impede tópicos e solicitações pendentes duplicadas consultando as categorias/cargos existentes e o histórico de `#aprovar`.
- Cada mensagem de pedido registra o tópico, o ID do solicitante e o status; após reinicializar o bot, os botões pendentes continuam sendo tratados pelo evento global `interactionCreate`.
- Aprovar ou recusar atualiza a mesma mensagem, registra o moderador responsável e remove os botões; mensagens concluídas permanecem como histórico.
- Se uma criação falhar parcialmente, o pedido permanece pendente e uma nova tentativa continua sem duplicar os recursos já criados.
- O solicitante não recebe o cargo automaticamente; precisa selecionar o tópico pelo painel `#experiencia`.
- As categorias de tópicos ficam visíveis somente para quem possui o cargo correspondente, para `moderador` e para o proprietário/administradores nativos do Discord.
- O canal `#geral` bloqueia anexos e prévias de mídia, permitindo mensagens de texto.
- A moderação consegue criar, editar e excluir canais adicionais; membros comuns não conseguem.
- O Embed em `#experiencia` é único, curto, visualmente organizado e possui um botão para abrir a seleção de tópicos.
- A lista do painel é atualizada após a aprovação de um tópico e na inicialização do bot.
- Um membro consegue selecionar vários tópicos, receber os cargos correspondentes e remover escolhas depois.
- A atualização das escolhas preserva `membro`, `moderador` e quaisquer outros cargos que não pertençam ao sistema de tópicos.
- A exclusão de um tópico pela moderação faz com que ele deixe de aparecer no painel, sem recriação automática indesejada.
- Falhas parciais podem ser recuperadas sem duplicar recursos.
- `npm run check` executa `tsc --noEmit` com `checkJs` habilitado e não gera arquivos compilados.

## 16. Referências técnicas

Consultar a documentação correspondente à versão de Discord.js escolhida durante a implementação:

- [Documentação oficial do Discord.js](https://discord.js.org/docs/packages/discord.js/main)
- [Classe Client do Discord.js](https://discord.js.org/docs/packages/discord.js/main/Client%3AClass)
- [GuildChannelManager: criação e gerenciamento de canais](https://discord.js.org/docs/packages/discord.js/main/GuildChannelManager%3AClass)
- [Discord: configuração e sincronização de permissões](https://support.discord.com/hc/en-us/articles/206029707-Setting-Up-Permissions-FAQ)
- [Discord: categorias de canais](https://support.discord.com/hc/en-us/articles/115001580171-Channel-Categories-101)
- [TypeScript: verificação de arquivos JavaScript](https://www.typescriptlang.org/tsconfig/#checkJs)
- [TypeScript: opção noEmit](https://www.typescriptlang.org/tsconfig/#noEmit)

A versão de Node.js e a versão de Discord.js devem ser confirmadas na implementação, conforme os requisitos atuais das versões escolhidas.
