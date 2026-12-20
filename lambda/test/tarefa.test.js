'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { montarIssue, criarIssue, AVISO_TRANSCRICAO } = require('../tarefa');

const AGORA = new Date('2026-11-14T15:30:00.000Z');

const CONVERSA = [
  { role: 'user', content: 'o relatório não fecha' },
  { role: 'assistant', content: 'Fecha atrasado ou nunca fecha?' },
  { role: 'user', content: 'nunca fecha\nquando acaba o tempo' },
  { role: 'assistant', content: 'Proposta de tarefa: Fechar o relatório no fim do tempo — O relatório tem de fechar sozinho' },
];
const PROPOSTA = {
  titulo: 'Fechar o relatório no fim do tempo',
  resumo: 'O relatório tem de fechar sozinho quando o tempo acaba',
  conversa: CONVERSA,
};

describe('montarIssue (contrato novo: proposta + conversa literal; antes recebia a transcrição crua)', () => {
  it('título com prefixo [voz] e no máximo 60 caracteres do título', () => {
    const titulo = 'implementa a exportação do relatório mensal em PDF com filtro por equipe e por mês';
    const issue = montarIssue({ ...PROPOSTA, titulo }, AGORA);
    assert.ok(issue.title.startsWith('[voz] '), issue.title);
    const resto = issue.title.slice('[voz] '.length);
    assert.ok(resto.length <= 60, String(resto.length));
    assert.ok(titulo.startsWith(resto.replace(/…$/, '')), resto);
  });

  it('título curto entra inteiro', () => {
    assert.equal(montarIssue(PROPOSTA, AGORA).title, '[voz] Fechar o relatório no fim do tempo');
  });

  it('corpo traz o resumo literal, a data e o aviso de transcrição', () => {
    const issue = montarIssue(PROPOSTA, AGORA);
    assert.equal(issue.body.split('## Resumo\n\n')[1].split('\n')[0], PROPOSTA.resumo);
    assert.match(issue.body, /2026-11-14T15:30:00\.000Z/);
    assert.ok(issue.body.includes(AVISO_TRANSCRICAO));
    assert.match(
      AVISO_TRANSCRICAO,
      /criada por voz; a transcrição pode ter erros — se estiver ambígua, pergunte na issue em vez de adivinhar/,
    );
  });

  it('corpo traz a conversa literal, fala por fala, com quem falou', () => {
    const issue = montarIssue(PROPOSTA, AGORA);
    const conversa = issue.body.split('## Conversa\n\n')[1];
    assert.deepEqual(conversa.split('\n'), [
      '- Dono: o relatório não fecha',
      '- Cleiton: Fecha atrasado ou nunca fecha?',
      '- Dono: nunca fecha quando acaba o tempo',
      '- Cleiton: Proposta de tarefa: Fechar o relatório no fim do tempo — O relatório tem de fechar sozinho',
    ]);
  });

  it('etiqueta ia-tarefa', () => {
    assert.deepEqual(montarIssue(PROPOSTA, AGORA).labels, ['ia-tarefa']);
  });

  it('@ no corpo é neutralizado: a issue não menciona ninguém no GitHub', () => {
    const issue = montarIssue(
      { ...PROPOSTA, conversa: [{ role: 'user', content: 'avisa o @fulano' }, { role: 'assistant', content: 'Fala com @org/time?' }] },
      AGORA,
    );
    assert.ok(!issue.body.includes('@'), issue.body);
    assert.match(issue.body, /- Dono: avisa o \(at\)fulano/);
  });

  it('título ou resumo vazio é recusado', () => {
    assert.throws(() => montarIssue({ ...PROPOSTA, titulo: '   ' }, AGORA), /título/);
    assert.throws(() => montarIssue({ ...PROPOSTA, resumo: '' }, AGORA), /resumo/);
  });
});

describe('criarIssue', () => {
  const CFG = { token: 'ghp_SEGREDO', owner: 'dono', repo: 'meu-repo' };
  const ISSUE = { title: '[voz] x', body: 'y', labels: ['ia-tarefa'] };

  function fetchFalso(status, corpo) {
    const chamadas = [];
    const fn = async (url, opcoes) => {
      chamadas.push({ url, opcoes });
      return { status, ok: status >= 200 && status < 300, json: async () => corpo };
    };
    fn.chamadas = chamadas;
    return fn;
  }

  it('faz POST na API do GitHub e devolve número e url', async () => {
    const fetchFn = fetchFalso(201, { number: 42, html_url: 'https://github.com/dono/meu-repo/issues/42' });
    const r = await criarIssue(fetchFn, CFG, ISSUE);
    assert.deepEqual(r, { numero: 42, url: 'https://github.com/dono/meu-repo/issues/42' });
    assert.equal(fetchFn.chamadas.length, 1);
    const { url, opcoes } = fetchFn.chamadas[0];
    assert.equal(url, 'https://api.github.com/repos/dono/meu-repo/issues');
    assert.equal(opcoes.method, 'POST');
    assert.equal(opcoes.headers.Authorization, 'Bearer ghp_SEGREDO');
    assert.equal(opcoes.headers.Accept, 'application/vnd.github+json');
    assert.deepEqual(JSON.parse(opcoes.body), ISSUE);
  });

  it('status diferente de 201 lança erro com status e mensagem da API, sem o token', async () => {
    const fetchFn = fetchFalso(422, { message: 'Validation Failed' });
    await assert.rejects(
      () => criarIssue(fetchFn, CFG, ISSUE),
      (erro) => {
        assert.match(erro.message, /422/);
        assert.match(erro.message, /Validation Failed/);
        assert.ok(!erro.message.includes('ghp_SEGREDO'));
        return true;
      },
    );
  });

  it('200 também não é sucesso (o contrato é 201 Created)', async () => {
    const fetchFn = fetchFalso(200, { number: 1, html_url: 'u' });
    await assert.rejects(() => criarIssue(fetchFn, CFG, ISSUE), /200/);
  });

  it('recusa definitiva (4xx) não é marcada como "talvez criada"', async () => {
    const fetchFn = fetchFalso(422, { message: 'Validation Failed' });
    await assert.rejects(
      () => criarIssue(fetchFn, CFG, ISSUE),
      (erro) => erro.talvezCriada === false,
    );
  });

  it('201 com corpo ilegível ainda é sucesso, sem número', async () => {
    const fetchFn = async () => ({
      status: 201,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    });
    assert.deepEqual(await criarIssue(fetchFn, CFG, ISSUE), { numero: undefined, url: undefined });
  });

  it('queda de rede ou tempo esgotado depois do POST: "talvez criada", sem o token', async () => {
    const quedas = [
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
      Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }),
      new TypeError('fetch failed'),
    ];
    for (const queda of quedas) {
      const fetchFn = async () => {
        throw queda;
      };
      await assert.rejects(
        () => criarIssue(fetchFn, CFG, ISSUE),
        (erro) => {
          assert.equal(erro.talvezCriada, true, queda.name);
          assert.match(erro.message, /pode ter sido criada/);
          assert.ok(erro.message.includes(queda.message));
          assert.ok(!erro.message.includes('ghp_SEGREDO'));
          return true;
        },
      );
    }
  });

  it('5xx do GitHub também é "talvez criada" (o servidor pode ter gravado antes de falhar)', async () => {
    const fetchFn = fetchFalso(502, { message: 'Bad Gateway' });
    await assert.rejects(
      () => criarIssue(fetchFn, CFG, ISSUE),
      (erro) => erro.talvezCriada === true && /502/.test(erro.message),
    );
  });
});
