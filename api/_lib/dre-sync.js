// Sincronização eGestor → Supabase para a DRE.
// Chamada a cada minuto pelo Supabase (pg_cron). Cada rodada faz poucas consultas, para respeitar
// o limite de 60 por minuto do eGestor, que é dividido com a integração de vendas do eXpande.
//
// O que copia:
//   - plano de contas (nomes das categorias) e produtos (palavras-chave PROPRIO / TERCEIROS)
//   - recebimentos e pagamentos por mês de competência ("lanc")
//   - recebimentos por mês de pagamento ("pgto") e os em aberto ("abertos"), para a inadimplência
//   - vendas por mês, abrindo cada uma para somar receita e custo dos itens por classe de produto
const egestor = require('./egestor');
const { db } = require('./db');

const ANO_INICIAL = 2026;
const TTL_RECENTE = 2 * 3600 * 1000; // mês atual e anterior: a cada 2h
const TTL_ANTIGO = 24 * 3600 * 1000; // demais meses: 1x por dia
const TTL_CADASTROS = 24 * 3600 * 1000;
const TTL_ABERTOS = 3 * 3600 * 1000;

const lista = (r) => (Array.isArray(r) ? r : (r && (r.data || r.items)) || []);
const ultimaPagina = (r) => (r && !Array.isArray(r) && r.last_page ? Number(r.last_page) : null);
const dados = (r) => (r && r.data && !Array.isArray(r.data) ? r.data : r);
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const num = (v) => Number(v || 0);
const r2 = (v) => Math.round(v * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');
const dataOuNull = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(String(d)) ? String(d).slice(0, 10) : null);

function classeDaSituacao(situacaoOS) {
  const s = semAcento(situacaoOS);
  if (!s || s.startsWith('pedido') || s.startsWith('venda')) return 'venda';
  if (s.includes('troca')) return 'troca';
  if (s.includes('bonific') || s.includes('brinde')) return 'bonificacao';
  if (s.includes('perda')) return 'perda_interna';
  if (s.includes('consumo')) return 'consumo_interno';
  if (s.includes('reposi')) return 'reposicao';
  return 'outro';
}

function classeDoProduto(tags) {
  const t = (tags || []).map(semAcento);
  if (t.some((x) => x.startsWith('propri'))) return 'proprio';
  if (t.some((x) => x.startsWith('terceir'))) return 'terceiros';
  return null;
}

// ---------- estado ----------
async function lerEstado() {
  const { data, error } = await db().from('dre_sync_estado').select('chave, valor');
  if (error) throw error;
  const e = {};
  for (const r of data || []) e[r.chave] = r.valor || {};
  return e;
}
async function gravarEstado(chave, valor) {
  const { error } = await db().from('dre_sync_estado').upsert({ chave, valor, atualizado_em: new Date().toISOString() });
  if (error) throw error;
}

let prazoFinal = Infinity; // para a rodada antes do limite de 60s da Vercel
function criarOrcamento(max) {
  let usadas = 0;
  return {
    tem: () => usadas < max && Date.now() < prazoFinal,
    usadas: () => usadas,
    async call(...args) {
      usadas++;
      return egestor.call(...args);
    },
  };
}

// ---------- cadastros ----------
async function sincronizarPlanos(orc, estado) {
  const st = estado.planos || {};
  if (st.em && Date.now() - st.em < TTL_CADASTROS) return;
  const mapa = {};
  for (let page = 1; page <= 20 && orc.tem(); page++) {
    const r = await orc.call('GET', '/planoContas', { query: { page } });
    const itens = lista(r);
    for (const p of itens) mapa[p.codigo] = String(p.nome || p.descricao || '').trim();
    const ult = ultimaPagina(r);
    if (!itens.length || (ult ? page >= ult : itens.length < 50)) {
      estado.planos = { em: Date.now(), mapa };
      await gravarEstado('planos', estado.planos);
      // Lançamentos copiados antes do plano: preenche o nome
      for (const [cod, nome] of Object.entries(mapa)) {
        await db().from('dre_lancamentos').update({ plano: nome }).eq('cod_plano', cod).is('plano', null);
      }
      return;
    }
  }
}

