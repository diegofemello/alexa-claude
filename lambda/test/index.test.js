'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const indice = require('../index');
const { criarHandlers, REPROMPT_CONFIRMACAO } = indice;
const { FALA_TEMPO_ESGOTADO } = require('../claude');
const { SISTEMA } = require('../conversa');

const DONO = 'amzn1.ask.account.DONO';
const CONFIG = {
  anthropicApiKey: 'sk-ant-SEGREDO',
  githubToken: 'ghp_SEGREDO',
  githubOwner: 'dono',
  githubRepo: 'meu-repo',
  usuariosPermitidos: [DONO],
};

class TempoEsgotadoFalso extends Error {}
class ClienteFalso {
  constructor(responder) {
    this.chamadas = [];
    this.opcoesDasChamadas = [];
    this.beta = {
      messages: {
        create: async (params, opcoes) => {
          this.chamadas.push(params);
          this.opcoesDasChamadas.push(opcoes);
          return responder(params);
        },
      },
    };
  }
}
ClienteFalso.APIConnectionTimeoutError = TempoEsgotadoFalso;

function texto(t) {
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: t }] };
}

function proposta(titulo, resumo, extra = []) {
  return {
    stop_reason: 'tool_use',
    content: [...extra, { type: 'tool_use', id: 'toolu_1', name: 'propor_tarefa', input: { titulo, resumo } }],
  };
}

/** Dublê de roteiro: a n-ésima chamada ao Claude recebe a n-ésima resposta; depois, texto neutro. */
function roteiro(...respostas) {
  let i = 0;
  return () => (i < respostas.length ? respostas[i++] : texto('Certo.'));
}

const PROPOE_TAREFA = () => roteiro(proposta('corrige o bug do relatório', 'O relatório tem de fechar na hora marcada.'));

function ultimaFala(cliente) {
  const msgs = cliente.chamadas[cliente.chamadas.length - 1].messages;
  return msgs[msgs.length - 1].content;
}

function montar({ responder, fetchFn } = {}) {
  const cliente = new ClienteFalso(
    responder || (() => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '**Resposta** curta.' }] })),
  );
  const logs = [];
  const fetchChamadas = [];
  const fetchPadrao = async (url, opcoes) => {
    fetchChamadas.push({ url, opcoes });
    return { status: 201, json: async () => ({ number: 7, html_url: 'https://github.com/dono/meu-repo/issues/7' }) };
  };
  const handlers = criarHandlers({
    config: CONFIG,
    obterCliente: () => cliente,
    fetchFn: fetchFn || fetchPadrao,
    log: (msg) => logs.push(msg),
    agora: () => new Date('2026-11-14T15:30:00.000Z'),
  });
  return { handlers, cliente, logs, fetchChamadas };
}

function entrada({ userId = DONO, tipo = 'IntentRequest', intent, slots = {}, sessao = {} }) {
  let atributos = { ...sessao };
  const resposta = {};
  const slotsAlexa = {};
  for (const [nome, value] of Object.entries(slots)) slotsAlexa[nome] = { name: nome, value };
  const builder = {
    speak(t) { resposta.fala = t; return builder; },
    reprompt(t) { resposta.reprompt = t; return builder; },
    withShouldEndSession(v) { resposta.encerra = v; return builder; },
    getResponse() { return resposta; },
  };
  return {
    handlerInput: {
      requestEnvelope: {
        session: { user: { userId } },
        context: {
          System: {
            user: { userId },
          },
        },
        request: { type: tipo, ...(intent ? { intent: { name: intent, slots: slotsAlexa } } : {}) },
      },
      attributesManager: {
        getSessionAttributes: () => atributos,
        setSessionAttributes: (a) => { atributos = a; },
      },
      responseBuilder: builder,
    },
    atributos: () => atributos,
  };
}

async function despachar(handlers, handlerInput) {
  for (const h of handlers.requestHandlers) {
    if (await h.canHandle(handlerInput)) return h.handle(handlerInput);
  }
  throw new Error('nenhum handler atendeu');
}

