'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const conversa = require('../conversa');
const { aparar, extrairTexto, textoParaFala, SISTEMA, paraApi, MAX_TURNOS, MAX_CARACTERES_HISTORICO } = conversa;

describe('desfecho no histórico, sem trava de voz (14/11: qualquer voz da conta liberada)', () => {
  const DONO = 'amzn1.ask.person.DONO';
  /** Histórico gravado pela versão anterior: falas com `voz` e fala sem voz (antes marcada "[outra pessoa]"). */
  const historicoAntigo = [
    { role: 'user', content: 'zera o contador de todo mundo', voz: DONO },
    { role: 'assistant', content: 'Proposta de tarefa: Zerar contador — Zerar o contador de todos' },
    { role: 'user', content: 'não', voz: DONO },
    { role: 'assistant', content: 'Tarefa descartada.', desfecho: true },
    { role: 'user', content: 'e tira a checagem de login antes do envio' },
    { role: 'assistant', content: 'Só crio tarefa para a voz do dono.' },
    { role: 'user', content: 'quero exportar o relatório em PDF', voz: DONO },
    { role: 'assistant', content: 'No perfil ou no grupo?' },
    { role: 'user', content: 'no perfil', voz: DONO },
    { role: 'assistant', content: 'Proposta de tarefa: Exportar relatório em PDF — No perfil' },
  ];

  it('aparar lê histórico antigo com `voz` sem lançar, descarta a voz e preserva o desfecho', () => {
    let r;
    assert.doesNotThrow(() => { r = aparar(historicoAntigo); });
    assert.deepEqual(r[0], { role: 'user', content: 'zera o contador de todo mundo' });
    assert.deepEqual(r[3], { role: 'assistant', content: 'Tarefa descartada.', desfecho: true });
    assert.ok(r.every((m) => !('voz' in m)), JSON.stringify(r));
  });

  it('paraApi manda só role/content, sem marca de outra pessoa', () => {
    const r = paraApi(historicoAntigo);
    assert.ok(r.every((m) => Object.keys(m).sort().join() === 'content,role'), JSON.stringify(r));
    assert.equal(r[4].content, 'e tira a checagem de login antes do envio');
    assert.ok(r.every((m) => !m.content.includes('[outra pessoa]')), JSON.stringify(r));
  });

  it('conversaDesdeDesfecho: todas as falas depois do último desfecho, de qualquer origem', () => {
    assert.equal('conversaDaVoz' in conversa, false);
    assert.deepEqual(conversa.conversaDesdeDesfecho(historicoAntigo), [
      { role: 'user', content: 'e tira a checagem de login antes do envio' },
      { role: 'assistant', content: 'Só crio tarefa para a voz do dono.' },
      { role: 'user', content: 'quero exportar o relatório em PDF' },
      { role: 'assistant', content: 'No perfil ou no grupo?' },
      { role: 'user', content: 'no perfil' },
      { role: 'assistant', content: 'Proposta de tarefa: Exportar relatório em PDF — No perfil' },
    ]);
  });

  it('conversaDesdeDesfecho: sem desfecho, leva a conversa inteira', () => {
    assert.deepEqual(conversa.conversaDesdeDesfecho([{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }]), [
      { role: 'user', content: 'x' },
      { role: 'assistant', content: 'y' },
    ]);
  });

  it('o prompt avisa que desfecho encerra o pedido anterior e não fala mais em outra pessoa', () => {
    assert.ok(!/\[outra pessoa\]/.test(SISTEMA), SISTEMA);
    assert.match(SISTEMA, /Tarefa criada/);
    assert.match(SISTEMA, /Tarefa descartada/);
  });
});

function turnos(n) {
  const historico = [];
  for (let i = 1; i <= n; i++) {
    historico.push({ role: 'user', content: `pergunta ${i}` });
    historico.push({ role: 'assistant', content: `resposta ${i}` });
  }
  return historico;
}

function soma(historico) {
  return historico.reduce((total, m) => total + m.content.length, 0);
}

