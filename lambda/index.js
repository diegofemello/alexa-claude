'use strict';

const { autorizado } = require('./acesso');
const { aparar, conversaDesdeDesfecho, textoParaFala, perguntaFinal } = require('./conversa');
const { conduzir, MODELO } = require('./claude');
const { montarIssue, criarIssue } = require('./tarefa');
const { pendurar, resolver } = require('./confirmacao');
const { lerConfig } = require('./config');
const { aplicarVoz } = require('./voz');

const REPROMPT_CONFIRMACAO = 'Posso criar a tarefa? Diga sim ou não.';
/**
 * Frases de confirmação na fala livre (a Alexa só manda `AMAZON.YesIntent` quando entende "sim"),
 * comparadas sem acento, sem caixa, sem pontuação e sem "chefe". A fala só vale sim se for feita
 * INTEIRAMENTE de frases desta lista, emendadas ("pode sim, manda"); palavra solta não conta ("Que isso?"
 * e "Tá certo isso?" não podem virar sim).
 */
const FRASES_DE_SIM = new Set([
  'sim', 'sim pode', 'sim sim', 'sim senhor', 'sim por favor', 'por favor', 'pode', 'pode sim', 'pode fazer',
  'pode mandar', 'pode mandar bala', 'pode ser', 'pode confirmar', 'pode ir', 'confirma', 'confirmado', 'confirmo',
  'manda', 'manda ver', 'manda bala', 'manda brasa', 'isso', 'isso ai', 'isso mesmo', 'faz', 'faca', 'faz ai',
  'faz isso', 'beleza', 'ok', 'okay', 'claro', 'ta bom', 'ta certo', 'certo', 'vai', 'vai la', 'bora', 'fechou',
  'fechado', 'positivo', 'com certeza', 'segue', 'demorou', 'uhum', 'aham', 'perfeito', 'exato', 'combinado',
  'pode crer',
]);
const MAIOR_FRASE_DE_SIM = Math.max(...[...FRASES_DE_SIM].map((f) => f.split(' ').length));
const PALAVRAS_DAS_FRASES_DE_SIM = new Set([...FRASES_DE_SIM].flatMap((f) => f.split(' ')));
/** Palavra ou locução de pergunta: com ela (ou com "?"), a fala nunca é sim. */
const INTERROGATIVA = /\b(por que|porque|por qu[eê]|o que|que|qu[eê]|como|quem|quant[oa]s?|qual|quais|ser[aá]|[eé] isso)\b/;
/** Começo de fala que soa como sim: sem estar na lista, pede o sim de novo em vez de descartar a tarefa. */
const COMECO_DE_SIM = new Set([
  'sim', 'pode', 'confirma', 'confirmado', 'confirmo', 'manda', 'isso', 'faz', 'beleza', 'ok', 'okay', 'claro',
  'certo', 'vai', 'bora', 'fechou', 'fechado', 'positivo', 'segue', 'demorou', 'uhum', 'aham', 'perfeito', 'exato',
  'combinado', 'show', 'otimo', 'blz',
]);
/** Palavras de ajuste ou de pedido novo: com elas a fala vai ao Claude ("sim, mas só um"). */
const PALAVRAS_DE_AJUSTE = new Set([
  'nao', 'mas', 'so', 'menos', 'mais', 'troca', 'muda', 'tira', 'sem', 'vez', 'outro', 'outra', 'pro', 'pra',
  'para', 'pros', 'pras', 'de', 'do', 'da', 'no', 'na', 'tambem', 'um', 'uma', 'dois', 'duas', 'tres',
]);
const MAX_PALAVRAS_TALVEZ = 5;
const FRASES_DE_NAO = new Set([
  'nao', 'cancela', 'cancela tudo', 'cancela isso', 'deixa', 'deixa pra la', 'deixa para la', 'esquece',
  'esquece isso', 'nao precisa', 'melhor nao', 'nao nao', 'nem pensar', 'negativo', 'nada disso', 'nao faz',
  'pode nao', 'claro que nao', 'desiste', 'para', 'nao quero',
]);
const P = '[meu-claude]';
/** Folga para a partida a frio dentro dos ~8 s que a Alexa espera pela resposta. */
const TEMPO_LIMITE_CLAUDE_MS = 6000;
/** Orçamento de uma fala, medido desde o início do handler (a Alexa espera ~8 s). */
const ORCAMENTO_FALA_MS = 7000;

