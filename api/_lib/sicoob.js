// Cliente da API de Cobrança Bancária V3 do Sicoob (mTLS + OAuth2 client_credentials)
const https = require('https');

const AUTH_URL = 'https://auth.sicoob.com.br/auth/realms/cooperado/protocol/openid-connect/token';
const API_BASE = 'https://api.sicoob.com.br/cobranca-bancaria/v3';
const SCOPES = 'boletos_consulta boletos_inclusao boletos_alteracao webhooks_inclusao webhooks_consulta webhooks_alteracao';

function fixPem(s) {
  return (s || '').replace(/\\n/g, '\n').trim();
}

// Certificado e-CNPJ A1: preferimos o .pfx em base64 + senha (não exige OpenSSL).
// Alternativa: SICOOB_CERT_PEM + SICOOB_KEY_PEM.
function tlsOptions() {
  if (process.env.SICOOB_PFX_BASE64) {
    return {
      pfx: Buffer.from(process.env.SICOOB_PFX_BASE64.replace(/\s/g, ''), 'base64'),
      passphrase: process.env.SICOOB_PFX_SENHA || '',
    };
  }
  if (process.env.SICOOB_CERT_PEM && process.env.SICOOB_KEY_PEM) {
    return { cert: fixPem(process.env.SICOOB_CERT_PEM), key: fixPem(process.env.SICOOB_KEY_PEM) };
  }
  throw new Error('Certificado do Sicoob não configurado (SICOOB_PFX_BASE64 + SICOOB_PFX_SENHA).');
}

function request(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        method,
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers,
        ...tlsOptions(),
        timeout: 25000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = null;
          try { data = text ? JSON.parse(text) : null; } catch { data = text; }
          resolve({ status: res.statusCode, data });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Tempo esgotado na chamada ao Sicoob')));
    req.on('error', (err) => {
      if (/unsupported/i.test(err.message)) {
        err.message += ' — o .pfx usa criptografia antiga; use SICOOB_CERT_PEM + SICOOB_KEY_PEM (ver LEIAME).';
      }
      reject(err);
    });
    if (body) req.write(body);
    req.end();
  });
}

let tokenCache = { token: null, expira: 0 };

async function getToken() {
  if (tokenCache.token && Date.now() < tokenCache.expira) return tokenCache.token;
  const clientId = process.env.SICOOB_CLIENT_ID;
  if (!clientId) throw new Error('SICOOB_CLIENT_ID não configurado.');
  const params = { grant_type: 'client_credentials', client_id: clientId, scope: SCOPES };
  if (process.env.SICOOB_CLIENT_SECRET) params.client_secret = process.env.SICOOB_CLIENT_SECRET;
  const body = new URLSearchParams(params).toString();
  const r = await request('POST', AUTH_URL, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) },
    body,
  });
  if (r.status !== 200 || !r.data || !r.data.access_token) {
    throw new Error(`Falha ao obter token do Sicoob (${r.status}): ${JSON.stringify(r.data)}`);
  }
  const ttl = (r.data.expires_in || 300) * 1000;
  tokenCache = { token: r.data.access_token, expira: Date.now() + ttl - 30000 };
  return tokenCache.token;
}

async function api(method, path, { query, body, semErro = false } = {}) {
  const token = await getToken();
  const qs = query ? '?' + new URLSearchParams(query).toString() : '';
  const payload = body ? JSON.stringify(body) : undefined;
  const headers = {
    Authorization: `Bearer ${token}`,
    client_id: process.env.SICOOB_CLIENT_ID,
    Accept: 'application/json',
  };
  if (payload) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  const r = await request(method, API_BASE + path + qs, { headers, body: payload });
  if (r.status >= 400 && !semErro) {
    throw new Error(`Sicoob ${method} ${path} → ${r.status}: ${JSON.stringify(r.data)}`);
  }
  return r;
}

// Número do cliente (contrato de cobrança). Se não estiver configurado, a rotina diária
// usa o que veio no último aviso de pagamento (ver definirNumeroCliente).
let numeroClienteDescoberto = null;
const numeroCliente = () => {
  const n = Number(process.env.SICOOB_NUMERO_CLIENTE || numeroClienteDescoberto);
  if (!n) throw new Error('Número do cliente ainda desconhecido: configure SICOOB_NUMERO_CLIENTE ou aguarde o 1º pagamento via webhook.');
  return n;
};
const definirNumeroCliente = (n) => { if (n) numeroClienteDescoberto = Number(n); };

module.exports = {
  getToken,
  api,
  definirNumeroCliente,
  listarWebhooks: () => api('GET', '/webhooks', { query: { codigoTipoMovimento: 7 } }),
  registrarWebhook: (url, email) =>
    api('POST', '/webhooks', { body: { url, codigoTipoMovimento: 7, codigoPeriodoMovimento: 1, email } }),
  // tipoMovimento 5 = Liquidação. Período máximo de 2 dias.
  solicitarMovimentacao: (dataInicial, dataFinal, tipoMovimento = 5) =>
    api('POST', '/boletos/movimentacoes', {
      body: { numeroCliente: numeroCliente(), tipoMovimento, dataInicial, dataFinal },
    }),
  // Consulta sem lançar erro: devolve { status, data } (para saber se o boleto já existe)
  consultarBoletoBruto: (nossoNumero) =>
    api('GET', '/boletos', { query: { numeroCliente: numeroCliente(), codigoModalidade: 1, nossoNumero }, semErro: true }),
  incluirBoleto: (boleto) => api('POST', '/boletos', { body: boleto, semErro: true }),
  // Consulta um boleto já registrado (pelo nosso número)
  consultarBoleto: (nossoNumero) =>
    api('GET', '/boletos', { query: { numeroCliente: numeroCliente(), codigoModalidade: 1, nossoNumero } }),
  consultarMovimentacao: (codigoSolicitacao) =>
    api('GET', '/boletos/movimentacoes', { query: { numeroCliente: numeroCliente(), codigoSolicitacao } }),
  baixarArquivoMovimentacao: (codigoSolicitacao, idArquivo) =>
    api('GET', '/boletos/movimentacoes/download', {
      query: { numeroCliente: numeroCliente(), codigoSolicitacao, idArquivo },
    }),
};