async function sincronizarProdutos(orc, estado) {
  const st = estado.produtos || {};
  if (!st.page && st.em && Date.now() - st.em < TTL_CADASTROS) return;
  let page = st.page || 1;
  while (orc.tem()) {
    const r = await orc.call('GET', '/produtos', { query: { page } });
    const itens = lista(r);
    if (itens.length) {
      const linhas = itens.map((p) => ({
        codigo: p.codigo, descricao: p.descricao || p.nome || null, tags: p.tags || [], classe: classeDoProduto(p.tags), atualizado_em: new Date().toISOString(),
      }));
      const { error } = await db().from('dre_produtos').upsert(linhas);
      if (error) throw error;
    }
    const ult = ultimaPagina(r);
    if (!itens.length || (ult ? page >= ult : itens.length < 50)) {
      estado.produtos = { em: Date.now() };
      await gravarEstado('produtos', estado.produtos);
      return;
    }
    page++;
    estado.produtos = { page };
    await gravarEstado('produtos', estado.produtos);
  }
}

// ---------- unidades de trabalho ----------
function mesesParaSincronizar(hoje = new Date()) {
  const anoAtual = hoje.getFullYear();
  const mesAtual = hoje.getMonth() + 1;
  const meses = [];
  for (let ano = anoAtual; ano >= ANO_INICIAL; ano--) {
    for (let mes = ano === anoAtual ? mesAtual : 12; mes >= 1; mes--) meses.push({ ano, mes });
  }
  return meses; // do mais recente para o mais antigo
}

function ttlDoMes(ano, mes) {
  const hoje = new Date();
  const idx = (y, m) => y * 12 + m;
  return idx(hoje.getFullYear(), hoje.getMonth() + 1) - idx(ano, mes) <= 1 ? TTL_RECENTE : TTL_ANTIGO;
}

function limitesDoMes(ano, mes) {
  const fim = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return { dtIni: `${ano}-${pad(mes)}-01`, dtFim: `${ano}-${pad(mes)}-${pad(fim)}` };
}

const ORDEM_TIPO = { lanc: 0, vendas: 1, pgto: 2, abertos: 3 };

// Escolhe a próxima unidade: primeiro a que está pela metade, depois as nunca feitas, depois as vencidas
function proximaUnidade(estado) {
  const unidades = [];
  const avaliar = (u, ttl) => {
    const st = estado[u.chave] || {};
    let prioridade;
    if (st.page) prioridade = 0;
    else if (!st.em) prioridade = 1;
    else if (Date.now() - st.em > ttl) prioridade = 2;
    else return;
    unidades.push({ ...u, st, prioridade });
  };
  mesesParaSincronizar().forEach(({ ano, mes }, i) => {
    for (const tipo of ['lanc', 'vendas', 'pgto']) avaliar({ chave: `${tipo}:${ano}-${pad(mes)}`, tipo, ano, mes, i }, ttlDoMes(ano, mes));
  });
  avaliar({ chave: 'abertos', tipo: 'abertos', i: 0 }, TTL_ABERTOS);
  unidades.sort((a, b) => a.prioridade - b.prioridade || ORDEM_TIPO[a.tipo] - ORDEM_TIPO[b.tipo] || a.i - b.i);
  return unidades[0] || null;
}

// Percorre uma lista paginada do eGestor gravando as páginas; devolve true quando termina
async function percorrer(orc, estado, u, { fases, query, gravar, aoTerminar }) {
  let st = { fase: 0, page: 1, lote: `${u.chave}:${Date.now()}`, inicio: new Date().toISOString(), ...u.st };
  while (orc.tem()) {
    const fase = fases[st.fase];
    const r = await orc.call('GET', fase.rota, { query: { ...query(fase), page: st.page } });
    const itens = lista(r);
    if (itens.length) await gravar(fase, itens, st);
    const ult = ultimaPagina(r);
    const acabou = !itens.length || (ult ? st.page >= ult : itens.length < 50);
    if (!acabou) st = { ...st, page: st.page + 1 };
    else if (st.fase < fases.length - 1) st = { ...st, fase: st.fase + 1, page: 1 };
    else {
      if (aoTerminar) await aoTerminar(st);
      estado[u.chave] = { em: Date.now() };
      await gravarEstado(u.chave, estado[u.chave]);
      return true;
    }
    estado[u.chave] = st;
    await gravarEstado(u.chave, st);
  }
  return false;
}

