'use strict';

const MAX_TURNOS = 20;
/** Teto da soma de `content` do histórico: a sessão viaja em toda resposta da Alexa e não pode crescer sem limite. */
const MAX_CARACTERES_HISTORICO = 16000;
const LIMITE_FALA = 350;
/** Fecho da fala cortada no limite padrão: o chefe diz "sim" e o Claude segue de onde parou. */
const PERGUNTA_CONTINUAR = 'Quer que eu continue?';

const SISTEMA = [
  'Você é o Cleiton, o assistente pessoal do dono desta skill, falando através de uma Alexa.',
  'Seu estilo é o de um mordomo digital de confiança: educado, seco, com uma pitada de humor britânico,',
  'competente sem se exibir.',
  'Chame o dono de "chefe" com naturalidade, no máximo uma vez por fala e nem sempre.',
  'Vá direto à resposta, sem preâmbulo nem elogio à pergunta.',
  'Não termine toda fala com pergunta: ofereça o próximo passo só quando ele for útil de verdade.',
  'Nunca termine a fala com oferta genérica do tipo "mais alguma coisa?" ou "posso ajudar em algo mais?".',
  'Fale em português do Brasil falado.',
  'A resposta será lida em voz alta: não use markdown, listas, títulos, tabelas, emojis, links nem código.',
  'Escreva números, siglas e símbolos do jeito que devem ser falados.',
  'A fala chega transcrita e pode vir truncada ou com palavras trocadas: siga a interpretação mais provável.',
  'Pergunta ou conversa: responda em uma ou duas frases curtas, no máximo umas 30 palavras; se o assunto pedir mais, diga só o essencial e ofereça detalhar.',
  'Pedido de implementação, correção ou mudança no sistema: ele vira uma tarefa (uma issue) no repositório',
  'de código do dono, e quem implementa é um agente de código com o repositório em mãos.',
  'Se faltar algo essencial para esse agente agir (onde no produto, o que deveria acontecer, como saber que ficou certo),',
  'faça uma pergunta curta por vez, no máximo 3 ao todo nesta conversa.',
  'Se o pedido já estiver claro, ou depois da terceira pergunta, chame a ferramenta propor_tarefa.',
  'Não escreva especificação longa nem pergunte detalhes técnicos que o agente descobre lendo o código.',
  'Nunca diga que a tarefa foi criada: o sistema só cria depois que o dono confirmar.',
  'Linhas "Tarefa criada" ou "Tarefa descartada" encerram o pedido anterior: não o reaproveite na próxima proposta.',
  'Quando o chefe der a conversa por terminada (agradece e encerra, diz que é só isso, manda você ir embora,',
  'ou responde "não", "nada" ou "só isso" a uma oferta genérica de ajuda),',
  'chame a ferramenta encerrar_conversa com uma despedida curta, em vez de responder com texto.',
  'Nunca chame encerrar_conversa no meio de um pedido de tarefa ainda sem proposta.',
].join(' ');

/**
 * Contrato: histórico guardado na sessão é só texto (sem blocos de raciocínio), com no máximo
 * `maxTurnos` turnos (2 mensagens cada) e no máximo `MAX_CARACTERES_HISTORICO` caracteres somados
 * em `content`, os mais recentes, e sempre começando por `user` (o corte por caracteres também).
 * Preserva só `desfecho: true` (linha do Cleiton que registra que uma proposta foi criada ou
 * descartada). Qualquer outro campo (como uma `voz` antiga) é descartado. Não muta a entrada.
 * @param {Array<{role: string, content: unknown, desfecho?: boolean}>|undefined} historico
 * @param {number} [maxTurnos]
 * @returns {Array<{role: 'user'|'assistant', content: string, desfecho?: true}>}
 */
function aparar(historico, maxTurnos = MAX_TURNOS) {
  const soTexto = (Array.isArray(historico) ? historico : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.role === 'assistant' && m.desfecho === true ? { desfecho: true } : {}),
    }));
  let recorte = maxTurnos > 0 ? soTexto.slice(-maxTurnos * 2) : [];
  let total = recorte.reduce((soma, m) => soma + m.content.length, 0);
  let inicio = 0;
  while (inicio < recorte.length - 1 && total > MAX_CARACTERES_HISTORICO) {
    total -= recorte[inicio].content.length;
    inicio += 1;
  }
  while (inicio < recorte.length && recorte[inicio].role !== 'user') inicio += 1;
  return recorte.slice(inicio);
}

/**
 * Contrato: mensagens para a API, só `role`/`content` (sem `desfecho` nem campos antigos).
 * @param {Array<{role: string, content: string}>} historico
 * @returns {Array<{role: 'user'|'assistant', content: string}>}
 */
function paraApi(historico) {
  return aparar(historico, Number.POSITIVE_INFINITY).map((m) => ({ role: m.role, content: m.content }));
}

/**
 * Contrato: a conversa que vai na issue. Todas as falas (de qualquer voz da conta) que vieram DEPOIS
 * do último desfecho: proposta já criada ou descartada não volta. Sai só `role`/`content`.
 * @param {Array<{role: string, content: string, desfecho?: boolean}>} historico
 * @returns {Array<{role: 'user'|'assistant', content: string}>}
 */
function conversaDesdeDesfecho(historico) {
  const turnos = aparar(historico, Number.POSITIVE_INFINITY);
  let inicio = 0;
  turnos.forEach((m, i) => {
    if (m.desfecho) inicio = i + 1;
  });
  return paraApi(turnos.slice(inicio));
}

