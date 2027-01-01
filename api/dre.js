// API da tela "DRE" do eXpande (só administrador e perfil financeiro).
//   GET  /api/dre?ano=2026                                   → DRE do ano, mês a mês, e o andamento da cópia
//   GET  /api/dre?acao=detalhe&ano=2026&mes=10&linha=fretes  → lançamentos ou vendas que formam o valor (mes=0: ano todo)
//   POST /api/dre { acao: 'manual', ano, mes, linha, valor }  → grava um valor digitado (valor vazio apaga)
//   POST /api/dre { acao: 'atualizar-mes', ano, mes }         → copia de novo o mês do eGestor (depois de corrigir lá)
//   POST /api/dre { acao: 'sincronizar' }                      → roda uma rodada da cópia agora
const { db } = require('./_lib/db');
const { usuarioPrivilegiado } = require('./_lib/acesso');
const { montarDre, fontesDaLinha, norm, LINHAS_MANUAIS } = require('./_lib/dre-modelo');
const { progresso, marcarMesParaAtualizar, executarSync, limitesDoMes } = require('./_lib/dre-sync');

const anoValido = (a) => (Number(a) >= 2020 && Number(a) <= 2100 ? Number(a) : null);
const pad = (n) => String(n).padStart(2, '0');

async function dre(ano) {
  const { data, error } = await db().rpc('dre_valores', { p_ano: ano });
  if (error) throw error;
  const { data: inadAnt, error: e2 } = await db().rpc('dre_inadimplencia_em', { p_data: `${ano - 1}-12-31` });
  if (e2) throw e2;
  const hoje = new Date();
  const ultimoMes = ano < hoje.getFullYear() ? 12 : ano > hoje.getFullYear() ? 0 : hoje.getMonth() + 1;
  const r = montarDre(data || [], { inadAnteriorJan: Number(inadAnt || 0), ultimoMes });
  return { ano, ultimoMes, ...r, progresso: await progresso() };
}

function periodo(ano, mes) {
  if (!mes) return { dtIni: `${ano}-01-01`, dtFim: `${ano}-12-31` };
  return limitesDoMes(ano, mes);
}