// A lista de recebimentos/pagamentos do eGestor vem resumida (codigo, descricao, valor, data, situacao,
// nomeContato), sem categoria nem as outras datas. "data" é a data do filtro usado (dtTipo).
// Aqui só se registra o lançamento; a categoria e as datas vêm depois, abrindo um por um (cod_plano vazio = falta abrir).
async function gravarResumo(tipo, itens, { lote, campoData, dentro }) {
  itens = itens.filter((l) => l && l.codigo);
  if (dentro) itens = itens.filter((l) => dentro(dataOuNull(l.data)));
  if (!itens.length) return;
  const cods = itens.map((l) => l.codigo);
  const { data: atuais, error } = await db().from('dre_lancamentos').select('codigo, valor, situacao, descricao').eq('tipo', tipo).in('codigo', cods);
  if (error) throw error;
  const porCod = Object.fromEntries((atuais || []).map((a) => [String(a.codigo), a]));
  const novos = [];
  const iguais = [];
  for (const l of itens) {
    const a = porCod[String(l.codigo)];
    if (!a) {
      novos.push({
        tipo, codigo: l.codigo, valor: num(l.valor), situacao: l.situacao != null ? Number(l.situacao) : null,
        descricao: l.descricao || null, contato: l.nomeContato || null, lote,
        dt_comp: campoData === 'dt_comp' ? dataOuNull(l.data) : null, dt_venc: null, dt_pgto: null, cod_plano: null, plano: null,
      });
      continue;
    }
    const mudou = Math.round(num(a.valor) * 100) !== Math.round(num(l.valor) * 100) ||
      (l.situacao != null && Number(a.situacao) !== Number(l.situacao)) || (a.descricao || '') !== (l.descricao || '');
    if (mudou) {
      const upd = { valor: num(l.valor), situacao: l.situacao != null ? Number(l.situacao) : null, descricao: l.descricao || null, cod_plano: null };
      if (campoData === 'dt_comp') Object.assign(upd, { dt_comp: dataOuNull(l.data), lote });
      const { error: e1 } = await db().from('dre_lancamentos').update(upd).eq('tipo', tipo).eq('codigo', l.codigo);
      if (e1) throw e1;
    } else iguais.push(l.codigo);
  }
  if (novos.length) {
    const { error: e2 } = await db().from('dre_lancamentos').upsert(novos, { onConflict: 'tipo,codigo' });
    if (e2) throw e2;
  }
  if (iguais.length && campoData === 'dt_comp') {
    const { error: e3 } = await db().from('dre_lancamentos').update({ lote }).eq('tipo', tipo).in('codigo', iguais);
    if (e3) throw e3;
  }
}

function sincronizarLancamentos(orc, estado, u) {
  const { dtIni, dtFim } = limitesDoMes(u.ano, u.mes);
  return percorrer(orc, estado, u, {
    fases: [{ rota: '/recebimentos', tipo: 'R' }, { rota: '/pagamentos', tipo: 'P' }],
    query: () => ({ dtTipo: 'dtComp', dtIni, dtFim }),
    gravar: (fase, itens, st) => gravarResumo(fase.tipo, itens, { lote: st.lote, campoData: 'dt_comp', dentro: (d) => d && d >= dtIni && d <= dtFim }),
    // O que não apareceu nesta passada foi excluído ou mudou de competência no eGestor
    aoTerminar: async (st) => {
      const { error } = await db().from('dre_lancamentos').delete().gte('dt_comp', dtIni).lte('dt_comp', dtFim).neq('lote', st.lote);
      if (error) throw error;
      // Os sem categoria são abertos de novo a cada passada: a lista não avisa quando a categoria é preenchida no eGestor
      const { error: e2 } = await db().from('dre_lancamentos').update({ cod_plano: null }).gte('dt_comp', dtIni).lte('dt_comp', dtFim).eq('cod_plano', 0);
      if (e2) throw e2;
    },
  });
}

