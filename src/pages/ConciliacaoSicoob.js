// Tela "Baixas Sicoob": acompanha as baixas automáticas dos boletos pagos no Sicoob.
// Dados vêm de /api/conciliacao-painel (só administrador e financeiro).
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'

const ACCENT = '#2563EB', SUCCESS = '#16A34A', WARNING = '#D97706', DANGER = '#DC2626'
const SURFACE = '#F8FAFC', CARD = '#FFFFFF', BORDER = '#E2E8F0', TEXT = '#0F172A', MUTED = '#64748B'

const STATUS = {
  baixado: { label: 'Baixado', cor: SUCCESS, fundo: '#DCFCE7' },
  pendente: { label: 'Pendente', cor: WARNING, fundo: '#FEF3C7' },
  erro: { label: 'Erro', cor: DANGER, fundo: '#FEE2E2' },
  simulado: { label: 'Simulado', cor: ACCENT, fundo: '#DBEAFE' },
  ignorado: { label: 'Já estava pago', cor: MUTED, fundo: '#F1F5F9' },
  recebido: { label: 'Aguardando', cor: MUTED, fundo: '#F1F5F9' },
}

const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBR = (d) => (d ? d.split('-').reverse().join('/') : '—')
const isoLocal = (dt) => new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
const diasAtras = (n) => isoLocal(new Date(Date.now() - n * 86400000))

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

