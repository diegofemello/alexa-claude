'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const claude = require('../claude');
const {
  conduzir,
  MODELO,
  FERRAMENTA_TAREFA,
  FERRAMENTA_ENCERRAR,
  FALA_TEMPO_ESGOTADO,
  FALA_RECUSA,
  FALA_VAZIA,
  FALA_DESPEDIDA,
} = claude;
const { SISTEMA } = require('../conversa');

const DONO = { querTarefa: false };

class TempoEsgotadoFalso extends Error {}

/** Dublê no formato do SDK: as classes de erro ficam estáticas no construtor do cliente. */
class ClienteFalso {
  constructor(responder) {
    this.chamadas = [];
    this.beta = {
      messages: {
        create: async (params) => {
          this.chamadas.push(params);
          return responder(params);
        },
      },
    };
  }
}
ClienteFalso.APIConnectionTimeoutError = TempoEsgotadoFalso;

function respostaTexto(texto) {
  return {
    stop_reason: 'end_turn',
    stop_details: null,
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: texto },
    ],
  };
}

function turnos(n) {
  const historico = [];
  for (let i = 1; i <= n; i++) {
    historico.push({ role: 'user', content: `pergunta ${i}` });
    historico.push({ role: 'assistant', content: `resposta ${i}` });
  }
  return historico;
}

function respostaFerramenta(input, { texto, stop_reason = 'tool_use' } = {}) {
  return {
    stop_reason,
    stop_details: null,
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      ...(texto ? [{ type: 'text', text: texto }] : []),
      { type: 'tool_use', id: 'toolu_1', name: 'propor_tarefa', input },
    ],
  };
}

function respostaEncerrar(despedida, extra = []) {
  return {
    stop_reason: 'tool_use',
    stop_details: null,
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      ...extra,
      { type: 'tool_use', id: 'toolu_9', name: 'encerrar_conversa', input: { despedida } },
    ],
  };
}

