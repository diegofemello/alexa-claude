'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const raiz = join(__dirname, '..', '..');
const modelo = JSON.parse(
  readFileSync(join(raiz, 'skill-package', 'interactionModels', 'custom', 'pt-BR.json'), 'utf8'),
).interactionModel.languageModel;

function intent(nome) {
  return modelo.intents.find((i) => i.name === nome);
}

describe('modelo de interação pt-BR (fala livre)', () => {
  it('invocação é "meu cleiton" ("meu claude" falado vira "cloud")', () => {
    assert.equal(modelo.invocationName, 'meu cleiton');
  });

  it('FalaLivreIntent captura a frase inteira: um slot TEXTO_LIVRE e a amostra só "{texto}"', () => {
    const fala = intent('FalaLivreIntent');
    assert.ok(fala, 'FalaLivreIntent ausente');
    assert.deepEqual(fala.slots, [{ name: 'texto', type: 'TEXTO_LIVRE' }]);
    assert.deepEqual(fala.samples, ['{texto}']);
  });

  it('TEXTO_LIVRE tem dezenas de valores variados, sem repetição e dentro do limite da Alexa (140 caracteres)', () => {
    const tipo = modelo.types.find((t) => t.name === 'TEXTO_LIVRE');
    assert.ok(tipo, 'tipo TEXTO_LIVRE ausente');
    assert.match(tipo.name, /^[A-Za-z_]+$/);
    const valores = tipo.values.map((v) => v.name.value);
    assert.ok(valores.length >= 40, String(valores.length));
    assert.equal(new Set(valores).size, valores.length, 'valor repetido');
    for (const v of valores) {
      assert.ok(v.length > 0 && v.length <= 140, v);
      assert.ok(!/^(pergunta|tarefa)\b/i.test(v), `valor começa com palavra de abertura: ${v}`);
    }
  });

  it('valores não colidem com as intents de sim/não/parar (senão "valeu" viraria pergunta ao Claude)', () => {
    const tipo = modelo.types.find((t) => t.name === 'TEXTO_LIVRE');
    const reservados = new Set(['sim', 'não', 'nao', 'para', 'parar', 'tchau', 'valeu', 'cancelar', 'ajuda']);
    for (const v of tipo.values.map((x) => x.name.value)) assert.ok(!reservados.has(v.toLowerCase()), v);
  });

  it('atalhos continuam: PerguntaIntent e TarefaIntent', () => {
    assert.ok(intent('PerguntaIntent'));
    assert.ok(intent('TarefaIntent'));
  });

  it('despedidas encerram pela AMAZON.StopIntent, com o nome do assistente', () => {
    const parar = intent('AMAZON.StopIntent');
    for (const s of ['valeu', 'tchau', 'valeu cleiton', 'tchau cleiton']) {
      assert.ok(parar.samples.includes(s), JSON.stringify(parar.samples));
    }
  });

  it('o prompt chama o assistente de Cleiton', () => {
    const { SISTEMA } = require('../conversa');
    assert.match(SISTEMA, /Você é o Cleiton/);
  });
});

describe('manifesto da skill', () => {
  const manifesto = JSON.parse(readFileSync(join(raiz, 'skill-package', 'skill.json'), 'utf8')).manifest;

  it('o endpoint é um molde: conta e função vêm de quem publica, nunca do repositório', () => {
    const uri = manifesto.apis.custom.endpoint.uri;
    assert.equal(uri, ['arn', 'aws', 'lambda', 'us-east-1', '<ACCOUNT_ID>', 'function', '<FUNCTION_NAME>'].join(':'));
    assert.ok(!/\d{12}/.test(uri), uri);
  });

  it('não pede permissão alguma (a trava é a lista de contas, não a voz)', () => {
    assert.deepEqual(manifesto.permissions || [], []);
  });
});

describe('sem sobras do que não é desta skill', () => {
  it('a configuração não lê variáveis de outra API nem de reconhecimento de voz', () => {
    const { lerConfig } = require('../config');
    const chaves = Object.keys(lerConfig({}));
    assert.deepEqual(chaves.sort(), [
      'anthropicApiKey',
      'avisos',
      'githubOwner',
      'githubRepo',
      'githubToken',
      'usuariosPermitidos',
      'voz',
    ]);
  });
});
