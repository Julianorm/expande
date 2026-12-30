// Nosso número do Sicoob a partir do código do boleto no eGestor: código + dígito verificador.
// DV: cooperativa (4) + número do cliente (10) + número (7), pesos 3,1,9,7; módulo 11.
// Conferido com boletos reais: 5180 → 51808, 5152 → 51521 (cooperativa 3010, cliente 738654).
function digitoNossoNumero(numero, cooperativa, cliente) {
  const s = `${String(cooperativa).padStart(4, '0')}${String(cliente).padStart(10, '0')}${String(numero).padStart(7, '0')}`;
  const pesos = [3, 1, 9, 7];
  let total = 0;
  for (let i = 0; i < s.length; i++) total += Number(s[i]) * pesos[i % 4];
  const resto = total % 11;
  return resto === 0 || resto === 1 ? 0 : 11 - resto;
}

function nossoNumeroDoBoleto(codigoEgestor) {
  const coop = Number(process.env.SICOOB_COOPERATIVA || 3010);
  const cliente = Number(process.env.SICOOB_NUMERO_CLIENTE);
  return Number(`${codigoEgestor}${digitoNossoNumero(codigoEgestor, coop, cliente)}`);
}

module.exports = { digitoNossoNumero, nossoNumeroDoBoleto };
