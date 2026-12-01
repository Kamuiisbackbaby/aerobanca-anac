# AeroBanca — Simulados Preparatórios ANAC

Plataforma web *mobile-first* e independente de estudos, prática comentada e simulados preparatórios para as provas teóricas da **ANAC** (Agência Nacional de Aviação Civil), sem vínculo oficial com a ANAC ou com a FGV.

---

## 1. Visão Geral, Legalidade & Banco de Questões

- **Propósito educacional:** Preparar candidatos de todas as principais áreas teóricas da aviação civil com foco na **meta de aprovação de 70% (`PASSING_THRESHOLD = 70`) por matéria**, oferecendo diagnóstico inicial (30 questões), simulados personalizados, gabarito comentado com revisão de erros pós-prova e métricas salvas no PostgreSQL.
- **8 Áreas de Foco (Carreiras) e 15 Matérias:**
  - `PP` (**Piloto Privado**): `MET`, `NAV`, `RPA`, `CT`, `TSV` — até **100 questões** (5×20) • até **180 min** (3h00)
  - `PC` (**Piloto Comercial**): `MET`, `NAV`, `RPA`, `CT`, `TSV`, `PPB` — até **100 questões** (5×20) • até **225 min** (3h45)
  - `IFR` (**Voo por Instrumentos**): `MET`, `NAV`, `RPA` — até **60 questões** (3×20) • até **165 min** (2h45)
  - `PLA` (**Piloto de Linha Aérea**): `MET`, `NAV`, `RPA`, `CT`, `TSV`, `PPB` — até **80 questões** • até **240 min** (4h00)
  - `INV` (**Instrutor de Voo**): `DID`, `RPA`, `MET`, `NAV`, `TSV` — até **20 questões** • até **30 min**
  - `CMS` (**Comissário de Voo**): `ESS`, `LEGA`, `PSS`, `CGA` — até **80 questões** (4×20) • até **120 min** (2h00)
  - `MMA` (**Mecânico de Manutenção Aeronáutica**): `BAS`, `CEL`, `GMP`, `AVI` — até **80 questões** (4×20) • até **120 min** (2h00)
  - `DOV` (**Despachante Operacional de Voo**): `MET`, `NAV`, `RPA`, `PPB`, `TSV` — até **100 questões** • até **240 min** (4h00)
- **Banco inicial autoral (`>= 500` questões — 550 questões em `api/src/data/questions/*.json`):**
  - Todas as 550 questões têm origem **autoral**, foram redigidas originalmente a partir de normas e publicações oficiais públicas isentas de proteção autoral (Lei nº 9.610/1998, Art. 8º, IV: RBACs da ANAC, ICA/MCA/FCA do DECEA, Lei nº 7.565/1986 CBAer, Lei nº 13.475/2017, CENIPA e manuais FAA em domínio público segundo 17 U.S.C. § 105) e carregam `referencia_normativa`. Nenhuma questão real sigilosa de prova ou banco de terceiros é utilizada.
  - O relacionamento `questao_carreiras` (`N:N`) no PostgreSQL permite que questões de matérias em comum (ex.: `MET`, `NAV`, `RPA`, `TSV`, `CT`, `PPB`) sejam compartilhadas entre múltiplas carreiras sem duplicação.

---

## 2. Fluxo do Aluno

1. **Login ou Cadastro (`#authScreen`):**
   - Exibido quando não há token em `sessionStorage` (`aerobanca_user_token`), com alternância entre **Entrar** (`POST /auth/login`) e **Criar Conta** (`POST /auth/register` com aceite LGPD).
2. **"Escolha sua área de foco hoje" (`PP`, `PC`, `IFR`, `PLA`, `INV`, `CMS`, `MMA`, `DOV`):**
   - Na tela de acesso, o aluno escolhe obrigatoriamente sua área do dia. Todas as questões, matérias, simulados e indicadores passam a refletir apenas as disciplinas da rota escolhida.
   - Após autenticado, a troca rápida na barra lateral (`#careerQuickSelect`) atualiza `usuarios.carreira` via `PATCH /auth/career` e recarrega questões e métricas para a nova área.
3. **Simulado de Nivelamento Obrigatório (`nivelamento_concluido === false`):**
   - Contas novas entram no modo travado (`body.leveling-locked`) e iniciam um simulado diagnóstico equilibrado entre as matérias da área selecionada (`GET /simulado?carreira=...`, padrão de 30 questões com tempo proporcional ou 20 questões / 30 min para `INV`).
4. **Painel, Métricas & Simulado Personalizado (`#view-dashboard`, `#view-metrics`, `#view-simulado`):**
   - **Painel & Matérias:** prática comentada por matéria da carreira ativa com verificação imediata via `POST /questoes/:codigo/responder`.
   - **Métricas:** histórico unificado da conta e desempenho detalhado nas matérias da carreira ativa (`GET /metricas`).
   - **Simulado Personalizado:** seleção dinâmica das matérias da área ativa, quantidade de questões e duração do cronômetro configuráveis livremente dentro do mínimo (`5q` / `5 min`) e do teto ANAC de cada carreira (com presets rápidos e cálculo proporcional sugerido), mapa de prova colapsável e **Gabarito dos Seus Erros** ao final (`POST /simulado/corrigir`).