describe('costura da skill', () => {
  it('userId fora da lista: recusa falada, userId no log e nenhuma chamada à API', async () => {
    const { handlers, cliente, logs, fetchChamadas } = montar();
    const intrusa = 'amzn1.ask.account.INTRUSO';
    const { handlerInput } = entrada({ userId: intrusa, intent: 'PerguntaIntent', slots: { pergunta: 'oi' } });
    const r = await despachar(handlers, handlerInput);
    assert.match(r.fala, /não está liberada/);
    assert.equal(cliente.chamadas.length, 0);
    assert.equal(fetchChamadas.length, 0);
    assert.ok(logs.some((l) => l.includes(intrusa)), logs.join('\n'));
    assert.ok(logs.every((l) => !l.includes('SEGREDO')));
  });

  it('pergunta: fala limpa, sessão aberta sem reprompt e histórico salvo', async () => {
    const { handlers, cliente } = montar();
    const { handlerInput, atributos } = entrada({ intent: 'PerguntaIntent', slots: { pergunta: 'quanto é dois mais dois' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.fala, 'Resposta curta.');
    assert.equal(r.reprompt, undefined);
    assert.equal(r.encerra, false);
    assert.equal(cliente.chamadas.length, 1);
    assert.deepEqual(atributos().historico, [
      { role: 'user', content: 'quanto é dois mais dois' },
      { role: 'assistant', content: 'Resposta curta.' },
    ]);
  });

  it('pergunta que estoura o tempo: desculpa curta e a sessão continua aberta', async () => {
    const { handlers } = montar({
      responder: () => {
        throw new TempoEsgotadoFalso('Request timed out.');
      },
    });
    const historico = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }];
    const { handlerInput, atributos } = entrada({ intent: 'PerguntaIntent', slots: { pergunta: 'x' }, sessao: { historico } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.fala, FALA_TEMPO_ESGOTADO);
    assert.equal(r.encerra, false);
    assert.deepEqual(atributos().historico, historico);
  });

  it('erro da API: log conclusivo sem segredo e sessão aberta', async () => {
    const { handlers, logs } = montar({
      responder: () => {
        const erro = new Error('Overloaded');
        erro.status = 529;
        throw erro;
      },
    });
    const { handlerInput } = entrada({ intent: 'PerguntaIntent', slots: { pergunta: 'x' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.encerra, false);
    assert.ok(logs.some((l) => l.includes('PerguntaIntent') && l.includes('529') && l.includes('Overloaded')), logs.join('\n'));
    assert.ok(logs.every((l) => !l.includes('SEGREDO')));
  });

  it('"sim" sem tarefa pendente não cria issue: vai ao Claude como resposta', async () => {
    const { handlers, fetchChamadas, cliente } = montar();
    const { handlerInput } = entrada({ intent: 'AMAZON.YesIntent' });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 1);
    assert.equal(ultimaFala(cliente), 'sim');
    assert.equal(fetchChamadas.length, 0);
    assert.equal(r.encerra, false);
  });

  it('tarefa pede confirmação e o "sim" cria a issue uma vez só, já com a etiqueta ia-tarefa', async () => {
    const { handlers, fetchChamadas } = montar({ responder: PROPOE_TAREFA() });
    const passo1 = entrada({ intent: 'TarefaIntent', slots: { descricao: 'corrige o bug do relatório' } });
    const r1 = await despachar(handlers, passo1.handlerInput);
    assert.match(r1.fala, /corrige o bug do relatório/);
    assert.match(r1.fala, /Confirma/);
    assert.equal(fetchChamadas.length, 0);

    const passo2 = entrada({ intent: 'AMAZON.YesIntent', sessao: passo1.atributos() });
    const r2 = await despachar(handlers, passo2.handlerInput);
    assert.equal(fetchChamadas.length, 1);
    assert.match(r2.fala, /7/);
    const enviada = JSON.parse(fetchChamadas[0].opcoes.body);
    assert.equal(enviada.title, '[voz] corrige o bug do relatório');
    assert.deepEqual(enviada.labels, ['ia-tarefa']);

    const passo3 = entrada({ intent: 'AMAZON.YesIntent', sessao: passo2.atributos() });
    await despachar(handlers, passo3.handlerInput);
    assert.equal(fetchChamadas.length, 1);
  });

  it('pendência com a issue já montada se confirma sem quebrar', async () => {
    const { handlers, fetchChamadas } = montar();
    const tarefa = { title: '[voz] x', body: 'corpo antigo', labels: ['ia-tarefa'] };
    const sessao = { historico: [{ role: 'user', content: 'x' }], pendente: { tarefa } };
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao });
    await despachar(handlers, sim.handlerInput);
    assert.equal(fetchChamadas.length, 1);
    assert.deepEqual(JSON.parse(fetchChamadas[0].opcoes.body), tarefa);
  });

  it('no turno do "Confirma?" a sessão guarda só título e resumo: a conversa não viaja duas vezes', async () => {
    const { handlers } = montar({
      responder: roteiro(texto('O relatório fecha atrasado ou nunca fecha?'), proposta('Fechar o relatório', 'Fechar na hora.')),
    });
    const p1 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'o relatório está com um problema esquisito' } });
    await despachar(handlers, p1.handlerInput);
    const p2 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'nunca fecha' }, sessao: p1.atributos() });
    await despachar(handlers, p2.handlerInput);
    const gravada = p2.atributos();
    assert.deepEqual(gravada.pendente, { tarefa: { titulo: 'Fechar o relatório', resumo: 'Fechar na hora' } });
    assert.equal(JSON.stringify(gravada).split('problema esquisito').length - 1, 1, JSON.stringify(gravada));
  });

  it('sessão cheia (19 trocas de 140/600 caracteres) + proposta: a resposta da Alexa fica abaixo de 20000 bytes', async () => {
    const frase = 'A configuração da opção é ótima, não há ação pública aqui. ';
    const textoDe = (n) => `${frase.repeat(Math.ceil(n / frase.length)).slice(0, n - 1).trim()}.`;
    const respostas = [];
    for (let i = 0; i < 19; i++) respostas.push(texto(textoDe(600)));
    respostas.push(proposta(textoDe(60), textoDe(200)));
    const { handlers } = montar({ responder: roteiro(...respostas) });
    let sessao = {};
    let r;
    for (let i = 0; i < 20; i++) {
      const passo = entrada({ intent: 'FalaLivreIntent', slots: { texto: textoDe(140) }, sessao });
      r = await despachar(handlers, passo.handlerInput);
      sessao = passo.atributos();
    }
    assert.match(r.fala, /Confirma\?$/);
    assert.ok(sessao.pendente);
    const envelope = { version: '1.0', sessionAttributes: sessao, response: r };
    const bytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
    assert.ok(bytes < 20000, `resposta com ${bytes} bytes`);
  });

  it('pergunta é liberada só pelo userId da conta', async () => {
    const { handlers, cliente } = montar();
    const { handlerInput } = entrada({ intent: 'PerguntaIntent', slots: { pergunta: 'que horas são em Tóquio' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 1);
    assert.equal(r.encerra, false);
  });

  it('"não" descarta a tarefa pendente', async () => {
    const { handlers, fetchChamadas } = montar({ responder: PROPOE_TAREFA() });
    const passo1 = entrada({ intent: 'TarefaIntent', slots: { descricao: 'corrige o bug do relatório' } });
    await despachar(handlers, passo1.handlerInput);
    const passo2 = entrada({ intent: 'AMAZON.NoIntent', sessao: passo1.atributos() });
    const r = await despachar(handlers, passo2.handlerInput);
    assert.match(r.fala, /descartei/);
    assert.equal(r.encerra, false, '"não" com tarefa pendente descarta, não encerra a sessão');
    assert.equal(fetchChamadas.length, 0);
    assert.equal('pendente' in passo2.atributos(), false);
  });

  it('falha do GitHub: log conclusivo sem token e fala de erro', async () => {
    const { handlers, logs } = montar({
      responder: PROPOE_TAREFA(),
      fetchFn: async () => ({ status: 401, json: async () => ({ message: 'Bad credentials' }) }),
    });
    const passo1 = entrada({ intent: 'TarefaIntent', slots: { descricao: 'corrige o bug do relatório' } });
    await despachar(handlers, passo1.handlerInput);
    const passo2 = entrada({ intent: 'AMAZON.YesIntent', sessao: passo1.atributos() });
    const r = await despachar(handlers, passo2.handlerInput);
    assert.match(r.fala, /Não consegui criar a tarefa/);
    assert.ok(logs.some((l) => l.includes('401') && l.includes('Bad credentials')), logs.join('\n'));
    assert.ok(logs.every((l) => !l.includes('SEGREDO')));
  });

  it('parar encerra a sessão', async () => {
    const { handlers } = montar();
    const { handlerInput } = entrada({ intent: 'AMAZON.StopIntent' });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.encerra, true);
  });
});

