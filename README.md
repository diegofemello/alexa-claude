# alexa-claude

Skill da Alexa que conversa com o [Claude](https://www.anthropic.com/claude) por voz e transforma
pedidos de implementação em issues do GitHub, depois de ler o resumo e ouvir um "sim".

É uma skill pessoal: roda numa Lambda minha, só atende contas da minha lista e nunca foi publicada na
loja. Na versão que uso, ela também opera uma plataforma própria por ferramentas de uma API; essa parte
fica fora deste repositório.

## O que faz

- **Conversa.** Qualquer fala vai ao Claude e volta como fala curta, sem markdown, link ou lista.
- **Tarefa.** Quando o pedido é uma mudança de código, o Claude faz as perguntas que faltam (uma por
  vez, no máximo três), propõe título e resumo, e a skill lê o resumo em voz alta.
- **Confirmação.** Só o "sim" cria a issue. Qualquer outra fala descarta a proposta.
- **Fecha sozinha.** Quando você diz que é só isso, o Claude chama `encerrar_conversa` e a sessão termina.

## O fluxo

```
voz → Alexa transcreve → Lambda → Claude
        │
        ├─ resposta comum ──────────────► fala
        ├─ falta informação ────────────► pergunta (vira reprompt)
        └─ pedido claro ► propor_tarefa ► "Vou criar a tarefa: …. Confirma?"
                                              │
                          "sim" / "pode" / "manda bala" ► issue criada com a etiqueta `ia-tarefa`
                          qualquer outra fala ─────────► proposta descartada
```

- A issue sai com o título `[voz] …`, a etiqueta `ia-tarefa`, o resumo **exatamente como foi lido** e a
  conversa literal desde o último desfecho. "@" vira "(at)", para não notificar ninguém.
- A pendência guarda só título e resumo. A issue nasce no "sim", porque a conversa já viaja no histórico
  da sessão e a resposta da Alexa tem teto de ~24 KB.
- A Alexa só manda `AMAZON.YesIntent` quando entende "sim". "Pode", "confirma" e "manda bala" chegam
  como fala livre, e `index.js` as reconhece: só vale como sim uma fala feita inteiramente de frases da
  lista. Pergunta ("Que isso?", "Tá certo isso?") nunca é sim; o que soa como sim sem estar na lista
  pergunta de novo e mantém a proposta.
- Se o GitHub não responde depois do POST, a skill não diz "não consegui": diz que a issue pode ter
  sido criada, para não gerar duplicata.

## Contas permitidas

`USUARIOS_PERMITIDOS` é a lista de `userId` da Alexa (`amzn1.ask.account.…`) que podem usar a skill.
Falha fechada: lista ausente ou vazia recusa todo mundo, então uma variável esquecida não abre a skill
para qualquer conta Amazon. O `userId` recusado aparece no log, que é como você descobre o seu na
primeira vez. Vive em `lambda/acesso.js`.

## Orçamento de ~7 s por fala

A Alexa espera cerca de 8 s pela resposta. A skill trabalha com 7 s, contados desde a entrada do
`handler` (`inicioDaFala`), e a partida a frio entra na conta:

- cada turno é **uma** chamada ao Claude, com `effort: low` e o cliente do SDK com `maxRetries: 0`;
- o `timeout` da chamada é o que sobra do orçamento menos 500 ms de folga, entre 1 s e 6 s;
- o `ask-sdk-core` e o SDK da Anthropic só são carregados na primeira invocação, e o cliente é criado
  nela (normalmente o "abrir meu cleiton", que não chama o Claude), não na primeira pergunta;
- estourou o prazo: a fala é "Demorei demais para pensar nessa" e o histórico fica como estava;
- o POST ao GitHub tem prazo próprio de 6 s.

## Arquitetura

Todos em `lambda/`, CommonJS, sem dependência no topo dos módulos puros (os testes rodam sem instalar nada).

| Arquivo | Papel |
|---|---|
| `index.js` | Handlers da Alexa, confirmação falada, orçamento de tempo, criação da issue no "sim" |
| `claude.js` | Um turno com o Claude: ferramentas `propor_tarefa` e `encerrar_conversa`, recusa, tempo esgotado |
| `conversa.js` | Persona (prompt), histórico da sessão, limpeza do texto para fala (sem markdown, `&`, `<`) |
| `tarefa.js` | Monta a issue e cria pela API REST do GitHub |
| `confirmacao.js` | Estado puro da pendência na sessão |
| `acesso.js` | Lista de contas permitidas, falha fechada |
| `config.js` | Lê as variáveis de ambiente e avisa o NOME de cada uma que falta, nunca o valor |
| `voz.js` | Aplica uma voz Polly à fala por interceptador de resposta |

`skill-package/` tem o manifesto e o modelo de interação pt-BR (invocação "meu cleiton").

## Como configurar

1. **Skill.** No [console da Alexa](https://developer.amazon.com/alexa/console/ask), crie uma skill
   custom em pt-BR. Cole `skill-package/interactionModels/custom/pt-BR.json` no JSON Editor e o
   manifesto de `skill-package/skill.json` no que o console pedir. Troque `<ACCOUNT_ID>` e
   `<FUNCTION_NAME>` pelo ARN da sua Lambda.
2. **Lambda.** Runtime Node (22 ou mais; uso o 26), arm64, handler `index.handler`, memória de 512 MB ou
   mais (com 128 MB só o carregamento dos SDKs já estourou o prazo) e timeout de 10 s. Autorize o
   Alexa Skills Kit como gatilho, com o ID da skill.
3. **Pacote.** `powershell -File empacotar.ps1` gera `dist/lambda.zip` (dependências de produção, sem
   testes). Em Linux ou no CI: `npm ci --omit=dev` em `lambda/` e `zip`.
4. **Variáveis de ambiente da Lambda.** Segredos ficam só aqui, nunca no repositório:

   | Variável | O que é |
   |---|---|
   | `ANTHROPIC_API_KEY` | Chave da API da Anthropic |
   | `GITHUB_TOKEN` | Token com permissão de criar issues no repositório de destino |
   | `GITHUB_OWNER` | Dono do repositório que recebe as issues |
   | `GITHUB_REPO` | Nome do repositório que recebe as issues (sem padrão) |
   | `USUARIOS_PERMITIDOS` | `userId`s separados por vírgula |
   | `VOZ` | Opcional. Nome de uma voz Polly, só letras (ex.: `Camila`). Vazio = voz padrão da Alexa |

5. **Publicação pelo GitHub (opcional).** O workflow `publicar.yml` roda só por `workflow_dispatch` e
   só se as variáveis do repositório (Settings → Secrets and variables → Actions → Variables) existirem:
   `AWS_ROLE_ARN` e `LAMBDA_FUNCTION`. A autenticação é OIDC, sem chave da AWS no GitHub. Crie na AWS um
   provedor de identidade OIDC para `token.actions.githubusercontent.com` e um papel que confie nele só
   para o seu repositório e a branch `main`, com as permissões `lambda:UpdateFunctionCode` e
   `lambda:GetFunctionConfiguration` na sua função. O workflow não toca nas variáveis de ambiente da
   Lambda nem no modelo de interação.

## Testes

```
cd lambda
npm ci
npm test
```

`npm test` roda `node --test "test/*.test.js"` (Node 22 ou mais). Passe a lista de arquivos ou o glob:
no Node 26, `node --test test/` com a pasta não encontra os testes. O CI (`testes.yml`) roda isso no
Node 26 a cada push e pull request.

## Autor

Diego Mello · [diegomello.me](https://diegomello.me) · [LinkedIn](https://www.linkedin.com/in/diegofemello/) · [GitHub](https://github.com/diegofemello)

## Licença

MIT

---

## English

A personal Alexa skill (pt-BR) that talks to Claude by voice and turns spoken requests into GitHub
issues. When a request is a code change, Claude asks the missing questions (at most three, one at a
time), proposes a title and a summary, and the skill reads the summary aloud. Only a spoken "yes"
creates the issue; any other utterance drops the proposal. Access is limited to an allow-list of Alexa
account IDs and fails closed: an empty list refuses everyone.

It runs on AWS Lambda (Node, `ask-sdk-core`, `@anthropic-ai/sdk`) within a 7 s budget per utterance,
counted from handler entry, with one Claude call per turn and a clamped timeout. Secrets live in Lambda
environment variables only. Deployment from GitHub Actions uses OIDC and runs only on manual dispatch
when `AWS_ROLE_ARN` and `LAMBDA_FUNCTION` repository variables are set. See the Portuguese sections
above for setup; tests run with `cd lambda && npm ci && npm test`. MIT licensed.