// Lê uma tabela inteira em páginas de 1000 (limite do Supabase)
async function lerTudo(montar) {
  const out = [];
  for (let de = 0; de < 100000; de += 1000) {
    const { data, error } = await montar().range(de, de + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// O que foi copiado, para conferir quando os números não batem
async function diagnostico(ano) {
  const egestor = require('./_lib/egestor');
  const r = {};
  const vendas = await lerTudo(() => db().from('dre_vendas').select('dt_venda, situacao, situacao_os, classe_situacao, ativo, precisa_detalhe, valor_total, custo_proprio, custo_terceiros, custo_outros').gte('dt_venda', `${ano}-01-01`).lte('dt_venda', `${ano}-12-31`).order('codigo'));
  const porSit = {};
  for (const v of vendas) {
    const k = `${v.situacao_os || '(vazio)'} [${v.situacao ?? '-'}] → ${v.classe_situacao || '?'}${v.ativo === false ? ' (inativa)' : ''}`;
    const m = Number(String(v.dt_venda).slice(5, 7));
    porSit[k] = porSit[k] || { qtd: 0, total: 0, custo: 0, porMes: {} };
    const x = porSit[k];
    x.qtd++; x.total += Number(v.valor_total || 0);
    x.custo += Number(v.custo_proprio || 0) + Number(v.custo_terceiros || 0) + Number(v.custo_outros || 0);
    x.porMes[m] = Math.round((x.porMes[m] || 0) + Number(v.valor_total || 0));
  }
  for (const x of Object.values(porSit)) { x.total = Math.round(x.total); x.custo = Math.round(x.custo); }
  r.vendasPorSituacao = porSit;
  r.vendasQtd = vendas.length;
  const lanc = await lerTudo(() => db().from('dre_lancamentos').select('tipo, cod_plano, plano, dt_comp').gte('dt_comp', `${ano}-01-01`).lte('dt_comp', `${ano}-12-31`).order('codigo'));
  const planos = {};
  for (const l of lanc) { const k = `${l.tipo} ${l.cod_plano ?? 'sem código'} ${l.plano ?? 'sem nome'}`; planos[k] = (planos[k] || 0) + 1; }
  r.lancamentos = { total: lanc.length, semCodigoPlano: lanc.filter((l) => !l.cod_plano).length, semNomePlano: lanc.filter((l) => !l.plano).length, maisComuns: Object.entries(planos).sort((a, b) => b[1] - a[1]).slice(0, 15) };
  const { data: est } = await db().from('dre_sync_estado').select('chave, valor').in('chave', ['planos', 'ultima', 'ultimoErro']);
  for (const e of est || []) {
    if (e.chave === 'planos') { const m = (e.valor && e.valor.mapa) || {}; r.planoContas = { qtd: Object.keys(m).length, exemplos: Object.entries(m).slice(0, 5) }; }
    else r[e.chave] = e.valor;
  }
  const cortar = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, typeof v === 'object' && v !== null ? JSON.stringify(v).slice(0, 80) : v]));
  try {
    const rec = await egestor.call('GET', '/recebimentos', { query: { dtTipo: 'dtComp', dtIni: `${ano}-03-01`, dtFim: `${ano}-03-31` } });
    const l = Array.isArray(rec) ? rec : rec.data || [];
    r.exemploRecebimento = { total: rec.total, item: cortar(l[0]) };
    if (l[0] && l[0].codigo) r.exemploRecebimentoDetalhe = cortar(await egestor.call('GET', `/recebimentos/${l[0].codigo}`).then((x) => (x && x.data && !Array.isArray(x.data) ? x.data : x)));
    const pag = await egestor.call('GET', '/pagamentos', { query: { dtTipo: 'dtComp', dtIni: `${ano}-03-01`, dtFim: `${ano}-03-31` } });
    const lp = Array.isArray(pag) ? pag : pag.data || [];
    r.exemploPagamento = { total: pag.total, item: cortar(lp[0]) };
    const pc = await egestor.call('GET', '/planoContas', { query: { page: 1 } });
    r.exemploPlanoContas = cortar((Array.isArray(pc) ? pc : pc.data || [])[0]);
    const ven = await egestor.call('GET', '/vendas', { query: { dtIni: `${ano}-01-01`, dtFim: `${ano}-01-31` } });
    const lv = Array.isArray(ven) ? ven : ven.data || [];
    r.exemploVendasJaneiro = { total: ven.total, datas: lv.slice(0, 10).map((v) => v.dtVenda), item: cortar(lv[0]) };
  } catch (e) {
    r.erroEgestor = String(e.message).slice(0, 300);
  }
  return r;
}