async function pendurarTarefa(handlers, descricao = 'corrige o bug do relatório') {
  const passo = entrada({ intent: 'TarefaIntent', slots: { descricao } });
  const resposta = await despachar(handlers, passo.handlerInput);
  return { resposta, sessao: passo.atributos() };
}

describe('pendência só sobrevive a sim/não (revisão, achado 1)', () => {
  it('enquanto há pendência, o reprompt é o da confirmação', async () => {
    const { handlers } = montar({ responder: PROPOE_TAREFA() });
    const { resposta } = await pendurarTarefa(handlers);
    assert.equal(resposta.reprompt, REPROMPT_CONFIRMACAO);
  });

  it('o reprompt da confirmação vence até a pergunta que veio junto da proposta', async () => {
    const { handlers } = montar({
      responder: roteiro(proposta('corrige o bug do relatório', 'Fechar na hora.', [{ type: 'text', text: 'Posso propor?' }])),
    });
    const { resposta } = await pendurarTarefa(handlers);
    assert.equal(resposta.reprompt, REPROMPT_CONFIRMACAO);
  });

  const desvios = [
    ['AMAZON.HelpIntent', {}],
    ['AMAZON.FallbackIntent', {}],
    ['TarefaIntent sem descrição', { intent: 'TarefaIntent', slots: {} }],
    ['PerguntaIntent', { intent: 'PerguntaIntent', slots: { pergunta: 'oi' } }],
  ];
  for (const [nome, extra] of desvios) {
    it(`${nome} depois de pendurar apaga a pendência e o "sim" seguinte não faz POST`, async () => {
      const { handlers, fetchChamadas, cliente } = montar({ responder: PROPOE_TAREFA() });
      const { sessao } = await pendurarTarefa(handlers);
      const desvio = entrada({ intent: extra.intent || nome, slots: extra.slots, sessao });
      const rDesvio = await despachar(handlers, desvio.handlerInput);
      assert.equal('pendente' in desvio.atributos(), false, 'pendência sobreviveu');
      assert.notEqual(rDesvio.reprompt, REPROMPT_CONFIRMACAO);

      const sim = entrada({ intent: 'AMAZON.YesIntent', sessao: desvio.atributos() });
      await despachar(handlers, sim.handlerInput);
      assert.equal(fetchChamadas.length, 0, 'o "sim" criou issue depois do desvio');
      assert.equal(ultimaFala(cliente), 'sim', 'sem pendência, o "sim" vai ao Claude como resposta');
    });
  }

  it('erro inesperado também apaga a pendência', async () => {
    const { handlers } = montar({ responder: PROPOE_TAREFA() });
    const { sessao } = await pendurarTarefa(handlers);
    const quebrado = entrada({ intent: 'AMAZON.HelpIntent', sessao });
    handlers.errorHandler.handle(quebrado.handlerInput, new Error('boom'));
    assert.equal('pendente' in quebrado.atributos(), false);
  });
});

