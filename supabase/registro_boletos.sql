-- Boletos do eGestor registrados no Sicoob pelo eXpande (substitui a remessa)
create table if not exists public.registro_boletos (
  id               bigint generated always as identity primary key,
  egestor_boleto   bigint not null unique,
  nosso_numero     text,
  status           text not null check (status in ('simulado','registrado','ja_existia','erro')),
  valor            numeric(12,2),
  data_emissao     date,
  data_vencimento  date,
  nome_pagador     text,
  linha_digitavel  text,
  detalhe          text,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now(),
  registrado_em    timestamptz
);

create index if not exists registro_boletos_status_idx on public.registro_boletos (status);

alter table public.registro_boletos enable row level security;
