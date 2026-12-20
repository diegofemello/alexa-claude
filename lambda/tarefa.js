'use strict';

const PREFIXO_TITULO = '[voz] ';
const MAX_TITULO = 60;
const ETIQUETA = 'ia-tarefa';
const TEMPO_LIMITE_GITHUB_MS = 6000;
/** Maior resumo lido na confirmação; o corte é aplicado ANTES de pendurar, e a issue grava o mesmo texto. */
const LIMITE_RESUMO = 200;

const AVISO_TRANSCRICAO =
  'criada por voz; a transcrição pode ter erros — se estiver ambígua, pergunte na issue em vez de adivinhar.';

function resumirTitulo(titulo) {
  if (titulo.length <= MAX_TITULO) return titulo;
  const janela = titulo.slice(0, MAX_TITULO - 1);
  const ultimoEspaco = janela.lastIndexOf(' ');
  const base = ultimoEspaco > 20 ? janela.slice(0, ultimoEspaco) : janela;
  return `${base.replace(/[\s,;:.]+$/, '')}…`;
}

/** Uma linha só e sem "@": menção no corpo notificaria alguém no GitHub. */
function umaLinha(texto) {
  return String(texto || '').replace(/@/g, '(at)').replace(/\s+/g, ' ').trim();
}

/**
 * Contrato: monta a issue que será criada no repositório configurado.
 * Título `[voz] ` + até 60 caracteres do título; corpo com a data, o aviso de transcrição, o resumo
 * (o MESMO texto lido na confirmação) e a conversa literal, fala por fala ("Dono"/"Cleiton"), com "@"
 * trocado por "(at)"; etiqueta `ia-tarefa` (quem automatiza a implementação escuta esta etiqueta). Quem chama já recorta a
 * conversa (`conversaDesdeDesfecho`): toda fala `user` recebida aqui é rotulada "Dono", de qualquer
 * voz da conta liberada.
 * @param {{ titulo: string, resumo: string, conversa?: Array<{role: string, content: string}> }} proposta
 * @param {Date} agora
 * @returns {{ title: string, body: string, labels: string[] }}
 */
function montarIssue(proposta, agora) {
  const { titulo, resumo, conversa } = proposta || {};
  const tituloLimpo = umaLinha(titulo);
  const resumoLimpo = umaLinha(resumo);
  if (!tituloLimpo) throw new Error('montarIssue: título vazio; o Claude propôs a tarefa sem título');
  if (!resumoLimpo) throw new Error('montarIssue: resumo vazio; o Claude propôs a tarefa sem resumo');
  const falas = (Array.isArray(conversa) ? conversa : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => `- ${m.role === 'user' ? 'Dono' : 'Cleiton'}: ${umaLinha(m.content)}`);
  const body = [
    `Tarefa pedida por voz na skill "Meu Claude" (Cleiton) em ${agora.toISOString()}.`,
    '',
    `> Aviso: ${AVISO_TRANSCRICAO}`,
    '',
    '## Resumo',
    '',
    resumoLimpo,
    '',
    '## Conversa',
    '',
    ...(falas.length > 0 ? falas : ['(sem conversa registrada)']),
  ].join('\n');
  return { title: `${PREFIXO_TITULO}${resumirTitulo(tituloLimpo)}`, body, labels: [ETIQUETA] };
}

/**
 * Contrato: cria a issue pela API REST do GitHub. Sucesso é só `201 Created`; qualquer outro
 * status lança erro com status e mensagem da API (sem o token).
 * @param {Function} fetchFn `fetch` nativo (ou dublê)
 * @param {{ token: string, owner: string, repo: string }} destino
 * @param {{ title: string, body: string, labels: string[] }} issue
 * @returns {Promise<{ numero: number, url: string }>}
 */
async function criarIssue(fetchFn, destino, issue) {
  const { token, owner, repo } = destino || {};
  if (!token || !owner || !repo) {
    throw erroDeCriacao(
      'criarIssue: configuração do GitHub incompleta (GITHUB_TOKEN, GITHUB_OWNER ou GITHUB_REPO vazio nas variáveis de ambiente da Lambda)',
      false,
    );
  }
  if (typeof fetchFn !== 'function') {
    throw erroDeCriacao('criarIssue: fetch indisponível neste runtime (o fetch global exige Node 18 ou mais)', false);
  }
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const opcoes = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'meu-claude-alexa',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify(issue),
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    opcoes.signal = AbortSignal.timeout(TEMPO_LIMITE_GITHUB_MS);
  }

  let resposta;
  try {
    resposta = await fetchFn(url, opcoes);
  } catch (erro) {
    throw erroDeCriacao(
      `POST em ${owner}/${repo} sem resposta (${(erro && erro.name) || 'Error'}: ${(erro && erro.message) || erro}); ` +
        'a issue pode ter sido criada — confira no GitHub antes de repetir',
      true,
    );
  }

  let corpo = null;
  try {
    corpo = await resposta.json();
  } catch (_) {
    corpo = null;
  }

  if (resposta.status === 201) {
    return { numero: corpo ? corpo.number : undefined, url: corpo ? corpo.html_url : undefined };
  }
  const mensagem = corpo && corpo.message ? corpo.message : 'resposta sem mensagem';
  const detalhes = corpo && Array.isArray(corpo.errors) ? ` ${JSON.stringify(corpo.errors)}` : '';
  const talvez = resposta.status >= 500;
  throw erroDeCriacao(
    `GitHub ${talvez ? 'falhou' : 'recusou'} ao criar a issue em ${owner}/${repo}: status ${resposta.status} — ` +
      `${mensagem}${detalhes}${talvez ? '; a issue pode ter sido criada — confira no GitHub antes de repetir' : ''}`,
    talvez,
  );
}

/**
 * Erro de criação com `talvezCriada`: `true` quando o POST pode ter gravado a issue (queda de rede,
 * tempo esgotado, 5xx); `false` quando o GitHub recusou de vez (4xx, configuração).
 */
function erroDeCriacao(mensagem, talvezCriada) {
  const erro = new Error(mensagem);
  erro.name = 'ErroCriacaoIssue';
  erro.talvezCriada = talvezCriada;
  return erro;
}

module.exports = { montarIssue, criarIssue, AVISO_TRANSCRICAO, ETIQUETA, LIMITE_RESUMO, MAX_TITULO };