describe('o resumo lido é o resumo gravado na issue (invariante novo, troca o "eco = transcrição")', () => {
  it('resumo longo é cortado antes de pendurar e a issue grava o mesmo texto que foi lido', async () => {
    const longo = 'O relatório tem de fechar sozinho quando acaba o tempo & avisar o vencedor no grupo. '.repeat(4).trim();
    assert.ok(longo.length > 200, String(longo.length));
    const { handlers, fetchChamadas } = montar({ responder: roteiro(proposta('Fechar o relatório no tempo', longo)) });
    const { resposta, sessao } = await pendurarTarefa(handlers);
    const m = /^Vou criar a tarefa: (.+?)\. (.+)\. Confirma\?$/.exec(resposta.fala);
    assert.ok(m, resposta.fala);
    const [, tituloLido, resumoLido] = m;
    assert.ok(resumoLido.length <= 200, String(resumoLido.length));
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao });
    await despachar(handlers, sim.handlerInput);
    const enviada = JSON.parse(fetchChamadas[0].opcoes.body);
    assert.equal(enviada.title, `[voz] ${tituloLido}`);
    assert.equal(enviada.body.split('## Resumo\n\n')[1].split('\n')[0], resumoLido);
  });
});

describe('fala livre (FalaLivreIntent)', () => {
  it('pergunta livre: vai ao Claude com a ferramenta, fala limpa e nada pendurado', async () => {
    const { handlers, cliente } = montar({ responder: roteiro(texto('Uns **40 anos** na natureza.')) });
    const { handlerInput, atributos } = entrada({
      intent: 'FalaLivreIntent',
      slots: { texto: 'quanto vive um hipopótamo' },
    });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 1);
    assert.equal(ultimaFala(cliente), 'quanto vive um hipopótamo');
    assert.equal(cliente.chamadas[0].tools[0].name, 'propor_tarefa');
    assert.equal(r.fala, 'Uns 40 anos na natureza.');
    assert.equal(r.reprompt, undefined);
    assert.equal(r.encerra, false);
    assert.equal('pendente' in atributos(), false);
  });

  it('esclarecimento: reprompt repete a pergunta; a resposta volta ao Claude; a proposta pede confirmação e o "sim" cria a issue com a conversa literal', async () => {
    const { handlers, cliente, fetchChamadas } = montar({
      responder: roteiro(
        texto('Entendi. O relatório fecha atrasado ou nunca fecha?'),
        proposta('Fechar o relatório no fim do tempo', 'O relatório tem de fechar sozinho quando o tempo acaba.'),
      ),
    });
    const p1 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'o relatório está com problema' } });
    const r1 = await despachar(handlers, p1.handlerInput);
    assert.equal(r1.fala, 'Entendi. O relatório fecha atrasado ou nunca fecha?');
    assert.equal(r1.reprompt, 'O relatório fecha atrasado ou nunca fecha?');
    assert.equal('pendente' in p1.atributos(), false);

    const p2 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'nunca fecha' }, sessao: p1.atributos() });
    const r2 = await despachar(handlers, p2.handlerInput);
    assert.deepEqual(cliente.chamadas[1].messages, [
      { role: 'user', content: 'o relatório está com problema' },
      { role: 'assistant', content: 'Entendi. O relatório fecha atrasado ou nunca fecha?' },
      { role: 'user', content: 'nunca fecha' },
    ]);
    assert.equal(
      r2.fala,
      'Vou criar a tarefa: Fechar o relatório no fim do tempo. O relatório tem de fechar sozinho quando o tempo acaba. Confirma?',
    );
    assert.equal(r2.reprompt, REPROMPT_CONFIRMACAO);
    assert.ok(p2.atributos().pendente);
    assert.equal(fetchChamadas.length, 0);

    const p3 = entrada({ intent: 'AMAZON.YesIntent', sessao: p2.atributos() });
    await despachar(handlers, p3.handlerInput);
    assert.equal(fetchChamadas.length, 1);
    const enviada = JSON.parse(fetchChamadas[0].opcoes.body);
    assert.equal(enviada.title, '[voz] Fechar o relatório no fim do tempo');
    assert.deepEqual(enviada.labels, ['ia-tarefa']);
    assert.equal(enviada.body.split('## Resumo\n\n')[1].split('\n')[0], 'O relatório tem de fechar sozinho quando o tempo acaba');
    assert.match(enviada.body, /em 2026-11-14T15:30:00\.000Z/);
    const conversa = enviada.body.split('## Conversa\n\n')[1];
    assert.match(conversa, /- Dono: o relatório está com problema/);
    assert.match(conversa, /- Cleiton: Entendi\. O relatório fecha atrasado ou nunca fecha\?/);
    assert.match(conversa, /- Dono: nunca fecha/);
  });

  it('"sim" depois de uma pergunta de esclarecimento (sem proposta) vai ao Claude e não cria nada', async () => {
    const { handlers, cliente, fetchChamadas } = montar({ responder: roteiro(texto('Quer que apareça no perfil?')) });
    const p1 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'quero exportar um relatório' } });
    await despachar(handlers, p1.handlerInput);
    const p2 = entrada({ intent: 'AMAZON.YesIntent', sessao: p1.atributos() });
    const r2 = await despachar(handlers, p2.handlerInput);
    assert.equal(fetchChamadas.length, 0);
    assert.equal(cliente.chamadas.length, 2);
    assert.deepEqual(cliente.chamadas[1].messages.slice(-2), [
      { role: 'assistant', content: 'Quer que apareça no perfil?' },
      { role: 'user', content: 'sim' },
    ]);
    assert.equal(r2.encerra, false);
  });

  it('"não" sem pendência encerra a sessão com despedida curta de "chefe", sem chamar o Claude', async () => {
    const { handlers, cliente } = montar();
    const { handlerInput } = entrada({ intent: 'AMAZON.NoIntent', sessao: { historico: [{ role: 'user', content: 'oi' }, { role: 'assistant', content: 'Às ordens.' }] } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.encerra, true);
    assert.match(r.fala, /chefe/);
    assert.equal(r.reprompt, undefined);
    assert.equal(cliente.chamadas.length, 0);
  });

  it('"não" como resposta a uma pergunta do Cleiton vai ao Claude e a sessão segue aberta', async () => {
    const { handlers, cliente } = montar({ responder: roteiro(texto('Então fica no grupo, certo?')) });
    const historico = [
      { role: 'user', content: 'quero exportar o relatório em PDF' },
      { role: 'assistant', content: 'Entendi. Quer que apareça no perfil?' },
    ];
    const { handlerInput } = entrada({ intent: 'AMAZON.NoIntent', sessao: { historico } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 1);
    assert.equal(ultimaFala(cliente), 'não');
    assert.equal(r.encerra, false);
  });

  it('"não" depois de uma afirmação do Cleiton fecha a sessão sem chamar o Claude', async () => {
    const { handlers, cliente } = montar();
    const historico = [
      { role: 'user', content: 'quanto vive um hipopótamo' },
      { role: 'assistant', content: 'Uns 40 anos na natureza.' },
    ];
    const { handlerInput } = entrada({ intent: 'AMAZON.NoIntent', sessao: { historico } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 0);
    assert.equal(r.encerra, true);
    assert.match(r.fala, /chefe/);
  });

  it('"não" logo depois de um desfecho ("Tarefa criada") fecha a sessão, mesmo com pergunta antes dele', async () => {
    const { handlers, cliente } = montar();
    const historico = [
      { role: 'user', content: 'corrige o relatório' },
      { role: 'assistant', content: 'Fecha atrasado ou nunca fecha?' },
      { role: 'user', content: 'sim' },
      { role: 'assistant', content: 'Tarefa criada: número 7.', desfecho: true },
    ];
    const { handlerInput } = entrada({ intent: 'AMAZON.NoIntent', sessao: { historico } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 0);
    assert.equal(r.encerra, true);
  });

  it('Claude chama encerrar_conversa: fala a despedida e encerra a sessão', async () => {
    const { handlers } = montar({
      responder: roteiro({
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'toolu_9', name: 'encerrar_conversa', input: { despedida: 'Por nada, chefe. Até a próxima.' } }],
      }),
    });
    const { handlerInput } = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'valeu, era só isso' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.encerra, true);
    assert.equal(r.fala, 'Por nada, chefe. Até a próxima.');
    assert.equal(r.reprompt, undefined);
  });

  it('proposta e encerrar_conversa juntas: pendura a tarefa e a sessão fica aberta para o "sim"', async () => {
    const { handlers } = montar({
      responder: roteiro({
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'toolu_9', name: 'encerrar_conversa', input: { despedida: 'Até mais, chefe.' } },
          { type: 'tool_use', id: 'toolu_1', name: 'propor_tarefa', input: { titulo: 'Arrumar o filtro', resumo: 'Aplicar o desconto.' } },
        ],
      }),
    });
    const { handlerInput, atributos } = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'arruma o filtro e pode ir' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.encerra, false);
    assert.match(r.fala, /Confirma\?$/);
    assert.equal(r.reprompt, REPROMPT_CONFIRMACAO);
    assert.ok(atributos().pendente);
  });

  it('a fala vai ao Claude com as duas ferramentas e o prompt de sempre', async () => {
    const { handlers, cliente } = montar();
    const { handlerInput } = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'que horas são em Tóquio' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 1);
    assert.ok(cliente.chamadas[0].system.startsWith(SISTEMA), cliente.chamadas[0].system);
    assert.match(cliente.chamadas[0].system, /14 de novembro de 2026/);
    assert.deepEqual(cliente.chamadas[0].tools.map((t) => t.name), ['propor_tarefa', 'encerrar_conversa']);
    assert.equal(r.encerra, false);
  });

  it('TarefaIntent ("tarefa …") marca que o dono quer tarefa', async () => {
    const { handlers, cliente } = montar({ responder: roteiro(texto('Em qual tela?')) });
    const { handlerInput } = entrada({ intent: 'TarefaIntent', slots: { descricao: 'arruma o filtro' } });
    await despachar(handlers, handlerInput);
    assert.equal(ultimaFala(cliente), 'arruma o filtro');
    assert.match(cliente.chamadas[0].system, /pedido de implementação/);
    assert.notEqual(cliente.chamadas[0].system, SISTEMA);
  });

  it('turno que estoura o tempo: desculpa, sessão aberta e conversa preservada', async () => {
    const { handlers } = montar({
      responder: () => {
        throw new TempoEsgotadoFalso('Request timed out.');
      },
    });
    const historico = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b?' }];
    const { handlerInput, atributos } = entrada({
      intent: 'FalaLivreIntent',
      slots: { texto: 'no perfil' },
      sessao: { historico },
    });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.fala, FALA_TEMPO_ESGOTADO);
    assert.equal(r.encerra, false);
    assert.deepEqual(atributos().historico, historico);
  });

  it('fala nova com tarefa pendente apaga a pendência e o "sim" seguinte não faz POST', async () => {
    const { handlers, fetchChamadas } = montar({ responder: PROPOE_TAREFA() });
    const { sessao } = await pendurarTarefa(handlers);
    const nova = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'na verdade esquece' }, sessao });
    await despachar(handlers, nova.handlerInput);
    assert.equal('pendente' in nova.atributos(), false);
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao: nova.atributos() });
    await despachar(handlers, sim.handlerInput);
    assert.equal(fetchChamadas.length, 0);
  });

  it('slot vazio: pede para repetir sem chamar o Claude', async () => {
    const { handlers, cliente } = montar();
    const { handlerInput } = entrada({ intent: 'FalaLivreIntent', slots: {} });
    const r = await despachar(handlers, handlerInput);
    assert.equal(cliente.chamadas.length, 0);
    assert.match(r.fala, /repet/i);
    assert.equal(r.encerra, false);
  });
});

