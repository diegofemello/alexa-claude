'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { comVoz, aplicarVoz } = require('../voz');
const { lerConfig } = require('../config');

describe('comVoz', () => {
  it('envolve a fala inteira na voz pedida', () => {
    assert.equal(comVoz('<speak>Oi, pode falar.</speak>', 'Ricardo'), '<speak><voice name="Ricardo">Oi, pode falar.</voice></speak>');
  });

  it('voz vazia deixa a fala na voz padrão do aparelho', () => {
    assert.equal(comVoz('<speak>Oi</speak>', ''), '<speak>Oi</speak>');
  });

  it('nome de voz fora do formato não entra no SSML (nada de aspas ou tags vindas da configuração)', () => {
    assert.equal(comVoz('<speak>Oi</speak>', 'Ri"cardo><x'), '<speak>Oi</speak>');
  });

  it('não duplica a voz se a fala já tiver uma', () => {
    const ja = '<speak><voice name="Camila">Oi</voice></speak>';
    assert.equal(comVoz(ja, 'Ricardo'), ja);
  });

  it('texto sem <speak> fica como está', () => {
    assert.equal(comVoz('Oi', 'Ricardo'), 'Oi');
  });
});

describe('aplicarVoz', () => {
  it('aplica na fala e no reprompt da resposta', () => {
    const resposta = {
      outputSpeech: { type: 'SSML', ssml: '<speak>Resposta.</speak>' },
      reprompt: { outputSpeech: { type: 'SSML', ssml: '<speak>Mais alguma coisa?</speak>' } },
    };
    aplicarVoz(resposta, 'Ricardo');
    assert.equal(resposta.outputSpeech.ssml, '<speak><voice name="Ricardo">Resposta.</voice></speak>');
    assert.equal(resposta.reprompt.outputSpeech.ssml, '<speak><voice name="Ricardo">Mais alguma coisa?</voice></speak>');
  });

  it('resposta sem fala (fim de sessão) não quebra', () => {
    assert.doesNotThrow(() => aplicarVoz({}, 'Ricardo'));
    assert.doesNotThrow(() => aplicarVoz(undefined, 'Ricardo'));
  });
});

describe('lerConfig: VOZ (15/11: sem voz fixa; ausente ou vazia = voz padrão da Alexa)', () => {
  const falaCom = (env) => {
    const resposta = { outputSpeech: { type: 'SSML', ssml: '<speak>Oi, chefe.</speak>' } };
    aplicarVoz(resposta, lerConfig(env).voz);
    return resposta.outputSpeech.ssml;
  };

  it('não existe mais voz padrão fixa', () => {
    assert.equal(require('../voz').VOZ_PADRAO, undefined);
  });

  it('ausente: a fala sai sem <voice>', () => {
    assert.equal(lerConfig({}).voz, '');
    assert.equal(falaCom({}), '<speak>Oi, chefe.</speak>');
  });

  it('vazia: a fala sai sem <voice>', () => {
    assert.equal(lerConfig({ VOZ: '' }).voz, '');
    assert.equal(falaCom({ VOZ: '  ' }), '<speak>Oi, chefe.</speak>');
  });

  it('com um valor válido, a fala sai na voz dada', () => {
    assert.equal(lerConfig({ VOZ: ' Camila ' }).voz, 'Camila');
    assert.equal(falaCom({ VOZ: 'Camila' }), '<speak><voice name="Camila">Oi, chefe.</voice></speak>');
  });
});
