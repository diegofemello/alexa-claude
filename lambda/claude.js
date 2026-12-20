'use strict';

const {
  aparar,
  paraApi,
  aposUltimoFallback,
  extrairTexto,
  textoParaFala,
  semPontuacaoFinal,
  semArroba,
  SISTEMA,
  MAX_TURNOS,
} = require('./conversa');
const { LIMITE_RESUMO, MAX_TITULO } = require('./tarefa');

const MODELO = 'claude-opus-5-5';
const BETA_FALLBACK = 'server-side-fallback-2026-07-01';
const MAX_TOKENS = 4096;

const FOLGA_MS = 500;
const TIMEOUT_MIN_MS = 1000;
const TIMEOUT_MAX_MS = 6000;

const FALA_TEMPO_ESGOTADO = 'Demorei demais para pensar nessa. Tenta uma pergunta mais curta, chefe.';
const FALA_RECUSA = 'Essa eu prefiro não responder. Tenta perguntar de outro jeito.';
const FALA_VAZIA = 'Fiquei sem resposta para essa. Tenta perguntar de outro jeito.';
const FALA_DESPEDIDA = 'Até mais, chefe.';
const FALA_NAO_SEI_FAZER = 'Essa ação eu não sei fazer por voz, chefe.';

const SISTEMA_QUER_TAREFA = 'A fala atual foi dita como tarefa: trate-a como pedido de implementação.';

const DATA_DE_BRASILIA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  dateStyle: 'full',
  timeStyle: 'short',
});

/**
 * Ferramentas do roteador (`propor_tarefa` e `encerrar_conversa`). `strict: true` garante o formato;
 * o tamanho (que o modo estrito não aceita no schema) é cortado em código antes de pendurar.
 * `tool_choice` é `auto` com uma ferramenta por resposta: `any`/`tool` dão 400 no Opus 5.5.
 */
const FERRAMENTA_TAREFA = {
  name: 'propor_tarefa',
  description:
    'Propõe ao dono criar uma tarefa de implementação no repositório configurado. Chame quando o pedido estiver ' +
    'claro o bastante para um agente de código agir, ou depois de 3 perguntas de esclarecimento. O sistema lê ' +
    'a proposta em voz alta e só cria a tarefa se o dono disser sim; não chame para perguntas comuns.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      titulo: {
        type: 'string',
        description: 'Título curto da tarefa, até 8 palavras, em português, sem pontuação final.',
      },
      resumo: {
        type: 'string',
        description:
          'Resumo lido em voz alta, em uma ou duas frases e no máximo 200 caracteres: o que mudar, onde, ' +
          'e como saber que ficou certo. Sem markdown.',
      },
    },
    required: ['titulo', 'resumo'],
    additionalProperties: false,
  },
};

const FERRAMENTA_ENCERRAR = {
  name: 'encerrar_conversa',
  description:
    'Encerra a conversa por voz e fecha a skill. Chame quando o chefe der a conversa por terminada: agradece ' +
    'e encerra, diz que é só isso, que não precisa de mais nada, manda você ir embora, ou responde "não", ' +
    '"nada" ou "só isso" a uma oferta genérica de ajuda. Não chame no meio de um pedido de tarefa, nem quando ' +
    'o "não" responde a uma pergunta concreta sua sobre o pedido.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      despedida: {
        type: 'string',
        description: 'Despedida curta lida em voz alta antes de fechar, uma frase, sem markdown.',
      },
    },
    required: ['despedida'],
    additionalProperties: false,
  },
};

function montarSistema({ querTarefa, agora }) {
  const partes = [SISTEMA];
  partes.push(`Agora são ${DATA_DE_BRASILIA.format(agora)}, horário de Brasília.`);
  if (querTarefa) partes.push(SISTEMA_QUER_TAREFA);
  return partes.join(' ');
}

/** Opções da chamada ao SDK dentro do orçamento da fala; sem orçamento, vale o tempo do cliente (6 s). */
function opcoesDaChamada(restanteMs) {
  const restante = restanteMs();
  if (!Number.isFinite(restante)) return undefined;
  return { timeout: Math.max(TIMEOUT_MIN_MS, Math.min(TIMEOUT_MAX_MS, restante - FOLGA_MS)) };
}