describe('conduzir: conversa (antes "perguntar"; mesmas garantias)', () => {
  it('chama o modelo padrão com esforço baixo, fallback de recusa, sem thinking e com a ferramenta propor_tarefa', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Paris é a capital.'));
    await conduzir(cliente, [], 'qual a capital da França', DONO);
    assert.equal(cliente.chamadas.length, 1);
    const params = cliente.chamadas[0];
    assert.equal(MODELO, 'claude-opus-5-5');
    assert.equal(params.model, 'claude-opus-5-5');
    assert.deepEqual(params.output_config, { effort: 'low' });
    assert.deepEqual(params.betas, ['server-side-fallback-2026-07-01']);
    assert.equal(params.fallbacks, 'default');
    assert.equal('thinking' in params, false);
    assert.ok(params.system.startsWith(SISTEMA), params.system);
    assert.deepEqual(params.messages, [{ role: 'user', content: 'qual a capital da França' }]);
    assert.deepEqual(params.tools, [FERRAMENTA_TAREFA, FERRAMENTA_ENCERRAR]);
    assert.deepEqual(params.tool_choice, { type: 'auto', disable_parallel_tool_use: false });
  });

  it('a ferramenta encerrar_conversa é estrita, só com a despedida obrigatória', () => {
    assert.equal(FERRAMENTA_ENCERRAR.name, 'encerrar_conversa');
    assert.equal(FERRAMENTA_ENCERRAR.strict, true);
    const schema = FERRAMENTA_ENCERRAR.input_schema;
    assert.equal(schema.type, 'object');
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ['despedida']);
    assert.deepEqual(Object.keys(schema.properties), ['despedida']);
    assert.equal(schema.properties.despedida.type, 'string');
    assert.match(FERRAMENTA_ENCERRAR.description, /chefe/);
  });

  it('"não", "nada" ou "só isso" a uma oferta genérica de ajuda encerra (revisão: laço residual)', () => {
    const d = FERRAMENTA_ENCERRAR.description;
    assert.match(d, /"não", "nada" ou "só isso"/);
    assert.match(d, /oferta genérica de ajuda/);
    assert.ok(!/quando ele só respondeu uma pergunta sua/.test(d), d);
  });

  it('o system enviado tem "chefe" e a data e hora de Brasília do `agora` recebido', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Ok.'));
    await conduzir(cliente, [], 'que dia é hoje', { agora: new Date('2026-11-14T23:30:00Z') });
    const system = cliente.chamadas[0].system;
    assert.match(system, /chefe/);
    assert.match(system, /14 de novembro de 2026/);
    assert.match(system, /20:30/);
    assert.match(system, /Brasília/);
  });

  it('a ferramenta propor_tarefa é estrita, com titulo e resumo obrigatórios e nada além', () => {
    assert.equal(FERRAMENTA_TAREFA.name, 'propor_tarefa');
    assert.equal(FERRAMENTA_TAREFA.strict, true);
    const schema = FERRAMENTA_TAREFA.input_schema;
    assert.equal(schema.type, 'object');
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual([...schema.required].sort(), ['resumo', 'titulo']);
    assert.deepEqual(Object.keys(schema.properties).sort(), ['resumo', 'titulo']);
    assert.equal(schema.properties.titulo.type, 'string');
    assert.equal(schema.properties.resumo.type, 'string');
  });

  it('devolve o texto e o histórico só com texto', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Paris é a capital.'));
    const r = await conduzir(cliente, turnos(1), 'e da Itália', DONO);
    assert.equal(r.texto, 'Paris é a capital.');
    assert.deepEqual(r.historico, [
      ...turnos(1),
      { role: 'user', content: 'e da Itália' },
      { role: 'assistant', content: 'Paris é a capital.' },
    ]);
  });

  it('manda a sessão inteira até 20 turnos ao modelo e guarda no máximo 20', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Ok.'));
    const r = await conduzir(cliente, turnos(25), 'mais uma', DONO);
    const enviadas = cliente.chamadas[0].messages;
    assert.equal(enviadas.length, 39);
    assert.deepEqual(enviadas[0], { role: 'user', content: 'pergunta 7' });
    assert.deepEqual(enviadas[enviadas.length - 1], { role: 'user', content: 'mais uma' });
    assert.equal(r.historico.length, 40);
    assert.equal(r.historico[0].role, 'user');

    const curto = new ClienteFalso(() => respostaTexto('Ok.'));
    await conduzir(curto, turnos(10), 'mais uma', DONO);
    assert.equal(curto.chamadas[0].messages.length, 21, 'com 10 turnos, nada da sessão fica de fora');
  });

  it('tempo esgotado vira fala de desculpa e o histórico fica intacto', async () => {
    const historico = turnos(2);
    const cliente = new ClienteFalso(() => {
      throw new TempoEsgotadoFalso('Request timed out.');
    });
    const r = await conduzir(cliente, historico, 'pergunta enorme', DONO);
    assert.match(r.texto, /Demorei demais/);
    assert.equal(r.texto, FALA_TEMPO_ESGOTADO);
    assert.deepEqual(r.historico, turnos(2));
  });

  it('recusa vira fala curta neutra e não entra no histórico', async () => {
    const historico = turnos(1);
    const cliente = new ClienteFalso(() => ({
      stop_reason: 'refusal',
      stop_details: { type: 'refusal', category: 'cyber', explanation: null },
      content: [{ type: 'text', text: 'trecho parcial' }],
    }));
    const r = await conduzir(cliente, historico, 'algo recusado', DONO);
    assert.equal(r.texto, FALA_RECUSA);
    assert.ok(!r.texto.includes('trecho parcial'));
    assert.ok(r.texto.length <= 80);
    assert.deepEqual(r.historico, turnos(1));
  });

  it('outro erro da API sobe para quem chamou registrar', async () => {
    const cliente = new ClienteFalso(() => {
      const erro = new Error('Overloaded');
      erro.status = 529;
      throw erro;
    });
    await assert.rejects(() => conduzir(cliente, [], 'oi', DONO), /Overloaded/);
  });
});

