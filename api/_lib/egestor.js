// Cliente mínimo da API do eGestor (boletos, contatos, recebimentos)
const BASE = 'https://api.egestor.com.br/api/v1';
const AUTH = 'https://api.egestor.com.br/api/oauth/access_token';

let tokenCache = { token: null, expira: 0 };
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function getToken() {
  if (tokenCache.token && Date.now() < tokenCache.expira) return tokenCache.token;
  const personal = process.env.EGESTOR_PERSONAL_TOKEN;
  if (!personal) throw new Error('EGESTOR_PERSONAL_TOKEN não configurado.');
  const r = await fetch(AUTH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'personal', personal_token: personal }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error(`Falha no token do eGestor (${r.status}): ${JSON.stringify(data)}`);
  tokenCache = { token: data.access_token, expira: Date.now() + ((data.expires_in || 900) - 60) * 1000 };
  return tokenCache.token;
}

async function call(method, path, { query, body } = {}, tentativa = 1) {
  const token = await getToken();
  const qs = query ? '?' + new URLSearchParams(query).toString() : '';
  const r = await fetch(BASE + path + qs, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 429 && tentativa < 4) {
    await esperar(2000 * tentativa); // limite: 60 req/min
    return call(method, path, { query, body }, tentativa + 1);
  }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`eGestor ${method} ${path} → ${r.status}: ${JSON.stringify(data)}`);
  return data;
}

const lista = (res) => (Array.isArray(res) ? res : (res && (res.data || res.items)) || []);

// Boletos em aberto (situação 10) com vencimento numa data (yyyy-mm-dd)
async function boletosAbertosPorVencimento(dtVenc) {
  const todos = [];
  for (let page = 1; page <= 20; page++) {
    const res = await call('GET', '/boletos', {
      query: { situacaoBoleto: 10, dtTipo: 'dtVenc', dtIni: dtVenc, dtFim: dtVenc, page },
    });
    const itens = lista(res);
    todos.push(...itens);
    if (itens.length < 50) break;
  }
  return todos;
}

// Todos os boletos (abertos e pagos) com vencimento numa data
async function boletosPorVencimento(dtVenc) {
  const todos = [];
  for (let page = 1; page <= 20; page++) {
    const res = await call('GET', '/boletos', { query: { dtTipo: 'dtVenc', dtIni: dtVenc, dtFim: dtVenc, page } });
    const itens = lista(res);
    todos.push(...itens);
    if (itens.length < 50) break;
  }
  return todos;
}

// Boletos em aberto emitidos entre duas datas (yyyy-mm-dd)
async function boletosAbertosEmitidos(dtIni, dtFim) {
  const todos = [];
  for (let page = 1; page <= 20; page++) {
    const res = await call('GET', '/boletos', {
      query: { situacaoBoleto: 10, dtTipo: 'dtEmissao', dtIni, dtFim, page },
    });
    const itens = lista(res);
    todos.push(...itens);
    if (itens.length < 50) break;
  }
  return todos;
}

module.exports = {
  call,
  boletosAbertosEmitidos,
  boletosAbertosPorVencimento,
  boletosPorVencimento,
  boleto: (codigo) => call('GET', `/boletos/${codigo}`),
  contato: (codigo) => call('GET', `/contatos/${codigo}`),
  recebimento: (codigo) => call('GET', `/recebimentos/${codigo}`),
  receber: (codigo, { valor, dtPgto, dtComp }) =>
    call('PUT', `/recebimentos/${codigo}/receber`, { body: { valor, dtPgto, dtComp: dtComp || dtPgto } }),
  venda: (codigo) => call('GET', `/vendas/${codigo}`),
  editarRecebimento,
};

// Edita um recebimento mandando de volta os campos que ele já tem, trocando só o que for pedido
// (evita apagar campos que a edição não receber).
const CAMPOS_EDITAVEIS = [
  'codPlanoContas', 'codFormaPgto', 'numDoc', 'descricao', 'valor', 'dtVenc',
  'dtComp', 'dtCred', 'codContato', 'codDisponivel', 'obs', 'tags',
];
async function editarRecebimento(codigo, alteracoes) {
  const atual = await call('GET', `/recebimentos/${codigo}`);
  const r = atual && atual.data ? atual.data : atual;
  const body = {};
  for (const k of CAMPOS_EDITAVEIS) if (r[k] !== undefined && r[k] !== null) body[k] = r[k];
  Object.assign(body, alteracoes);
  await call('PUT', `/recebimentos/${codigo}`, { body });
  const depois = await call('GET', `/recebimentos/${codigo}`);
  return depois && depois.data ? depois.data : depois;
}