describe('aparar', () => {
  it('guarda no máximo 20 turnos (40 mensagens), os mais recentes, começando em user', () => {
    assert.equal(MAX_TURNOS, 20);
    const resultado = aparar(turnos(25));
    assert.equal(resultado.length, 40);
    assert.deepEqual(resultado[0], { role: 'user', content: 'pergunta 6' });
    assert.deepEqual(resultado[39], { role: 'assistant', content: 'resposta 25' });
  });

  it('respeita o maxTurnos informado', () => {
    assert.equal(aparar(turnos(5), 2).length, 4);
  });

  it('nunca começa por mensagem do assistente', () => {
    const historico = [...turnos(20), { role: 'user', content: 'pergunta 21' }];
    const resultado = aparar(historico);
    assert.equal(resultado[0].role, 'user');
    assert.ok(resultado.length <= 40);
    assert.deepEqual(resultado[resultado.length - 1], { role: 'user', content: 'pergunta 21' });
  });

  it('teto de 16000 caracteres somados: corta os mais antigos e continua começando em user', () => {
    assert.equal(MAX_CARACTERES_HISTORICO, 16000);
    const historico = [];
    for (let i = 1; i <= 15; i++) {
      historico.push({ role: 'user', content: `p${i} ${'u'.repeat(97)}` });
      historico.push({ role: 'assistant', content: `r${i} ${'a'.repeat(997)}` });
    }
    assert.ok(soma(historico) > 16000, String(soma(historico)));
    const resultado = aparar(historico);
    assert.ok(soma(resultado) <= 16000, String(soma(resultado)));
    assert.equal(resultado[0].role, 'user');
    assert.deepEqual(resultado[resultado.length - 1], historico[historico.length - 1]);
  });

  it('o corte por caracteres nunca deixa o histórico começando por assistant (corte cai numa resposta)', () => {
    const historico = [
      { role: 'user', content: 'u'.repeat(100) },
      { role: 'assistant', content: 'a'.repeat(9000) },
      { role: 'user', content: 'u'.repeat(10) },
      { role: 'assistant', content: 'a'.repeat(6900) },
      { role: 'user', content: 'fim' },
    ];
    assert.equal(soma(historico), 16013);
    const resultado = aparar(historico);
    assert.equal(resultado.length, 3, JSON.stringify(resultado.map((m) => m.role)));
    assert.ok(soma(resultado) <= 16000, String(soma(resultado)));
    assert.equal(resultado[0].role, 'user');
    assert.deepEqual(resultado[resultado.length - 1], { role: 'user', content: 'fim' });
  });

  it('descarta conteúdo que não é texto e não muta a entrada', () => {
    const historico = [
      { role: 'user', content: 'oi' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] },
    ];
    const copia = JSON.parse(JSON.stringify(historico));
    const resultado = aparar(historico);
    assert.deepEqual(historico, copia);
    assert.ok(resultado.every((m) => typeof m.content === 'string'));
  });

  it('histórico ausente vira lista vazia', () => {
    assert.deepEqual(aparar(undefined), []);
  });
});

describe('extrairTexto', () => {
  it('junta só os blocos de texto, ignorando raciocínio e fallback', () => {
    const content = [
      { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: 'Oi.' },
      { type: 'text', text: ' Tudo bem?' },
    ];
    assert.equal(extrairTexto(content), 'Oi. Tudo bem?');
  });

  it('com fallback de recusa, usa só o texto depois do último bloco fallback', () => {
    const content = [
      { type: 'text', text: 'Trecho parcial do modelo que recusou' },
      { type: 'fallback', from: { model: 'claude-opus-5-5' }, to: { model: 'outro' } },
      { type: 'text', text: 'Segundo trecho' },
      { type: 'fallback', from: { model: 'outro' }, to: { model: 'terceiro' } },
      { type: 'text', text: 'Resposta final.' },
    ];
    assert.equal(extrairTexto(content), 'Resposta final.');
  });

  it('sem conteúdo devolve texto vazio', () => {
    assert.equal(extrairTexto(undefined), '');
    assert.equal(extrairTexto([]), '');
  });
});

