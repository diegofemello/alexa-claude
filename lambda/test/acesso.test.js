'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const acesso = require('../acesso');
const { autorizado } = acesso;

describe('sem trava de voz (14/11, decisão do dono)', () => {
  it('não existe mais checagem de voz para criar tarefa: só a conta conta', () => {
    assert.deepEqual(Object.keys(acesso), ['autorizado']);
  });
});

describe('autorizado', () => {
  it('libera o userId que está na lista', () => {
    assert.equal(autorizado('amzn1.ask.account.DONO', ['amzn1.ask.account.DONO']), true);
  });

  it('recusa userId fora da lista', () => {
    assert.equal(autorizado('amzn1.ask.account.OUTRO', ['amzn1.ask.account.DONO']), false);
  });

  it('lista vazia recusa todo mundo', () => {
    assert.equal(autorizado('amzn1.ask.account.DONO', []), false);
  });

  it('lista ausente ou userId vazio recusa', () => {
    assert.equal(autorizado('amzn1.ask.account.DONO', undefined), false);
    assert.equal(autorizado('', ['']), false);
    assert.equal(autorizado(undefined, ['amzn1.ask.account.DONO']), false);
  });
});
