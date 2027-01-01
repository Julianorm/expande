// Tela "DRE gerencial": meses lado a lado, igual à aba "DRE 2026" da planilha.
// Os números vêm de /api/dre (cópia automática do eGestor + valores digitados aqui).
import { useState, useEffect, useCallback, Fragment } from 'react'
import { supabase } from '../lib/supabase'

const ACCENT = '#2563EB', SUCCESS = '#16A34A', WARNING = '#D97706', DANGER = '#DC2626'
const SURFACE = '#F8FAFC', CARD = '#FFFFFF', BORDER = '#E2E8F0', TEXT = '#0F172A', MUTED = '#64748B'
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
const MESES_LONGOS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']

const num = (v, casas = 0) => (v === null || v === undefined ? '' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas }))
const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const pct = (v) => (v === null || v === undefined ? '' : `${num(v, 1)}%`)
const dataBR = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—')

async function chamar(url, opcoes = {}) {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch(url, {
    ...opcoes,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.erro || `Erro ${res.status}`)
  return json
}

// Cor do % conforme a meta: custos acima do teto em vermelho; resultados abaixo do piso em vermelho
function corDaMeta(linha, p) {
  if (!linha.meta || p === null || p === undefined) return null
  const [min, max] = linha.meta
  const custo = linha.tipo === 'grupo' && linha.natureza === 'despesa'
  if (custo) return max !== null && p > max ? DANGER : SUCCESS
  if (p < min) return DANGER
  return SUCCESS
}

const textoMeta = (m) => (!m ? '' : m[1] === null ? `meta ≥ ${num(m[0], 0)}%` : `meta ${num(m[0], m[0] % 1 ? 1 : 0)}–${num(m[1], m[1] % 1 ? 1 : 0)}%`)

export default function Dre() {
  const [aberta, setAberta] = useState(false)
  const [ano, setAno] = useState(new Date().getMonth() === 0 ? new Date().getFullYear() - 1 : new Date().getFullYear())
  const [dados, setDados] = useState(null)
  const [carregando, setCarregando] = useState(false)
  const [mensagem, setMensagem] = useState(null)
  const [comPct, setComPct] = useState(true)
  const [fechados, setFechados] = useState({})
  const [detalhe, setDetalhe] = useState(null)
  const [resumoProgresso, setResumoProgresso] = useState(null)
  const [diag, setDiag] = useState(null)

  const abrirDiagnostico = async () => {
    setDiag({ texto: 'Carregando (pode levar uns 20 segundos)...' })
    try {
      setDiag({ texto: JSON.stringify(await chamar(`/api/dre?acao=diagnostico&ano=${ano}`), null, 1) })
    } catch (e) {
      setDiag({ texto: 'Erro: ' + e.message })
    }
  }

  const carregar = useCallback(async () => {
    setCarregando(true)
    setMensagem(null)
    try {
      setDados(await chamar(`/api/dre?ano=${ano}`))
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
    setCarregando(false)
  }, [ano])

  useEffect(() => { if (aberta) carregar() }, [aberta, carregar])

  // Andamento da cópia, mostrado no cartão fechado
  useEffect(() => {
    if (aberta) return
    chamar('/api/dre?acao=progresso').then(setResumoProgresso).catch(() => {})
  }, [aberta])

  const abrirDetalhe = async (linha, mes) => {
    if (linha.manual && linha.editavel && mes) return editarManual(linha, mes)
    setDetalhe({ linha, mes, carregando: true })
    try {
      const d = await chamar(`/api/dre?acao=detalhe&ano=${ano}&mes=${mes || 0}&linha=${encodeURIComponent(linha.id)}`)
      setDetalhe({ linha, mes, ...d, carregando: false })
    } catch (e) {
      setDetalhe({ linha, mes, erro: e.message, carregando: false })
    }
  }

  const editarManual = async (linha, mes) => {
    const atual = linha.valores[mes - 1]
    const explicacao = linha.manual
      ? linha.repetir ? '\n\nEsse valor se repete nos meses seguintes até você mudar.' : ''
      : `\n\nAjuste manual: soma ao valor que vem do eGestor${linha.ajusteManual && linha.ajusteManual[mes - 1] ? ' (já existe um ajuste neste mês)' : ''}.`
    const v = window.prompt(`${linha.nome} — ${MESES_LONGOS[mes - 1]}/${ano}${explicacao}\n\nDigite o valor (vazio apaga):`, linha.manual ? String(atual || '').replace('.', ',') : '')
    if (v === null) return
    try {
      await chamar('/api/dre', { method: 'POST', body: JSON.stringify({ acao: 'manual', ano, mes, linha: linha.id, valor: v.trim() }) })
      setDetalhe(null)
      await carregar()
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
  }

  const atualizarMes = async (mes) => {
    if (!window.confirm(`Copiar de novo ${MESES_LONGOS[mes - 1]}/${ano} do eGestor?\n\nUse depois de corrigir lançamentos ou vendas desse mês lá. Pode levar mais de uma hora para terminar.`)) return
    try {
      const r = await chamar('/api/dre', { method: 'POST', body: JSON.stringify({ acao: 'atualizar-mes', ano, mes }) })
      setMensagem({ tipo: 'ok', texto: r.mensagem })
      setDetalhe(null)
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
  }

  const exportar = () => {
    if (!dados) return
    const cab = ['Linha', ...MESES_LONGOS.flatMap((m) => [m, '%']), 'Total', '%']
    const fmt = (v) => (v === null || v === undefined ? '' : String(v).replace('.', ','))
    const linhaCsv = (l) => [l.nome, ...l.valores.flatMap((v, i) => [fmt(v), fmt(l.pcts ? l.pcts[i] : '')]), fmt(l.total), fmt(l.pctTotal)]
    const linhas = [cab, ...dados.linhas.map(linhaCsv), [], ['INDICADORES'], ...dados.indicadores.map(linhaCsv), [], ['INVESTIMENTOS'], ...dados.investimentos.map(linhaCsv), [], ['FORA DA DRE'], ...dados.controle.map(linhaCsv), ...dados.saidasVenda.map(linhaCsv)]
    const csv = '\uFEFF' + linhas.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `DRE ${ano}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const p = dados?.progresso || resumoProgresso

  if (!aberta) {
    return (
      <div style={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <span style={{ fontSize: 20 }}>📊</span>
          <div style={{ fontWeight: 800, fontSize: 15, flex: 1 }}>DRE gerencial</div>
        </div>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>Resultado mês a mês, montado sozinho com as vendas e o financeiro do eGestor.</div>
        {p && <Andamento p={p} compacto />}
        <button onClick={() => setAberta(true)} style={{ width: '100%', background: ACCENT, color: '#fff', border: 'none', borderRadius: 8, padding: '12px 0', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>Abrir DRE</button>
      </div>
    )
  }

  const visiveis = (dados?.linhas || []).filter((l) => l.tipo !== 'item' || !fechados[l.pai])
  const anoAtual = new Date().getFullYear()

  return (
    <div style={{ position: 'fixed', inset: 0, background: SURFACE, zIndex: 600, display: 'flex', flexDirection: 'column', fontFamily: "'Inter',system-ui,sans-serif", color: TEXT }}>
      <div style={{ background: '#1e293b', color: '#fff', padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => setAberta(false)} style={{ background: 'none', border: '1px solid #ffffff55', color: '#fff', borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontWeight: 700 }}>← Voltar</button>
        <div style={{ fontWeight: 800, fontSize: 16 }}>DRE</div>
        <select value={ano} onChange={(e) => setAno(Number(e.target.value))} style={{ borderRadius: 6, padding: '5px 6px', fontWeight: 700 }}>
          {Array.from({ length: anoAtual - 2025 }, (_, i) => anoAtual - i).map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <div style={{ flex: 1 }} />
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}><input type="checkbox" checked={comPct} onChange={(e) => setComPct(e.target.checked)} /> %</label>
        <button onClick={() => setFechados(Object.fromEntries((dados?.linhas || []).filter((l) => l.tipo === 'grupo').map((l) => [l.id, !Object.values(fechados).some(Boolean)])))} style={btnTopo}>{Object.values(fechados).some(Boolean) ? 'Abrir tudo' : 'Só totais'}</button>
        <button onClick={exportar} style={btnTopo}>Exportar</button>
        <button onClick={abrirDiagnostico} style={btnTopo}>🔍</button>
        <button onClick={carregar} disabled={carregando} style={btnTopo}>{carregando ? '...' : '↻'}</button>
      </div>

      <div style={{ flex: 1, overflow: 'auto', padding: 10 }}>
        {mensagem && <div style={{ background: mensagem.tipo === 'erro' ? '#FEE2E2' : '#DCFCE7', color: mensagem.tipo === 'erro' ? DANGER : SUCCESS, borderRadius: 8, padding: 10, fontSize: 13, marginBottom: 10 }}>{mensagem.texto}</div>}
        {p && <Andamento p={p} />}
        {!dados && carregando && <div style={{ padding: 30, textAlign: 'center', color: MUTED }}>Carregando...</div>}

        {dados && (
          <>
            <Tabela
              linhas={visiveis}
              comPct={comPct}
              ultimoMes={dados.ultimoMes}
              aoClicarMes={atualizarMes}
              renderNome={(l) => (
                <span onClick={() => l.tipo === 'grupo' && setFechados((f) => ({ ...f, [l.id]: !f[l.id] }))} style={{ cursor: l.tipo === 'grupo' ? 'pointer' : 'default' }}>
                  {l.tipo === 'grupo' && <span style={{ color: MUTED, marginRight: 4 }}>{fechados[l.id] ? '▸' : '▾'}</span>}
                  {l.nome}
                  {l.novo && <span style={{ marginLeft: 6, fontSize: 9, background: '#DBEAFE', color: ACCENT, borderRadius: 4, padding: '1px 4px' }}>NOVO</span>}
                  {l.meta && <span style={{ marginLeft: 6, fontSize: 10, color: MUTED, fontWeight: 400 }}>{textoMeta(l.meta)}</span>}
                  {l.manual && <span title="Valor digitado aqui" style={{ marginLeft: 4, fontSize: 10 }}>✏️</span>}
                  {l.alerta && <span title={l.alerta} style={{ marginLeft: 4 }}>⚠️</span>}
                </span>
              )}
              aoClicar={(l, mes) => l.tipo === 'item' && abrirDetalhe(l, mes)}
            />

            <Secao titulo="Indicadores">
              <Tabela linhas={dados.indicadores.map((i) => ({ ...i, tipo: 'item', formato: i.formato }))} comPct={false} ultimoMes={dados.ultimoMes} semTotal
                renderNome={(l) => <span>{l.nome}{l.editavel && <span style={{ marginLeft: 4, fontSize: 10 }}>✏️</span>}</span>}
                aoClicar={(l, mes) => l.editavel && mes && editarManual({ ...l, manual: true, repetir: true }, mes)} />
            </Secao>

            <Secao titulo="Trocas, bonificações e perdas a valor de venda (% da venda)">
              <Tabela linhas={dados.saidasVenda.map((l) => ({ ...l, tipo: 'item' }))} comPct ultimoMes={dados.ultimoMes} aoClicar={(l, mes) => abrirDetalhe(l, mes)} />
            </Secao>

            {dados.porCidade.length > 0 && (
              <Secao titulo="Por cidade (valor de venda; troca e bonificação em % da venda da cidade)">
                <Tabela
                  linhas={dados.porCidade.flatMap((c) => [
                    { id: `c_${c.cidade}`, nome: c.cidade, tipo: 'grupo', valores: c.venda, total: c.vendaTotal },
                    { id: `ct_${c.cidade}`, nome: 'Trocas', tipo: 'item', valores: c.troca, total: c.trocaTotal, pcts: c.trocaPct, pctTotal: c.trocaPctTotal },
                    { id: `cb_${c.cidade}`, nome: 'Bonificações e brindes', tipo: 'item', valores: c.bonificacao, total: c.bonificacaoTotal, pcts: c.bonificacaoPct, pctTotal: c.bonificacaoPctTotal },
                  ])}
                  comPct ultimoMes={dados.ultimoMes}
                />
              </Secao>
            )}

            <Secao titulo="Investimentos">
              <Tabela linhas={dados.investimentos.map((l) => ({ ...l, tipo: 'item' }))} comPct={false} ultimoMes={dados.ultimoMes} aoClicar={(l, mes) => abrirDetalhe(l, mes)} />
            </Secao>

            <Secao titulo="Fora da DRE (controle)">
              <Tabela linhas={dados.controle.map((l) => ({ ...l, tipo: 'item' }))} comPct={false} ultimoMes={dados.ultimoMes} aoClicar={(l, mes) => abrirDetalhe(l, mes)} />
            </Secao>

            {dados.categoriasSemLugar.length > 0 && (
              <Secao titulo="⚠️ Categorias do eGestor que não entram em nenhuma linha" cor={WARNING}>
                <div style={{ fontSize: 12, color: MUTED, margin: '0 0 6px' }}>Esses valores não estão na DRE. Normalmente é categoria nova ou escrita diferente. Me avise onde cada uma deve entrar. (Pagamentos positivos, recebimentos negativos.)</div>
                <Tabela linhas={dados.categoriasSemLugar.map((l) => ({ ...l, tipo: 'item' }))} comPct={false} ultimoMes={dados.ultimoMes} aoClicar={(l, mes) => abrirDetalhe(l, mes)} />
              </Secao>
            )}

            <div style={{ fontSize: 11, color: MUTED, margin: '14px 4px 30px', lineHeight: 1.5 }}>
              Toque no nome do mês para copiar o mês de novo do eGestor. Toque num valor para ver de onde ele vem. Linhas com ✏️ são digitadas aqui; nas outras, dá para lançar um ajuste manual pelo detalhe.
              Vendas e CMV vêm das vendas (Pedido C/ e S/ NFe), separadas pela palavra-chave PROPRIO/TERCEIROS dos produtos. As despesas vêm do financeiro, pela competência.
              Inadimplência: recebimentos vencidos há mais de 3 dias e não pagos no fim de cada mês.
            </div>
          </>
        )}
      </div>

      {diag && (
        <div style={{ position: 'fixed', inset: 0, background: '#0008', zIndex: 800, display: 'flex', flexDirection: 'column', padding: 10 }}>
          <div style={{ background: CARD, borderRadius: 12, flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ display: 'flex', gap: 8, padding: 10, borderBottom: `1px solid ${BORDER}` }}>
              <div style={{ fontWeight: 800, flex: 1 }}>Diagnóstico</div>
              <button onClick={() => navigator.clipboard && navigator.clipboard.writeText(diag.texto).then(() => setDiag({ ...diag, copiado: true }))} style={btnDet}>{diag.copiado ? 'Copiado ✓' : 'Copiar'}</button>
              <button onClick={() => setDiag(null)} style={btnDet}>Fechar</button>
            </div>
            <pre style={{ flex: 1, overflow: 'auto', margin: 0, padding: 10, fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{diag.texto}</pre>
          </div>
        </div>
      )}
      {detalhe && <Detalhe d={detalhe} ano={ano} onFechar={() => setDetalhe(null)} onAjuste={() => editarManual(detalhe.linha, detalhe.mes)} onAtualizarMes={() => atualizarMes(detalhe.mes)} />}
    </div>
  )
}

const btnTopo = { background: 'none', border: '1px solid #ffffff55', color: '#fff', borderRadius: 8, padding: '6px 10px', cursor: 'pointer', fontWeight: 600, fontSize: 12 }

function Andamento({ p, compacto }) {
  const feitos = p.meses ? p.meses.filter((m) => m.financeiro && m.vendas).length : 0
  const total = p.meses ? p.meses.length : 0
  if (p.completo && p.ligado && !p.produtosSemPalavraChave) {
    return compacto ? null : <div style={{ fontSize: 11, color: MUTED, marginBottom: 8 }}>✅ Cópia do eGestor em dia{p.ultimaRodada ? ` (última às ${new Date(p.ultimaRodada.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })})` : ''}.</div>
  }
  return (
    <div style={{ background: '#FEF3C7', borderRadius: 8, padding: 10, fontSize: 12, color: '#92400E', marginBottom: 10, lineHeight: 1.5 }}>
      {!p.ligado && <div><b>A cópia automática não está rodando.</b>{p.ultimoErro ? ` Último erro: ${p.ultimoErro.erro}` : ' Falta ligar no Supabase.'}</div>}
      {!p.completo && <div>Copiando do eGestor: <b>{feitos} de {total}</b> meses listados · vendas: {num(p.vendasCopiadas)}{p.vendasPendentes ? ` (${num(p.vendasPendentes)} na fila)` : ''} · financeiro: {num(p.lancamentosCopiados || 0)} lançamentos{p.lancamentosPendentes ? ` (${num(p.lancamentosPendentes)} na fila para abrir)` : ''}. Até terminar, os números ficam incompletos.</div>}
      {p.produtosSemPalavraChave > 0 && <div>{num(p.produtosSemPalavraChave)} produto(s) sem PROPRIO ou TERCEIROS na palavra-chave.</div>}
    </div>
  )
}

function Secao({ titulo, children, cor }) {
  return (
    <div style={{ marginTop: 18 }}>
      <div style={{ fontWeight: 800, fontSize: 13, color: cor || TEXT, margin: '0 2px 6px' }}>{titulo}</div>
      {children}
    </div>
  )
}

function Tabela({ linhas, comPct, ultimoMes, aoClicar, aoClicarMes, renderNome, semTotal }) {
  const cel = { padding: '5px 6px', borderBottom: `1px solid ${BORDER}`, whiteSpace: 'nowrap', textAlign: 'right', fontSize: 12 }
  const fmtValor = (l, v) => (l.formato === 'pct' || l.percentual ? pct(v) : l.formato === 'numero' ? num(v) : num(v, 0))
  return (
    <div style={{ overflowX: 'auto', background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8 }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 0, minWidth: '100%' }}>
        <thead>
          <tr>
            <th style={{ ...cel, textAlign: 'left', position: 'sticky', left: 0, top: 0, background: '#F1F5F9', zIndex: 3, minWidth: 190 }}></th>
            {MESES.map((m, i) => (
              <th key={m} colSpan={comPct ? 2 : 1} onClick={() => aoClicarMes && i < ultimoMes && aoClicarMes(i + 1)}
                style={{ ...cel, textAlign: 'center', background: '#F1F5F9', position: 'sticky', top: 0, zIndex: 2, cursor: aoClicarMes && i < ultimoMes ? 'pointer' : 'default', color: i < ultimoMes ? TEXT : MUTED }}>{m}{aoClicarMes && i < ultimoMes ? ' ↻' : ''}</th>
            ))}
            {!semTotal && <th colSpan={comPct ? 2 : 1} style={{ ...cel, textAlign: 'center', background: '#E2E8F0', position: 'sticky', top: 0, zIndex: 2 }}>Total</th>}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => {
            const forte = l.tipo !== 'item'
            const fundo = l.destaque ? '#DBEAFE' : l.tipo === 'calc' ? '#EFF6FF' : l.tipo === 'grupo' ? '#F8FAFC' : CARD
            const clicavel = !!aoClicar && l.tipo === 'item'
            return (
              <tr key={l.id}>
                <td style={{ ...cel, textAlign: 'left', position: 'sticky', left: 0, background: fundo, zIndex: 1, fontWeight: forte ? 700 : 400, paddingLeft: l.tipo === 'item' && l.pai ? 16 : 6, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', color: l.informativo ? MUTED : TEXT }}>
                  {renderNome ? renderNome(l) : l.nome}
                </td>
                {l.valores.map((v, i) => {
                  const p = l.pcts ? l.pcts[i] : null
                  const cor = corDaMeta(l, p)
                  const futuro = i >= ultimoMes
                  return (
                    <Fragment key={i}>
                      <td onClick={() => clicavel && aoClicar(l, i + 1)} style={{ ...cel, background: fundo, fontWeight: forte ? 700 : 400, color: futuro ? '#CBD5E1' : v < 0 ? DANGER : TEXT, cursor: clicavel ? 'pointer' : 'default' }}>{futuro && !v ? '' : fmtValor(l, v)}</td>
                      {comPct && <td style={{ ...cel, background: fundo, color: cor || MUTED, fontSize: 11, fontWeight: cor ? 700 : 400 }}>{futuro && !v ? '' : pct(p)}</td>}
                    </Fragment>
                  )
                })}
                {!semTotal && (
                  <>
                    <td onClick={() => clicavel && aoClicar(l, 0)} style={{ ...cel, background: '#F1F5F9', fontWeight: 700, cursor: clicavel ? 'pointer' : 'default', color: l.total < 0 ? DANGER : TEXT }}>{fmtValor(l, l.total)}</td>
                    {comPct && <td style={{ ...cel, background: '#F1F5F9', fontSize: 11, color: corDaMeta(l, l.pctTotal) || MUTED, fontWeight: 700 }}>{pct(l.pctTotal)}</td>}
                  </>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Detalhe({ d, ano, onFechar, onAjuste, onAtualizarMes }) {
  const { linha, mes } = d
  const itens = d.itens || []
  const total = itens.reduce((s, x) => s + Number(x.valorDre ?? x.valor ?? 0), 0)
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#0008', zIndex: 700, display: 'flex', alignItems: 'flex-end' }} onClick={onFechar}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: CARD, borderRadius: '16px 16px 0 0', padding: 16, width: '100%', maxHeight: '85vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <div style={{ fontWeight: 800, fontSize: 15, flex: 1 }}>{linha.nome}</div>
          <button onClick={onFechar} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: MUTED }}>✕</button>
        </div>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 10 }}>{mes ? `${MESES_LONGOS[mes - 1]}/${ano}` : `Ano de ${ano}`}{d.titulo ? ` · ${d.titulo}` : ''}</div>
        <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
          {linha.editavel && mes > 0 && <button onClick={onAjuste} style={btnDet}>✏️ Ajuste manual</button>}
          {mes > 0 && <button onClick={onAtualizarMes} style={btnDet}>↻ Copiar o mês de novo do eGestor</button>}
        </div>
        {d.carregando && <div style={{ color: MUTED, fontSize: 13 }}>Carregando...</div>}
        {d.erro && <div style={{ color: DANGER, fontSize: 13 }}>{d.erro}</div>}
        {!d.carregando && !d.erro && (
          <>
            <div style={{ fontSize: 12, marginBottom: 6 }}><b>{itens.length}</b> item(ns) · total <b>{moeda(total)}</b>{linha.ajusteManual && mes && linha.ajusteManual[mes - 1] ? ' · este mês tem ajuste manual somado na DRE' : ''}</div>
            {d.tipo === 'manual' && <div style={{ fontSize: 13, color: MUTED }}>Valor digitado aqui no eXpande.</div>}
            {itens.slice(0, 500).map((x, i) => (
              <div key={i} style={{ borderTop: `1px solid ${BORDER}`, padding: '7px 0', fontSize: 12, display: 'flex', gap: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  {d.tipo === 'vendas' ? (
                    <>
                      <div style={{ fontWeight: 600 }}>Venda {x.codigo} · {x.cidade || 'sem cidade'}</div>
                      <div style={{ color: MUTED }}>{dataBR(x.dt_venda)} · {x.situacao_os || ''} · total da venda {moeda(x.valor_total)}</div>
                    </>
                  ) : (
                    <>
                      <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.contato || x.descricao || `Lançamento ${x.codigo}`}</div>
                      <div style={{ color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {x.tipo === 'R' ? 'Recebimento' : x.tipo === 'P' ? 'Pagamento' : ''} {x.codigo} · comp. {dataBR(x.dt_comp)} · venc. {dataBR(x.dt_venc)}{x.dt_pgto ? ` · pago ${dataBR(x.dt_pgto)}` : ' · em aberto'}{x.descricao && x.contato ? ` · ${x.descricao}` : ''}
                      </div>
                    </>
                  )}
                </div>
                <div style={{ fontWeight: 700, whiteSpace: 'nowrap', color: Number(x.valorDre ?? x.valor) < 0 ? DANGER : TEXT }}>{moeda(x.valorDre ?? x.valor)}</div>
              </div>
            ))}
            {itens.length > 500 && <div style={{ fontSize: 12, color: MUTED, paddingTop: 6 }}>Mostrando os 500 maiores.</div>}
          </>
        )}
      </div>
    </div>
  )
}

const btnDet = { background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 10px', fontSize: 12, fontWeight: 600, cursor: 'pointer' }
