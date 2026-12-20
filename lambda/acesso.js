'use strict';

/**
 * Contrato: só responde quem está na lista de permitidos. Lista vazia ou ausente recusa todos
 * (falha fechada: USUARIOS_PERMITIDOS esquecida não abre a skill para qualquer conta Amazon).
 * @param {string|undefined} userId userId da Alexa (amzn1.ask.account.…)
 * @param {string[]|undefined} permitidos
 * @returns {boolean}
 */
function autorizado(userId, permitidos) {
  if (typeof userId !== 'string' || userId.trim() === '') return false;
  if (!Array.isArray(permitidos) || permitidos.length === 0) return false;
  return permitidos.includes(userId);
}

module.exports = { autorizado };