/** Normaliza a entrada de `propor_tarefa` para fala, já nos limites; `undefined` se não servir. */
function normalizarProposta(input) {
  const { titulo, resumo } = input || {};
  if (typeof titulo !== 'string' || typeof resumo !== 'string') return undefined;
  const t = semPontuacaoFinal(textoParaFala(semArroba(titulo), MAX_TITULO));
  const r = semPontuacaoFinal(textoParaFala(semArroba(resumo), LIMITE_RESUMO));
  if (!t || !r) return undefined;
  return { titulo: t, resumo: r };
}

/**
 * O SDK expõe as classes de erro como estáticas da classe do cliente
 * (`Anthropic.APIConnectionTimeoutError`); ler pelo construtor evita importar o SDK aqui,
 * o que deixa este módulo testável com `node --test` sem `node_modules`.
 */
function ehTempoEsgotado(cliente, erro) {
  const Classe = cliente && cliente.constructor && cliente.constructor.APIConnectionTimeoutError;
  return typeof Classe === 'function' && erro instanceof Classe;
}

/**
 * Contrato: um turno da conversa por voz = UMA chamada ao Claude, com as ferramentas `propor_tarefa`
 * e `encerrar_conversa`.
 * - Envia a sessão até 20 turnos (os 19 anteriores + a fala) e o teto de caracteres de `aparar`, só
 *   texto e só `role`/`content` (`paraApi`); o histórico devolvido também é só texto (sem raciocínio
 *   nem `tool_use`/`tool_result`), e a proposta entra como "Proposta de tarefa: <titulo> — <resumo>".
 * - O system leva a data e a hora de Brasília de `opcoes.agora` (padrão: agora).
 * - Sem ferramenta, o texto do Claude JÁ COMO FALADO (`textoParaFala`) vem em `texto` e é o que
 *   entra no histórico: resposta OU pergunta de esclarecimento.
 * - Com `propor_tarefa`, vale só a proposta (o texto e um `encerrar_conversa` que vierem junto são
 *   descartados: não se encerra com tarefa por confirmar): `proposta` já cortada (título ≤ 60,
 *   resumo ≤ 200 caracteres, sem pontuação final) — é o texto lido E o gravado na issue.
 * - Só com `encerrar_conversa`: `encerrar: true` e `texto` = a despedida como fala (vazia ou fora do
 *   formato = `FALA_DESPEDIDA`), que entra no histórico.
 * - `querTarefa` avisa o Claude que a fala foi dita como tarefa.
 * - Proposta cortada por `max_tokens` (`proposta-truncada`) ou fora do formato (`proposta-invalida`)
 *   vira `FALA_VAZIA` com o histórico intacto.
 * - Tempo limite do cliente (6 s, sem novas tentativas, configurado em index.js) vira
 *   `FALA_TEMPO_ESGOTADO` com o histórico intacto.
 * - `stop_reason === "refusal"` vira `FALA_RECUSA`; a recusa não entra no histórico.
 * - `tool_use` com nome fora das duas ferramentas (o modelo inventou) vira `FALA_NAO_SEI_FAZER` e
 *   `motivo` "ferramenta-inventada:<nomes>"; nada é pendurado.
 * - Qualquer outro erro sobe para quem chamou registrar no log.
 * - `opcoes.restanteMs` (orçamento da fala, em ms) limita o `timeout` da chamada ao SDK.
 * @param {{ beta: { messages: { create: Function } } }} cliente instância do SDK (ou dublê)
 * @param {Array<{role: string, content: unknown}>} historico
 * @param {string} fala transcrição do que o dono disse
 * @param {{ querTarefa?: boolean, agora?: Date, restanteMs?: () => number }} [opcoes]
 * @returns {Promise<{ texto?: string, proposta?: { titulo: string, resumo: string }, encerrar?: true,
 *   historico: Array<{role: string, content: string}>, motivo?: string }>}
 */
