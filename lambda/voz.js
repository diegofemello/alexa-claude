'use strict';

/**
 * Contrato: envolve a fala SSML na voz pedida. Só aceita nome de voz feito de letras (o valor vem da
 * configuração e entra cru no SSML); voz vazia/inválida, fala já com `<voice>` ou texto sem `<speak>`
 * ficam como estão — a fala sai na voz padrão do aparelho.
 * @param {string} ssml
 * @param {string} voz
 */
function comVoz(ssml, voz) {
  if (typeof ssml !== 'string' || !/^[A-Za-z]+$/.test(voz || '')) return ssml;
  if (ssml.includes('<voice')) return ssml;
  const m = /^<speak>([\s\S]*)<\/speak>$/.exec(ssml);
  if (!m) return ssml;
  return `<speak><voice name="${voz}">${m[1]}</voice></speak>`;
}

/**
 * Contrato: aplica a voz na fala e no reprompt de uma resposta da Alexa já montada (usado como
 * interceptador de resposta, para não espalhar a voz pelos handlers nem pelos specs de texto).
 * @param {object|undefined} resposta `response` do ask-sdk
 * @param {string} voz
 */
function aplicarVoz(resposta, voz) {
  if (!resposta) return;
  if (resposta.outputSpeech && resposta.outputSpeech.ssml) {
    resposta.outputSpeech.ssml = comVoz(resposta.outputSpeech.ssml, voz);
  }
  const reprompt = resposta.reprompt && resposta.reprompt.outputSpeech;
  if (reprompt && reprompt.ssml) reprompt.ssml = comVoz(reprompt.ssml, voz);
}

module.exports = { comVoz, aplicarVoz };
