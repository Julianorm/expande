-- DRE gerencial do eXpande: cópia dos dados do eGestor + lançamentos manuais

-- Produtos (para separar indústria x terceiros pela palavra-chave)
create table if not exists public.dre_produtos (
  codigo        bigint primary key,
  descricao     text,
  tags          text[],
  classe        text,                -- 'proprio', 'terceiros' ou null (sem classificação)
  atualizado_em timestamptz not null default now()
);

-- Vendas já somadas por classe de produto
create table if not exists public.dre_vendas (
  codigo             bigint primary key,
  dt_venda           date not null,
  situacao           int,
  situacao_os        text,
  classe_situacao    text,            -- venda, troca, bonificacao, perda_interna, consumo_interno, reposicao, outro
  tags               text[],
  cidade             text,
  ativo              boolean default true,
  valor_total        numeric(14,2),
  receita_proprio    numeric(14,2) default 0,
  receita_terceiros  numeric(14,2) default 0,
  receita_outros     numeric(14,2) default 0,
  custo_proprio      numeric(14,2) default 0,
  custo_terceiros    numeric(14,2) default 0,
  custo_outros       numeric(14,2) default 0,
  precisa_detalhe    boolean not null default true,
  visto_em           timestamptz,
  detalhado_em       timestamptz
);
create index if not exists dre_vendas_data_idx on public.dre_vendas (dt_venda);
create index if not exists dre_vendas_pendentes_idx on public.dre_vendas (precisa_detalhe) where precisa_detalhe;

-- Recebimentos e pagamentos do eGestor (por competência)
create table if not exists public.dre_lancamentos (
  tipo          text not null,       -- 'R' recebimento, 'P' pagamento
  codigo        bigint not null,
  dt_comp       date,
  dt_venc       date,
  dt_pgto       date,
  situacao      int,
  cod_plano     bigint,
  plano         text,
  valor         numeric(14,2),
  descricao     text,
  contato       text,
  lote          text,
  primary key (tipo, codigo)
);
create index if not exists dre_lanc_comp_idx on public.dre_lancamentos (dt_comp);
create index if not exists dre_lanc_lote_idx on public.dre_lancamentos (lote);

-- Valores digitados à mão (depreciação, rendimentos de aplicação, nº de funcionários...)
create table if not exists public.dre_manuais (
  ano   int not null,
  mes   int not null,
  linha text not null,
  valor numeric(14,2),
  primary key (ano, mes, linha)
);

-- Estado da sincronização
create table if not exists public.dre_sync_estado (
  chave text primary key,
  valor jsonb,
  atualizado_em timestamptz not null default now()
);

alter table public.dre_produtos    enable row level security;
alter table public.dre_vendas      enable row level security;
alter table public.dre_lancamentos enable row level security;
alter table public.dre_manuais     enable row level security;
alter table public.dre_sync_estado enable row level security;

-- Somas por mês, numa lista [{mes, chave, valor}]. O eXpande monta a DRE a partir disso.
create or replace function public.dre_valores(p_ano int)
returns jsonb
language sql stable as $$
select coalesce(jsonb_agg(jsonb_build_object('mes', t.mes, 'chave', t.chave, 'valor', t.valor)), '[]'::jsonb) from (
  -- Lançamentos por categoria, separando recebimentos (R) e pagamentos (P)
  select extract(month from dt_comp)::int as mes, 'cat' || tipo || ':' || upper(trim(coalesce(plano, '(SEM CATEGORIA)'))), sum(valor)
    from public.dre_lancamentos
   where extract(year from dt_comp) = p_ano
   group by 1, 2
  union all
  -- Vendas por classe de situação
  select extract(month from dt_venda)::int, x.chave, sum(x.v)
    from public.dre_vendas v
    cross join lateral (values
      ('vendas:' || v.classe_situacao || ':receita_proprio',   v.receita_proprio),
      ('vendas:' || v.classe_situacao || ':receita_terceiros', v.receita_terceiros),
      ('vendas:' || v.classe_situacao || ':receita_outros',    v.receita_outros),
      ('vendas:' || v.classe_situacao || ':custo_proprio',     v.custo_proprio),
      ('vendas:' || v.classe_situacao || ':custo_terceiros',   v.custo_terceiros),
      ('vendas:' || v.classe_situacao || ':custo_outros',      v.custo_outros),
      ('vendas:' || v.classe_situacao || ':total',             v.valor_total),
      ('cidade:' || v.classe_situacao || ':' || coalesce(v.cidade, '(sem cidade)'), v.valor_total),
      ('qtd:' || v.classe_situacao, 1)
    ) as x(chave, v)
   where extract(year from v.dt_venda) = p_ano and coalesce(v.ativo, true) and not v.precisa_detalhe
   group by 1, 2
  union all
  -- Inadimplência no fim de cada mês (no mês atual, hoje): recebimentos vencidos há mais de 3 dias e ainda não pagos naquela data
  select m.mes, 'inadimplencia', coalesce(sum(l.valor), 0)
    from generate_series(1, 12) as m(mes)
    cross join lateral (select least((make_date(p_ano, m.mes, 1) + interval '1 month - 1 day')::date, current_date) as d) as x
    left join public.dre_lancamentos l
      on l.tipo = 'R'
     and l.dt_venc < x.d - 3
     and (l.dt_pgto is null or l.dt_pgto > x.d)
     and coalesce(l.situacao, 20) in (20, 40)
   where make_date(p_ano, m.mes, 1) <= current_date
   group by 1
  union all
  select d.mes, 'manual:' || d.linha, d.valor from public.dre_manuais d where d.ano = p_ano
) as t(mes, chave, valor);
$$;

-- Inadimplência de dezembro do ano anterior (para o "mês anterior" de janeiro)
create or replace function public.dre_inadimplencia_em(p_data date)
returns numeric language sql stable as $$
  select coalesce(sum(valor), 0) from public.dre_lancamentos
   where tipo = 'R' and dt_venc < p_data - 3 and (dt_pgto is null or dt_pgto > p_data)
     and coalesce(situacao, 20) in (20, 40);
$$;
