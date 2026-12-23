// Rotina de conferência: busca as liquidações dos últimos 2 dias no Sicoob, processa o que
// o aviso (webhook) não pegou e tenta de novo o que deu erro. Usada pelo Cron e pelo botão "Rodar agora".
const { unzipSync, strFromU8 } = require('fflate');
const sicoob = require('./sicoob');
const egestor = require('./egestor');
const store = require('./db');
const { processar, hojeLocal } = require('./conciliar');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Acha os registros dentro do JSON do arquivo (a estrutura exata pode variar)
function extrairRegistros(json) {
  if (Array.isArray(json)) return json;
  if (json && typeof json === 'object') {
    for (const v of Object.values(json)) {
      if (Array.isArray(v) && v.length && typeof v[0] === 'object') return v;
      if (v && typeof v === 'object') {
        const dentro = extrairRegistros(v);
        if (dentro.length) return dentro;
      }
    }
  }
  return [];
}

async function buscarLiquidacoes(dataInicial, dataFinal) {
  const sol = await sicoob.solicitarMovimentacao(dataInicial, dataFinal, 5);
  const codigo = sol.data && sol.data.resultado && sol.data.resultado.codigoSolicitacao;
  if (!codigo) throw new Error('Sicoob não devolveu código da solicitação: ' + JSON.stringify(sol.data));

  let ids = null;
  for (let i = 0; i < 8 && !ids; i++) {
    await esperar(3000);
    const c = await sicoob.consultarMovimentacao(codigo);
    if (c.status === 200 && c.data && c.data.resultado && c.data.resultado.idArquivos) ids = c.data.resultado.idArquivos;
  }
  if (!ids) return { codigo, registros: [], aviso: 'Arquivo do Sicoob ainda não ficou pronto; tenta de novo na próxima execução.' };

  const registros = [];
  for (const id of ids) {
    const d = await sicoob.baixarArquivoMovimentacao(codigo, id);
    const b64 = d.data && d.data.resultado && d.data.resultado.arquivo;
    if (!b64) continue;
    const arquivos = unzipSync(new Uint8Array(Buffer.from(b64, 'base64')));
    for (const conteudo of Object.values(arquivos)) {
      try { registros.push(...extrairRegistros(JSON.parse(strFromU8(conteudo)))); } catch { /* ignora arquivo não-JSON */ }
    }
  }
  return { codigo, registros };
}

async function executar({ debug = false } = {}) {
  const modo = process.env.CONCILIACAO_MODO;
  // Guarda a lista de boletos em aberto por vencimento durante a execução (poupa o limite do eGestor)
  const memo = {};
  const egestorRodada = {
    ...egestor,
    boletosAbertosPorVencimento: (d) => (memo[d] = memo[d] || egestor.boletosAbertosPorVencimento(d)),
  };
  const deps = { egestor: egestorRodada, store, modo };
  const relatorio = { modo: modo === 'real' ? 'real' : 'simulacao', contagem: {} };
  const contar = (s) => (relatorio.contagem[s] = (relatorio.contagem[s] || 0) + 1);

  try {
    if (!process.env.SICOOB_NUMERO_CLIENTE) {
      const n = await store.numeroClienteDosAvisos();
      sicoob.definirNumeroCliente(n);
      relatorio.numeroCliente = n ? `${n} (descoberto pelos avisos — cadastre em SICOOB_NUMERO_CLIENTE)` : 'ainda desconhecido';
    }
    const { codigo, registros, aviso } = await buscarLiquidacoes(hojeLocal(-1), hojeLocal(0));
    relatorio.solicitacao = codigo;
    relatorio.registrosNoArquivo = registros.length;
    if (aviso) relatorio.aviso = aviso;
    if (debug) relatorio.amostra = registros.slice(0, 2);
    for (const reg of registros) contar((await processar(reg, 'movimentacao', deps)).status);
  } catch (err) {
    relatorio.erroMovimentacao = String(err.message || err).slice(0, 500);
  }

  // Tenta de novo o que falhou antes (e, no modo real, o que estava só simulado)
  const status = modo === 'real' ? ['erro', 'recebido', 'simulado'] : ['erro', 'recebido'];
  for (const ev of await store.eventosParaReprocessar(status)) {
    contar('reprocessado_' + (await processar(ev.payload, ev.origem, deps)).status);
  }
  return relatorio;
}

module.exports = { executar };
