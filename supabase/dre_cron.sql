-- Liga a cópia automática da DRE: o Supabase chama o eXpande a cada minuto.
-- O código de acesso é gerado aqui mesmo e fica só no banco (ninguém precisa copiar).
create extension if not exists pg_cron;
create extension if not exists pg_net;

insert into public.dre_sync_estado (chave, valor)
values ('token', to_jsonb(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')))
on conflict (chave) do nothing;

select cron.schedule('dre-sync', '* * * * *', $job$
  select net.http_post(
    url := 'https://expande.vercel.app/api/dre-sync',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-dre-token', (select valor #>> '{}' from public.dre_sync_estado where chave = 'token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$job$);

-- Para desligar: select cron.unschedule('dre-sync');
