// Estrutura da DRE gerencial (igual à aba "DRE 2026" da planilha, com as correções combinadas)
// e o cálculo mês a mês a partir das somas que vêm do Supabase (função dre_valores).
//
// Fontes de cada linha:
//   cat:  categorias do plano de contas do eGestor. lado 'R' = só recebimentos, 'P' = só pagamentos,
//         sem lado = recebimentos e pagamentos juntos (receita: R − P; despesa: P − R)
//   vendas: [classe da situação, campo] — classe: venda, troca, bonificacao, perda_interna, consumo_interno, reposicao
//   manual: valor digitado no eXpande (toda linha simples também aceita um ajuste manual)

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

const cat = (...nomes) => nomes.map((n) => ({ cat: n }));
const catR = (...nomes) => nomes.map((n) => ({ cat: n, lado: 'R' }));
const catP = (...nomes) => nomes.map((n) => ({ cat: n, lado: 'P' }));
const custo = (classe) => ['custo_proprio', 'custo_terceiros', 'custo_outros'].map((c) => ({ vendas: classe, campo: c }));

const item = (id, nome, fontes, extra = {}) => ({ id, nome, tipo: 'item', fontes, ...extra });

// natureza: 'receita' soma positivo; 'despesa' é mostrada positiva e subtraída nos resultados
const ESTRUTURA = [
  { id: 'rb', nome: 'Receita Bruta', tipo: 'grupo', natureza: 'receita', filhos: [
    item('venda_industria', 'VENDA DA INDÚSTRIA', [{ vendas: 'venda', campo: 'receita_proprio' }], { detalhe: 'vendas' }),
    item('venda_terceiros', 'VENDA DE TERCEIROS', [{ vendas: 'venda', campo: 'receita_terceiros' }], { detalhe: 'vendas' }),
    item('venda_sem_classe', 'VENDA DE PRODUTOS SEM PALAVRA-CHAVE', [{ vendas: 'venda', campo: 'receita_outros' }], { detalhe: 'vendas', ocultarSeZero: true, alerta: 'Produtos sem PROPRIO ou TERCEIROS na palavra-chave' }),
    item('reposicao_perdas', 'REPOSICAO DE PERDAS', cat('REPOSICAO DE PERDAS')),
    item('venda_mp', 'VENDA DE MATERIA PRIMA', cat('VENDA DE MATERIA PRIMA')),
    item('juros_recebidos', 'RECEBIMENTO DE JUROS E MULTAS', [...cat('RECEBIMENTO DE JUROS E MULTAS'), ...catR('JUROS E MULTAS')]),
    item('rend_aplicacao', 'RENDIMENTOS DE APLICACAO', [], { manual: true }),
    item('rend_financeiros', 'RENDIMENTOS FINANCEIROS', cat('RENDIMENTOS FINANCEIROS')),
  ] },
  { id: 'deducoes', nome: '( − ) Deduções da Receita Bruta', tipo: 'grupo', natureza: 'despesa', filhos: [
    item('devolucoes', 'DEVOLUCAO DE VENDAS', cat('DEVOLUCAO DE VENDAS')),
  ] },
  { id: 'rl', nome: '( = ) Receita Líquida', tipo: 'calc', formula: (v) => v.rb - v.deducoes },
  { id: 'cmv', nome: '( − ) CMV', tipo: 'grupo', natureza: 'despesa', meta: [45, 55], filhos: [
    item('cmv_industria', 'CMV INDÚSTRIA', [{ vendas: 'venda', campo: 'custo_proprio' }], { base: 'venda_industria', detalhe: 'vendas' }),
    item('cmv_terceiros', 'CMV TERCEIROS', [{ vendas: 'venda', campo: 'custo_terceiros' }], { base: 'venda_terceiros', detalhe: 'vendas' }),
    item('cmv_sem_classe', 'CMV DE PRODUTOS SEM PALAVRA-CHAVE', [{ vendas: 'venda', campo: 'custo_outros' }], { base: 'venda_sem_classe', detalhe: 'vendas', ocultarSeZero: true }),
  ] },
  { id: 'saidas', nome: '( − ) Trocas, bonificações e perdas (a custo)', tipo: 'grupo', natureza: 'despesa', novo: true, filhos: [
    item('trocas', 'TROCAS', custo('troca'), { detalhe: 'vendas' }),
    item('bonificacoes', 'BONIFICAÇÕES E BRINDES', custo('bonificacao'), { detalhe: 'vendas' }),
    item('perdas_internas', 'PERDAS INTERNAS', custo('perda_interna'), { detalhe: 'vendas' }),
    item('consumo_interno', 'CONSUMO INTERNO', custo('consumo_interno'), { detalhe: 'vendas' }),
    item('perdas_extravios', 'PERDAS E EXTRAVIOS', cat('PERDAS E EXTRAVIOS', 'PERDAS COM TROCAS', 'BONIFICACAO', 'BONIFICACOES')),
  ] },
  { id: 'lb', nome: '( = ) Lucro Bruto', tipo: 'calc', meta: [45, 55], formula: (v) => v.rl - v.cmv - v.saidas },
  { id: 'variaveis', nome: '( − ) Custos Variáveis', tipo: 'grupo', natureza: 'despesa', meta: [5, 8], filhos: [
    item('simples', 'SIMPLES NACIONAL', cat('SIMPLES NACIONAL')),
    item('comissoes', 'COMISSOES', cat('COMISSOES')),
    item('embalagens', 'EMBALAGENS', cat('EMBALAGENS')),
  ] },
  { id: 'mc', nome: '( = ) Margem de Contribuição', tipo: 'calc', meta: [40, 45], formula: (v) => v.lb - v.variaveis },
  { id: 'pessoal', nome: '( − ) Custos de Pessoal', tipo: 'grupo', natureza: 'despesa', meta: [18, 20], filhos: [
    ...['SALARIOS A PAGAR', 'INSS', 'VALES', 'IRPF', 'SINDICATO', '13 SALARIO', 'HORA EXTRA', 'FERIAS', 'FGTS', 'GRATIFICACAO',
      'MEDICINA DO TRABALHO', 'PLANO DE SAUDE', 'PLANO ODONTOLOGICO', 'SEGURO DE VIDA', 'RESCISAO DE CONTRATO'].map((n) => item(norm(n).toLowerCase().replace(/\W+/g, '_'), n, cat(n))),
    item('multa_rescisoria', 'MULTA RESCISÓRIA (provisão: 2% do FGTS)', [], { calculo: (folhas) => folhas.fgts * 0.02 }),
    ...['ALIMENTACAO', 'PRODUCAO EXTRA', 'FESTAS E EVENTOS'].map((n) => item(norm(n).toLowerCase().replace(/\W+/g, '_'), n, cat(n))),
  ] },
  { id: 'fixos', nome: '( − ) Custos Fixos', tipo: 'grupo', natureza: 'despesa', meta: [8, 10], filhos: [
    ...['FRETES', 'GAS', 'ALUGUEL', 'MATERIAL DE EXPEDIENTE', 'SERVICOS COM TERCEIROS', 'MANUTENCAO E REPARO', 'COMBUSTIVEL',
      'CONTABILIDADE', 'ENERGIA ELETRICA', 'LIMPEZA VEICULAR', 'MANUTENCAO VEICULAR', 'SEGURO VEICULAR', 'MULTAS', 'LICENCIAMENTO',
      'INTERNET', 'MARKETING E PUBLICIDADE', 'AGUA/ESGOTO', 'SISTEMA', 'UNIFORMES E EPIs', 'OUTROS IMPOSTOS', 'TELEFONE'].map((n) => item(norm(n).toLowerCase().replace(/\W+/g, '_'), n, cat(n))),
    item('depreciacao', 'DEPRECIACAO', [], { manual: true, repetir: true }),
  ] },
  { id: 'ro', nome: '( = ) Resultado Operacional', tipo: 'calc', meta: [8, 12], formula: (v) => v.mc - v.pessoal - v.fixos },
  { id: 'socios', nome: '( − ) Valores dos Sócios', tipo: 'grupo', natureza: 'despesa', meta: [6, 8], filhos: [
    item('prolabore', 'PRO-LABORE', cat('PRO-LABORE', 'PRO LABORE')),
    item('arrendamento', 'ARRENDAMENTO', cat('ARRENDAMENTO')),
  ] },
  { id: 'financeiras', nome: '( − ) Despesas Financeiras', tipo: 'grupo', natureza: 'despesa', meta: [1, 1.5], filhos: [
    item('tarifas', 'TARIFAS BANCARIAS', cat('TARIFAS BANCARIAS')),
    item('tarifa_boleto', 'TARIFA COM BOLETO', cat('TARIFA COM BOLETO')),
    item('juros_bancarios', 'JUROS BANCARIOS', cat('JUROS BANCARIOS')),
    item('juros_pagos', 'JUROS E MULTAS PAGOS', catP('JUROS E MULTAS')),
  ] },
  { id: 'inadimplencia', nome: '( − ) Inadimplência (aumento no mês)', tipo: 'grupo', natureza: 'despesa', filhos: [
    item('inad_atual', 'INADIMPLÊNCIA NO FIM DO MÊS', [{ especial: 'inadimplencia' }], { informativo: true, detalhe: 'inadimplencia' }),
    item('inad_anterior', 'INADIMPLÊNCIA NO FIM DO MÊS ANTERIOR', [{ especial: 'inadimplencia_anterior' }], { informativo: true }),
  ], somar: (f) => f.inad_atual - f.inad_anterior },
  { id: 'imobilizado', nome: '( + ) Resultado da Venda de Imobilizado', tipo: 'grupo', natureza: 'receita', filhos: [
    item('lucro_imob', 'LUCRO DA VENDA DE IMOBILIZADO', [], { manual: true }),
    item('prejuizo_imob', 'PREJUIZO DA VENDA DE IMOBILIZADO', [], { manual: true, negativo: true }),
  ] },
  { id: 'rliq', nome: '( = ) Resultado Líquido', tipo: 'calc', meta: [4, 8], destaque: true, formula: (v) => v.ro - v.socios - v.financeiras - v.inadimplencia + v.imobilizado },
  { id: 'lucratividade', nome: '( % ) Lucratividade', tipo: 'calc', percentual: true, formula: (v) => (v.rb ? (v.rliq / v.rb) * 100 : 0) },
  { id: 'ebitda', nome: 'EBITDA (resultado operacional + depreciação)', tipo: 'calc', meta: [12, null], formula: (v, f) => v.ro + f.depreciacao },
];

