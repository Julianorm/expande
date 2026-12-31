// Página de administração, acessada pelo navegador:
//   /api/sicoob-admin?admin=CRON_SECRET&acao=testar     → testa Sicoob, eGestor e Supabase
//   /api/sicoob-admin?admin=CRON_SECRET&acao=listar     → lista webhooks cadastrados no Sicoob
//   /api/sicoob-admin?admin=CRON_SECRET&acao=registrar  → cadastra o webhook no Sicoob
//   /api/sicoob-admin?admin=CRON_SECRET&acao=corrigir-datas            → MOSTRA as datas que seriam corrigidas
//   /api/sicoob-admin?admin=CRON_SECRET&acao=corrigir-datas&executar=1 → corrige (até 'limite' por vez, padrão 8)
//   (opcional &recebimento=CODIGO para tratar um só)
const sicoob = require('./_lib/sicoob');
const egestor = require('./_lib/egestor');
const { db } = require('./_lib/db');
const { proximoDiaUtil } = require('./_lib/datas');

// Acerta competência (= data da venda) e crédito (= dia útil após o pagamento) das baixas já feitas
async function corrigirDatas(q) {
  const executar = q.executar === '1';
  const limite = Number(q.limite || 8);
  const { data, error } = await db()
    .from('conciliacao_sicoob')
    .select('nome_pagador, data_pagamento, egestor_recebimentos')
    .eq('status', 'baixado')
    .order('data_pagamento');
  if (error) throw error;

  const itens = [];
  let feitos = 0;
  for (const reg of data || []) {
    for (const cod of reg.egestor_recebimentos || []) {
      if (q.recebimento && String(cod) !== String(q.recebimento)) continue;
      const item = { recebimento: cod, cliente: reg.nome_pagador, pagamento: reg.data_pagamento };
      try {
        const bruto = await egestor.recebimento(cod);
        const rec = bruto && bruto.data ? bruto.data : bruto;
        const m = String(rec.descricao || '').match(/c[óo]digo\s+(\d+)/i);
        let dtVenda = null;
        if (m) {
          const v = await egestor.venda(m[1]);
          dtVenda = (v && (v.dtVenda || (v.data && v.data.dtVenda))) || null;
        }
        const novoComp = dtVenda || rec.dtComp;
        const novoCred = proximoDiaUtil(reg.data_pagamento);
        item.competencia = rec.dtComp === novoComp ? `ok (${rec.dtComp})` : `${rec.dtComp} → ${novoComp}`;
        item.credito = rec.dtCred === novoCred ? `ok (${rec.dtCred})` : `${rec.dtCred} → ${novoCred}`;
        if (!dtVenda) item.aviso = 'venda não encontrada pela descrição; competência mantida';
        const precisa = rec.dtComp !== novoComp || rec.dtCred !== novoCred;
        if (!precisa) item.situacao = 'já está certo';
        else if (!executar) item.situacao = 'seria corrigido';
        else if (feitos >= limite) item.situacao = 'fica para a próxima rodada';
        else {
          const depois = await egestor.editarRecebimento(cod, { dtComp: novoComp, dtCred: novoCred });
          feitos++;
          item.situacao = `corrigido: pagamento ${depois.dtPgto}, competência ${depois.dtComp}, crédito ${depois.dtCred}`;
        }
      } catch (e) {
        item.situacao = 'ERRO: ' + String(e.message || e).slice(0, 300);
      }
      itens.push(item);
    }
  }
  return itens;
}

