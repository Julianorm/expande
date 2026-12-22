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
    } else {
      out.erro = 'ação desconhecida';
    }
  } catch (err) {
    out.erro = String(err.message || err);
  }
  return res.status(200).json(out);
};
