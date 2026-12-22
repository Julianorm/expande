// Recebe do Sicoob o aviso de pagamento de boleto (movimento 7 – baixa operacional)
// URL a cadastrar: https://SEU-DOMINIO/api/sicoob-webhook?token=SICOOB_WEBHOOK_TOKEN
const egestor = require('./_lib/egestor');
const store = require('./_lib/db');
const { processar } = require('./_lib/conciliar');

module.exports = async (req, res) => {
  if (!process.env.SICOOB_WEBHOOK_TOKEN || req.query.token !== process.env.SICOOB_WEBHOOK_TOKEN) {
    return res.status(401).json({ erro: 'não autorizado' });
  }
  if (req.method !== 'POST') return res.status(200).json({ ok: true });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

  // Validação da URL feita pelo Sicoob no cadastro/alteração/reativação
  if (body.validacaoWebhook) return res.status(200).json({ ok: true });

  const eventos = Array.isArray(body) ? body : [body];
  const resultados = [];
  for (const ev of eventos) {
    try {
      const r = await processar(ev, 'webhook', { egestor, store, modo: process.env.CONCILIACAO_MODO });
      resultados.push({ id: r.id_baixa, status: r.status });
    } catch (err) {
      // Nunca devolver erro ao Sicoob: se algo falhar, a rotina diária recupera pelo arquivo de movimentação
      console.error('Falha ao processar webhook', err);
      resultados.push({ erro: String(err.message || err) });
    }
  }
  // O Sicoob só aceita 200, 201 ou 204
  return res.status(200).json({ ok: true, resultados });
};

module.exports.config = { maxDuration: 30 };