function requisicao(hi) {
  return (hi.requestEnvelope && hi.requestEnvelope.request) || {};
}

function nomeDaIntent(hi) {
  const req = requisicao(hi);
  return req.type === 'IntentRequest' && req.intent ? req.intent.name : undefined;
}

function ondeEstou(hi) {
  return nomeDaIntent(hi) || requisicao(hi).type || 'requisição sem tipo';
}

function userIdDa(hi) {
  const env = hi.requestEnvelope || {};
  const doContexto = env.context && env.context.System && env.context.System.user && env.context.System.user.userId;
  const daSessao = env.session && env.session.user && env.session.user.userId;
  return doContexto || daSessao;
}

function valorDoSlot(hi, nome) {
  const req = requisicao(hi);
  const slot = req.intent && req.intent.slots && req.intent.slots[nome];
  return slot && typeof slot.value === 'string' ? slot.value.trim() : '';
}

function ehIntent(...nomes) {
  return (hi) => nomes.includes(nomeDaIntent(hi));
}

function descreverErro(erro) {
  if (!erro) return 'erro desconhecido';
  const partes = [erro.name || 'Error'];
  if (erro.status) partes.push(`status ${erro.status}`);
  if (erro.code) partes.push(`código ${erro.code}`);
  return `${partes.join(' ')}: ${erro.message || String(erro)}`;
}

/**
 * Pedido fora de sessão (sem `requestEnvelope.session`): o ask-sdk LANÇA ao ler ou gravar atributos de
 * sessão. Aqui isso vira sessão vazia e gravação ignorada — senão até o tratador de erro geral quebra e a
 * Alexa só diz "continua dando erro".
 */
function temSessao(hi) {
  return Boolean(hi.requestEnvelope && hi.requestEnvelope.session);
}

function lerSessao(hi) {
  if (!temSessao(hi)) return {};
  return { ...(hi.attributesManager.getSessionAttributes() || {}) };
}

function gravarSessao(hi, sessao) {
  if (!temSessao(hi)) return;
  hi.attributesManager.setSessionAttributes(sessao);
}

/**
 * Registra no histórico como uma proposta terminou (criada, descartada, incerta). O Claude lê a linha
 * e a issue seguinte só leva o que veio depois dela (`conversaDesdeDesfecho`). `falaDoDono` é o
 * "sim"/"não" que resolveu.
 */
function comDesfecho(sessao, desfecho, falaDoDono) {
  return {
    ...sessao,
    historico: aparar([
      ...(sessao.historico || []),
      ...(falaDoDono ? [{ role: 'user', ...falaDoDono }] : []),
      { role: 'assistant', content: desfecho, desfecho: true },
    ]),
  };
}

/** Apaga a pendência; se havia uma, o descarte vira desfecho no histórico. */
function semPendencia(sessao, porque = 'o dono falou outra coisa antes de confirmar') {
  const copia = { ...sessao };
  const pendente = copia.pendente;
  delete copia.pendente;
  if (!pendente) return copia;
  return comDesfecho(copia, `Tarefa descartada: ${porque}.`);
}

/** As palavras cabem inteiras numa sequência de frases de `FRASES_DE_SIM` ("pode sim" + "manda"). */
function soFrasesDeSim(palavras, inicio = 0) {
  if (inicio === palavras.length) return true;
  for (let n = Math.min(MAIOR_FRASE_DE_SIM, palavras.length - inicio); n >= 1; n--) {
    if (FRASES_DE_SIM.has(palavras.slice(inicio, inicio + n).join(' ')) && soFrasesDeSim(palavras, inicio + n)) return true;
  }
  return false;
}