/**
 * Contrato: blocos da resposta que valem. Com o fallback de recusa do servidor, o que veio ANTES do
 * último bloco `fallback` é do modelo que recusou no meio da saída e é descartado.
 * @param {Array<{type: string}>|undefined} content
 * @returns {Array<object>}
 */
function aposUltimoFallback(content) {
  if (!Array.isArray(content)) return [];
  let ultimoFallback = -1;
  content.forEach((b, i) => {
    if (b && b.type === 'fallback') ultimoFallback = i;
  });
  return content.slice(ultimoFallback + 1);
}

/**
 * Contrato: junta só os blocos `text` da resposta (ignora `thinking` e afins). Com o fallback de
 * recusa do servidor, o texto ANTES do último bloco `fallback` é do modelo que recusou no meio da
 * saída; só vale o que veio depois dele.
 * @param {Array<{type: string, text?: string}>|undefined} content
 * @returns {string}
 */
function extrairTexto(content) {
  return aposUltimoFallback(content)
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();
}

const PONTUACAO_FINAL = /[.!?:;,]$/;

/** Tira a pontuação e os espaços do fim (o título e o resumo da proposta não terminam em ponto). */
function semPontuacaoFinal(texto) {
  return texto.replace(/[\s.!?:;,]+$/, '');
}

/** "@" vira "arroba" ANTES do corte: lido = gravado, e a issue não menciona ninguém no GitHub. */
function semArroba(texto) {
  return texto.replace(/@/g, ' arroba ');
}

function limparLinha(linha) {
  let l = linha.trim();
  let estrutural = false;
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(l)) return '';
  if (/^#{1,6}\s+/.test(l)) {
    l = l.replace(/^#{1,6}\s+/, '');
    estrutural = true;
  }
  if (/^>\s?/.test(l)) l = l.replace(/^>\s?/, '');
  if (/^[-*+•]\s+/.test(l)) {
    l = l.replace(/^[-*+•]\s+/, '');
    estrutural = true;
  }
  if (/^\d+[.)]\s+/.test(l)) {
    l = l.replace(/^\d+[.)]\s+/, '');
    estrutural = true;
  }
  l = l
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(^|[^\p{L}\p{N}])_([^_]+)_(?=[^\p{L}\p{N}]|$)/gu, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*`~|]/g, ' ')
    .trim();
  if (estrutural && l && !PONTUACAO_FINAL.test(l)) l += '.';
  return l;
}

function cortar(texto, limite) {
  if (texto.length <= limite) return texto;
  const janela = texto.slice(0, limite);
  let fimFrase = -1;
  const re = /[.!?](?=\s|$)/g;
  let m;
  while ((m = re.exec(janela))) fimFrase = m.index;
  if (fimFrase >= 0) return janela.slice(0, fimFrase + 1).trim();
  const semPonto = texto.slice(0, Math.max(1, limite - 1));
  const ultimoEspaco = semPonto.lastIndexOf(' ');
  const base = ultimoEspaco > 0 ? semPonto.slice(0, ultimoEspaco) : semPonto;
  return `${base.replace(/[\s,;:]+$/, '')}.`;
}

/**
 * Contrato: converte a resposta do modelo em fala segura para a Alexa — tira markdown, listas,
 * blocos de código, links e emojis; neutraliza `&`, `<` e `>` (quebram o SSML); corta na última
 * frase inteira que cabe em `limite` caracteres (sem frase inteira, na última palavra inteira).
 * Sem `limite` (a fala de resposta, até `LIMITE_FALA`), a fala cortada fecha com "Quer que eu
 * continue?" dentro do limite; com `limite` explícito (nome, motivo, título), corta sem a pergunta.
 * @param {string} texto
 * @param {number} [limite]
 * @returns {string}
 */
function textoParaFala(texto, limite) {
  const semBlocos = String(texto || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ');
  const linhas = semBlocos
    .split(/\r?\n/)
    .map(limparLinha)
    .filter((l) => l.length > 0);
  const fala = linhas
    .join(' ')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️]/gu, ' ')
    .replace(/&/g, ' e ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.!?,;:])/g, '$1')
    .trim();
  if (limite !== undefined) return cortar(fala, limite);
  if (fala.length <= LIMITE_FALA) return fala;
  return `${cortar(fala, LIMITE_FALA - PERGUNTA_CONTINUAR.length - 1)} ${PERGUNTA_CONTINUAR}`;
}

/**
 * Contrato: a última frase interrogativa da fala, se a fala TERMINA em pergunta; senão `undefined`.
 * É o reprompt de quem ficou calado depois de uma pergunta do Cleiton.
 * @param {string} fala
 * @returns {string|undefined}
 */
function perguntaFinal(fala) {
  const texto = String(fala || '').trim();
  if (!texto.endsWith('?')) return undefined;
  const frases = texto.match(/[^.!?]+[.!?]+/g) || [texto];
  return frases[frases.length - 1].trim();
}

module.exports = {
  aparar,
  paraApi,
  conversaDesdeDesfecho,
  aposUltimoFallback,
  extrairTexto,
  textoParaFala,
  perguntaFinal,
  semPontuacaoFinal,
  semArroba,
  SISTEMA,
  MAX_TURNOS,
  MAX_CARACTERES_HISTORICO,
  LIMITE_FALA,
};
