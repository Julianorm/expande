# Conciliação Sicoob → eGestor (eXpande)

Dá baixa automática no eGestor quando um boleto é pago no Sicoob.

## Como funciona
1. **Webhook** (`/api/sicoob-webhook`): o Sicoob avisa na hora quando um boleto é pago.
2. A rotina procura no eGestor o boleto em aberto com o **mesmo vencimento e valor**. Se houver mais de um, desempata pelo **CPF/CNPJ do cliente**.
3. Dá a baixa no recebimento vinculado (`PUT /recebimentos/{codigo}/receber`) com o **valor pago e a data do pagamento** (horário de Brasília).
4. **Rotina diária** (`/api/conciliacao-diaria`, 07:17 de Brasília): baixa do Sicoob o arquivo de liquidações dos últimos 2 dias e processa o que o webhook não pegou.
5. Tudo fica registrado na tabela `conciliacao_sicoob` do Supabase.

Começa em **modo simulação**: registra o que *faria*, sem baixar nada. Só passa a baixar com `CONCILIACAO_MODO=real`.

### Status na tabela
| status | significado |
|---|---|
| simulado | achou o recebimento, mas não baixou (modo simulação) |
| baixado | baixa feita no eGestor |
| ignorado | já estava quitado no eGestor |
| pendente | precisa conferir à mão — motivo na coluna `detalhe` |
| erro | falha técnica; a rotina diária tenta de novo |

## Arquivos
```
api/_lib/sicoob.js, egestor.js, db.js, conciliar.js   (bibliotecas, não viram rotas)
api/sicoob-webhook.js        recebe o aviso de pagamento do Sicoob
api/conciliacao-diaria.js    rotina diária (Vercel Cron, 07:17 de Brasília)
api/sicoob-admin.js          testes e cadastro do webhook pelo navegador
supabase/conciliacao_sicoob.sql   rodar uma vez no SQL Editor do Supabase
```
O `vercel.json` já tem o agendamento (`crons`) e a regra que deixa `/api/*` fora do redirecionamento para o React.

## Variáveis de ambiente (Vercel → Settings → Environment Variables)
| nome | valor |
|---|---|
| SICOOB_CLIENT_ID | Client ID do aplicativo no Portal Developers |
| SICOOB_PFX_BASE64 | o arquivo .pfx do e-CNPJ em base64 (ver abaixo) |
| SICOOB_PFX_SENHA | senha do certificado |
| SICOOB_CLIENT_SECRET | Secret ID do aplicativo (opcional; cadastre se aparecer no portal) |
| SICOOB_NUMERO_CLIENTE | número do cliente/beneficiário de cobrança (boleto: "Agência / Código do Beneficiário", número após a barra). Opcional no início: a rotina descobre pelo 1º aviso de pagamento |
| SICOOB_WEBHOOK_TOKEN | um texto aleatório longo (protege a URL do webhook) |
| CRON_SECRET | outro texto aleatório longo (protege a rotina diária e o admin) |
| AVISO_EMAIL | e-mail que o Sicoob avisa se o webhook falhar |
| EGESTOR_PERSONAL_TOKEN | token pessoal da API do eGestor (pode ser o mesmo já usado no eXpande) |
| SUPABASE_URL | URL do projeto Supabase |
| SUPABASE_SERVICE_ROLE_KEY | chave **service_role** do Supabase (Settings → API) |
| CONCILIACAO_MODO | `simulacao` (no início) ou `real` |

### Gerar o SICOOB_PFX_BASE64 no Windows (sem instalar nada)
PowerShell, na pasta do certificado:
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$PWD\certificado.pfx")) | Set-Clipboard
```
Cole direto no campo da Vercel. Não salve em arquivo, não mande por chat.

Se o teste acusar erro "unsupported" (certificado com criptografia antiga), use `SICOOB_CERT_PEM` + `SICOOB_KEY_PEM` no lugar — gerados com OpenSSL:
```
openssl pkcs12 -in certificado.pfx -clcerts -nokeys -out cert.pem
openssl pkcs12 -in certificado.pfx -nocerts -nodes -out key.pem
```

## Administração (pelo navegador)
- Testar conexões: `https://SEU-DOMINIO/api/sicoob-admin?admin=CRON_SECRET&acao=testar`
- Cadastrar webhook: `...&acao=registrar`
- Ver webhooks: `...&acao=listar`
- Rodar a rotina diária agora: `https://SEU-DOMINIO/api/conciliacao-diaria?admin=CRON_SECRET` (acrescente `&debug=1` para ver uma amostra do arquivo do Sicoob)

## Conferir resultados (Supabase → SQL Editor)
```sql
select status, data_pagamento, nome_pagador, valor_pago, egestor_boleto, detalhe
from conciliacao_sicoob order by criado_em desc limit 50;
```

## Limitações conhecidas
- Boleto **prorrogado** (vencimento alterado) só no Sicoob ou só no eGestor não casa → fica `pendente`.
- Boleto que agrupa vários recebimentos e foi pago com juros/desconto → `pendente` (não dá para saber como dividir).
- Se o Sicoob informar **cancelamento** de uma baixa, nada é desfeito automaticamente → `pendente`.
- A baixa é feita no **recebimento**; confira no 1º teste se o boleto também aparece como pago na tela de boletos do eGestor.