const INDICADORES = [
  { id: 'pe', nome: 'Ponto de equilíbrio (R$)', formato: 'moeda', formula: (v) => (v.mc > 0 && v.rb ? (v.pessoal + v.fixos + v.socios) / (v.mc / v.rb) : 0), ajuda: 'Venda necessária para cobrir pessoal, custos fixos e sócios' },
  { id: 'pe_pct', nome: 'Ponto de equilíbrio (% da receita)', formato: 'pct', formula: (v, f, i) => (v.rb ? (i.pe / v.rb) * 100 : 0) },
  { id: 'cv_rb', nome: 'Custos variáveis / receita', formato: 'pct', formula: (v) => (v.rb ? (v.variaveis / v.rb) * 100 : 0) },
  { id: 'cf_rb', nome: 'Custos fixos / receita', formato: 'pct', formula: (v) => (v.rb ? (v.fixos / v.rb) * 100 : 0) },
  { id: 'pes_rb', nome: 'Custo de funcionários / receita', formato: 'pct', formula: (v) => (v.rb ? (v.pessoal / v.rb) * 100 : 0) },
  { id: 'funcionarios', nome: 'Número de funcionários', formato: 'numero', manual: true, repetir: true },
  { id: 'produtividade', nome: 'Produtividade por funcionário', formato: 'moeda', formula: (v, f, i) => (i.funcionarios ? v.rb / i.funcionarios : 0) },
];

