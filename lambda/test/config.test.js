'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { lerConfig } = require('../config');

const COMPLETO = {
  ANTHROPIC_API_KEY: 'sk-ant-SEGREDO',
  GITHUB_TOKEN: 'ghp_SEGREDO',
  GITHUB_OWNER: 'dono',
  GITHUB_REPO: 'meu-repo',
  USUARIOS_PERMITIDOS: ' amzn1.ask.account.A , amzn1.ask.account.B ,, ',
};

describe('lerConfig', () => {
  it('lê segredos e separa as listas por vírgula, aparando espaços e vazios', () => {
    const c = lerConfig(COMPLETO);
    assert.equal(c.anthropicApiKey, 'sk-ant-SEGREDO');
    assert.equal(c.githubToken, 'ghp_SEGREDO');
    assert.equal(c.githubOwner, 'dono');
    assert.equal(c.githubRepo, 'meu-repo');
    assert.deepEqual(c.usuariosPermitidos, ['amzn1.ask.account.A', 'amzn1.ask.account.B']);
    assert.deepEqual(c.avisos, []);
  });

  it('GITHUB_REPO não tem padrão: ausente vira vazio e um aviso (nenhuma issue vai a lugar nenhum)', () => {
    const { GITHUB_REPO, ...semRepo } = COMPLETO;
    assert.equal(GITHUB_REPO, 'meu-repo');
    const c = lerConfig(semRepo);
    assert.equal(c.githubRepo, '');
    assert.ok(c.avisos.some((a) => a.includes('GITHUB_REPO')), c.avisos.join('\n'));
  });

  it('ambiente vazio: lista vazia (nega tudo) e um aviso por variável que falta', () => {
    const c = lerConfig({});
    assert.deepEqual(c.usuariosPermitidos, []);
    const juntos = c.avisos.join('\n');
    for (const nome of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'GITHUB_OWNER', 'GITHUB_REPO', 'USUARIOS_PERMITIDOS']) {
      assert.ok(juntos.includes(nome), `${nome} não aparece nos avisos:\n${juntos}`);
    }
    assert.match(juntos, /ninguém/);
  });

  it('aviso nunca carrega o valor de um segredo', () => {
    const c = lerConfig({ ANTHROPIC_API_KEY: 'sk-ant-SEGREDO', GITHUB_TOKEN: 'ghp_SEGREDO' });
    assert.ok(c.avisos.length > 0);
    assert.ok(c.avisos.every((a) => !a.includes('SEGREDO')), c.avisos.join('\n'));
  });

  it('VOZ: ausente ou vazia = voz padrão; com valor, vai à configuração', () => {
    assert.equal(lerConfig({}).voz, '');
    assert.equal(lerConfig({ VOZ: '  ' }).voz, '');
    assert.equal(lerConfig({ VOZ: 'Camila' }).voz, 'Camila');
  });

  it('não lê nada fora do objeto recebido', () => {
    assert.doesNotThrow(() => lerConfig(undefined));
    assert.deepEqual(lerConfig(undefined).usuariosPermitidos, []);
  });
});
