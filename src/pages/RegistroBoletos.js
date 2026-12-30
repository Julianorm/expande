// Tela "Registro de boletos no Sicoob": boletos do eGestor enviados ao banco pelo eXpande.
import { useState, useEffect, useCallback } from 'react'
import { supabase } from '../lib/supabase'

const ACCENT = '#2563EB', SUCCESS = '#16A34A', WARNING = '#D97706', DANGER = '#DC2626'
const SURFACE = '#F8FAFC', CARD = '#FFFFFF', BORDER = '#E2E8F0', TEXT = '#0F172A', MUTED = '#64748B'

const STATUS = {
  erro: { label: 'Erro — não enviado', cor: DANGER, fundo: '#FEE2E2' },
  registrado: { label: 'Registrado', cor: SUCCESS, fundo: '#DCFCE7' },
  simulado: { label: 'Simulado', cor: ACCENT, fundo: '#DBEAFE' },
  ja_existia: { label: 'Já estava no banco', cor: MUTED, fundo: '#F1F5F9' },
}
const ORDEM = ['erro', 'registrado', 'simulado', 'ja_existia']

const moeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const dataBR = (d) => (d ? d.split('-').reverse().join('/') : '—')
const diasAte = (d) => {
  if (!d) return null
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0)
  return Math.round((new Date(`${d}T00:00:00`) - hoje) / 86400000)
}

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