const INVESTIMENTOS = ['IMOBILIZADO', 'MAQUINAS E EQUIPAMENTOS', 'COMPRA DE AUTOMOVEL', 'OUTROS INVESTIMENTOS'];

// Fora da DRE: só para controle
const CONTROLE = [
  { id: 'compras_estoque', nome: 'Compras de estoque (pagamentos)', fontes: catP('COMPRAS(ESTOQUE)', 'COMPRAS (ESTOQUE)') },
  { id: 'emprestimos', nome: 'Empréstimos para terceiros (saída)', fontes: catP('EMPRESTIMO PARA TERCEIROS') },
  { id: 'receb_emprestimos', nome: 'Recebimento de empréstimos para terceiros', fontes: catR('RECEBIMENTO DE EMPRESTIMOS PARA TERCEIROS') },
  { id: 'acerto_credito', nome: 'Acerto de crédito', fontes: cat('ACERTO DE CREDITO', 'ACERTO CREDITO'), natureza: 'receita' },
  { id: 'acerto_debito', nome: 'Acerto de débito', fontes: cat('ACERTO DEBITO', 'ACERTO DE DEBITO') },
  { id: 'reposicoes', nome: 'Reposições enviadas (valor de venda)', fontes: [{ vendas: 'reposicao', campo: 'total' }] },
];

