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

module.exports = { db, buscarEvento, salvarEvento, eventosParaReprocessar, numeroClienteDosAvisos };