/**
 * A fala do dono como palavra de confirmação: `'sim'`, `'nao'`, `'talvez'` ou `undefined`. Compara sem
 * acento, sem caixa, sem pontuação e sem "chefe" ("Pode, chefe." vale como sim).
 * - `'sim'`: só frases inteiras de `FRASES_DE_SIM` emendadas; pergunta ("?" ou palavra interrogativa) NUNCA.
 * - `'talvez'`: pergunta com palavra de sim ("Tá certo isso?"), ou fala que começa como sim, com
 *   até 5 palavras e nenhuma de ajuste ("ok, valeu meu querido"); com pendência, pede o sim de novo em vez
 *   de descartar calado.
 * - `undefined`: o resto, inclusive ajuste ("sim, mas só um") e pergunta sem palavra de sim ("que horas
 *   são?"), que vai ao Claude.
 */
function confirmacaoFalada(fala) {
  const bruta = String(fala || '');
  const limpa = bruta
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\bchefe\b/g, ' ')
    .replace(/[.,!?;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!limpa) return undefined;
  if (FRASES_DE_NAO.has(limpa)) return 'nao';
  const palavras = limpa.split(' ');
  if (bruta.includes('?') || INTERROGATIVA.test(limpa)) {
    return palavras.some((p) => PALAVRAS_DAS_FRASES_DE_SIM.has(p)) ? 'talvez' : undefined;
  }
  if (soFrasesDeSim(palavras)) return 'sim';
  if (
    COMECO_DE_SIM.has(palavras[0]) &&
    palavras.length <= MAX_PALAVRAS_TALVEZ &&
    !palavras.some((p) => PALAVRAS_DE_AJUSTE.has(p) || /\d/.test(p))
  ) {
    return 'talvez';
  }
  return undefined;
}

/**
 * Enquanto houver pendência, o reprompt é sempre o da confirmação: um "sim" dito a outro reprompt
 * não pode criar issue sem a pessoa saber que estava confirmando. Sem pendência, só há reprompt
 * quando quem chama pede (a pergunta do Cleiton, a abertura); senão a sessão fica aberta SEM
 * reprompt: a Alexa escuta e fecha sozinha.
 */
function falar(hi, fala, opcoes = {}) {
  const builder = hi.responseBuilder.speak(fala);
  if (opcoes.encerra) return builder.withShouldEndSession(true).getResponse();
  const confirmacao = lerSessao(hi).pendente && REPROMPT_CONFIRMACAO;
  const reprompt = confirmacao || opcoes.reprompt;
  if (reprompt) builder.reprompt(reprompt);
  return builder.withShouldEndSession(false).getResponse();
}

/**
 * Contrato: monta os handlers da skill sem depender do `ask-sdk-core` (só usam `requestEnvelope`,
 * `attributesManager` e `responseBuilder` do handlerInput), para os specs rodarem sem instalar nada.
 * @param {object} deps
 * @param {object} deps.config resultado de `lerConfig(process.env)` (ver config.js)
 * @param {() => object} deps.obterCliente devolve o cliente do SDK da Anthropic (criado sob demanda)
 * @param {Function} [deps.fetchFn] fetch usado para a API do GitHub
 * @param {(mensagem: string) => void} [deps.log] aviso e erro (padrão `console.error`)
 * @param {() => Date} [deps.agora] também mede o orçamento da fala
 * @param {() => number|undefined} [deps.inicioDaFala] ms da entrada do `handler()` (marco do orçamento)
 */