async function detalhe(ano, mes, linha) {
  const { dtIni, dtFim } = periodo(ano, mes);
  if (linha === 'inad_atual') {
    const d = mes ? dtFim : `${ano}-12-31`;
    const corte = new Date(Math.min(new Date(d).getTime(), Date.now()));
    const dia = corte.toISOString().slice(0, 10);
    const limite = new Date(corte.getTime() - 3 * 86400000).toISOString().slice(0, 10);
    const { data, error } = await db().from('dre_lancamentos')
      .select('codigo, dt_venc, dt_pgto, valor, contato, descricao, plano')
      .eq('tipo', 'R').lt('dt_venc', limite).or(`dt_pgto.is.null,dt_pgto.gt.${dia}`).in('situacao', [20, 40])
      .order('valor', { ascending: false }).limit(500);
    if (error) throw error;
    return { tipo: 'lancamentos', titulo: `Vencidos há mais de 3 dias em ${dia.split('-').reverse().join('/')}`, itens: data || [] };
  }
  const f = fontesDaLinha(linha);
  if (!f) return { tipo: 'nada', itens: [] };
  const deVendas = f.fontes.filter((x) => x.vendas);
  if (deVendas.length) {
    const classe = deVendas[0].vendas;
    const campos = deVendas.map((x) => x.campo);
    const { data, error } = await db().from('dre_vendas')
      .select('codigo, dt_venda, situacao_os, cidade, valor_total, receita_proprio, receita_terceiros, receita_outros, custo_proprio, custo_terceiros, custo_outros')
      .eq('classe_situacao', classe).eq('ativo', true).eq('precisa_detalhe', false)
      .gte('dt_venda', dtIni).lte('dt_venda', dtFim).order('dt_venda').limit(2000);
    if (error) throw error;
    const itens = (data || [])
      .map((v) => ({ ...v, valor: Math.round(campos.reduce((s, c) => s + Number(v[c] || 0), 0) * 100) / 100 }))
      .filter((v) => Math.abs(v.valor) >= 0.005)
      .sort((a, b) => b.valor - a.valor);
    return { tipo: 'vendas', itens };
  }
  const cats = f.fontes.filter((x) => x.cat);
  if (!cats.length) return { tipo: 'manual', itens: [] };
  const { data: est } = await db().from('dre_sync_estado').select('valor').eq('chave', 'planos').maybeSingle();
  const mapa = (est && est.valor && est.valor.mapa) || {};
  const itens = [];
  for (const c of cats) {
    // "(SEM CATEGORIA)" é o nome que dre_valores dá aos lançamentos sem plano de contas
    const semCategoria = norm(c.cat) === '(SEM CATEGORIA)';
    const cods = Object.entries(mapa).filter(([, nome]) => norm(nome) === norm(c.cat)).map(([cod]) => cod);
    if (!semCategoria && !cods.length) continue;
    let q = db().from('dre_lancamentos')
      .select('tipo, codigo, dt_comp, dt_venc, dt_pgto, valor, contato, descricao, plano, situacao')
      .gte('dt_comp', dtIni).lte('dt_comp', dtFim);
    q = semCategoria ? q.is('plano', null) : q.in('cod_plano', cods);
    if (c.lado) q = q.eq('tipo', c.lado);
    const { data, error } = await q.order('dt_comp').limit(2000);
    if (error) throw error;
    for (const l of data || []) {
      const sinal = f.natureza === 'receita' ? (l.tipo === 'R' ? 1 : -1) : l.tipo === 'P' ? 1 : -1;
      itens.push({ ...l, valorDre: Math.round(Number(l.valor) * sinal * 100) / 100 });
    }
  }
  return { tipo: 'lancamentos', itens };
}

module.exports = async (req, res) => {
  try {
    const user = await usuarioPrivilegiado(req);
    if (!user) return res.status(403).json({ erro: 'Acesso só para administrador ou financeiro.' });
    const q = req.query || {};

    if (req.method === 'GET') {
      const ano = anoValido(q.ano) || new Date().getFullYear();
      if (q.acao === 'detalhe') return res.status(200).json(await detalhe(ano, Number(q.mes) || 0, String(q.linha || '')));
      if (q.acao === 'diagnostico') return res.status(200).json(await diagnostico(ano));
      if (q.acao === 'progresso') return res.status(200).json(await progresso());
      return res.status(200).json(await dre(ano));
    }

    if (req.method === 'POST') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      if (b.acao === 'manual') {
        const ano = anoValido(b.ano);
        const mes = Number(b.mes);
        if (!ano || !(mes >= 1 && mes <= 12) || !LINHAS_MANUAIS.has(b.linha)) return res.status(400).json({ erro: 'Dados inválidos.' });
        if (b.valor === '' || b.valor === null || b.valor === undefined) {
          const { error } = await db().from('dre_manuais').delete().match({ ano, mes, linha: b.linha });
          if (error) throw error;
        } else {
          const valor = Number(String(b.valor).replace(/\./g, '').replace(',', '.'));
          if (!Number.isFinite(valor)) return res.status(400).json({ erro: 'Valor inválido.' });
          const { error } = await db().from('dre_manuais').upsert({ ano, mes, linha: b.linha, valor });
          if (error) throw error;
        }
        return res.status(200).json({ ok: true });
      }
      if (b.acao === 'atualizar-mes') {
        const ano = anoValido(b.ano);
        const mes = Number(b.mes);
        if (!ano || !(mes >= 1 && mes <= 12)) return res.status(400).json({ erro: 'Mês inválido.' });
        await marcarMesParaAtualizar(ano, mes);
        return res.status(200).json({ ok: true, mensagem: `${pad(mes)}/${ano} vai ser copiado de novo. Pode levar mais de uma hora para terminar.` });
      }
      if (b.acao === 'sincronizar') return res.status(200).json(await executarSync({}));
      return res.status(400).json({ erro: 'Ação desconhecida.' });
    }
    return res.status(405).json({ erro: 'Método não permitido.' });
  } catch (e) {
    return res.status(500).json({ erro: String(e.message || e) });
  }
};

module.exports.config = { maxDuration: 60 };
