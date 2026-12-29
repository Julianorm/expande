// Rotina de conferência: busca as liquidações dos últimos 2 dias no Sicoob, processa o que
// o aviso (webhook) não pegou e tenta de novo o que deu erro. Usada pelo Cron e pelo botão "Rodar agora".
const { unzipSync, strFromU8 } = require('fflate');
const sicoob = require('./sicoob');
const egestor = require('./egestor');
const store = require('./db');
const { processar, hojeLocal, normalizar } = require('./conciliar');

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

async function repararRegistros(eg) {
  const out = { corrigidos: 0, removidos: 0 };
  for (const reg of await store.registrosDaMovimentacaoIncompletos()) {
    const ev = normalizar(reg.payload || {});
    const repetido = ev.codigo_barras ? await store.buscarPorCodigoBarras(ev.codigo_barras, reg.id_baixa) : null;
    if (repetido && repetido.origem === 'webhook') {
      await store.apagarEvento(reg.id_baixa);
      out.removidos++;
      continue;
    }
    const campos = { valor_pago: ev.valor_pago || reg.valor_pago, codigo_barras: ev.codigo_barras || reg.codigo_barras };
    const codBoleto = /^\d+$/.test(String(ev.seu_numero || '')) ? Number(ev.seu_numero) : reg.egestor_boleto;
    if (codBoleto) {
      try {
        const b = await eg.boleto(codBoleto);
        const bol = b && b.data ? b.data : b;
        if (bol && Math.round(Number(bol.valor) * 100) === Math.round(Number(ev.valor_boleto) * 100)) {
          campos.nome_pagador = bol.contatoNome || bol.nomeContato || reg.nome_pagador;
          campos.egestor_boleto = codBoleto;
        }
      } catch { /* mantém como está */ }
    }
    await store.atualizarEvento(reg.id_baixa, campos);
    out.corrigidos++;
  }
  return out;
}

async function executar({ debug = false } = {}) {
  const modo = process.env.CONCILIACAO_MODO;
  // Guarda a lista de boletos em aberto por vencimento durante a execução (poupa o limite do eGestor)
  const memo = {};
  const memoTodos = {};
  const jaBaixados = new Set();
  const egestorRodada = {
    ...egestor,
    boletosAbertosPorVencimento: async (d) => {
      memo[d] = memo[d] || egestor.boletosAbertosPorVencimento(d);
      return (await memo[d]).filter((b) => !jaBaixados.has(String(b.codigo)));
    },
    marcarBaixado: (codigo) => jaBaixados.add(String(codigo)),
    boletosPorVencimento: (d) => (memoTodos[d] = memoTodos[d] || egestor.boletosPorVencimento(d)),
  };
  const deps = { egestor: egestorRodada, store, modo };
  const relatorio = { modo: modo === 'real' ? 'real' : 'simulacao', contagem: {} };
  const contar = (s) => (relatorio.contagem[s] = (relatorio.contagem[s] || 0) + 1);

  // Acerta registros antigos da conferência diária que ficaram sem nome/valor ou repetidos
  try {
    const r = await repararRegistros(egestor);
    if (r.corrigidos || r.removidos) relatorio.reparo = r;
  } catch (err) {
    relatorio.erroReparo = String(err.message || err).slice(0, 300);
  }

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
  const status = modo === 'real' ? ['erro', 'recebido', 'simulado', 'pendente'] : ['erro', 'recebido', 'pendente'];
  for (const ev of await store.eventosParaReprocessar(status)) {
    contar('reprocessado_' + (await processar(ev.payload, ev.origem, deps)).status);
  }
  return relatorio;
}

module.exports = { executar };