---

## 3. Painel Administrativo Dedicado (`/admin`)

- Os antigos botões ocultos de cadeado foram removidos da interface do aluno.
- A administração do banco agora reside exclusivamente na rota dedicada **`/admin`** ([`admin.html`](admin.html) + [`admin.js`](admin.js), com rewrite configurado em [`vercel.json`](vercel.json)).
- **Isolamento estrito:** o administrador autenticado via `ADMIN_TOKEN` gerencia **apenas o banco de questões** (cadastro individual com multi-carreiras, edição, exclusão, importação em lote JSON/CSV com *dry-run*, histórico de lotes e rollback). O `/admin` não possui acesso a contas, dados pessoais ou métricas dos alunos.
- **Importação via CLI (opcional):**
  ```bash
  node api/scripts/import-questions.js --file caminho/lote.json --dry-run
  node api/scripts/import-questions.js --file caminho/lote.csv --mode=skip
  ```

---

## 4. Arquitetura & Arquivos Principais

- **Frontend estático (Vercel):** [`index.html`](index.html), [`admin.html`](admin.html), [`config.js`](config.js), [`app.js`](app.js), [`admin.js`](admin.js), [`style.css`](style.css), [`favicon.svg`](favicon.svg), [`vercel.json`](vercel.json).
- **Backend Node.js/Express (Railway em `api/`):**
  - [`api/src/data/catalog.js`](api/src/data/catalog.js): fonte única de verdade das 8 carreiras e 15 matérias.
  - [`api/src/data/questions/*.json`](api/src/data/questions/index.js): 550 questões autorais validadas com hash SHA-256 anti-duplicidade.
  - [`api/src/question-importer.js`](api/src/question-importer.js): normalizador JSON/CSV, validação e detecção de duplicadas.
  - [`api/src/db.js`](api/src/db.js): `SCHEMA` idempotente (incluindo migração segura para bancos Railway já existentes), catálogo `carreiras` / `materias` / `carreira_materias` / `questao_carreiras` / `importacoes_lote` e carga das 550 questões.
  - [`api/src/server.js`](api/src/server.js): rotas públicas (`/catalogo`, `/questoes?carreira=`, `/simulado?carreira=`), aluno + LGPD (`/auth/*`, `/simulado/personalizado`, `/simulado/corrigir`, `/metricas`) e rotas admin restritas a questões (`/admin/questoes`, `/admin/questoes/lote`, `/admin/importacoes`).

---

## 5. Segurança & LGPD

- Senhas com `scrypt` (`16` bytes de *salt*, chave de `64` bytes); sessões de aluno com HMAC-SHA256 minimizado (`{ uid, tv, exp }` sem e-mail no payload) e revogação via `token_version`.
- `requireAuth` e `requireAdmin` são completamente separados; o token administrativo não dá acesso a nenhuma rota de dados pessoais de usuários.
- Gabarito (`indice_correta` e `comentario`) nunca é retornado em rotas públicas de listagem ou geração de simulado.
- Direitos do titular (LGPD Art. 18): retificação (`PATCH /auth/me`), troca de senha (`PATCH /auth/password`), portabilidade (`GET /auth/me/export`), logout (`POST /auth/logout`), exclusão definitiva (`DELETE /auth/me`) e trilha em `audit_logs`.
- CSP estrita em [`vercel.json`](vercel.json) (`script-src 'self'`) sem scripts inline.

---

## 6. Testes Automatizados & Checklist de Deploy

```bash
# Instalar dependências da API
cd api && npm install

# Suíte completa (Node.js >= 18)
node --test api/tests/question-bank.test.js api/tests/auth.test.js api/tests/db.test.js api/tests/routes.test.js tests/frontend-smoke.test.mjs
```

### Deploy (Railway + Vercel)
1. **Railway (`api/` como Root Directory, comando `npm start`):**
   - `NODE_ENV=production`
   - `DATABASE_URL` (Postgres gerenciado do Railway)
   - `AUTH_SECRET` (string aleatória longa e secreta — obrigatória em produção)
   - `ADMIN_TOKEN` (chave secreta forte para acesso a `/admin`)
   - `FRONTEND_URL` (ex.: `https://seu-dominio.vercel.app`)
2. **Vercel (raiz `/` sem etapa de build):**
   - Confirmar `window.AEROBANCA_API_URL` em [`config.js`](config.js) apontando para a URL HTTPS pública da API no Railway (sem barra `/` final).
   - O arquivo [`vercel.json`](vercel.json) já reescreve `/admin` para [`admin.html`](admin.html).