export default function RegistroBoletos() {
  const [aberto, setAberto] = useState(false)
  const [dados, setDados] = useState(null)
  const [filtro, setFiltro] = useState('')
  const [carregando, setCarregando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [mensagem, setMensagem] = useState(null)

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      setDados(await chamar('/api/conciliacao-painel?tipo=registros'))
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
    setCarregando(false)
  }, [])

  useEffect(() => { if (aberto) carregar() }, [aberto, carregar])

  const enviarAgora = async () => {
    const texto = dados?.modo === 'real'
      ? 'Registrar agora no Sicoob os boletos que já passaram do prazo de 24h (e tentar de novo os que deram erro)?'
      : 'Rodar agora a simulação do registro (nada será enviado ao banco)?'
    if (!window.confirm(texto)) return
    setEnviando(true)
    setMensagem(null)
    try {
      const r = await chamar('/api/conciliacao-painel', { method: 'POST', body: JSON.stringify({ acao: 'registrar' }) })
      const c = r.contagem || {}
      const partes = []
      if (c.registrado) partes.push(`${c.registrado} registrado(s)`)
      if (c.simulado) partes.push(`${c.simulado} simulado(s)`)
      if (c.ja_existia) partes.push(`${c.ja_existia} já estava(m) no banco`)
      if (c.erro) partes.push(`${c.erro} com erro`)
      let t = partes.length ? `Concluído: ${partes.join(', ')}.` : 'Nenhum boleto novo para enviar agora.'
      if (r.restantes) t += ` Ainda faltam ${r.restantes}: toque de novo em instantes.`
      setMensagem({ tipo: c.erro ? 'erro' : 'ok', texto: t })
      await carregar()
    } catch (e) {
      setMensagem({ tipo: 'erro', texto: e.message })
    }
    setEnviando(false)
  }

  const cardStyle = { background: CARD, border: `1px solid ${BORDER}`, borderRadius: 12, padding: '14px 16px', marginBottom: 12 }

  if (!aberto) {
    return (
      <button onClick={() => setAberto(true)} style={{ ...cardStyle, width: '100%', display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', textAlign: 'left' }}>
        <span style={{ fontSize: 22 }}>📤</span>
        <span style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: TEXT }}>Registro de boletos no Sicoob</div>
          <div style={{ fontSize: 12, color: MUTED }}>Boletos do eGestor enviados ao banco (sem remessa)</div>
        </span>
        <span style={{ color: MUTED, fontSize: 18 }}>›</span>
      </button>
    )
  }

  const itens = (dados?.itens || []).filter((i) => !filtro || i.status === filtro)
  const erros = (dados?.itens || []).filter((i) => i.status === 'erro')
  const urgentes = erros.filter((i) => { const d = diasAte(i.data_vencimento); return d !== null && d <= 3 })

  return (
    <div>
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <button onClick={() => setAberto(false)} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: MUTED, padding: 0 }}>‹</button>
          <div style={{ fontWeight: 700, fontSize: 15, flex: 1 }}>📤 Registro de boletos no Sicoob</div>
          {dados && (
            <span style={{ fontSize: 11, fontWeight: 700, borderRadius: 20, padding: '3px 10px', background: dados.modo === 'real' ? '#DCFCE7' : '#DBEAFE', color: dados.modo === 'real' ? SUCCESS : ACCENT }}>
              {dados.modo === 'real' ? 'Ligado' : 'Simulação'}
            </span>
          )}
        </div>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 12 }}>
          Boletos emitidos num dia são enviados ao banco às 17h do dia seguinte.
          {dados?.proximaEmissao ? ` Agora já podem ir os emitidos até ${dataBR(dados.proximaEmissao)}.` : ''}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={carregar} disabled={carregando} style={{ flex: 1, background: SURFACE, color: TEXT, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '10px 0', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
            {carregando ? 'Atualizando…' : '↻ Atualizar'}
          </button>
          <button onClick={enviarAgora} disabled={enviando} style={{ flex: 1, background: enviando ? MUTED : ACCENT, color: '#fff', border: 'none', borderRadius: 8, padding: '10px 0', fontWeight: 700, fontSize: 13, cursor: enviando ? 'default' : 'pointer' }}>
            {enviando ? 'Enviando… (até 1 min)' : '▶ Enviar agora'}
          </button>
        </div>
        {mensagem && (
          <div style={{ marginTop: 10, fontSize: 12, fontWeight: 600, borderRadius: 8, padding: '8px 10px', background: mensagem.tipo === 'erro' ? '#FEE2E2' : '#DCFCE7', color: mensagem.tipo === 'erro' ? DANGER : SUCCESS }}>
            {mensagem.texto}
          </div>
        )}
      </div>

      {erros.length > 0 && (
        <div style={{ ...cardStyle, background: '#FEE2E2', borderColor: DANGER }}>
          <div style={{ fontWeight: 800, color: DANGER, fontSize: 14 }}>⚠ {erros.length} boleto(s) não enviado(s) ao banco</div>
          <div style={{ fontSize: 12, color: TEXT, marginTop: 4 }}>
            Boleto não registrado não pode ser pago pelo cliente. Corrija o motivo (veja abaixo) e toque em "Enviar agora".
            {urgentes.length > 0 && <b> {urgentes.length} vence(m) em até 3 dias.</b>}
          </div>
        </div>
      )}

      {dados && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {ORDEM.filter((s) => dados.resumo?.[s]).map((s) => {
            const st = STATUS[s], r = dados.resumo[s]
            return (
              <button key={s} onClick={() => setFiltro(filtro === s ? '' : s)} style={{ flex: '1 1 140px', textAlign: 'left', background: st.fundo, border: filtro === s ? `2px solid ${st.cor}` : '2px solid transparent', borderRadius: 10, padding: '8px 12px', cursor: 'pointer' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: st.cor }}>{st.label.toUpperCase()}</div>
                <div style={{ fontSize: 16, fontWeight: 800, color: TEXT }}>{r.quantidade}</div>
                <div style={{ fontSize: 12, color: MUTED }}>{moeda(r.total)}</div>
              </button>
            )
          })}
        </div>
      )}

      {dados && itens.length === 0 && (
        <div style={{ ...cardStyle, textAlign: 'center', color: MUTED, fontSize: 13 }}>Nenhum boleto por aqui ainda.</div>
      )}

      {itens.map((it) => {
        const st = STATUS[it.status] || STATUS.simulado
        const dias = diasAte(it.data_vencimento)
        return (
          <div key={it.id} style={{ ...cardStyle, padding: '12px 14px', borderLeft: `4px solid ${st.cor}` }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13, color: TEXT }}>{it.nome_pagador || 'Cliente'}</div>
                <div style={{ fontSize: 12, color: MUTED, marginTop: 2 }}>
                  Boleto {it.egestor_boleto} · emitido {dataBR(it.data_emissao)} · vence {dataBR(it.data_vencimento)}
                  {it.status === 'erro' && dias !== null ? (dias >= 0 ? ` (em ${dias} dia${dias === 1 ? '' : 's'})` : ' (VENCIDO)') : ''}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontWeight: 800, fontSize: 14, color: TEXT }}>{moeda(it.valor)}</div>
                <span style={{ fontSize: 10, fontWeight: 700, borderRadius: 20, padding: '2px 8px', background: st.fundo, color: st.cor }}>{st.label}</span>
              </div>
            </div>
            {it.detalhe && (it.status === 'erro' || it.status === 'simulado' || /ATENÇÃO|confira/.test(it.detalhe)) && (
              <div style={{ fontSize: 12, marginTop: 8, background: st.fundo, color: TEXT, borderRadius: 8, padding: '6px 8px' }}>{it.detalhe}</div>
            )}
            {it.linha_digitavel && (
              <div style={{ fontSize: 11, color: MUTED, marginTop: 6, wordBreak: 'break-all' }}>Linha digitável: {it.linha_digitavel}</div>
            )}
          </div>
        )
      })}
    </div>
  )
}
