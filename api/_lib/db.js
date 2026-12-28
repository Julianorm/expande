// Acesso ao Supabase com a service role (só no servidor)
const { createClient } = require('@supabase/supabase-js');

let client;
function db() {
  if (!client) {
    // trim: remove espaços ou quebras de linha que vêm junto ao colar a chave
    const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\s/g, '');
    if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY não configurados.');
    client = createClient(url, key, { auth: { persistSession: false } });
  }
  return client;
}

const TABELA = 'conciliacao_sicoob';

async function buscarEvento(idBaixa) {
  const { data, error } = await db().from(TABELA).select('*').eq('id_baixa', idBaixa).maybeSingle();
  if (error) throw error;
  return data;
}

async function salvarEvento(registro) {
  const { data, error } = await db()
    .from(TABELA)
    .upsert({ ...registro, atualizado_em: new Date().toISOString() }, { onConflict: 'id_baixa' })
    .select()
    .single();
  if (error) throw error;
  return data;
}

async function eventosParaReprocessar(status = ['erro', 'recebido']) {
  const { data, error } = await db()
    .from(TABELA)
    .select('*')
    .in('status', status)
    .order('criado_em', { ascending: true })
    .limit(50);
  if (error) throw error;
  return data || [];
}

// Número do cliente que veio no último aviso de pagamento do Sicoob
async function numeroClienteDosAvisos() {
  const { data, error } = await db()
    .from(TABELA)
    .select('payload')
    .eq('origem', 'webhook')
    .order('criado_em', { ascending: false })
    .limit(20);
  if (error) throw error;
  for (const r of data || []) {
    const n = r.payload && r.payload.dados && r.payload.dados.numeroCliente;
    if (n) return n;
  }
  return null;
}

// Pagamento já registrado para o mesmo boleto (nosso número), com ou sem zeros à esquerda
async function buscarPorNossoNumero(nossoNumero, dataPagamento) {
  const n = String(nossoNumero).replace(/^0+(?=\d)/, '');
  let q = db().from(TABELA).select('*').in('nosso_numero', [n, n.padStart(10, '0')]);
  if (dataPagamento) q = q.eq('data_pagamento', dataPagamento);
  const { data, error } = await q.order('criado_em', { ascending: false }).limit(1);
  if (error) throw error;
  return (data && data[0]) || null;
}

// Pagamento já registrado com o mesmo código de barras (aviso na hora e arquivo usam o mesmo)
async function buscarPorCodigoBarras(codigoBarras, excluirIdBaixa) {
  let q = db().from(TABELA).select('*').eq('codigo_barras', String(codigoBarras));
  if (excluirIdBaixa) q = q.neq('id_baixa', excluirIdBaixa);
  const { data, error } = await q.order('criado_em', { ascending: true }).limit(1);
  if (error) throw error;
  return (data && data[0]) || null;
}

async function registrosDaMovimentacaoIncompletos() {
  const { data, error } = await db()
    .from(TABELA)
    .select('*')
    .eq('origem', 'movimentacao')
    .or('nome_pagador.is.null,valor_pago.eq.0')
    .limit(50);
  if (error) throw error;
  return data || [];
}

async function apagarEvento(idBaixa) {
  const { error } = await db().from(TABELA).delete().eq('id_baixa', idBaixa);
  if (error) throw error;
}

async function atualizarEvento(idBaixa, campos) {
  const { error } = await db()
    .from(TABELA)
    .update({ ...campos, atualizado_em: new Date().toISOString() })
    .eq('id_baixa', idBaixa);
  if (error) throw error;
}

module.exports = {
  db, buscarEvento, salvarEvento, eventosParaReprocessar, numeroClienteDosAvisos, buscarPorNossoNumero,
  buscarPorCodigoBarras, registrosDaMovimentacaoIncompletos, apagarEvento, atualizarEvento,
};