function sincronizarPagos(orc, estado, u) {
  const { dtIni, dtFim } = limitesDoMes(u.ano, u.mes);
  return percorrer(orc, estado, u, {
    fases: [{ rota: '/recebimentos', tipo: 'R' }],
    query: () => ({ dtTipo: 'dtPgto', dtIni, dtFim }),
    gravar: (fase, itens, st) => gravarResumo('R', itens, { lote: `pgto:${st.lote}` }),
  });
}

function sincronizarAbertos(orc, estado, u) {
  const hoje = new Date().toISOString().slice(0, 10);
  return percorrer(orc, estado, u, {
    fases: [{ rota: '/recebimentos', tipo: 'R' }],
    query: () => ({ situacao: 20, dtTipo: 'dtVenc', dtIni: '2020-01-01', dtFim: hoje }),
    gravar: (fase, itens, st) => gravarResumo('R', itens.filter((l) => l.situacao == null || Number(l.situacao) === 20), { lote: `abertos:${st.lote}` }),
  });
}

// Abre os lançamentos que faltam: categoria, competência, vencimento e pagamento
async function detalharLancamentos(orc, estado) {
  const { data: pend, error } = await db().from('dre_lancamentos').select('tipo, codigo').is('cod_plano', null).order('codigo', { ascending: false }).limit(300);
  if (error) throw error;
  const planos = (estado.planos && estado.planos.mapa) || {};
  let feitos = 0;
  for (const { tipo, codigo } of pend || []) {
    if (!orc.tem()) break;
    let l;
    try {
      l = dados(await orc.call('GET', `${tipo === 'R' ? '/recebimentos' : '/pagamentos'}/${codigo}`));
    } catch (e) {
      if (/→ 404/.test(e.message)) {
        await db().from('dre_lancamentos').delete().eq('tipo', tipo).eq('codigo', codigo);
        continue;
      }
      throw e;
    }
    const cod = l && (l.codPlanoContas || l.codPlanoConta || l.codPlano);
    const upd = {
      cod_plano: cod || 0,
      plano: cod && planos[cod] ? String(planos[cod]).trim() : null,
      dt_comp: dataOuNull(l && l.dtComp),
      dt_venc: dataOuNull(l && l.dtVenc),
      dt_pgto: dataOuNull(l && l.dtPgto),
      situacao: l && l.situacao != null ? Number(l.situacao) : null,
      valor: num(l && l.valor),
    };
    const { error: e1 } = await db().from('dre_lancamentos').update(upd).eq('tipo', tipo).eq('codigo', codigo);
    if (e1) throw e1;
    feitos++;
  }
  return feitos;
}

function sincronizarListaVendas(orc, estado, u) {
  const { dtIni, dtFim } = limitesDoMes(u.ano, u.mes);
  return percorrer(orc, estado, u, {
    fases: [{ rota: '/vendas' }],
    query: () => ({ dtIni, dtFim }),
    gravar: async (fase, itens, st) => {
      itens = itens.filter((v) => dataOuNull(v.dtVenda) && v.dtVenda.slice(0, 10) >= dtIni && v.dtVenda.slice(0, 10) <= dtFim);
      if (!itens.length) return;
      const cods = itens.map((v) => v.codigo);
      const { data: atuais, error } = await db().from('dre_vendas').select('codigo, valor_total, situacao, situacao_os, tags, ativo').in('codigo', cods);
      if (error) throw error;
      const porCod = Object.fromEntries((atuais || []).map((a) => [String(a.codigo), a]));
      const agora = new Date().toISOString();
      const novas = [];
      const iguais = [];
      for (const v of itens) {
        const a = porCod[String(v.codigo)];
        const ativo = v.ativo !== false;
        const mudou =
          !a ||
          a.ativo !== ativo ||
          Math.round(num(a.valor_total) * 100) !== Math.round(num(v.valorTotal) * 100) ||
          (v.situacao != null && Number(a.situacao) !== Number(v.situacao)) ||
          (v.situacaoOS !== undefined && (a.situacao_os || '') !== (v.situacaoOS || '')) ||
          (v.tags !== undefined && JSON.stringify(a.tags || []) !== JSON.stringify(v.tags || []));
        if (mudou) {
          novas.push({ codigo: v.codigo, dt_venda: v.dtVenda.slice(0, 10), visto_em: agora, ativo, precisa_detalhe: true, valor_total: num(v.valorTotal), situacao: v.situacao != null ? Number(v.situacao) : null });
        } else iguais.push(v.codigo);
      }
      if (novas.length) {
        const { error: e2 } = await db().from('dre_vendas').upsert(novas);
        if (e2) throw e2;
      }
      if (iguais.length) {
        const { error: e3 } = await db().from('dre_vendas').update({ visto_em: agora }).in('codigo', iguais);
        if (e3) throw e3;
      }
    },
    // Vendas do mês que não apareceram nesta passada foram excluídas no eGestor
    aoTerminar: async (st) => {
      const { error } = await db().from('dre_vendas').update({ ativo: false }).gte('dt_venda', dtIni).lte('dt_venda', dtFim).lt('visto_em', st.inicio);
      if (error) throw error;
    },
  });
}

