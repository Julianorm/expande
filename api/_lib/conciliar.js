// Cruza um pagamento informado pelo Sicoob com o boleto/recebimento do eGestor e dá a baixa.
//
// Status gravados na tabela conciliacao_sicoob:
//   recebido  – evento guardado, ainda não processado
//   simulado  – modo simulação: achou o recebimento, mas NÃO deu baixa
//   baixado   – baixa feita no eGestor
//   ignorado  – recebimento já estava quitado no eGestor
//   pendente  – precisa de conferência manual (ver coluna "detalhe")
//   erro      – falha técnica; a rotina diária tenta de novo

const { proximoDiaUtil } = require('./datas');

const TZ = 'America/Sao_Paulo';
const centavos = (v) => Math.round(Number(v || 0) * 100);
const digitos = (s) => String(s || '').replace(/\D/g, '');

function pick(obj, ...chaves) {
  for (const k of chaves) {
    if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

// Data local (Brasília) em yyyy-mm-dd a partir de um ISO em UTC ou de uma data simples
function dataLocal(valor) {
  if (!valor) return undefined;
  const s = String(valor);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
    const [d, m, a] = s.split('/');
    return `${a}-${m}-${d}`;
  }
  const dt = new Date(s);
  if (isNaN(dt)) return undefined;
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(dt);
}

function hojeLocal(deslocDias = 0) {
  return dataLocal(new Date(Date.now() + deslocDias * 86400000).toISOString());
}

// Aceita o formato do webhook ({ idWebhook, tipoMovimento, dados: {...} }) e registros do arquivo de movimentação
function normalizar(raw) {
  const d = raw && raw.dados ? raw.dados : raw || {};
  const nossoNumero = pick(d, 'nossoNumero', 'numeroNossoNumero');
  const dataPagamento = dataLocal(
    pick(d, 'dataHoraSituacaoBaixa', 'dataPagamento', 'dataLiquidacao', 'dataMovimento', 'dataCredito')
  );
  const idBaixa = String(
    pick(d, 'numeroIdentificadorBaixa', 'numeroIdentificacaoBaixa') ||
      `${nossoNumero || digitos(pick(d, 'codigoBarrasBoleto', 'codigoBarras'))}-${dataPagamento || ''}`
  );
  return {
    id_baixa: idBaixa,
    nosso_numero: nossoNumero ? String(nossoNumero).replace(/^0+(?=\d)/, '') : null,
    seu_numero: pick(d, 'seuNumero') ? String(pick(d, 'seuNumero')) : null,
    codigo_barras: pick(d, 'codigoBarrasBoleto', 'codigoBarras') || null,
    valor_boleto: Number(pick(d, 'valorBoleto', 'valorTitulo', 'valor') || 0),
    valor_pago: Number(pick(d, 'valorPagamento', 'valorPago', 'valorLiquidado', 'valorRecebido') || 0),
    data_pagamento: dataPagamento || null,
    data_vencimento: dataLocal(pick(d, 'dataVencimento', 'dataVencimentoTitulo')) || null,
    cpf_cnpj_pagador: digitos(pick(d, 'cpfCnpjPagador', 'numeroCpfCnpjPagador')) || null,
    nome_pagador: pick(d, 'nomePagador') || null,
    cancelamento: pick(d, 'cancelamentoBaixa') === true,
  };
}

const cpfCnpjDoContato = (c) => {
  const x = c && (c.data || c);
  return digitos(pick(x || {}, 'cpfcnpj', 'cpfCnpj', 'cnpj', 'cpf', 'documento'));
};

// Encontra o boleto em aberto no eGestor que corresponde ao pagamento
async function localizarBoleto(ev, egestor) {
  if (!ev.data_vencimento) return { erro: 'Pagamento sem data de vencimento; não dá para cruzar.' };
  const abertos = await egestor.boletosAbertosPorVencimento(ev.data_vencimento);
  let cands = abertos.filter((b) => centavos(b.valor) === centavos(ev.valor_boleto));

  if (cands.length > 1 && ev.cpf_cnpj_pagador) {
    const filtrados = [];
    for (const b of cands) {
      const det = b.codContato ? null : await egestor.boleto(b.codigo);
      const codContato = b.codContato || (det && (det.codContato || (det.data && det.data.codContato)));
      if (!codContato) continue;
      const doc = cpfCnpjDoContato(await egestor.contato(codContato));
      if (doc && doc === ev.cpf_cnpj_pagador) filtrados.push(b);
    }
    cands = filtrados;
  }

  if (cands.length === 1) return { boleto: cands[0] };
  if (cands.length === 0) {
    return { semAberto: true, erro: `Nenhum boleto em aberto no eGestor com vencimento ${ev.data_vencimento} e valor ${ev.valor_boleto}.` };
  }
  return {
    erro: `${cands.length} boletos em aberto com mesmo vencimento, valor e pagador (códigos ${cands
      .map((b) => b.codigo)
      .join(', ')}). Conferir manualmente.`,
  };
}

// Define quanto baixar em cada recebimento do boleto
async function planejarBaixas(ev, boleto, egestor) {
  const codigos = boleto.codRecebimentos || [];
  if (codigos.length === 0) return { erro: `Boleto ${boleto.codigo} não tem recebimento vinculado.` };

  const recs = [];
  for (const cod of codigos) {
    const r = await egestor.recebimento(cod);
    recs.push(r && r.data ? r.data : r);
  }
  const abertos = recs.filter((r) => Number(r.situacao) === 20);
  if (abertos.length === 0) return { jaQuitado: true };
  if (abertos.length !== recs.length) {
    return { erro: `Boleto ${boleto.codigo}: parte dos recebimentos já está quitada. Conferir manualmente.` };
  }

  if (recs.length === 1) {
    return {
      baixas: [{ codigo: recs[0].codigo || codigos[0], valor: ev.valor_pago || ev.valor_boleto, dtComp: recs[0].dtComp }],
    };
  }

  // Vários recebimentos num boleto: só divide se o pagamento foi exatamente o valor do boleto
  const soma = recs.reduce((s, r) => s + centavos(r.valor), 0);
  if (centavos(ev.valor_pago) === centavos(ev.valor_boleto) && soma === centavos(ev.valor_boleto)) {
    return { baixas: recs.map((r, i) => ({ codigo: r.codigo || codigos[i], valor: Number(r.valor), dtComp: r.dtComp })) };
  }
  return {
    erro: `Boleto ${boleto.codigo} agrupa ${recs.length} recebimentos e o valor pago (${ev.valor_pago}) difere do total. Conferir manualmente.`,
  };
}

// Processa um pagamento. deps = { egestor, store, modo } (injetados para facilitar testes)
async function processar(raw, origem, deps) {
  const { egestor, store } = deps;
  const modo = deps.modo || 'simulacao';
  const ev = normalizar(raw);

  let existente = await store.buscarEvento(ev.id_baixa);
  // O arquivo de movimentação pode identificar o pagamento de outro jeito: usa o nosso número
  if (!existente && ev.nosso_numero && store.buscarPorNossoNumero) {
    const mesmo = await store.buscarPorNossoNumero(ev.nosso_numero, ev.data_pagamento);
    if (mesmo && ['baixado', 'ignorado', 'pendente'].includes(mesmo.status)) return mesmo;
  }
  if (existente && ['baixado', 'ignorado'].includes(existente.status)) return existente;
  if (existente && existente.status === 'simulado' && modo !== 'real') return existente;

  const base = {
    ...ev,
    origem: existente ? existente.origem : origem,
    payload: existente && existente.payload ? existente.payload : raw,
  };
  delete base.cancelamento;

  const salvar = (status, extra = {}) => store.salvarEvento({ ...base, status, ...extra });

  try {
    if (ev.cancelamento) {
      return salvar('pendente', { detalhe: 'Sicoob informou CANCELAMENTO desta baixa. Conferir no eGestor.' });
    }

    const achado = await localizarBoleto(ev, egestor);
    if (achado.erro) {
      // Conferência diária: sem boleto em aberto quase sempre é pagamento já baixado — não polui a tabela
      if (origem === 'movimentacao' && !existente && achado.semAberto) return { ...base, status: 'sem_aberto' };
      return salvar('pendente', { detalhe: achado.erro });
    }

    const plano = await planejarBaixas(ev, achado.boleto, egestor);
    const boletoCod = achado.boleto.codigo;
    if (plano.jaQuitado) {
      return salvar('ignorado', { egestor_boleto: boletoCod, detalhe: 'Recebimento já estava quitado no eGestor.' });
    }
    if (plano.erro) return salvar('pendente', { egestor_boleto: boletoCod, detalhe: plano.erro });

    const dtPgto = ev.data_pagamento || hojeLocal();
    const dtCred = proximoDiaUtil(dtPgto); // boleto: crédito no dia útil seguinte
    const resumo = plano.baixas.map((b) => `recebimento ${b.codigo}: R$ ${b.valor.toFixed(2)}`).join('; ');
    const comum = {
      egestor_boleto: boletoCod,
      egestor_recebimentos: plano.baixas.map((b) => Number(b.codigo)),
    };

    if (modo !== 'real') {
      return salvar('simulado', { ...comum, detalhe: `SIMULAÇÃO — baixaria (pagamento ${dtPgto}, crédito ${dtCred}): ${resumo}` });
    }

    const avisos = [];
    for (const b of plano.baixas) {
      // competência: mantém a do recebimento (data da venda)
      await egestor.receber(b.codigo, { valor: b.valor, dtPgto, dtComp: b.dtComp || dtPgto });
      try {
        const r = await egestor.editarRecebimento(b.codigo, { dtCred });
        if (r && r.dtCred && r.dtCred !== dtCred) avisos.push(`recebimento ${b.codigo}: data de crédito ficou ${r.dtCred}`);
      } catch (e) {
        avisos.push(`recebimento ${b.codigo}: não consegui ajustar a data de crédito (${String(e.message).slice(0, 200)})`);
      }
    }
    return salvar('baixado', {
      ...comum,
      detalhe: `Baixado (pagamento ${dtPgto}, crédito ${dtCred}): ${resumo}${avisos.length ? ' | ATENÇÃO: ' + avisos.join('; ') : ''}`,
      processado_em: new Date().toISOString(),
    });
  } catch (err) {
    return salvar('erro', { detalhe: String(err.message || err).slice(0, 1000) });
  }
}

module.exports = { processar, normalizar, dataLocal, hojeLocal };