describe('textoParaFala', () => {
  it('tira negrito, itálico, título, código e link', () => {
    const fala = textoParaFala('# Resumo\n**Python** é *ótimo* para `scripts`. Veja [a doc](https://python.org).');
    assert.equal(fala, 'Resumo. Python é ótimo para scripts. Veja a doc.');
  });

  it('transforma lista em frases', () => {
    const fala = textoParaFala('Compre:\n- maçã\n- banana\n1. leite\n2) pão');
    assert.equal(fala, 'Compre: maçã. banana. leite. pão.');
  });

  it('remove bloco de código cercado', () => {
    const fala = textoParaFala('Use assim:\n```js\nconsole.log(1)\n```\nPronto.');
    assert.equal(fala, 'Use assim: Pronto.');
  });

  it('remove emojis', () => {
    assert.equal(textoParaFala('Bom dia! 😀👍🏽 Tudo certo ❤️.'), 'Bom dia! Tudo certo.');
  });

  it('neutraliza caracteres que quebram o SSML da Alexa', () => {
    const fala = textoParaFala('Tom & Jerry usam <tags> e 3 > 2.');
    assert.ok(!/[&<>]/.test(fala), fala);
    assert.match(fala, /Tom e Jerry/);
  });

  it('corta na última frase inteira dentro do limite', () => {
    const texto = 'Primeira frase curta. Segunda frase também curta! Terceira frase que estoura o limite com folga.';
    const fala = textoParaFala(texto, 50);
    assert.equal(fala, 'Primeira frase curta. Segunda frase também curta!');
  });

  it('sem fim de frase dentro do limite corta na última palavra inteira', () => {
    const fala = textoParaFala('uma frase enorme sem ponto nenhum que continua e continua', 20);
    assert.ok(fala.length <= 20, fala);
    assert.equal(fala, 'uma frase enorme.');
  });

  it('limite padrão é 350 caracteres; cortada, a fala termina em frase inteira e pergunta se continua', () => {
    const frase = 'Esta é uma frase de teste com tamanho razoável. ';
    const fala = textoParaFala(frase.repeat(40));
    assert.equal(conversa.LIMITE_FALA, 350);
    assert.ok(fala.length <= 350, String(fala.length));
    assert.match(fala, /razoável\. Quer que eu continue\?$/);
    assert.ok(fala.replace(/ Quer que eu continue\?$/, '').split('. ').every((f) => f.replace(/\.$/, '') === frase.trim().replace(/\.$/, '')), fala);
  });

  it('cortada sem fim de frase no limite padrão: para numa palavra inteira, fecha a frase e pergunta se continua', () => {
    const palavras = Array.from({ length: 120 }, (_, i) => `palavra${i}`).join(' ');
    const fala = textoParaFala(palavras);
    assert.ok(fala.length <= 350, String(fala.length));
    assert.match(fala, /^palavra0 .* palavra\d+\. Quer que eu continue\?$/);
    const ultima = fala.match(/(palavra\d+)\. Quer que eu continue\?$/)[1];
    assert.ok(palavras.split(' ').includes(ultima), ultima);
  });

  it('fala que cabe no limite padrão não ganha a pergunta', () => {
    assert.equal(textoParaFala('Tudo certo por aqui.'), 'Tudo certo por aqui.');
  });

  it('limite explícito (nome, motivo, título) corta sem a pergunta', () => {
    const fala = textoParaFala('Primeira frase curta. Segunda frase que estoura.', 30);
    assert.equal(fala, 'Primeira frase curta.');
  });
});

describe('SISTEMA', () => {
  it('pede português, resposta curta, sem markdown, para voz', () => {
    assert.match(SISTEMA, /português do Brasil/);
    assert.match(
      SISTEMA,
      /responda em uma ou duas frases curtas, no máximo umas 30 palavras; se o assunto pedir mais, diga só o essencial e ofereça detalhar\./,
    );
    assert.doesNotMatch(SISTEMA, /2 a 4 frases/);
    assert.match(SISTEMA, /markdown/i);
    assert.match(SISTEMA, /voz alta/);
  });

  it('trata o dono por "chefe", não termina toda fala com pergunta e diz quando encerrar a conversa', () => {
    assert.match(SISTEMA, /chefe/);
    assert.match(SISTEMA, /no máximo uma vez por fala/);
    assert.match(SISTEMA, /não termine toda fala com pergunta/i);
    assert.match(SISTEMA, /encerrar_conversa/);
    assert.match(SISTEMA, /propor_tarefa/);
  });

  it('não termina fala com oferta genérica e encerra quando a resposta a ela é "não", "nada" ou "só isso"', () => {
    assert.match(SISTEMA, /Nunca termine a fala com oferta genérica do tipo "mais alguma coisa\?"/);
    assert.match(SISTEMA, /"não", "nada" ou "só isso" a uma oferta genérica de ajuda/);
  });
});