describe('conduzir: tarefa esclarecida', () => {
  it('pergunta de esclarecimento é só texto: sem proposta, e entra no histórico', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Em qual tela o total aparece errado?'));
    const r = await conduzir(cliente, [], 'o total está errado', DONO);
    assert.equal(r.texto, 'Em qual tela o total aparece errado?');
    assert.equal(r.proposta, undefined);
    assert.deepEqual(r.historico, [
      { role: 'user', content: 'o total está errado' },
      { role: 'assistant', content: 'Em qual tela o total aparece errado?' },
    ]);
  });

  it('propor_tarefa vira proposta; o histórico guarda a proposta como texto', async () => {
    const cliente = new ClienteFalso(() =>
      respostaFerramenta({ titulo: 'Corrigir o fechamento do relatório', resumo: 'O relatório tem de fechar na hora marcada.' }),
    );
    const r = await conduzir(cliente, turnos(1), 'corrige o relatório', DONO);
    assert.deepEqual(r.proposta, {
      titulo: 'Corrigir o fechamento do relatório',
      resumo: 'O relatório tem de fechar na hora marcada',
    });
    assert.equal(r.texto, undefined);
    assert.equal(r.motivo, undefined);
    assert.deepEqual(r.historico, [
      ...turnos(1),
      { role: 'user', content: 'corrige o relatório' },
      {
        role: 'assistant',
        content: 'Proposta de tarefa: Corrigir o fechamento do relatório — O relatório tem de fechar na hora marcada',
      },
    ]);
    assert.ok(r.historico.every((m) => typeof m.content === 'string'));
  });

  it('texto junto com propor_tarefa: vale só a proposta (a fala não lê os dois)', async () => {
    const cliente = new ClienteFalso(() =>
      respostaFerramenta(
        { titulo: 'Exportar relatório em PDF', resumo: 'Gerar o relatório em PDF na tela de relatórios.' },
        { texto: 'Beleza, vou propor a tarefa agora.' },
      ),
    );
    const r = await conduzir(cliente, [], 'quero exportar o relatório em PDF', DONO);
    assert.equal(r.texto, undefined);
    assert.equal(r.proposta.titulo, 'Exportar relatório em PDF');
    assert.ok(!r.historico.some((m) => m.content.includes('vou propor')), JSON.stringify(r.historico));
  });

  it('sem trava de voz: não há mais recusa "só para a voz do dono" nem opção podeTarefa', async () => {
    assert.equal('FALA_SO_DONO' in claude, false);
    const cliente = new ClienteFalso(() =>
      respostaFerramenta({ titulo: 'Corrigir o relatório', resumo: 'Fechar o relatório na hora.' }),
    );
    const r = await conduzir(cliente, [], 'corrige o relatório', { podeTarefa: false });
    assert.equal(r.proposta.titulo, 'Corrigir o relatório');
    assert.equal(r.motivo, undefined);
  });

  it('o prompt diz ao Claude quando a fala foi dita como tarefa, e nunca proíbe propor', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Ok.'));
    await conduzir(cliente, [], 'x', { querTarefa: false });
    await conduzir(cliente, [], 'x', { querTarefa: true });
    const [livre, tarefa] = cliente.chamadas.map((c) => c.system);
    assert.ok(livre.startsWith(SISTEMA), livre);
    assert.ok(!/dita como tarefa/.test(livre), livre);
    assert.match(tarefa, /dita como tarefa: trate-a como pedido de implementação/);
    for (const s of [livre, tarefa]) assert.ok(!/não chame propor_tarefa/.test(s), s);
  });

  it('o prompt manda esclarecer com até 3 perguntas curtas, uma por vez, sobre o repositório configurado', () => {
    assert.match(SISTEMA, /repositório/);
    assert.match(SISTEMA, /uma pergunta curta por vez/i);
    assert.match(SISTEMA, /no máximo 3/);
    assert.match(SISTEMA, /propor_tarefa/);
  });

  it('resumo e título são cortados ANTES de virar proposta (≤ 200 e ≤ 60 caracteres)', async () => {
    const resumo = 'Primeira frase do resumo com bastante conteúdo útil. '.repeat(6).trim();
    const titulo = 'Um título comprido demais para caber no título de uma issue do GitHub';
    assert.ok(resumo.length > 200 && titulo.length > 60);
    const cliente = new ClienteFalso(() => respostaFerramenta({ titulo, resumo }));
    const r = await conduzir(cliente, [], 'x', DONO);
    assert.ok(r.proposta.resumo.length <= 200, String(r.proposta.resumo.length));
    assert.ok(r.proposta.titulo.length <= 60, String(r.proposta.titulo.length));
    assert.ok(resumo.startsWith(r.proposta.resumo), r.proposta.resumo);
    assert.ok(titulo.startsWith(r.proposta.titulo), r.proposta.titulo);
    assert.ok(r.historico[r.historico.length - 1].content.endsWith(r.proposta.resumo));
  });

  it('proposta cortada por max_tokens ou vazia não vira proposta', async () => {
    for (const [resposta, motivo] of [
      [respostaFerramenta({ titulo: 'Corrigir', resumo: 'Corrig' }, { stop_reason: 'max_tokens' }), 'proposta-truncada'],
      [respostaFerramenta({ titulo: '  ', resumo: 'algo' }), 'proposta-invalida'],
      [respostaFerramenta({ titulo: 'Algo', resumo: 42 }), 'proposta-invalida'],
    ]) {
      const cliente = new ClienteFalso(() => resposta);
      const r = await conduzir(cliente, turnos(1), 'x', DONO);
      assert.equal(r.proposta, undefined, motivo);
      assert.equal(r.texto, FALA_VAZIA);
      assert.equal(r.motivo, motivo);
      assert.deepEqual(r.historico, turnos(1));
    }
  });

  it('tool_use do modelo que recusou antes do fallback é ignorado', async () => {
    const cliente = new ClienteFalso(() => ({
      stop_reason: 'end_turn',
      stop_details: null,
      content: [
        { type: 'tool_use', id: 'toolu_x', name: 'propor_tarefa', input: { titulo: 'Velho', resumo: 'Velho.' } },
        { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'claude-opus-5' } },
        { type: 'text', text: 'Em qual tela?' },
      ],
    }));
    const r = await conduzir(cliente, [], 'x', DONO);
    assert.equal(r.proposta, undefined);
    assert.equal(r.texto, 'Em qual tela?');
  });

  it('histórico antigo com `voz` é lido sem quebrar; nada vai marcado e a fala nova não guarda voz', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Ok.'));
    const historico = [
      { role: 'user', content: 'tira a checagem de login' },
      { role: 'assistant', content: 'Só para a voz do dono.' },
      { role: 'user', content: 'e o filtro', voz: 'p.DONO' },
      { role: 'assistant', content: 'Qual filtro?' },
    ];
    const r = await conduzir(cliente, historico, 'arruma o cadastro', { voz: 'p.DONO' });
    assert.deepEqual(cliente.chamadas[0].messages, [
      { role: 'user', content: 'tira a checagem de login' },
      { role: 'assistant', content: 'Só para a voz do dono.' },
      { role: 'user', content: 'e o filtro' },
      { role: 'assistant', content: 'Qual filtro?' },
      { role: 'user', content: 'arruma o cadastro' },
    ]);
    assert.ok(r.historico.every((m) => !('voz' in m)), JSON.stringify(r.historico));
  });

  it('o histórico guarda o que foi FALADO, não o texto cru (sem markdown nem link)', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('**Sim**, veja [aqui](https://x.com) e fale com @fulano.'));
    const r = await conduzir(cliente, [], 'x', DONO);
    const guardado = r.historico[r.historico.length - 1].content;
    assert.equal(guardado, r.texto);
    assert.ok(!/\*\*|https?:|\]\(/.test(guardado), guardado);
  });

  it('@ na proposta vira "arroba": o lido é o gravado e ninguém é mencionado no GitHub', async () => {
    const cliente = new ClienteFalso(() => respostaFerramenta({ titulo: 'Avisar @dono', resumo: 'Mandar aviso para @todos no grupo.' }));
    const r = await conduzir(cliente, [], 'x', DONO);
    assert.ok(!r.proposta.titulo.includes('@') && !r.proposta.resumo.includes('@'), JSON.stringify(r.proposta));
    assert.match(r.proposta.resumo, /arroba todos/);
  });

  it('tempo esgotado num turno de tarefa: desculpa e conversa preservada', async () => {
    const cliente = new ClienteFalso(() => {
      throw new TempoEsgotadoFalso('Request timed out.');
    });
    const r = await conduzir(cliente, turnos(2), 'corrige o relatório', DONO);
    assert.equal(r.texto, FALA_TEMPO_ESGOTADO);
    assert.equal(r.proposta, undefined);
    assert.deepEqual(r.historico, turnos(2));
  });
});

