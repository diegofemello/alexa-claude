'use strict';

function lista(valor) {
  if (typeof valor !== 'string') return [];
  return valor
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function texto(valor) {
  return typeof valor === 'string' ? valor.trim() : '';
}

/**
 * Contrato: lê a configuração das variáveis de ambiente da Lambda (função pura: só olha o objeto
 * recebido). Listas são separadas por vírgula; lista ausente ou vazia = ninguém passa (falha fechada).
 * `avisos` diz o NOME de cada variável que falta e o efeito, nunca o valor de um segredo.
 *
 * Variáveis: ANTHROPIC_API_KEY, GITHUB_TOKEN, GITHUB_OWNER e GITHUB_REPO (repositório que recebe as
 * issues; sem padrão), USUARIOS_PERMITIDOS (userIds amzn1.ask.account.…), VOZ (nome de voz Polly da
 * fala; ausente ou vazia = voz padrão da Alexa, sem `<voice>`).
 * @param {Record<string, string|undefined>|undefined} env normalmente `process.env`
 */
function lerConfig(env) {
  const e = env || {};
  const config = {
    anthropicApiKey: texto(e.ANTHROPIC_API_KEY),
    githubToken: texto(e.GITHUB_TOKEN),
    githubOwner: texto(e.GITHUB_OWNER),
    githubRepo: texto(e.GITHUB_REPO),
    usuariosPermitidos: lista(e.USUARIOS_PERMITIDOS),
    voz: texto(e.VOZ),
  };

  const avisos = [];
  if (!config.anthropicApiKey) avisos.push('ANTHROPIC_API_KEY ausente: as perguntas ao Claude vão falhar.');
  if (!config.githubToken) avisos.push('GITHUB_TOKEN ausente: nenhuma tarefa vira issue.');
  if (!config.githubOwner) avisos.push('GITHUB_OWNER ausente: nenhuma tarefa vira issue.');
  if (!config.githubRepo) avisos.push('GITHUB_REPO ausente: nenhuma tarefa vira issue.');
  if (config.usuariosPermitidos.length === 0) {
    avisos.push('USUARIOS_PERMITIDOS vazia: ninguém usa a skill (o userId recusado aparece no log).');
  }
  return { ...config, avisos };
}

module.exports = { lerConfig };
