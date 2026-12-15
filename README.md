# gelobb-vendas

App de vendas dos funcionários da Gelo B&B. O funcionário toca no próprio nome, digita o PIN (4 a 6 números) e registra a venda: endereço, produtos e pagamento. Funciona sem internet e envia as vendas quando a conexão volta.

É um site separado do painel administrativo ([org-gelobb/gelobbadm](https://github.com/org-gelobb/gelobbadm)). O que liga os dois é o banco (Supabase) e a planilha: o administrador gerencia funcionários, PINs e vendas pelo painel. O passo a passo completo (Supabase, Apps Script da planilha) está no `SETUP.md` do painel, seção 9.

## Estrutura

- `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.webmanifest`: o site (PWA).
- `api/sales.js`: função Vercel que recebe login por PIN e as vendas. Devolve também a lista de produtos ativos (cadastrados no painel), que o app guarda no celular para funcionar sem internet.
- `api/_lib/sales.js`: regras compartilhadas com o painel. **Esse arquivo existe igual no `gelobbadm` (`api/_lib/sales.js`): ao alterar um, copie para o outro.**

## Variáveis de ambiente (Vercel)

Veja `.env.example`:

- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`: os mesmos do painel.
- `SHEETS_WEBHOOK_URL`: URL do app da Web do Apps Script (termina em `/exec`).
- `SHEETS_WEBHOOK_SECRET`: a mesma senha de `GELOBB_SECRET` no Apps Script.

## Rodar localmente

```bash
cp .env.example .env   # preencha os valores
docker compose up --build
```

Abre em http://localhost:3001.

## Publicação

Cada push na `main` publica em produção pelo GitHub Actions (`.github/workflows/deploy-vercel.yml`). O repositório precisa dos secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID` e `VERCEL_PROJECT_ID_VENDAS`. No projeto `gelobb-vendas` da Vercel, o **Root Directory** fica vazio (raiz do repositório).