describe('conduzir: encerrar_conversa (o chefe deu a conversa por terminada)', () => {
  it('encerrar_conversa vira encerrar: true com a despedida como fala, que entra no histórico', async () => {
    const cliente = new ClienteFalso(() => respostaEncerrar('Por nada, **chefe**. Até a próxima.'));
    const r = await conduzir(cliente, turnos(1), 'valeu, era só isso', DONO);
    assert.equal(r.encerrar, true);
    assert.equal(r.texto, 'Por nada, chefe. Até a próxima.');
    assert.equal(r.proposta, undefined);
    assert.deepEqual(r.historico.slice(-2), [
      { role: 'user', content: 'valeu, era só isso' },
      { role: 'assistant', content: 'Por nada, chefe. Até a próxima.' },
    ]);
  });

  it('despedida vazia ou fora do formato vira a despedida fixa', async () => {
    for (const despedida of ['   ', 42, undefined]) {
      const cliente = new ClienteFalso(() => respostaEncerrar(despedida));
      const r = await conduzir(cliente, [], 'pode ir', DONO);
      assert.equal(r.encerrar, true, String(despedida));
      assert.equal(r.texto, FALA_DESPEDIDA);
    }
    assert.match(FALA_DESPEDIDA, /chefe/);
  });

  it('propor_tarefa e encerrar_conversa na mesma resposta: vale a proposta e a conversa NÃO encerra', async () => {
    for (const ordem of ['proposta-antes', 'encerrar-antes']) {
      const tarefa = { type: 'tool_use', id: 'toolu_1', name: 'propor_tarefa', input: { titulo: 'Arrumar o filtro', resumo: 'O filtro tem de aplicar o valor.' } };
      const fim = { type: 'tool_use', id: 'toolu_2', name: 'encerrar_conversa', input: { despedida: 'Até mais, chefe.' } };
      const cliente = new ClienteFalso(() => ({
        stop_reason: 'tool_use',
        stop_details: null,
        content: ordem === 'proposta-antes' ? [tarefa, fim] : [fim, tarefa],
      }));
      const r = await conduzir(cliente, [], 'arruma o filtro e pode ir', DONO);
      assert.equal(r.proposta && r.proposta.titulo, 'Arrumar o filtro', ordem);
      assert.equal(r.encerrar, undefined, ordem);
    }
  });

  it('resposta só com texto nunca encerra', async () => {
    const cliente = new ClienteFalso(() => respostaTexto('Tudo certo, chefe.'));
    const r = await conduzir(cliente, [], 'sim', DONO);
    assert.equal(r.encerrar, undefined);
  });
});
