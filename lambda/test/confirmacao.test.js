'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { pendurar, resolver } = require('../confirmacao');

const TAREFA = { title: '[voz] x', body: 'y', labels: ['ia-tarefa'] };

describe('confirmacao', () => {
  it('"sim" sem pendência não faz nada', () => {
    const sessao = { historico: [] };
    const r = resolver(sessao, 'sim');
    assert.equal(r.acao, 'nada');
    assert.equal(r.tarefa, undefined);
    assert.deepEqual(r.sessao, { historico: [] });
  });

  it('"não" sem pendência não faz nada', () => {
    assert.equal(resolver({}, 'nao').acao, 'nada');
    assert.equal(resolver(undefined, 'nao').acao, 'nada');
  });

  it('pendurar guarda só a tarefa, sem mutar a sessão recebida', () => {
    const sessao = { historico: [] };
    const nova = pendurar(sessao, TAREFA);
    assert.deepEqual(sessao, { historico: [] });
    assert.deepEqual(nova.pendente, { tarefa: TAREFA });
    assert.deepEqual(nova.historico, []);
  });

  it('"sim" manda criar e limpa a pendência', () => {
    const r = resolver(pendurar({}, TAREFA), 'sim');
    assert.equal(r.acao, 'criar');
    assert.deepEqual(r.tarefa, TAREFA);
    assert.equal('pendente' in r.sessao, false);
  });

  it('"não" cancela e limpa a pendência', () => {
    const r = resolver(pendurar({}, TAREFA), 'nao');
    assert.equal(r.acao, 'cancelar');
    assert.deepEqual(r.tarefa, TAREFA);
    assert.equal('pendente' in r.sessao, false);
  });

  it('resposta que não é sim nem não não resolve nada e mantém a pendência', () => {
    const r = resolver(pendurar({}, TAREFA), 'talvez');
    assert.equal(r.acao, 'nada');
    assert.deepEqual(r.sessao.pendente, { tarefa: TAREFA });
  });

  it('a pendência só resolve uma vez', () => {
    const primeira = resolver(pendurar({}, TAREFA), 'sim');
    assert.equal(resolver(primeira.sessao, 'sim').acao, 'nada');
  });

  it('pendurar sem tarefa é recusado', () => {
    assert.throws(() => pendurar({}, undefined), /tarefa/);
  });
});