function criarHandlers(deps) {
  const config = deps.config || {};
  const obterCliente = deps.obterCliente;
  const fetchFn = deps.fetchFn;
  const agora = deps.agora || (() => new Date());
  const agoraMs = () => agora().getTime();
  const logBruto = deps.log || ((mensagem) => console.error(mensagem));
  const segredos = [config.anthropicApiKey, config.githubToken].filter((s) => typeof s === 'string' && s.length > 0);
  const semSegredo = (mensagem) => segredos.reduce((texto, s) => texto.split(s).join('***'), mensagem);
  const registrar = (mensagem) => logBruto(semSegredo(mensagem));

  /**
   * Orçamento de uma fala: ms que ainda restam dos `ORCAMENTO_FALA_MS`, contados desde a entrada do
   * `handler()` (`deps.inicioDaFala`, antes do `obterSkill()`: a partida a frio também gasta o orçamento);
   * sem ele, desde agora.
   */
  function orcamento() {
    const marcado = typeof deps.inicioDaFala === 'function' ? deps.inicioDaFala() : undefined;
    const inicio = Number.isFinite(marcado) ? marcado : agoraMs();
    return () => ORCAMENTO_FALA_MS - (agoraMs() - inicio);
  }

  const AcessoNegado = {
    canHandle: (hi) =>
      requisicao(hi).type !== 'SessionEndedRequest' && !autorizado(userIdDa(hi), config.usuariosPermitidos),
    handle(hi) {
      registrar(
        `${P} acesso negado em ${ondeEstou(hi)}: userId fora de usuariosPermitidos (userId=${userIdDa(hi)}). ` +
          'Para liberar, inclua esse userId em USUARIOS_PERMITIDOS nas variáveis de ambiente da Lambda.',
      );
      return falar(hi, 'Desculpe, esta skill é pessoal e não está liberada para esta conta.', { encerra: true });
    },
  };

  /**
   * A pendência guarda só `{ titulo, resumo }`: a issue nasce no "sim", com a conversa do histórico da
   * sessão naquele momento. Guardar a issue pronta repetia a conversa que já viaja em `historico` e
   * estourava o tamanho da resposta da Alexa (~24 KB) com a sessão cheia. Pendência gravada com a issue
   * já montada (`title`/`body`/`labels`) vai como está.
   */
  function issueDaPendencia(tarefa, historico) {
    if (typeof tarefa.title === 'string' && typeof tarefa.body === 'string' && Array.isArray(tarefa.labels)) {
      return tarefa;
    }
    const conversa = conversaDesdeDesfecho(historico);
    return montarIssue({ titulo: tarefa.titulo, resumo: tarefa.resumo, conversa }, agora());
  }

  /**
   * Um turno de conversa: UMA chamada ao Claude (`conduzir`). Resposta ou pergunta de esclarecimento
   * vira fala; proposta de tarefa é pendurada (resumo já cortado = o lido = o gravado) e pede o
   * "Confirma?"; `encerrar_conversa` fala a despedida e fecha a sessão. Pergunta do Cleiton no fim da
   * fala vira o reprompt. Proposta nova que substitui outra avisa na fala (`substituida`).
   */
  async function conversar(hi, onde, fala, { querTarefa = false, substituida = false } = {}) {
    const restanteMs = orcamento();
    const sessao = lerSessao(hi);
    let resultado;
    try {
      resultado = await conduzir(obterCliente(), sessao.historico || [], fala, { querTarefa, agora: agora(), restanteMs });
    } catch (erro) {
      registrar(`${P} ${onde}: chamada ao Claude (${MODELO}) falhou — ${descreverErro(erro)}`);
      return falar(hi, 'Perdi o contato com o Claude, chefe. Tenta de novo daqui a pouco.');
    }
    if (resultado.motivo) {
      registrar(
        `${P} ${onde}: resposta do Claude (${MODELO}) não aproveitada — motivo ${resultado.motivo}` +
          (resultado.motivo === 'tempo-esgotado' ? ` (limite de ${TEMPO_LIMITE_CLAUDE_MS} ms)` : ''),
      );
    }
    const atualizada = { ...sessao, historico: resultado.historico };
    const aviso = substituida ? 'Deixei de lado o pedido anterior. ' : '';
    if (resultado.proposta) {
      const { titulo, resumo } = resultado.proposta;
      gravarSessao(hi, pendurar(atualizada, { titulo, resumo }));
      return falar(hi, `${aviso}Vou criar a tarefa: ${titulo}. ${resumo}. Confirma?`);
    }
    gravarSessao(hi, atualizada);
    const dita = textoParaFala(resultado.texto);
    if (resultado.encerrar) return falar(hi, dita, { encerra: true });
    return falar(hi, dita, { reprompt: perguntaFinal(dita) });
  }

  const Abertura = {
    canHandle: (hi) => requisicao(hi).type === 'LaunchRequest',
    handle: (hi) => falar(hi, 'Às ordens, chefe.', { reprompt: 'Pode falar.' }),
  };

  const FalaLivre = {
    canHandle: ehIntent('FalaLivreIntent'),
    handle(hi, contexto = {}) {
      const fala = valorDoSlot(hi, 'texto');
      if (!fala) return falar(hi, 'Não peguei. Pode repetir?');
      return conversar(hi, 'FalaLivreIntent', fala, { substituida: Boolean(contexto.substituida) });
    },
  };

  const Pergunta = {
    canHandle: ehIntent('PerguntaIntent'),
    handle(hi, contexto = {}) {
      const pergunta = valorDoSlot(hi, 'pergunta');
      if (!pergunta) return falar(hi, 'Não peguei a pergunta. Pode repetir?');
      return conversar(hi, 'PerguntaIntent', pergunta, { substituida: Boolean(contexto.substituida) });
    },
  };

  const Tarefa = {
    canHandle: ehIntent('TarefaIntent'),
    handle(hi, contexto = {}) {
      const descricao = valorDoSlot(hi, 'descricao');
      if (!descricao) return falar(hi, 'Não peguei a tarefa. Pode repetir?');
      return conversar(hi, 'TarefaIntent', descricao, { querTarefa: true, substituida: Boolean(contexto.substituida) });
    },
  };

  const Sim = {
    canHandle: ehIntent('AMAZON.YesIntent'),
    async handle(hi, contexto = {}) {
      const onde = contexto.onde || 'AMAZON.YesIntent';
      const falaDoDono = contexto.fala || 'sim';
      const r = resolver(lerSessao(hi), 'sim');
      gravarSessao(hi, r.sessao);
      if (r.acao !== 'criar') return conversar(hi, onde, falaDoDono);
      const issue = issueDaPendencia(r.tarefa, r.sessao.historico);
      const destino = { token: config.githubToken, owner: config.githubOwner, repo: config.githubRepo };
      const desfecho = (texto) => gravarSessao(hi, comDesfecho(lerSessao(hi), texto, { content: falaDoDono }));
      try {
        const { numero } = await criarIssue(fetchFn, destino, issue);
        const qual = typeof numero === 'number' ? `a tarefa número ${numero}` : 'a tarefa';
        desfecho(typeof numero === 'number' ? `Tarefa criada: número ${numero}.` : 'Tarefa criada.');
        if (typeof numero !== 'number') {
          registrar(
            `${P} AMAZON.YesIntent: issue "${issue.title}" criada em ${destino.owner}/${destino.repo} (201), ` +
              'mas o corpo da resposta veio ilegível; número desconhecido.',
          );
        }
        return falar(hi, `Pronto, criei ${qual}.`);
      } catch (erro) {
        if (erro && erro.talvezCriada) {
          desfecho('Tarefa talvez criada: o GitHub não respondeu; conferir no GitHub antes de repetir.');
          registrar(
            `${P} AMAZON.YesIntent: criação da issue "${issue.title}" em ${destino.owner}/${destino.repo} INCERTA, ` +
              `a issue pode ter sido criada; não repetir sem conferir no GitHub — ${descreverErro(erro)}`,
          );
          return falar(hi, 'O GitHub não respondeu a tempo. A tarefa pode ter sido criada; confira no GitHub antes de repetir.');
        }
        desfecho('Tarefa não criada: o GitHub recusou.');
        registrar(
          `${P} AMAZON.YesIntent: criar a issue "${issue.title}" em ${destino.owner}/${destino.repo} falhou — ` +
            descreverErro(erro),
        );
        return falar(hi, 'Não consegui criar a tarefa no GitHub. O motivo ficou no log da skill.');
      }
    },
  };

  /**
   * "Não" com tarefa pendente descarta e a conversa segue. Sem pendência: se a última fala do Cleiton
   * foi uma pergunta (e não uma linha de desfecho), o "não" é a resposta e vai ao Claude; senão é o
   * chefe dizendo que não quer mais nada: despedida e sessão fechada.
   */
  const Nao = {
    canHandle: ehIntent('AMAZON.NoIntent'),
    handle(hi, contexto = {}) {
      const falaDoDono = contexto.fala || 'não';
      const r = resolver(lerSessao(hi), 'nao');
      gravarSessao(hi, r.sessao);
      if (r.acao === 'cancelar') {
        gravarSessao(hi, comDesfecho(r.sessao, 'Tarefa descartada.', { content: falaDoDono }));
        return falar(hi, 'Tudo bem, descartei a tarefa.');
      }
      const ultimaDoCleiton = aparar(r.sessao.historico).filter((m) => m.role === 'assistant').pop();
      if (ultimaDoCleiton && !ultimaDoCleiton.desfecho && ultimaDoCleiton.content.trim().endsWith('?')) {
        return conversar(hi, 'AMAZON.NoIntent', 'não');
      }
      return falar(hi, 'Beleza, chefe. Até mais.', { encerra: true });
    },
  };

  const Ajuda = {
    canHandle: ehIntent('AMAZON.HelpIntent'),
    handle: (hi) =>
      falar(
        hi,
        'É só falar, chefe: pode perguntar o que quiser ou pedir uma mudança no projeto. ' +
          'Se for implementação, eu pergunto o que faltar, leio o resumo e só crio a tarefa depois do seu sim. ' +
          'Para sair, diga tchau ou que é só isso.',
      ),
  };

  const Sair = {
    canHandle: ehIntent('AMAZON.CancelIntent', 'AMAZON.StopIntent', 'AMAZON.NavigateHomeIntent'),
    handle: (hi) => falar(hi, 'Até mais, chefe.', { encerra: true }),
  };

  const NaoEntendi = {
    canHandle: ehIntent('AMAZON.FallbackIntent'),
    handle: (hi) => falar(hi, 'Não entendi. Pode repetir com outras palavras?'),
  };

  const FimDeSessao = {
    canHandle: (hi) => requisicao(hi).type === 'SessionEndedRequest',
    handle(hi) {
      const req = requisicao(hi);
      if (req.reason === 'ERROR') {
        const e = req.error || {};
        registrar(`${P} SessionEndedRequest: a Alexa encerrou por erro — ${e.type || 'sem tipo'}: ${e.message || 'sem mensagem'}`);
      }
      return hi.responseBuilder.getResponse();
    },
  };

  const ErroGeral = {
    canHandle: () => true,
    handle(hi, erro) {
      gravarSessao(hi, semPendencia(lerSessao(hi), 'a skill teve um erro antes da confirmação'));
      registrar(`${P} erro não tratado em ${ondeEstou(hi)} — ${descreverErro(erro)}`);
      return falar(hi, 'Tive um problema aqui, chefe. Tenta de novo.');
    },
  };

  /**
   * "Pode", "confirma", "manda bala", "cancela tudo"… chegam na fala livre (a Alexa só manda
   * `AMAZON.YesIntent` quando entende "sim"). Com pendência, valem como o sim/não, sem ir ao Claude e sem
   * descartar a pendência antes; o que soa como sim sem estar na lista (`'talvez'`) mantém a pendência e
   * pergunta de novo, em vez de descartá-la calado. Sem pendência, a fala segue para o Claude como
   * qualquer outra.
   */
  const ConfirmacaoFalada = {
    canHandle: (hi) =>
      nomeDaIntent(hi) === 'FalaLivreIntent' &&
      Boolean(lerSessao(hi).pendente) &&
      confirmacaoFalada(valorDoSlot(hi, 'texto')) !== undefined,
    handle(hi) {
      const fala = valorDoSlot(hi, 'texto');
      const contexto = { onde: 'FalaLivreIntent', fala };
      const resposta = confirmacaoFalada(fala);
      if (resposta === 'talvez') return falar(hi, REPROMPT_CONFIRMACAO);
      return resposta === 'sim' ? Sim.handle(hi, contexto) : Nao.handle(hi, contexto);
    },
  };

  /**
   * Só sim/não (as intents e as palavras de confirmação da fala livre, em `ConfirmacaoFalada`) e o fim
   * de sessão olham a pendência; qualquer OUTRO pedido a descarta antes e conta ao handler
   * (`substituida`) para a fala avisar se uma pendência nova tomar o lugar.
   */
  const descartandoPendencia = (h) => ({
    canHandle: h.canHandle,
    handle(hi) {
      const sessao = lerSessao(hi);
      const substituida = Boolean(sessao.pendente);
      gravarSessao(hi, semPendencia(sessao));
      return h.handle(hi, { substituida });
    },
  });

  return {
    requestHandlers: [
      descartandoPendencia(AcessoNegado),
      FimDeSessao,
      descartandoPendencia(Abertura),
      ConfirmacaoFalada,
      descartandoPendencia(FalaLivre),
      descartandoPendencia(Pergunta),
      descartandoPendencia(Tarefa),
      Sim,
      Nao,
      descartandoPendencia(Ajuda),
      descartandoPendencia(Sair),
      descartandoPendencia(NaoEntendi),
    ],
    errorHandler: ErroGeral,
  };
}