describe('a "## Conversa" da issue leva a conversa desde o último desfecho', () => {
  function conversaDa(fetchChamadas) {
    return JSON.parse(fetchChamadas[0].opcoes.body).body.split('## Conversa\n\n')[1];
  }

  it('a fala entra na issue e chega ao Claude sem marca', async () => {
    const { handlers, cliente, fetchChamadas } = montar({
      responder: roteiro(
        texto('Qual compra, chefe?'),
        proposta('Ajustar a compra da fila', 'Ajustar a validação da compra na fila.'),
      ),
    });
    const outra = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'a checagem do contador da compra está errada' } });
    await despachar(handlers, outra.handlerInput);
    const dono = entrada({
      intent: 'FalaLivreIntent',
      slots: { texto: 'a da fila' },
      sessao: outra.atributos(),
    });
    await despachar(handlers, dono.handlerInput);
    assert.equal(cliente.chamadas[1].messages[0].content, 'a checagem do contador da compra está errada');
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao: dono.atributos() });
    await despachar(handlers, sim.handlerInput);
    const conversa = conversaDa(fetchChamadas);
    assert.match(conversa, /^- Dono: a checagem do contador da compra está errada$/m);
    assert.match(conversa, /^- Cleiton: Qual compra, chefe\?$/m);
    assert.match(conversa, /^- Dono: a da fila$/m);
  });

  it('proposta recusada com "não" não vai na issue seguinte, e o Claude sabe que foi descartada', async () => {
    const { handlers, cliente, fetchChamadas } = montar({
      responder: roteiro(
        proposta('Zerar contador de todos', 'Zerar o contador de todos os usuários.'),
        proposta('Exportar relatório em PDF', 'Adicionar a exportação do relatório em PDF.'),
      ),
    });
    const p1 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'zera o contador de todo mundo' } });
    await despachar(handlers, p1.handlerInput);
    const nao = entrada({ intent: 'AMAZON.NoIntent', sessao: p1.atributos() });
    await despachar(handlers, nao.handlerInput);
    const p2 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'adiciona exportação de relatório' }, sessao: nao.atributos() });
    await despachar(handlers, p2.handlerInput);
    assert.ok(
      cliente.chamadas[1].messages.some((m) => m.role === 'assistant' && /Tarefa descartada/.test(m.content)),
      JSON.stringify(cliente.chamadas[1].messages),
    );
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao: p2.atributos() });
    await despachar(handlers, sim.handlerInput);
    const conversa = conversaDa(fetchChamadas);
    assert.ok(!/contador/i.test(conversa), conversa);
    assert.match(conversa, /- Dono: adiciona exportação de relatório/);
  });

  it('tarefa já criada fica registrada como desfecho e não volta na próxima issue', async () => {
    const { handlers, fetchChamadas } = montar({
      responder: roteiro(
        proposta('Corrigir o relatório', 'Fechar o relatório na hora.'),
        proposta('Arrumar o filtro', 'O filtro tem de aplicar o valor.'),
      ),
    });
    const p1 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'corrige o relatório' } });
    await despachar(handlers, p1.handlerInput);
    const sim1 = entrada({ intent: 'AMAZON.YesIntent', sessao: p1.atributos() });
    await despachar(handlers, sim1.handlerInput);
    assert.ok(
      sim1.atributos().historico.some((m) => m.desfecho && /Tarefa criada: número 7/.test(m.content)),
      JSON.stringify(sim1.atributos().historico),
    );
    const p2 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'arruma o filtro' }, sessao: sim1.atributos() });
    await despachar(handlers, p2.handlerInput);
    const sim2 = entrada({ intent: 'AMAZON.YesIntent', sessao: p2.atributos() });
    await despachar(handlers, sim2.handlerInput);
    const corpo2 = JSON.parse(fetchChamadas[1].opcoes.body).body.split('## Conversa\n\n')[1];
    assert.ok(!/relatório/.test(corpo2), corpo2);
    assert.match(corpo2, /- Dono: arruma o filtro/);
  });

  it('pendência apagada por outra fala vira desfecho no histórico e sai da issue seguinte', async () => {
    const { handlers, fetchChamadas } = montar({
      responder: roteiro(
        proposta('Zerar contador de todos', 'Zerar o contador de todos os usuários.'),
        proposta('Exportar relatório em PDF', 'Adicionar a exportação do relatório em PDF.'),
      ),
    });
    const p1 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'zera o contador de todo mundo' } });
    await despachar(handlers, p1.handlerInput);
    const p2 = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'esquece, quero exportar relatório' }, sessao: p1.atributos() });
    await despachar(handlers, p2.handlerInput);
    assert.ok(p2.atributos().historico.some((m) => m.desfecho && /Tarefa descartada/.test(m.content)));
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao: p2.atributos() });
    await despachar(handlers, sim.handlerInput);
    const conversa = conversaDa(fetchChamadas);
    assert.ok(!/contador/i.test(conversa), conversa);
  });
});

