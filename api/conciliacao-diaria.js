// Rotina diária (Vercel Cron): busca no Sicoob as liquidações dos últimos 2 dias e
// garante que nenhuma baixa ficou para trás (ex.: webhook que falhou).
const { unzipSync, strFromU8 } = require('fflate');
const sicoob = require('./_lib/sicoob');
const egestor = require('./_lib/egestor');
const store = require('./_lib/db');
const { processar, hojeLocal } = require('./_lib/conciliar');

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function autorizado(req) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo) return false;
  return req.headers.authorization === `Bearer ${segredo}` || req.query.admin === segredo;
}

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
  for (let i = 0; i < 12 && !ids; i++) {
    await esperar(4000);
    const c = await sicoob.consultarMovimentacao(codigo);
    if (c.status === 200 && c.data && c.data.resultado && c.data.resultado.idArquivos) ids = c.data.resultado.idArquivos;
  }
  if (!ids) return { codigo, registros: [], aviso: 'Arquivo ainda não ficou pronto; tenta de novo na próxima execução.' };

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

module.exports = async (req, res) => {
  if (!autorizado(req)) return res.status(401).json({ erro: 'não autorizado' });
  const modo = process.env.CONCILIACAO_MODO;
  const deps = { egestor, store, modo };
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
    if (req.query.debug === '1') relatorio.amostra = registros.slice(0, 2);
    for (const reg of registros) contar((await processar(reg, 'movimentacao', deps)).status);
  } catch (err) {
    relatorio.erroMovimentacao = String(err.message || err);
  }

  // Tenta de novo o que falhou antes (e, no modo real, o que estava só simulado)
  const status = modo === 'real' ? ['erro', 'recebido', 'simulado'] : ['erro', 'recebido'];
  for (const ev of await store.eventosParaReprocessar(status)) {
    contar('reprocessado_' + (await processar(ev.payload, ev.origem, deps)).status);
  }

  return res.status(200).json(relatorio);
};

module.exports.config = { maxDuration: 60 };
