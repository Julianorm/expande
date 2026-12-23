// Dias úteis bancários: pula sábado, domingo, feriados nacionais e o último dia do ano
// (sem expediente bancário). Datas em yyyy-mm-dd.

function pascoa(ano) {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(ano, mes - 1, dia));
}

const iso = (d) => d.toISOString().slice(0, 10);
const somarDias = (d, n) => new Date(d.getTime() + n * 86400000);

const cache = {};
function feriados(ano) {
  if (cache[ano]) return cache[ano];
  const fixos = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25', '12-31'].map(
    (md) => `${ano}-${md}`
  );
  const p = pascoa(ano);
  const moveis = [-48, -47, -2, 60].map((n) => iso(somarDias(p, n))); // Carnaval (seg/ter), Sexta Santa, Corpus Christi
  cache[ano] = new Set([...fixos, ...moveis]);
  return cache[ano];
}

function diaUtil(d) {
  const dow = d.getUTCDay();
  return dow !== 0 && dow !== 6 && !feriados(d.getUTCFullYear()).has(iso(d));
}

// Próximo dia útil DEPOIS da data informada (crédito de boleto: D+1 útil)
function proximoDiaUtil(dataIso, dias = 1) {
  let d = new Date(`${dataIso}T00:00:00Z`);
  let faltam = dias;
  while (faltam > 0) {
    d = somarDias(d, 1);
    if (diaUtil(d)) faltam--;
  }
  return iso(d);
}

module.exports = { proximoDiaUtil, diaUtil, feriados };
