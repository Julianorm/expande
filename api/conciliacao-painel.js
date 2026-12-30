// API da tela "Baixas Sicoob" do eXpande.
//   GET  /api/conciliacao-painel?de=yyyy-mm-dd&ate=yyyy-mm-dd&status=pendente  → lista + resumo
//   POST /api/conciliacao-painel  { acao: 'rodar' }                            → roda a conferência agora
// Só para quem está logado no eXpande como administrador ou com perfil "financeiro".
const { db } = require('./_lib/db');
const { executar } = require('./_lib/rotina');
const { executarRegistro, emissaoLimite } = require('./_lib/registro');

const ADMIN_ID = '7ad867ea-496c-412c-8acd-5cc7c21eca0e';
const STATUS = ['recebido', 'simulado', 'baixado', 'ignorado', 'pendente', 'erro'];

async function usuarioPrivilegiado(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await db().auth.getUser(token);
  if (error || !data || !data.user) return null;
  const user = data.user;
  if (user.id === ADMIN_ID) return user;
  const { data: cfg } = await db().from('user_config').select('perfil').eq('user_id', user.id).maybeSingle();
  return cfg && cfg.perfil === 'financeiro' ? user : null;
}

const dataValida = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? s : null);

async function listarRegistros() {
  const { data, error } = await db()
    .from('registro_boletos')
    .select('id, egestor_boleto, nosso_numero, status, valor, data_emissao, data_vencimento, nome_pagador, linha_digitavel, detalhe, atualizado_em, registrado_em')
    .order('data_emissao', { ascending: false })
    .order('egestor_boleto', { ascending: false })
    .limit(300);
  if (error) throw error;
  const resumo = {};
  for (const r of data || []) {
    resumo[r.status] = resumo[r.status] || { quantidade: 0, total: 0 };
    resumo[r.status].quantidade++;
    resumo[r.status].total = Math.round((resumo[r.status].total + Number(r.valor || 0)) * 100) / 100;
  }
  return {
    modo: process.env.REGISTRO_MODO === 'real' ? 'real' : 'simulacao',
    proximaEmissao: emissaoLimite(),
    resumo,
    itens: data || [],
  };
}

async function listar(q) {
  let consulta = db()
    .from('conciliacao_sicoob')
    .select(
      'id, status, origem, data_pagamento, data_vencimento, nome_pagador, valor_boleto, valor_pago, egestor_boleto, egestor_recebimentos, detalhe, criado_em, payload'
    )
    .order('data_pagamento', { ascending: false, nullsFirst: false })
    .order('criado_em', { ascending: false })
    .limit(500);
  if (dataValida(q.de)) consulta = consulta.gte('data_pagamento', q.de);
  if (dataValida(q.ate)) consulta = consulta.lte('data_pagamento', q.ate);
  if (STATUS.includes(q.status)) consulta = consulta.eq('status', q.status);
  const { data, error } = await consulta;
  if (error) throw error;

  const resumo = {};
  for (const r of data || []) {
    resumo[r.status] = resumo[r.status] || { quantidade: 0, total: 0 };
    resumo[r.status].quantidade++;
    resumo[r.status].total = Math.round((resumo[r.status].total + Number(r.valor_pago || 0)) * 100) / 100;
  }
  return { modo: process.env.CONCILIACAO_MODO === 'real' ? 'real' : 'simulacao', resumo, itens: data || [] };
}

// Marca um pendente/erro como resolvido à mão (conferido no eGestor). Não mexe no eGestor.
async function resolver(body, user) {
  const id = Number(body.id);
  if (!id) throw new Error('registro não informado');
  const { data: reg, error } = await db().from('conciliacao_sicoob').select('id, status, detalhe').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!reg) throw new Error('registro não encontrado');
  if (!['pendente', 'erro'].includes(reg.status)) throw new Error('só pendentes ou com erro podem ser marcados como resolvidos');
  const quando = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const obs = String(body.observacao || '').trim().slice(0, 300);
  const detalhe = `Resolvido manualmente por ${user.email || 'usuário'} em ${quando}${obs ? ': ' + obs : ''}. Antes: ${reg.detalhe || reg.status}`;
  const { error: e2 } = await db()
    .from('conciliacao_sicoob')
    .update({ status: 'ignorado', detalhe: detalhe.slice(0, 1000), atualizado_em: new Date().toISOString() })
    .eq('id', id);
  if (e2) throw e2;
  return { ok: true };
}

module.exports = async (req, res) => {
  try {
    const user = await usuarioPrivilegiado(req);
    if (!user) return res.status(403).json({ erro: 'Acesso só para administrador ou financeiro.' });

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      if (body.acao === 'rodar') return res.status(200).json(await executar());
      if (body.acao === 'resolver') return res.status(200).json(await resolver(body, user));
      if (body.acao === 'registrar') return res.status(200).json(await executarRegistro());
      return res.status(400).json({ erro: 'ação inválida' });
    }
    if ((req.query || {}).tipo === 'registros') return res.status(200).json(await listarRegistros());
    return res.status(200).json(await listar(req.query || {}));
  } catch (err) {
    console.error('conciliacao-painel', err);
    return res.status(500).json({ erro: String(err.message || err).slice(0, 300) });
  }
};

module.exports.config = { maxDuration: 60 };