// Categorias que já entram na DRE por outro caminho (as vendas) e não devem aparecer como "sem lugar"
const IGNORAR = ['VENDA DE PRODUTOS INDUSTRIALIZADOS', '(SEM CATEGORIA)'];

const CLASSES_SAIDA = [
  ['troca', 'Trocas'],
  ['bonificacao', 'Bonificações e brindes'],
  ['perda_interna', 'Perdas internas'],
  ['consumo_interno', 'Consumo interno'],
];

const zeros = () => Array(12).fill(0);
const soma = (a) => a.reduce((x, y) => x + y, 0);
const r2 = (v) => Math.round(v * 100) / 100;

// rows: [{mes, chave, valor}] de dre_valores; inadAnteriorJan: inadimplência em 31/12 do ano anterior
function montarDre(rows, { inadAnteriorJan = 0, ultimoMes = 12 } = {}) {
  const mapa = {}; // chave normalizada → [12]
  for (const r of rows) {
    let chave = r.chave;
    const m = chave.match(/^(cat[RP]):(.*)$/);
    if (m) chave = `${m[1]}:${norm(m[2])}`;
    (mapa[chave] = mapa[chave] || zeros())[r.mes - 1] += Number(r.valor || 0);
  }
  const pegar = (chave) => mapa[chave] || zeros();
  const usadas = new Set();

  function valorDaFonte(f, natureza) {
    if (f.cat) {
      const n = norm(f.cat);
      usadas.add(n);
      const R = pegar(`catR:${n}`);
      const P = pegar(`catP:${n}`);
      if (f.lado === 'R') return R.slice();
      if (f.lado === 'P') return P.slice();
      return natureza === 'receita' ? R.map((x, i) => x - P[i]) : P.map((x, i) => x - R[i]);
    }
    if (f.vendas) return pegar(`vendas:${f.vendas}:${f.campo}`).slice();
    if (f.especial === 'inadimplencia') return pegar('inadimplencia').slice();
    if (f.especial === 'inadimplencia_anterior') {
      const a = pegar('inadimplencia');
      return [inadAnteriorJan, ...a.slice(0, 11)];
    }
    return zeros();
  }

  // Valores manuais; os marcados "repetir" valem para os meses seguintes até mudar
  function manuais(id, repetir) {
    const v = pegar(`manual:${id}`);
    const tem = zeros().map((_, i) => rows.some((r) => r.chave === `manual:${id}` && r.mes === i + 1));
    if (!repetir) return { valores: v.slice(), tem };
    const out = zeros();
    let ult = 0;
    for (let i = 0; i < 12; i++) {
      if (tem[i]) ult = v[i];
      out[i] = i < ultimoMes ? ult : 0;
    }
    return { valores: out, tem };
  }

  const linhas = [];
  const totais = {}; // id do grupo/calc → [12]
  const folhas = {}; // id do item → [12]

  for (const bloco of ESTRUTURA) {
    if (bloco.tipo === 'grupo') {
      const filhos = [];
      for (const it of bloco.filhos) {
        let valores = zeros();
        for (const f of it.fontes) valores = valores.map((x, i) => x + valorDaFonte(f, bloco.natureza)[i]);
        const man = manuais(it.id, it.repetir);
        valores = valores.map((x, i) => x + (it.negativo ? -man.valores[i] : man.valores[i]));
        if (it.calculo) {
          const fol = {};
          valores = zeros().map((_, i) => {
            for (const [k, arr] of Object.entries(folhas)) fol[k] = arr[i];
            return it.calculo(fol);
          });
        }
        folhas[it.id] = valores;
        filhos.push({ ...it, valores, ajusteManual: man.tem });
      }
      const fol = (i) => Object.fromEntries(filhos.map((f) => [f.id, f.valores[i]]));
      const tot = bloco.somar
        ? zeros().map((_, i) => bloco.somar(fol(i)))
        : zeros().map((_, i) => soma(filhos.filter((f) => !f.informativo).map((f) => f.valores[i])));
      totais[bloco.id] = tot;
      linhas.push({ id: bloco.id, nome: bloco.nome, tipo: 'grupo', meta: bloco.meta, natureza: bloco.natureza, novo: bloco.novo, valores: tot });
      for (const f of filhos) {
        if (f.ocultarSeZero && f.valores.every((x) => Math.abs(x) < 0.005)) continue;
        linhas.push({
          id: f.id, nome: f.nome, tipo: 'item', pai: bloco.id, base: f.base, valores: f.valores,
          editavel: !f.calculo && !f.informativo, manual: !!f.manual, repetir: !!f.repetir, ajusteManual: f.ajusteManual,
          detalhe: f.detalhe || (f.fontes.some((x) => x.cat) ? 'lancamentos' : null), alerta: f.alerta, informativo: f.informativo,
        });
      }
    } else {
      const val = zeros().map((_, i) => {
        const v = Object.fromEntries(Object.entries(totais).map(([k, a]) => [k, a[i]]));
        const f = Object.fromEntries(Object.entries(folhas).map(([k, a]) => [k, a[i]]));
        return bloco.formula(v, f);
      });
      totais[bloco.id] = val;
      linhas.push({ id: bloco.id, nome: bloco.nome, tipo: 'calc', meta: bloco.meta, percentual: bloco.percentual, destaque: bloco.destaque, valores: val });
    }
  }

  // Percentuais: sobre a receita bruta (ou sobre a venda correspondente, no CMV)
  const rb = totais.rb;
  const rbTotal = soma(rb);
  for (const l of linhas) {
    l.valores = l.valores.map(r2);
    if (l.percentual) {
      l.total = rbTotal ? r2((soma(totais.rliq) / rbTotal) * 100) : 0;
      continue;
    }
    l.total = r2(soma(l.valores));
    const base = l.base ? linhas.find((x) => x.id === l.base) : null;
    const baseVals = base ? base.valores : rb;
    const baseTot = base ? soma(base.valores) : rbTotal;
    l.pcts = l.valores.map((x, i) => (baseVals[i] ? r2((x / baseVals[i]) * 100) : null));
    l.pctTotal = baseTot ? r2((l.total / baseTot) * 100) : null;
    if (l.informativo) l.total = r2(l.valores[Math.max(0, ultimoMes - 1)]); // saldo: o total é o último mês
  }

  // Indicadores
  const indicadores = INDICADORES.map((ind) => ({ ...ind, valores: zeros() }));
  for (let i = 0; i < 12; i++) {
    const v = Object.fromEntries(Object.entries(totais).map(([k, a]) => [k, a[i]]));
    const f = Object.fromEntries(Object.entries(folhas).map(([k, a]) => [k, a[i]]));
    const calc = {};
    for (const ind of indicadores) {
      if (ind.manual) ind.valores[i] = manuais(ind.id, ind.repetir).valores[i];
      else ind.valores[i] = ind.formula(v, f, calc);
      calc[ind.id] = ind.valores[i];
    }
  }
  const indicadoresOut = indicadores.map(({ formula, ...ind }) => ({ ...ind, valores: ind.valores.map(r2), total: null, editavel: !!ind.manual }));

  const blocoSimples = (lista) =>
    lista.map((x) => {
      let valores = zeros();
      for (const f of x.fontes) valores = valores.map((y, i) => y + valorDaFonte(f, x.natureza || 'despesa')[i]);
      return { id: x.id, nome: x.nome, valores: valores.map(r2), total: r2(soma(valores)), detalhe: x.fontes.some((f) => f.cat) ? 'lancamentos' : 'vendas' };
    });

  const investimentos = blocoSimples(INVESTIMENTOS.map((n) => ({ id: norm(n).toLowerCase().replace(/\W+/g, '_'), nome: n, fontes: cat(n) })));
  const controle = blocoSimples(CONTROLE);

  // Trocas, bonificações e perdas a valor de venda, com % da venda, e por cidade
  const vendaTotal = pegar('vendas:venda:total');
  const saidasVenda = CLASSES_SAIDA.map(([classe, nome]) => {
    const v = pegar(`vendas:${classe}:total`).map(r2);
    return { id: `sv_${classe}`, nome: `${nome} (valor de venda)`, valores: v, total: r2(soma(v)), pcts: v.map((x, i) => (vendaTotal[i] ? r2((x / vendaTotal[i]) * 100) : null)), pctTotal: soma(vendaTotal) ? r2((soma(v) / soma(vendaTotal)) * 100) : null };
  });

  const cidades = {};
  for (const [chave, arr] of Object.entries(mapa)) {
    const m = chave.match(/^cidade:([a-z_]+):(.*)$/);
    if (!m) continue;
    const [, classe, cidade] = m;
    cidades[cidade] = cidades[cidade] || {};
    cidades[cidade][classe] = arr;
  }
  const porCidade = Object.entries(cidades)
    .map(([cidade, c]) => {
      const venda = c.venda || zeros();
      const troca = c.troca || zeros();
      const bonif = c.bonificacao || zeros();
      return {
        cidade,
        venda: venda.map(r2), vendaTotal: r2(soma(venda)),
        troca: troca.map(r2), trocaTotal: r2(soma(troca)),
        bonificacao: bonif.map(r2), bonificacaoTotal: r2(soma(bonif)),
        trocaPct: troca.map((x, i) => (venda[i] ? r2((x / venda[i]) * 100) : null)),
        trocaPctTotal: soma(venda) ? r2((soma(troca) / soma(venda)) * 100) : null,
        bonificacaoPct: bonif.map((x, i) => (venda[i] ? r2((x / venda[i]) * 100) : null)),
        bonificacaoPctTotal: soma(venda) ? r2((soma(bonif) / soma(venda)) * 100) : null,
      };
    })
    .sort((a, b) => b.vendaTotal - a.vendaTotal);

  // Categorias do eGestor que não estão em nenhuma linha
  for (const x of [...INVESTIMENTOS, ...CONTROLE.flatMap((c) => c.fontes.map((f) => f.cat).filter(Boolean)), ...IGNORAR]) usadas.add(norm(x));
  const semLugar = {};
  for (const [chave, arr] of Object.entries(mapa)) {
    const m = chave.match(/^cat([RP]):(.*)$/);
    if (!m || usadas.has(m[2])) continue;
    semLugar[m[2]] = semLugar[m[2]] || { R: zeros(), P: zeros() };
    semLugar[m[2]][m[1]] = arr;
  }
  const categoriasSemLugar = Object.entries(semLugar)
    .map(([nome, { R, P }]) => {
      const v = P.map((x, i) => x - R[i]);
      return { id: `sl_${nome}`, nome, categoria: nome, valores: v.map(r2), total: r2(soma(v)), detalhe: 'lancamentos' };
    })
    .filter((x) => x.valores.some((y) => Math.abs(y) >= 0.01))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));

  return { linhas, indicadores: indicadoresOut, investimentos, controle, saidasVenda, porCidade, categoriasSemLugar };
}

// Categorias de uma linha (para o detalhe)
function fontesDaLinha(id) {
  for (const b of ESTRUTURA) for (const it of b.filhos || []) if (it.id === id) return { fontes: it.fontes, natureza: b.natureza };
  for (const x of CONTROLE) if (x.id === id) return { fontes: x.fontes, natureza: x.natureza || 'despesa' };
  for (const n of INVESTIMENTOS) if (norm(n).toLowerCase().replace(/\W+/g, '_') === id) return { fontes: cat(n), natureza: 'despesa' };
  if (id.startsWith('sl_')) return { fontes: cat(id.slice(3)), natureza: 'despesa' };
  if (id.startsWith('sv_')) return { fontes: [{ vendas: id.slice(3), campo: 'total' }], natureza: 'despesa' };
  return null;
}

const LINHAS_MANUAIS = new Set([
  ...ESTRUTURA.flatMap((b) => (b.filhos || []).filter((i) => !i.calculo && !i.informativo).map((i) => i.id)),
  ...INDICADORES.filter((i) => i.manual).map((i) => i.id),
]);

module.exports = { montarDre, fontesDaLinha, norm, LINHAS_MANUAIS };
