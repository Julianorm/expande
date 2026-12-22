-- Tabela de pagamentos de boletos recebidos do Sicoob e o resultado da baixa no eGestor
create table if not exists public.conciliacao_sicoob (
  id                    bigint generated always as identity primary key,
  id_baixa              text not null unique,          -- numeroIdentificadorBaixa do Sicoob
  origem                text not null,                 -- 'webhook' ou 'movimentacao'
  status                text not null default 'recebido'
                        check (status in ('recebido','simulado','baixado','ignorado','pendente','erro')),
  nosso_numero          text,
  seu_numero            text,
  codigo_barras         text,
  valor_boleto          numeric(12,2),
  valor_pago            numeric(12,2),
  data_pagamento        date,
  data_vencimento       date,
  cpf_cnpj_pagador      text,
  nome_pagador          text,
  egestor_boleto        bigint,
  egestor_recebimentos  bigint[],
  detalhe               text,
  payload               jsonb,
  criado_em             timestamptz not null default now(),
  atualizado_em         timestamptz not null default now(),
  processado_em         timestamptz
);

create index if not exists conciliacao_sicoob_status_idx on public.conciliacao_sicoob (status);
create index if not exists conciliacao_sicoob_pagamento_idx on public.conciliacao_sicoob (data_pagamento);

-- Só o servidor (service role) lê e grava. Sem políticas = bloqueado para o front-end.
alter table public.conciliacao_sicoob enable row level security;
