// Registro de boletos no Sicoob (Vercel Cron às 17h de Brasília). Também com ?admin=CRON_SECRET.
const { executarRegistro } = require('./_lib/registro');

function autorizado(req) {
  const segredo = process.env.CRON_SECRET;
  if (!segredo) return false;
  return req.headers.authorization === `Bearer ${segredo}` || req.query.admin === segredo;
}

module.exports = async (req, res) => {
  if (!autorizado(req)) return res.status(401).json({ erro: 'não autorizado' });
  try {
    return res.status(200).json(await executarRegistro());
  } catch (err) {
    return res.status(500).json({ erro: String(err.message || err).slice(0, 500) });
  }
};

module.exports.config = { maxDuration: 60 };