module.exports = async (req, res) => {
  if (!process.env.CRON_SECRET || req.query.admin !== process.env.CRON_SECRET) {
    return res.status(401).json({ erro: 'não autorizado' });
  }
  const acao = req.query.acao || 'testar';
  const out = { acao };

  try {
    if (acao === 'testar') {
      out.sicoob = await sicoob.getToken().then(() => 'ok (token gerado)').catch((e) => 'FALHOU: ' + e.message);
      out.egestor = await egestor
        .call('GET', '/boletos', { query: { situacaoBoleto: 10, page: 1 } })
        .then(() => 'ok (boletos consultados)')
        .catch((e) => 'FALHOU: ' + e.message);
      out.supabase = await db()
        .from('conciliacao_sicoob')
        .select('id', { count: 'exact' })
        .limit(1)
        .then(({ error, count, status }) =>
          error
            ? `FALHOU (HTTP ${status}): ${[error.code, error.message, error.hint, error.details].filter(Boolean).join(' | ')}`
            : `ok (${count} registros)`
        )
        .catch((e) => 'FALHOU: ' + e.message);
      const bruta = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
      const chave = bruta.replace(/\s/g, '');
      out.supabaseChaveTamanho = `${chave.length} caracteres${bruta.length !== chave.length ? ' (tinha espaços/quebras de linha, removidos)' : ''}`;
      out.supabaseChave = chave.startsWith('sb_secret_') ? 'secret key (nova)' : chave.startsWith('eyJ') ? 'service_role (legacy)' : chave ? 'formato desconhecido' : 'FALTANDO';
      out.supabaseUrl = process.env.SUPABASE_URL ? process.env.SUPABASE_URL.replace(/^https:\/\/([a-z0-9]{4}).*/, 'https://$1…') : 'FALTANDO';
      out.numeroCliente = process.env.SICOOB_NUMERO_CLIENTE ? 'configurado' : 'FALTANDO';
      out.modo = process.env.CONCILIACAO_MODO === 'real' ? 'real' : 'simulacao';
    } else if (acao === 'listar') {
      out.webhooks = (await sicoob.listarWebhooks()).data;
    } else if (acao === 'registrar') {
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const url = `https://${host}/api/sicoob-webhook?token=${encodeURIComponent(process.env.SICOOB_WEBHOOK_TOKEN)}`;
      const email = process.env.AVISO_EMAIL;
      if (!email) throw new Error('Configure AVISO_EMAIL (e-mail que o Sicoob avisa se o webhook falhar).');
      out.resposta = (await sicoob.registrarWebhook(url, email)).data;
      out.url = url.replace(/token=[^&]+/, 'token=***');
    } else if (acao === 'dre-teste') {
      out.resultado = await require('./_lib/dre-sync').testarFiltros();
    } else if (acao === 'dre-sync') {
      out.resultado = await require('./_lib/dre-sync').executarSync({});
    } else if (acao === 'amostra-venda') {
      // Só lê: mostra uma venda do eGestor como a API entrega (itens, custo, situação, palavras-chave)
      // e o cadastro dos produtos dela. Também testa se a listagem de vendas traz os itens.
      const cod = req.query.venda;
      if (!cod) throw new Error('informe &venda=CODIGO_DA_VENDA');
      const venda = await egestor.call('GET', `/vendas/${cod}`);
      out.venda = venda;
      const v = venda && venda.data ? venda.data : venda;
      const itens = (v && (v.produtos || v.itens)) || [];
      out.produtos = [];
      for (const it of itens.slice(0, 3)) {
        const codProd = it.codProduto || it.codigoProduto || it.codigo;
        if (codProd) out.produtos.push(await egestor.call('GET', `/produtos/${codProd}`).catch((e) => ({ erro: e.message })));
      }
      const dt = (v && v.dtVenda) || null;
      if (dt) {
        out.listagemComItens = await egestor
          .call('GET', '/vendas', { query: { dtIni: dt, dtFim: dt, page: 1, fields: 'codigo,dtVenda,situacao,tags,valorTotal,produtos' } })
          .then((r) => { const l = Array.isArray(r) ? r : (r && r.data) || []; return { quantidade: l.length, primeira: l[0] || null }; })
          .catch((e) => ({ erro: e.message }));
      }
      out.recebimentoAmostra = await egestor
        .call('GET', '/recebimentos', { query: { dtTipo: 'dtComp', dtIni: '2026-11-01', dtFim: '2026-11-30', page: 1 } })
        .then((r) => { const l = Array.isArray(r) ? r : (r && r.data) || []; return { primeira: l[0] || null, chaves: r && !Array.isArray(r) ? Object.keys(r) : null }; })
        .catch((e) => ({ erro: e.message }));
      out.planoContas = await egestor.call('GET', '/planoContas').catch((e) => ({ erro: e.message }));
    } else if (acao === 'registrar-um') {
      // Teste: registra DE VERDADE um boleto específico (?boleto=CODIGO), mesmo em modo simulação
      // e sem esperar as 24h. Não registra se o Sicoob já tiver o boleto.
      const { executarRegistro } = require('./_lib/registro');
      if (!req.query.boleto) throw new Error('informe &boleto=CODIGO_DO_BOLETO_NO_EGESTOR');
      out.resultado = await executarRegistro({ limite: 1, apenasBoleto: req.query.boleto, forcarReal: true, ignorarPrazo: true });
      const { data } = await db().from('registro_boletos').select('*').eq('egestor_boleto', Number(req.query.boleto)).maybeSingle();
      out.registro = data;
    } else if (acao === 'consultar-boleto') {
      // Só lê. Aceita ?boleto=CODIGO_EGESTOR (calcula o nosso número) ou ?nossoNumero=...
      const { nossoNumeroDoBoleto } = require('./_lib/nosso-numero');
      const nn = req.query.nossoNumero ? Number(req.query.nossoNumero) : nossoNumeroDoBoleto(Number(req.query.boleto));
      out.nossoNumero = nn;
      try {
        const r = await sicoob.consultarBoleto(nn);
        out.boleto = r.data && r.data.resultado ? r.data.resultado : r.data;
        if (out.boleto && out.boleto.pagador) out.boleto.pagador = { nome: out.boleto.pagador.nome }; // não expõe dados do cliente
      } catch (e) {
        out.erro = String(e.message || e).slice(0, 500);
      }
    } else if (acao === 'corrigir-datas') {
      out.itens = await corrigirDatas(req.query);
    } else {
      out.erro = 'ação desconhecida';
    }
  } catch (err) {
    out.erro = String(err.message || err);
  }
  return res.status(200).json(out);
};

module.exports.config = { maxDuration: 60 };
