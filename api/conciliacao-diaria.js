// Rotina diária (Vercel Cron, 07:17 de Brasília). Também pode ser chamada com ?admin=CRON_SECRET.
const { executar } = require('./_lib/rotina');

function autorizado(req) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo) return false;
  return req.headers.authorization === `Bearer ${segredo}` || req.query.admin === segredo;
}

module.exports = async (req, res) => {
  if (!autorizado(req)) return res.status(401).json({ erro: 'não autorizado' });
  const relatorio = await executar({ debug: req.query.debug === '1' });
  return res.status(200).json(relatorio);
};

module.exports.config = { maxDuration: 60 };