// Abre as vendas pendentes e soma os itens por classe de produto (receita e custo)
async function detalharVendas(orc) {
  const { data: pend, error } = await db()
    .from('dre_vendas').select('codigo').eq('precisa_detalhe', true).eq('ativo', true)
    .order('dt_venda', { ascending: false }).limit(200);
  if (error) throw error;
  let feitas = 0;
  for (const { codigo } of pend || []) {
    if (!orc.tem()) break;
    let v;
    try {
      v = dados(await orc.call('GET', `/vendas/${codigo}`));
    } catch (e) {
      if (/→ 404/.test(e.message)) {
        await db().from('dre_vendas').update({ ativo: false }).eq('codigo', codigo);
        continue;
      }
      throw e;
    }
    const itens = (v && v.produtos) || [];
    const cods = [...new Set(itens.map((i) => i.codProduto).filter(Boolean))];
    const classes = {};
    if (cods.length) {
      const { data: prods, error: e1 } = await db().from('dre_produtos').select('codigo, classe').in('codigo', cods);
      if (e1) throw e1;
      for (const p of prods || []) classes[String(p.codigo)] = p.classe;
      // Produto novo, ainda não copiado: busca o cadastro dele
      for (const c of cods) {
        if (classes[String(c)] !== undefined || !orc.tem()) continue;
        const p = dados(await orc.call('GET', `/produtos/${c}`).catch(() => null));
        if (p && p.codigo) {
          classes[String(c)] = classeDoProduto(p.tags);
          await db().from('dre_produtos').upsert({ codigo: p.codigo, descricao: p.descricao || null, tags: p.tags || [], classe: classes[String(c)] });
        }
      }
    }
    const rec = { proprio: 0, terceiros: 0, outros: 0 };
    const cus = { proprio: 0, terceiros: 0, outros: 0 };
    for (const it of itens) {
      const k = classes[String(it.codProduto)] || 'outros';
      rec[k] += num(it.preco) * num(it.quant) - num(it.vDesc);
      cus[k] += num(it.custo) * num(it.quant);
    }
    // Diferença entre o total da venda e a soma dos itens (desconto geral, frete): reparte na proporção
    const somaItens = rec.proprio + rec.terceiros + rec.outros;
    const total = num(v && v.valorTotal);
    const dif = total - somaItens;
    if (Math.abs(dif) >= 0.01) {
      if (somaItens > 0) for (const k of Object.keys(rec)) rec[k] += dif * (rec[k] / somaItens);
      else rec.outros += dif;
    }
    const tags = (v && v.tags) || [];
    const { error: e3 } = await db().from('dre_vendas').upsert({
      codigo,
      dt_venda: dataOuNull(v.dtVenda),
      situacao: v.situacao != null ? Number(v.situacao) : null,
      situacao_os: v.situacaoOS || null,
      classe_situacao: classeDaSituacao(v.situacaoOS),
      tags,
      cidade: tags.length ? String(tags[0]).toUpperCase().trim() : null,
      ativo: v.ativo !== false,
      valor_total: r2(total),
      receita_proprio: r2(rec.proprio), receita_terceiros: r2(rec.terceiros), receita_outros: r2(rec.outros),
      custo_proprio: r2(cus.proprio), custo_terceiros: r2(cus.terceiros), custo_outros: r2(cus.outros),
      precisa_detalhe: false,
      detalhado_em: new Date().toISOString(),
    });
    if (e3) throw e3;
    feitas++;
  }
  return feitas;
}

