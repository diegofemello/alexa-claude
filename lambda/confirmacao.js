'use strict';

/**
 * Contrato: estado puro da pendência de confirmação guardada nos atributos da sessão.
 * A pendência guarda só a tarefa; qualquer voz da conta liberada resolve ("sim" cria, "não"
 * descarta). Nenhuma função muta a sessão recebida; quem chama grava a `sessao` devolvida.
 */

/**
 * @param {object|undefined} sessao atributos da sessão
 * @param {object} tarefa o que será executado se a resposta for "sim"
 * @returns {object} nova sessão com `pendente: { tarefa }`
 */
function pendurar(sessao, tarefa) {
  if (!tarefa || typeof tarefa !== 'object') {
    throw new Error('pendurar: tarefa ausente; nada para confirmar');
  }
  return { ...(sessao || {}), pendente: { tarefa } };
}

/**
 * @param {object|undefined} sessao atributos da sessão
 * @param {'sim'|'nao'} resposta
 * @returns {{ acao: 'criar'|'cancelar'|'nada', tarefa?: object, sessao: object }}
 */
function resolver(sessao, resposta) {
  const atual = { ...(sessao || {}) };
  const pendente = atual.pendente;
  if (!pendente || !pendente.tarefa) return { acao: 'nada', sessao: atual };
  if (resposta !== 'sim' && resposta !== 'nao') return { acao: 'nada', sessao: atual };
  delete atual.pendente;
  return { acao: resposta === 'sim' ? 'criar' : 'cancelar', tarefa: pendente.tarefa, sessao: atual };
}

module.exports = { pendurar, resolver };
