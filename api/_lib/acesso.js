// Quem pode ver as telas financeiras: o administrador ou quem tem perfil "financeiro"
const { db } = require('./db');

const ADMIN_ID = '7ad867ea-496c-412c-8acd-5cc7c21eca0e';

async function usuarioPrivilegiado(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await db().auth.getUser(token);
  if (error || !data || !data.user) return null;
  const user = data.user;
  if (user.id === ADMIN_ID) return user;
  const { data: cfg } = await db().from('user_config').select('perfil').eq('user_id', user.id).maybeSingle();
  return cfg && cfg.perfil === 'financeiro' ? user : null;
}

module.exports = { usuarioPrivilegiado };