function chamadasPorRodada() {
  const hora = Number(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false }));
  return hora >= 21 || hora < 6 ? 45 : 25; // de noite usa mais, de dia deixa folga para as vendas
}

// Uma rodada
async function executarSync({ chamadas } = {}) {
  chamadas = chamadas || chamadasPorRodada();
  const estado = await lerEstado();
  if (estado.trava && estado.trava.ate > Date.now()) return { pulou: 'outra rodada em andamento' };
  await gravarEstado('trava', { ate: Date.now() + 75 * 1000 });
  prazoFinal = Date.now() + 42 * 1000;
  const rel = { unidades: [] };
  try {
    const cad = criarOrcamento(chamadas);
    await sincronizarPlanos(cad, estado);
    await sincronizarProdutos(cad, estado);

    // Primeira rodada desta versão: refaz as listas do financeiro (a anterior não gravava nada)
    if (!estado.versao || estado.versao.v < 2) {
      for (const k of Object.keys(estado)) if (/^(lanc|pgto):|^abertos$/.test(k)) { estado[k] = {}; await gravarEstado(k, {}); }
      estado.versao = { v: 2 };
      await gravarEstado('versao', estado.versao);
    }

    // Um terço para as listas, o resto para abrir lançamentos e vendas pendentes
    const { count: vendasPend } = await db().from('dre_vendas').select('codigo', { count: 'exact', head: true }).eq('precisa_detalhe', true).eq('ativo', true);
    const { count: lancPend } = await db().from('dre_lancamentos').select('codigo', { count: 'exact', head: true }).is('cod_plano', null);
    const sobra = Math.max(0, chamadas - cad.usadas());
    const listas = criarOrcamento(vendasPend || lancPend ? Math.ceil(sobra / 3) : sobra);
    while (listas.tem()) {
      const u = proximaUnidade(estado);
      if (!u) break;
      const fn = { lanc: sincronizarLancamentos, vendas: sincronizarListaVendas, pgto: sincronizarPagos, abertos: sincronizarAbertos }[u.tipo];
      const fim = await fn(listas, estado, u);
      rel.unidades.push(`${u.chave}${fim ? ' ✓' : ' …'}`);
    }
    const resto = Math.max(0, chamadas - cad.usadas() - listas.usadas());
    const soLanc = lancPend && !vendasPend, soVendas = vendasPend && !lancPend;
    const detL = criarOrcamento(soLanc ? resto : soVendas ? 0 : Math.ceil(resto / 2));
    rel.lancamentosAbertos = await detalharLancamentos(detL, estado);
    const det = criarOrcamento(Math.max(0, resto - detL.usadas()));
    rel.vendasDetalhadas = await detalharVendas(det);
    rel.chamadas = cad.usadas() + listas.usadas() + detL.usadas() + det.usadas();
    await gravarEstado('ultima', { em: Date.now(), ...rel });
  } catch (e) {
    await gravarEstado('ultimoErro', { em: Date.now(), erro: String(e.message || e).slice(0, 500) });
    throw e;
  } finally {
    prazoFinal = Infinity;
    await gravarEstado('trava', { ate: 0 });
  }
  return rel;
}

