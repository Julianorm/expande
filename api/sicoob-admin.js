// Página de administração, acessada pelo navegador:
//   /api/sicoob-admin?admin=CRON_SECRET&acao=testar     → testa Sicoob, eGestor e Supabase
//   /api/sicoob-admin?admin=CRON_SECRET&acao=listar     → lista webhooks cadastrados no Sicoob
//   /api/sicoob-admin?admin=CRON_SECRET&acao=registrar  → cadastra o webhook no Sicoob
const sicoob = require('./_lib/sicoob');
const egestor = require('./_lib/egestor');
const { db } = require('./_lib/db');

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
        .select('id', { count: 'exact', head: true })
        .then(({ error, count }) => (error ? 'FALHOU: ' + error.message : `ok (${count} registros)`));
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
    } else {
      out.erro = 'ação desconhecida';
    }
  } catch (err) {
    out.erro = String(err.message || err);
  }
  return res.status(200).json(out);
};
