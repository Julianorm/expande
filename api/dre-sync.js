// Rodada da sincronização da DRE. Chamada a cada minuto pelo próprio Supabase (pg_cron),
// que manda o código guardado na tabela dre_sync_estado. Também aceita ?admin=CRON_SECRET.
const { db } = require('./_lib/db');
const { executarSync } = require('./_lib/dre-sync');

async function autorizado(req) {
  const segredo = process.env.CRON_SECRET;
  if (segredo && (req.headers.authorization === `Bearer ${segredo}` || req.query.admin === segredo)) return true;
  const enviado = String(req.headers['x-dre-token'] || '');
  if (enviado.length < 20) return false;
  const { data } = await db().from('dre_sync_estado').select('valor').eq('chave', 'token').maybeSingle();
  const certo = data && (typeof data.valor === 'string' ? data.valor : data.valor && data.valor.token);
  return !!certo && certo === enviado;
}

module.exports = async (req, res) => {
  try {
    if (!(await autorizado(req))) return res.status(401).json({ erro: 'não autorizado' });
    const rel = await executarSync({ chamadas: req.query.chamadas ? Number(req.query.chamadas) : undefined });
    return res.status(200).json(rel);
  } catch (e) {
    return res.status(500).json({ erro: String(e.message || e) });
  }
};

module.exports.config = { maxDuration: 60 };