describe('sessão contínua: fala sem roteiro de palavras de abertura', () => {
  it('abertura curta com "chefe", sem ensinar "pergunta" nem "tarefa"', async () => {
    const { handlers } = montar();
    const { handlerInput } = entrada({ tipo: 'LaunchRequest' });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.fala, 'Às ordens, chefe.');
    assert.equal(r.encerra, false);
    assert.ok(!/pergunta|tarefa/i.test(`${r.fala} ${r.reprompt}`), `${r.fala} | ${r.reprompt}`);
  });

  it('ajuda explica que é só falar, sem "comece com"', async () => {
    const { handlers } = montar();
    const { handlerInput } = entrada({ intent: 'AMAZON.HelpIntent' });
    const r = await despachar(handlers, handlerInput);
    assert.ok(!/comece com/i.test(r.fala), r.fala);
    assert.match(r.fala, /fal/i);
    assert.match(r.fala, /sim/);
  });

  it('não entendi (Fallback) não manda começar com "pergunta"/"tarefa"', async () => {
    const { handlers } = montar();
    const { handlerInput } = entrada({ intent: 'AMAZON.FallbackIntent' });
    const r = await despachar(handlers, handlerInput);
    assert.ok(!/comece com/i.test(r.fala), r.fala);
    assert.equal(r.encerra, false);
  });

  it('resposta sem pendência não tem reprompt e não encerra', async () => {
    const { handlers } = montar({ responder: roteiro(texto('Paris é a capital da França.')) });
    const { handlerInput } = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'capital da França' } });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.fala, 'Paris é a capital da França.');
    assert.equal(r.reprompt, undefined);
    assert.equal(r.encerra, false);
    assert.equal(indice.REPROMPT, undefined, 'o "Algo mais, chefe?" saiu');
  });

  it('parar se despede com "Até mais, chefe."', async () => {
    const { handlers } = montar();
    const { handlerInput } = entrada({ intent: 'AMAZON.StopIntent' });
    const r = await despachar(handlers, handlerInput);
    assert.equal(r.fala, 'Até mais, chefe.');
    assert.equal(r.encerra, true);
  });
});

