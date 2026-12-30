// Registro automático no Sicoob dos boletos emitidos no eGestor (substitui o arquivo de remessa).
//
// Regra: boleto emitido num dia é registrado a partir das 17h do dia seguinte, com os dados que
// ele tiver nessa hora (se a venda foi corrigida, vai a versão corrigida).
// Antes de registrar, pergunta ao Sicoob se o boleto já existe (ex.: enviado por remessa).
//
// Status na tabela registro_boletos:
//   simulado   – modo simulação: estava pronto para registrar, mas não foi enviado
//   registrado – registrado no Sicoob pelo eXpande
//   ja_existia – o Sicoob já tinha esse boleto (remessa antiga ou registro anterior)
//   erro       – não registrou; motivo em "detalhe". Tenta de novo na próxima rodada.
const sicoob = require('./sicoob');
const egestor = require('./egestor');
const { db } = require('./db');
const { nossoNumeroDoBoleto } = require('./nosso-numero');
const { dataLocal } = require('./conciliar');

const TABELA = 'registro_boletos';
const HORA_REGISTRO = 17;
const DIAS_PARA_TRAS = 20;

// Mesma configuração dos boletos que hoje vão por remessa (conferida no boleto 5180)
const PADRAO = {
  codigoModalidade: 1,
  codigoEspecieDocumento: 'DM',
  identificacaoEmissaoBoleto: 2, // cliente (eGestor) emite
  identificacaoDistribuicaoBoleto: 2, // cliente distribui
  tipoDesconto: 0,
  tipoMulta: 2, // percentual
  valorMulta: 5,
  tipoJurosMora: 2, // taxa mensal
  valorJurosMora: 1,
  numeroParcela: 1,
  aceite: false,
  gerarPdf: false,
  codigoCadastrarPIX: 2, // sem Pix por enquanto (o PDF do eGestor não mostra o QR code)
};