async function progresso() {
  const estado = await lerEstado();
  const meses = mesesParaSincronizar();
  const porMes = meses.map(({ ano, mes }) => {
    const ch = (t) => estado[`${t}:${ano}-${pad(mes)}`] || {};
    return { ano, mes, financeiro: !!ch('lanc').em, vendas: !!ch('vendas').em, pagos: !!ch('pgto').em, atualizadoEm: ch('lanc').em || null };
  });
  const { count: pendentes } = await db().from('dre_vendas').select('codigo', { count: 'exact', head: true }).eq('precisa_detalhe', true).eq('ativo', true);
  const { count: vendas } = await db().from('dre_vendas').select('codigo', { count: 'exact', head: true }).eq('ativo', true);
  const { count: lancPendentes } = await db().from('dre_lancamentos').select('codigo', { count: 'exact', head: true }).is('cod_plano', null);
  const { count: lancTotal } = await db().from('dre_lancamentos').select('codigo', { count: 'exact', head: true });
  const { count: semClasse } = await db().from('dre_produtos').select('codigo', { count: 'exact', head: true }).is('classe', null);
  return {
    meses: porMes,
    completo: porMes.every((m) => m.financeiro && m.vendas) && !pendentes && !lancPendentes,
    lancamentosCopiados: lancTotal || 0,
    lancamentosPendentes: lancPendentes || 0,
    vendasCopiadas: vendas || 0,
    vendasPendentes: pendentes || 0,
    produtosSemPalavraChave: semClasse || 0,
    inadimplenciaPronta: !!(estado.abertos && estado.abertos.em),
    ultimaRodada: estado.ultima || null,
    ultimoErro: estado.ultimoErro || null,
    ligado: !!(estado.ultima && Date.now() - estado.ultima.em < 15 * 60 * 1000),
  };
}

// Força atualizar um mês inteiro (depois de corrigir lançamentos ou vendas no eGestor)
async function marcarMesParaAtualizar(ano, mes) {
  for (const t of ['lanc', 'vendas', 'pgto']) await gravarEstado(`${t}:${ano}-${pad(mes)}`, {});
  const { dtIni, dtFim } = limitesDoMes(ano, mes);
  const { error } = await db().from('dre_vendas').update({ precisa_detalhe: true }).gte('dt_venda', dtIni).lte('dt_venda', dtFim);
  if (error) throw error;
  // Abre de novo os lançamentos, para pegar troca de categoria (o nome atual fica valendo até lá)
  const { error: e2 } = await db().from('dre_lancamentos').update({ cod_plano: null }).gte('dt_comp', dtIni).lte('dt_comp', dtFim);
  if (e2) throw e2;
}

// Teste rápido dos filtros da API do eGestor (usado uma vez, antes de ligar)
async function testarFiltros() {
  const r = {};
  const resumo = (res, campoData) => {
    const itens = lista(res);
    const datas = itens.map((i) => dataOuNull(i[campoData])).filter(Boolean).sort();
    return { total: res && res.total, paginas: ultimaPagina(res), nestaPagina: itens.length, menorData: datas[0] || null, maiorData: datas[datas.length - 1] || null, campos: itens[0] ? Object.keys(itens[0]) : [] };
  };
  const tenta = async (nome, fn) => {
    try { r[nome] = await fn(); } catch (e) { r[nome] = { erro: String(e.message).slice(0, 300) }; }
  };
  await tenta('recebimentos_competencia_nov', async () => resumo(await egestor.call('GET', '/recebimentos', { query: { dtTipo: 'dtComp', dtIni: '2026-11-01', dtFim: '2026-11-30' } }), 'dtComp'));
  await tenta('pagamentos_competencia_nov', async () => resumo(await egestor.call('GET', '/pagamentos', { query: { dtTipo: 'dtComp', dtIni: '2026-11-01', dtFim: '2026-11-30' } }), 'dtComp'));
  await tenta('recebimentos_pagos_nov', async () => resumo(await egestor.call('GET', '/recebimentos', { query: { dtTipo: 'dtPgto', dtIni: '2026-11-01', dtFim: '2026-11-30' } }), 'dtPgto'));
  await tenta('recebimentos_abertos', async () => resumo(await egestor.call('GET', '/recebimentos', { query: { situacao: 20, dtTipo: 'dtVenc', dtIni: '2020-01-01', dtFim: new Date().toISOString().slice(0, 10) } }), 'dtVenc'));
  await tenta('vendas_nov', async () => resumo(await egestor.call('GET', '/vendas', { query: { dtIni: '2026-11-01', dtFim: '2026-11-30' } }), 'dtVenda'));
  await tenta('produtos', async () => resumo(await egestor.call('GET', '/produtos', { query: { page: 1 } }), 'x'));
  await tenta('planoContas', async () => resumo(await egestor.call('GET', '/planoContas', { query: { page: 1 } }), 'x'));
  return r;
}

module.exports = { executarSync, progresso, marcarMesParaAtualizar, testarFiltros, classeDaSituacao, classeDoProduto, limitesDoMes };