describe('criação incerta não vira "não consegui" (revisão, achado 3)', () => {
  it('201 sem corpo legível: confirma a criação sem número', async () => {
    const { handlers } = montar({
      responder: PROPOE_TAREFA(),
      fetchFn: async () => ({
        status: 201,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
      }),
    });
    const { sessao } = await pendurarTarefa(handlers);
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao });
    const r = await despachar(handlers, sim.handlerInput);
    assert.match(r.fala, /^Pronto, criei a tarefa\./);
    assert.ok(!/undefined/.test(r.fala), r.fala);
  });

  it('tempo esgotado depois do POST: avisa que pode ter sido criada e loga isso', async () => {
    const { handlers, logs } = montar({
      responder: PROPOE_TAREFA(),
      fetchFn: async () => {
        throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
      },
    });
    const { sessao } = await pendurarTarefa(handlers);
    const sim = entrada({ intent: 'AMAZON.YesIntent', sessao });
    const r = await despachar(handlers, sim.handlerInput);
    assert.match(r.fala, /pode ter sido criada/);
    assert.match(r.fala, /confira no GitHub antes de repetir/);
    assert.ok(!/Não consegui/.test(r.fala), r.fala);
    assert.ok(
      logs.some((l) => l.includes('pode ter sido criada') && l.includes('TimeoutError')),
      logs.join('\n'),
    );
  });
});

describe('pedido fora de sessão (14/11: o tratador de erro quebrava e a Alexa dizia "continua dando erro")', () => {
  function semSessao({ tipo = 'IntentRequest', intent } = {}) {
    const { handlerInput } = entrada({ tipo, intent });
    delete handlerInput.requestEnvelope.session;
    const erroSdk = () => { throw new Error('Cannot get SessionAttributes from out of session request!'); };
    handlerInput.attributesManager = { getSessionAttributes: erroSdk, setSessionAttributes: erroSdk };
    return handlerInput;
  }

  it('o tratador de erro geral responde sem lançar, mesmo sem sessão', async () => {
    const { handlers } = montar();
    const hi = semSessao();
    let r;
    await assert.doesNotReject(async () => { r = await handlers.errorHandler.handle(hi, new Error('boom')); });
    assert.equal(typeof r.fala, 'string');
    assert.ok(r.fala.length > 0);
  });

  it('nenhum handler que atende o pedido lança só por faltar sessão', async () => {
    const { handlers } = montar();
    for (const intent of ['AMAZON.HelpIntent', 'AMAZON.FallbackIntent', 'AMAZON.StopIntent']) {
      const hi = semSessao({ intent });
      const h = handlers.requestHandlers.find((x) => x.canHandle(hi));
      assert.ok(h, `nenhum handler para ${intent}`);
      await assert.doesNotReject(async () => h.handle(hi), intent);
    }
  });
});