const digitos = (s) => String(s || '').replace(/\D/g, '');
const corta = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const somaDia = (iso, n) => new Date(new Date(`${iso}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);

function agoraLocal() {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value;
  return { hoje: `${g('year')}-${g('month')}-${g('day')}`, hora: Number(g('hour')) % 24 };
}

// Último dia de emissão que já pode ser registrado agora
function emissaoLimite() {
  const { hoje, hora } = agoraLocal();
  return hora >= HORA_REGISTRO ? somaDia(hoje, -1) : somaDia(hoje, -2);
}

const dados = (r) => (r && r.data && !Array.isArray(r.data) ? r.data : r);

async function pagadorDoBoleto(boleto, cacheContatos) {
  const codRec = (boleto.codRecebimentos || [])[0];
  if (!codRec) throw new Error('boleto sem recebimento vinculado no eGestor');
  const rec = dados(await egestor.recebimento(codRec));
  const codContato = rec && rec.codContato;
  if (!codContato) throw new Error('recebimento sem cliente vinculado no eGestor');
  if (!cacheContatos[codContato]) cacheContatos[codContato] = dados(await egestor.contato(codContato));
  const c = cacheContatos[codContato];

  const doc = digitos(c.cpfcnpj);
  const faltando = [];
  if (doc.length !== 11 && doc.length !== 14) faltando.push('CPF/CNPJ');
  if (!c.nome) faltando.push('nome');
  if (!c.logradouro) faltando.push('endereço');
  if (!c.bairro) faltando.push('bairro');
  if (!c.cidade) faltando.push('cidade');
  if (digitos(c.cep).length !== 8) faltando.push('CEP');
  if (!c.uf || String(c.uf).trim().length !== 2) faltando.push('UF');
  if (faltando.length) throw new Error(`cadastro do cliente "${c.nome || codContato}" sem ${faltando.join(', ')} no eGestor`);

  const endereco = [c.logradouro, c.numero, c.complemento].filter(Boolean).join(', ');
  const pagador = {
    numeroCpfCnpj: doc,
    nome: corta(semAcento(c.nome), 50),
    endereco: corta(semAcento(endereco), 40),
    bairro: corta(semAcento(c.bairro), 30),
    cidade: corta(semAcento(c.cidade), 40),
    cep: digitos(c.cep),
    uf: String(c.uf).trim().toUpperCase(),
  };
  const email = Array.isArray(c.emails) ? c.emails.find((e) => /@/.test(String(e && (e.email || e)))) : null;
  if (email) pagador.email = String(email.email || email).trim();
  return pagador;
}

function montarBoleto(boleto, nossoNumero, pagador) {
  const venc = boleto.dtVenc;
  return {
    numeroCliente: Number(process.env.SICOOB_NUMERO_CLIENTE),
    numeroContaCorrente: Number(process.env.SICOOB_CONTA_CORRENTE || 233757),
    ...PADRAO,
    dataEmissao: boleto.dtEmissao,
    nossoNumero,
    seuNumero: String(boleto.codigo),
    identificacaoBoletoEmpresa: String(boleto.codigo),
    valor: Math.round(Number(boleto.valor) * 100) / 100,
    dataVencimento: venc,
    dataMulta: somaDia(venc, 1),
    dataJurosMora: somaDia(venc, 1),
    pagador,
  };
}

// O Sicoob já tem esse boleto? Devolve { existe, boleto } ou lança erro se não der para saber
async function existeNoSicoob(nossoNumero) {
  const r = await sicoob.consultarBoletoBruto(nossoNumero);
  if (r.status === 200 && r.data && r.data.resultado) return { existe: true, boleto: r.data.resultado };
  if (r.status === 204 || r.status === 404) return { existe: false };
  const texto = JSON.stringify(r.data || '');
  // Resposta do Sicoob quando não existe: HTTP 400, código 5002, "Os dados do boleto informado não foram encontrados."
  const msgs = (r.data && r.data.mensagens) || [];
  if (r.status === 400 && msgs.some((m) => String(m.codigo) === '5002')) return { existe: false };
  if (r.status === 400 && /n[aã]o\s+(foi|foram)?\s*(encontrad|localizad)|inexistente|nenhum/i.test(texto)) return { existe: false };
  throw new Error(`não consegui confirmar no Sicoob se o boleto já existe (HTTP ${r.status}: ${texto.slice(0, 200)})`);
}

async function salvar(reg) {
  const { error } = await db()
    .from(TABELA)
    .upsert({ ...reg, atualizado_em: new Date().toISOString() }, { onConflict: 'egestor_boleto' });
  if (error) throw error;
}

async function registrarUm(boleto, { modo, cacheContatos, forcarReal = false }) {
  const nossoNumero = nossoNumeroDoBoleto(boleto.codigo);
  const base = {
    egestor_boleto: Number(boleto.codigo),
    nosso_numero: String(nossoNumero),
    valor: Number(boleto.valor),
    data_emissao: boleto.dtEmissao,
    data_vencimento: boleto.dtVenc,
    nome_pagador: boleto.contatoNome || null,
  };
  try {
    const ja = await existeNoSicoob(nossoNumero);
    if (ja.existe) {
      const b = ja.boleto;
      const diferente =
        Math.round(Number(b.valor) * 100) !== Math.round(Number(boleto.valor) * 100) || (b.dataVencimento && b.dataVencimento !== boleto.dtVenc);
      const st = { ...base, status: 'ja_existia', linha_digitavel: b.linhaDigitavel || null };
      st.detalhe = diferente
        ? `ATENÇÃO: no Sicoob está com valor ${b.valor} e vencimento ${b.dataVencimento}; no eGestor, ${boleto.valor} e ${boleto.dtVenc}.`
        : 'O Sicoob já tinha esse boleto (provavelmente enviado por remessa).';
      if (diferente) st.status = 'erro';
      await salvar(st);
      return st.status;
    }

    const pagador = await pagadorDoBoleto(boleto, cacheContatos);
    const corpo = montarBoleto(boleto, nossoNumero, pagador);

    if (modo !== 'real' && !forcarReal) {
      await salvar({ ...base, status: 'simulado', detalhe: `SIMULAÇÃO — seria registrado para ${pagador.nome}, nosso número ${nossoNumero}.` });
      return 'simulado';
    }

    const r = await sicoob.incluirBoleto(corpo);
    const res = r.data && r.data.resultado;
    if (r.status >= 400 || !res) {
      const msgs = (r.data && r.data.mensagens) || [];
      const texto = msgs.length ? msgs.map((m) => m.mensagem).join('; ') : JSON.stringify(r.data || '').slice(0, 300);
      throw new Error(`Sicoob recusou (HTTP ${r.status}): ${texto}`);
    }
    // Conferência: o código de barras precisa trazer o nosso número e o valor do boleto
    const cb = String(res.codigoBarras || '');
    const valorCb = String(Math.round(Number(boleto.valor) * 100)).padStart(10, '0');
    const confere = cb.includes(String(nossoNumero).padStart(8, '0')) && cb.slice(9, 19) === valorCb;
    await salvar({
      ...base,
      status: 'registrado',
      linha_digitavel: res.linhaDigitavel || null,
      registrado_em: new Date().toISOString(),
      detalhe: confere ? 'Registrado no Sicoob.' : `Registrado, mas confira: código de barras ${cb}`,
    });
    return 'registrado';
  } catch (err) {
    await salvar({ ...base, status: 'erro', detalhe: String(err.message || err).slice(0, 1000) });
    return 'erro';
  }
}

// Rodada: registra os boletos em aberto emitidos até a data limite (17h do dia seguinte à emissão)
async function executarRegistro({ limite = 30, apenasBoleto = null, forcarReal = false, ignorarPrazo = false } = {}) {
  const modo = process.env.REGISTRO_MODO === 'real' ? 'real' : 'simulacao';
  const relatorio = { modo, contagem: {} };
  const contar = (s) => (relatorio.contagem[s] = (relatorio.contagem[s] || 0) + 1);
  const ate = ignorarPrazo ? agoraLocal().hoje : emissaoLimite();
  const de = somaDia(ate, -DIAS_PARA_TRAS);
  relatorio.emitidosEntre = `${de} e ${ate}`;

  const candidatos = (await egestor.boletosAbertosEmitidos(de, ate)).filter(
    (b) => !apenasBoleto || String(b.codigo) === String(apenasBoleto)
  );
  // Já resolvidos antes não entram de novo
  const { data: feitos, error } = await db()
    .from(TABELA)
    .select('egestor_boleto, status')
    .in('status', ['registrado', 'ja_existia'])
    .in('egestor_boleto', candidatos.map((b) => Number(b.codigo)).concat([-1]));
  if (error) throw error;
  const jaFeitos = new Set((feitos || []).map((f) => String(f.egestor_boleto)));

  const pendentes = candidatos.filter((b) => !jaFeitos.has(String(b.codigo)) && b.dtEmissao && b.dtEmissao <= ate);
  relatorio.candidatos = pendentes.length;
  const cacheContatos = {};
  for (const b of pendentes.slice(0, limite)) contar(await registrarUm(b, { modo, cacheContatos, forcarReal }));
  if (pendentes.length > limite) relatorio.restantes = pendentes.length - limite;
  return relatorio;
}

module.exports = { executarRegistro, emissaoLimite, montarBoleto, existeNoSicoob, PADRAO, dataLocal };