export default function ConciliacaoSicoob() {
  const [aberto, setAberto] = useState(false)
  const [de, setDe] = useState(diasAtras(7))
  const [ate, setAte] = useState(isoLocal(new Date()))
  const [status, setStatus] = useState('')
  const [dados, setDados] = useState(null)
  const [carregando, setCarregando] = useState(false)
  const [rodando, setRodando] = useState(false)
  const [mensagem, setMensagem] = useState(null)
  const [detalheAberto, setDetalheAberto] = useState(null)

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const qs = new URLSearchParams({ de, ate, ...(status ? { status } : {}) })
      setDados(await chamar(`/api/conciliacao-painel?${qs}`))
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
    setCarregando(false)
  }, [de, ate, status])

  useEffect(() => { if (aberto) carregar() }, [aberto, carregar])

  const marcarResolvido = async (it) => {
    const obs = window.prompt(`Marcar como resolvido o pagamento de ${it.nome_pagador || 'pagador não informado'} (${moeda(it.valor_pago)})?\n\nIsso só muda a situação aqui no eXpande, não mexe no eGestor.\n\nObservação (opcional):`, 'Conferido no eGestor')
    if (obs === null) return
    try {
      await chamar('/api/conciliacao-painel', { method: 'POST', body: JSON.stringify({ acao: 'resolver', id: it.id, observacao: obs }) })
      setMensagem({ tipo: 'ok', texto: 'Marcado como resolvido.' })
      await carregar()
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
  }

  const rodarAgora = async () => {
    if (!window.confirm('Buscar agora no Sicoob os pagamentos de ontem e hoje e dar baixa no eGestor?')) return
    setRodando(true)
    setMensagem(null)
    try {
      const r = await chamar('/api/conciliacao-painel', { method: 'POST', body: JSON.stringify({ acao: 'rodar' }) })
      const c = r.contagem || {}
      const baixados = (c.baixado || 0) + (c.reprocessado_baixado || 0)
      const pend = (c.pendente || 0) + (c.reprocessado_pendente || 0)
      const erros = (c.erro || 0) + (c.reprocessado_erro || 0)
      let texto = `Conferência concluída: ${baixados} baixa(s) nova(s)`
      if (pend) texto += `, ${pend} pendente(s)`
      if (erros) texto += `, ${erros} com erro`
      texto += '.'
      if (r.erroMovimentacao) texto += ' Atenção: não foi possível ler o arquivo do Sicoob agora.'
      else if (r.aviso) texto += ' O arquivo do Sicoob ainda não estava pronto; tente de novo em alguns minutos.'
      setMensagem({ tipo: r.erroMovimentacao || erros ? 'erro' : 'ok', texto })
      await carregar()
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
    setRodando(false)
  }

  const cardStyle = { background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: '14px 16px', marginBottom: 12 }
  const inputStyle = { width: '100%', border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 10px', fontSize: 13, color: TEXT, background: CARD, boxSizing: 'border-box' }
  const rotulo = { fontWeight: 700, fontSize: 11, color: MUTED, marginBottom: 4 }

  if (!aberto) {
    return (
      <button onClick={() => setAberto(true)} style={{ ...cardStyle, width: '100%', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', textAlign: 'left' }}>
        <span style={{ fontSize: 22 }}>🏦</span>
        <span style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: TEXT }}>Baixas automáticas Sicoob</div>
          <div style={{ fontSize: 12, color: MUTED }}>Boletos pagos e baixados no eGestor</div>
        </span>
        <span style={{ color: MUTED, fontSize: 18 }}>›</span>
      </button>
    )
  }

  const resumo = dados?.resumo || {}
  const itens = dados?.itens || []

  return (
    <div>
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <button onClick={() => setAberto(false)} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: MUTED, padding: 0 }}>‹</button>
          <div style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>🏦 Baixas automáticas Sicoob</div>
          {dados && (
            <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 20, padding: '3px 10px', background: dados.modo === 'real' ? '#DCFCE7' : '#DBEAFE', color: dados.modo === 'real' ? SUCCESS : ACCENT }}>
              {dados.modo === 'real' ? 'Ligado' : 'Simulação'}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
          <div style={{ flex: 1 }}>
            <div style={rotulo}>DE</div>
            <input type="date" value={de} onChange={(e) => setDe(e.target.value)} style={inputStyle} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={rotulo}>ATÉ</div>
            <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} style={inputStyle} />
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <div style={rotulo}>SITUAÇÃO</div>
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={inputStyle}>
            <option value="">Todas</option>
            <option value="pendente">Pendentes (conferir)</option>
            <option value="erro">Com erro</option>
            <option value="baixado">Baixados</option>
            <option value="ignorado">Já estavam pagos</option>
            <option value="simulado">Simulados</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={carregar} disabled={carregando} style={{ flex: 1, background: SURFACE, color: TEXT, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 0', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
            {carregando ? 'Atualizando…' : '↻ Atualizar'}
          </button>
          <button onClick={rodarAgora} disabled={rodando} style={{ flex: 1, background: rodando ? MUTED : ACCENT, color: '#fff', border: 'none', borderRadius: 8, padding: '10px 0', fontWeight: 700, fontSize: 13, cursor: rodando ? 'default' : 'pointer' }}>
            {rodando ? 'Conferindo… (até 1 min)' : '▶ Rodar agora'}
          </button>
        </div>

        {mensagem && (
          <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600, borderRadius: 8, padding: '8px 10px', background: mensagem.tipo === 'erro' ? '#FEE2E2' : '#DCFCE7', color: mensagem.tipo === 'erro' ? DANGER : SUCCESS }}>
            {mensagem.texto}
          </div>
        )}
      </div>

      {dados && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {Object.entries(resumo)
            .sort(([a], [b]) => Object.keys(STATUS).indexOf(a) - Object.keys(STATUS).indexOf(b))
            .map(([s, r]) => {
              const st = STATUS[s] || STATUS.recebido
              return (
                <button key={s} onClick={() => setStatus(status === s ? '' : s)} style={{ flex: '1 1 140px', textAlign: 'left', background: st.fundo, border: status === s ? `2px solid ${st.cor}` : '2px solid transparent', borderRadius: 10, padding: '8px 12px', cursor: 'pointer' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: st.cor }}>{st.label.toUpperCase()}</div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: TEXT }}>{r.quantidade}</div>
                  <div style={{ fontSize: 12, color: MUTED }}>{moeda(r.total)}</div>
                </button>
              )
            })}
        </div>
      )}

      {dados && itens.length === 0 && (
        <div style={{ ...cardStyle, textAlign: 'center', color: MUTED, fontSize: 13 }}>Nenhum pagamento nesse período.</div>
      )}

      {itens.map((it) => {
        const st = STATUS[it.status] || STATUS.recebido
        const atencao = it.status === 'pendente' || it.status === 'erro'
        return (
          <div key={it.id} style={{ ...cardStyle, padding: '12px 14px', borderLeft: `4px solid ${st.cor}` }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13, color: TEXT }}>{it.nome_pagador || 'Pagador não informado'}</div>
                <div style={{ fontSize: 12, color: MUTED, marginTop: 2 }}>
                  Pago em {dataBR(it.data_pagamento)} · venc. {dataBR(it.data_vencimento)}
                  {it.egestor_boleto ? ` · boleto ${it.egestor_boleto}` : ''}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: TEXT }}>{moeda(it.valor_pago)}</div>
                <span style={{ fontSize: 10, fontWeight: 700, borderRadius: 20, padding: '2px 8px', background: st.fundo, color: st.cor }}>{st.label}</span>
              </div>
            </div>
            {Number(it.valor_pago) !== Number(it.valor_boleto) && it.valor_boleto ? (
              <div style={{ fontSize: 11, color: WARNING, marginTop: 6 }}>Valor do boleto: {moeda(it.valor_boleto)}</div>
            ) : null}
            {(atencao || String(it.detalhe || '').startsWith('Resolvido manualmente')) && it.detalhe && (
              <div style={{ fontSize: 12, marginTop: 8, background: st.fundo, color: TEXT, borderRadius: 8, padding: '6px 8px' }}>{it.detalhe}</div>
            )}
            {atencao && (
              <button onClick={() => marcarResolvido(it)} style={{ marginTop: 8, marginRight: 14, background: SUCCESS, color: '#fff', border: 'none', borderRadius: 8, padding: '6px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                ✓ Marcar como resolvido
              </button>
            )}
            <button onClick={() => setDetalheAberto(detalheAberto === it.id ? null : it.id)} style={{ marginTop: 8, background: 'none', border: 'none', color: ACCENT, fontSize: 12, fontWeight: 700, padding: 0, cursor: 'pointer' }}>
              {detalheAberto === it.id ? '▲ Ocultar detalhes' : '▼ Ver detalhes'}
            </button>
            {detalheAberto === it.id && (
              <div style={{ marginTop: 6, fontSize: 11, color: TEXT, background: SURFACE, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '8px 10px', wordBreak: 'break-word' }}>
                <div style={{ marginBottom: 4 }}><b>Origem:</b> {it.origem === 'webhook' ? 'aviso na hora (webhook)' : 'conferência diária (arquivo do Sicoob)'}</div>
                {it.detalhe && <div style={{ marginBottom: 4 }}><b>Resultado:</b> {it.detalhe}</div>}
                <div style={{ fontWeight: 700, margin: '6px 0 2px' }}>Dados enviados pelo Sicoob:</div>
                {Object.entries((it.payload && (it.payload.dados || it.payload)) || {}).map(([k, v]) => (
                  <div key={k}><span style={{ color: MUTED }}>{k}:</span> {typeof v === 'object' ? JSON.stringify(v) : String(v)}</div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