function criarClienteAnthropic(config) {
  if (!config.anthropicApiKey) throw new Error('ANTHROPIC_API_KEY vazia nas variáveis de ambiente da Lambda');
  const sdk = require('@anthropic-ai/sdk');
  const Anthropic = sdk.Anthropic || sdk.default || sdk;
  return new Anthropic({ apiKey: config.anthropicApiKey, timeout: TEMPO_LIMITE_CLAUDE_MS, maxRetries: 0 });
}

let skillPronta;
/** `Date.now()` da entrada do `handler()` da fala em curso (a Lambda atende uma invocação por vez no contêiner). */
let inicioDaFalaAtual;

/**
 * Carregamento tardio: o `ask-sdk-core` e o SDK da Anthropic só entram na primeira invocação
 * (normalmente o "abrir meu cleiton", que não chama o Claude). O cliente é criado JÁ aqui, e não na
 * primeira pergunta: carregar o SDK com CPU de Lambda pequena leva segundos e, somado aos 6 s de
 * espera do Claude, estoura o tempo da função.
 */
function obterSkill() {
  if (!skillPronta) {
    const Alexa = require('ask-sdk-core');
    const config = lerConfig(process.env);
    for (const aviso of config.avisos) console.error(`${P} configuração: ${aviso}`);
    let cliente;
    if (config.anthropicApiKey) {
      try {
        cliente = criarClienteAnthropic(config);
      } catch (erro) {
        console.error(`${P} carga do SDK da Anthropic falhou na inicialização: ${erro && erro.message}`);
      }
    }
    const handlers = criarHandlers({
      config,
      obterCliente: () => cliente || (cliente = criarClienteAnthropic(config)),
      fetchFn: typeof fetch === 'function' ? fetch : undefined,
      inicioDaFala: () => inicioDaFalaAtual,
    });
    skillPronta = Alexa.SkillBuilders.custom()
      .addRequestHandlers(...handlers.requestHandlers)
      .addErrorHandlers(handlers.errorHandler)
      .addResponseInterceptors({ process: (_hi, resposta) => aplicarVoz(resposta, config.voz) })
      .withCustomUserAgent('meu-claude/1.0')
      .create();
  }
  return skillPronta;
}

/** Handler assíncrono: os runtimes nodejs22.x e seguintes da AWS não aceitam handler por callback. */
async function handler(evento, contexto) {
  inicioDaFalaAtual = Date.now();
  return obterSkill().invoke(evento, contexto);
}

module.exports = { handler, criarHandlers, REPROMPT_CONFIRMACAO };