async function conduzir(cliente, historico, fala, opcoes) {
  const querTarefa = Boolean(opcoes && opcoes.querTarefa);
  const agora = opcoes && opcoes.agora instanceof Date ? opcoes.agora : new Date();
  const restanteMs =
    opcoes && typeof opcoes.restanteMs === 'function' ? opcoes.restanteMs : () => Number.POSITIVE_INFINITY;
  const anterior = aparar(historico);
  const mensagens = [...aparar(anterior, MAX_TURNOS - 1), { role: 'user', content: fala }];

  const params = {
    model: MODELO,
    max_tokens: MAX_TOKENS,
    system: montarSistema({ querTarefa, agora }),
    messages: paraApi(mensagens),
    tools: [FERRAMENTA_TAREFA, FERRAMENTA_ENCERRAR],
    tool_choice: { type: 'auto', disable_parallel_tool_use: false },
    output_config: { effort: 'low' },
    betas: [BETA_FALLBACK],
    fallbacks: 'default',
  };

  let resposta;
  try {
    resposta = await cliente.beta.messages.create(params, opcoesDaChamada(restanteMs));
  } catch (erro) {
    if (ehTempoEsgotado(cliente, erro)) {
      return { texto: FALA_TEMPO_ESGOTADO, historico: anterior, motivo: 'tempo-esgotado' };
    }
    throw erro;
  }

  if (resposta.stop_reason === 'refusal') {
    const categoria = resposta.stop_details && resposta.stop_details.category;
    return { texto: FALA_RECUSA, historico: anterior, motivo: `recusa:${categoria || 'sem-categoria'}` };
  }

  const validos = aposUltimoFallback(resposta.content);
  const chamadaDe = (nome) => validos.find((b) => b && b.type === 'tool_use' && b.name === nome);
  const chamada = chamadaDe(FERRAMENTA_TAREFA.name);
  if (chamada) {
    if (resposta.stop_reason === 'max_tokens') {
      return { texto: FALA_VAZIA, historico: anterior, motivo: 'proposta-truncada' };
    }
    const proposta = normalizarProposta(chamada.input);
    if (!proposta) return { texto: FALA_VAZIA, historico: anterior, motivo: 'proposta-invalida' };
    return {
      proposta,
      historico: aparar([
        ...mensagens,
        { role: 'assistant', content: `Proposta de tarefa: ${proposta.titulo} — ${proposta.resumo}` },
      ]),
    };
  }

  const fim = chamadaDe(FERRAMENTA_ENCERRAR.name);
  if (fim) {
    const despedida = fim.input && typeof fim.input.despedida === 'string' ? fim.input.despedida : '';
    const dita = textoParaFala(despedida) || FALA_DESPEDIDA;
    return {
      texto: dita,
      encerrar: true,
      historico: aparar([...mensagens, { role: 'assistant', content: dita }]),
    };
  }

  const inventadas = validos.filter((b) => b && b.type === 'tool_use').map((b) => String(b.name));
  if (inventadas.length) {
    return {
      texto: FALA_NAO_SEI_FAZER,
      motivo: `ferramenta-inventada:${inventadas.join(',')}`,
      historico: aparar([...mensagens, { role: 'assistant', content: FALA_NAO_SEI_FAZER }]),
    };
  }

  const texto = textoParaFala(extrairTexto(resposta.content));
  if (!texto) {
    return { texto: FALA_VAZIA, historico: anterior, motivo: `vazia:${resposta.stop_reason}` };
  }

  return {
    texto,
    historico: aparar([...mensagens, { role: 'assistant', content: texto }]),
  };
}

module.exports = {
  conduzir,
  ehTempoEsgotado,
  MODELO,
  BETA_FALLBACK,
  FERRAMENTA_TAREFA,
  FERRAMENTA_ENCERRAR,
  FALA_TEMPO_ESGOTADO,
  FALA_RECUSA,
  FALA_VAZIA,
  FALA_DESPEDIDA,
  FALA_NAO_SEI_FAZER,
};