describe('confirmação falada (a Alexa só manda AMAZON.YesIntent quando entende "sim")', () => {
  async function comPendencia() {
    const montagem = montar({ responder: PROPOE_TAREFA() });
    const { sessao } = await pendurarTarefa(montagem.handlers);
    return { ...montagem, sessao };
  }

  async function falar(handlers, texto, sessao) {
    const passo = entrada({ intent: 'FalaLivreIntent', slots: { texto }, sessao });
    const resposta = await despachar(handlers, passo.handlerInput);
    return { resposta, atributos: passo.atributos() };
  }

  it('"pode" e "manda bala" criam a issue uma vez, sem ir ao Claude', async () => {
    for (const frase of ['pode', 'Pode, chefe.', 'manda bala', 'pode sim, manda']) {
      const { handlers, cliente, fetchChamadas, sessao } = await comPendencia();
      const chamadasAntes = cliente.chamadas.length;
      const { resposta, atributos } = await falar(handlers, frase, sessao);
      assert.equal(fetchChamadas.length, 1, frase);
      assert.match(resposta.fala, /criei a tarefa número 7/, frase);
      assert.equal(cliente.chamadas.length, chamadasAntes, `${frase}: não pode ir ao Claude`);
      assert.equal('pendente' in atributos, false, frase);
    }
  });

  it('"cancela tudo" e "nem pensar" descartam a tarefa sem ir ao Claude', async () => {
    for (const frase of ['cancela tudo', 'nem pensar', 'negativo']) {
      const { handlers, cliente, fetchChamadas, sessao } = await comPendencia();
      const chamadasAntes = cliente.chamadas.length;
      const { resposta, atributos } = await falar(handlers, frase, sessao);
      assert.match(resposta.fala, /descartei a tarefa/, frase);
      assert.equal(fetchChamadas.length, 0, frase);
      assert.equal(cliente.chamadas.length, chamadasAntes, frase);
      assert.equal('pendente' in atributos, false, frase);
    }
  });

  it('pergunta nunca é sim: pede o sim de novo e MANTÉM a tarefa pendente', async () => {
    for (const frase of ['Que isso?', 'Tá certo isso?', 'isso mesmo?', 'por que pode?']) {
      const { handlers, fetchChamadas, sessao } = await comPendencia();
      const { resposta, atributos } = await falar(handlers, frase, sessao);
      if (resposta.fala === 'Posso criar a tarefa? Diga sim ou não.') {
        assert.ok(atributos.pendente, `${frase}: a pendência tem de continuar`);
      }
      assert.equal(fetchChamadas.length, 0, `${frase}: pergunta criou issue`);
    }
  });

  it('"ok, valeu meu querido" soa como sim sem estar na lista: pede o sim de novo e mantém a pendência', async () => {
    const { handlers, fetchChamadas, sessao } = await comPendencia();
    const { resposta, atributos } = await falar(handlers, 'ok, valeu meu querido', sessao);
    assert.equal(resposta.fala, REPROMPT_CONFIRMACAO);
    assert.ok(atributos.pendente);
    assert.equal(fetchChamadas.length, 0);
  });

  it('ajuste ("sim, mas só a primeira parte") vai ao Claude, descarta a pendência e não cria issue', async () => {
    const { handlers, cliente, fetchChamadas, sessao } = await comPendencia();
    const chamadasAntes = cliente.chamadas.length;
    const { atributos } = await falar(handlers, 'sim, mas só a primeira parte', sessao);
    assert.equal(cliente.chamadas.length, chamadasAntes + 1);
    assert.equal(fetchChamadas.length, 0);
    assert.equal('pendente' in atributos, false);
  });

  it('sem pendência, "pode" é fala comum e vai ao Claude', async () => {
    const { handlers, cliente, fetchChamadas } = montar();
    const passo = entrada({ intent: 'FalaLivreIntent', slots: { texto: 'pode' } });
    await despachar(handlers, passo.handlerInput);
    assert.equal(cliente.chamadas.length, 1);
    assert.equal(ultimaFala(cliente), 'pode');
    assert.equal(fetchChamadas.length, 0);
  });
});

describe('orçamento da fala (a Alexa espera ~8 s)', () => {
  it('o timeout da chamada ao Claude encolhe com o tempo já gasto desde a entrada do handler', async () => {
    let agoraMs = Date.parse('2026-11-14T15:30:00.000Z');
    const cliente = new ClienteFalso(() => texto('Ok.'));
    const handlers = criarHandlers({
      config: CONFIG,
      obterCliente: () => cliente,
      fetchFn: async () => ({ status: 201, json: async () => ({ number: 7 }) }),
      log: () => {},
      agora: () => new Date(agoraMs),
      inicioDaFala: () => agoraMs - 3000,
    });
    const passo = entrada({ intent: 'PerguntaIntent', slots: { pergunta: 'oi' } });
    await despachar(handlers, passo.handlerInput);
    assert.equal(cliente.opcoesDasChamadas[0].timeout, 3500);
    agoraMs += 1;
  });

  it('com o orçamento quase gasto, o timeout nunca cai abaixo de 1 s', async () => {
    const agoraMs = Date.parse('2026-11-14T15:30:00.000Z');
    const cliente = new ClienteFalso(() => texto('Ok.'));
    const handlers = criarHandlers({
      config: CONFIG,
      obterCliente: () => cliente,
      log: () => {},
      agora: () => new Date(agoraMs),
      inicioDaFala: () => agoraMs - 6900,
    });
    const passo = entrada({ intent: 'PerguntaIntent', slots: { pergunta: 'oi' } });
    await despachar(handlers, passo.handlerInput);
    assert.equal(cliente.opcoesDasChamadas[0].timeout, 1000);
  });
});