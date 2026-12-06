// api/tests/routes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadQuestionBank } = require('../src/data/questions');
const { parseCsvQuestions, validateBatch } = require('../src/question-importer');
const { signToken } = require('../src/auth');
const serverModule = require('../src/server');

const AUTH_SECRET = 'test-auth-secret-aerobanca';
const ADMIN_TOKEN = 'test-admin-secret-aerobanca';

function createMockPool() {
  const bank = loadQuestionBank();
  const state = {
    nextUserId: 1,
    nextQuestaoId: 1,
    nextCodigoSeq: 1000,
    nextTentativaId: 1,
    nextAuditId: 1,
    nextImportId: 1,
    clockMs: Date.UTC(2026, 10, 24, 12, 0, 0),
    usuarios: [],
    tentativas: [],
    auditLogs: [],
    importacoes: [],
    questoes: bank.map((q, idx) => ({
      id: idx + 1,
      codigo: q.id,
      materia_sigla: q.subject,
      subtopico: q.topic,
      dificuldade: q.difficulty,
      enunciado: q.stem,
      alternativas: [...q.options],
      indice_correta: q.correct,
      comentario: q.explanation,
      referencia_normativa: q.referencia_normativa,
      origem: q.origem,
      status: q.status || 'ativa',
      hash_conteudo: q.hash_conteudo,
      importacao_id: null,
      carreiras: [...q.carreiras],
      criado_em: new Date(Date.UTC(2026, 10, 1, 0, Math.floor(idx / 60), idx % 60)),
      atualizado_em: new Date(Date.UTC(2026, 10, 1, 0, Math.floor(idx / 60), idx % 60)),
    })),
  };
  state.nextQuestaoId = state.questoes.length + 1;

  const pool = {
    state,
    async connect() {
      return {
        query: (sql, params) => pool.query(sql, params),
        release: () => {},
      };
    },
    async query(rawSql, params = []) {
      const sql = rawSql.replace(/\s+/g, ' ').trim();

      if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql)) {
        return { rows: [] };
      }

      if (/SELECT nextval\('seq_questoes_codigo'\) AS n/i.test(sql)) {
        return { rows: [{ n: state.nextCodigoSeq++ }] };
      }

      // Admin single lookup by codigo (PATCH)
      if (/FROM questoes q LEFT JOIN questao_carreiras qc ON qc\.questao_id = q\.id WHERE q\.codigo = \$1 GROUP BY q\.id/i.test(sql)) {
        const q = state.questoes.find((item) => item.codigo === params[0]);
        return { rows: q ? [{ ...q, carreiras: [...q.carreiras] }] : [] };
      }

      // Admin list questoes with optional filters
      if (/COALESCE\(ARRAY_AGG\(qc\.carreira_sigla/i.test(sql) && /FROM questoes q LEFT JOIN questao_carreiras qc/i.test(sql)) {
        let filtered = [...state.questoes];
        const carreiraMatch = sql.match(/qcf\.carreira_sigla = \$(\d+)/i);
        if (carreiraMatch) {
          const targetCarreira = params[Number(carreiraMatch[1]) - 1];
          filtered = filtered.filter((q) => q.carreiras.includes(targetCarreira));
        }
        const materiaMatch = sql.match(/q\.materia_sigla = \$(\d+)/i);
        if (materiaMatch) {
          const targetMateria = params[Number(materiaMatch[1]) - 1];
          filtered = filtered.filter((q) => q.materia_sigla === targetMateria);
        }
        const statusMatch = sql.match(/q\.status = \$(\d+)/i);
        if (statusMatch) {
          const targetStatus = params[Number(statusMatch[1]) - 1];
          filtered = filtered.filter((q) => q.status === targetStatus);
        }
        const searchMatch = sql.match(/q\.codigo ILIKE \$(\d+)/i);
        if (searchMatch) {
          const rawLike = String(params[Number(searchMatch[1]) - 1] || '').replace(/^%|%$/g, '').toLowerCase();
          filtered = filtered.filter(
            (q) =>
              q.codigo.toLowerCase().includes(rawLike) ||
              q.subtopico.toLowerCase().includes(rawLike) ||
              q.enunciado.toLowerCase().includes(rawLike)
          );
        }

        filtered.sort((a, b) => {
          const diff = b.criado_em.getTime() - a.criado_em.getTime();
          return diff !== 0 ? diff : a.codigo.localeCompare(b.codigo);
        });
        return { rows: filtered.map((q) => ({ ...q, carreiras: [...q.carreiras] })) };
      }

      // List questoes by carreira + materia
      if (/FROM questoes q INNER JOIN questao_carreiras qc ON qc\.questao_id = q\.id WHERE q\.status = 'ativa' AND qc\.carreira_sigla = \$1 AND q\.materia_sigla = \$2 ORDER BY q\.codigo/i.test(sql)) {
        const rows = state.questoes
          .filter((q) => q.status === 'ativa' && q.carreiras.includes(params[0]) && q.materia_sigla === params[1])
          .sort((a, b) => a.codigo.localeCompare(b.codigo));
        return { rows };
      }

      // List questoes by carreira
      if (/FROM questoes q INNER JOIN questao_carreiras qc ON qc\.questao_id = q\.id WHERE q\.status = 'ativa' AND qc\.carreira_sigla = \$1 ORDER BY q\.materia_sigla, q\.codigo/i.test(sql)) {
        const rows = state.questoes
          .filter((q) => q.status === 'ativa' && q.carreiras.includes(params[0]))
          .sort((a, b) => a.materia_sigla.localeCompare(b.materia_sigla) || a.codigo.localeCompare(b.codigo));
        return { rows };
      }

      // List questoes filtered by materia only
      if (/^SELECT q\.\* FROM questoes q WHERE q\.status = 'ativa' AND q\.materia_sigla = \$1 ORDER BY q\.codigo$/i.test(sql)) {
        const rows = state.questoes
          .filter((q) => q.status === 'ativa' && q.materia_sigla === params[0])
          .sort((a, b) => a.codigo.localeCompare(b.codigo));
        return { rows };
      }

      // List all active questoes
      if (/^SELECT q\.\* FROM questoes q WHERE q\.status = 'ativa' ORDER BY q\.materia_sigla, q\.codigo$/i.test(sql)) {
        const rows = state.questoes
          .filter((q) => q.status === 'ativa')
          .sort((a, b) => a.materia_sigla.localeCompare(b.materia_sigla) || a.codigo.localeCompare(b.codigo));
        return { rows };
      }

      // Simulado nivelamento (career + subject filtered)
      if (/ROW_NUMBER\(\) OVER \(PARTITION BY q\.materia_sigla ORDER BY RANDOM\(\)\)/i.test(sql)) {
        const carreira = params[0];
        const allowedSubjects = new Set(params[1]);
        const bySubject = new Map();
        for (const q of state.questoes) {
          if (q.status !== 'ativa' || !q.carreiras.includes(carreira) || !allowedSubjects.has(q.materia_sigla)) {
            continue;
          }
          if (!bySubject.has(q.materia_sigla)) bySubject.set(q.materia_sigla, []);
          bySubject.get(q.materia_sigla).push(q);
        }
        const rows = [];
        for (const subject of [...bySubject.keys()].sort()) {
          rows.push(...bySubject.get(subject).slice(0, 30));
        }
        return { rows };
      }

      // Simulado personalizado (career + subject filtered)
      if (/FROM questoes q INNER JOIN questao_carreiras qc ON qc\.questao_id = q\.id WHERE q\.status = 'ativa' AND qc\.carreira_sigla = \$1 AND q\.materia_sigla = ANY\(\$2\) ORDER BY RANDOM\(\) LIMIT \$3/i.test(sql)) {
        const carreira = params[0];
        const subjects = new Set(params[1]);
        const limit = Number(params[2]);
        const rows = state.questoes
          .filter((q) => q.status === 'ativa' && q.carreiras.includes(carreira) && subjects.has(q.materia_sigla))
          .slice(0, limit);
        return { rows };
      }

      // Lookup questions by codes (corrigir)
      if (/^SELECT \* FROM questoes WHERE codigo = ANY\(\$1\)$/i.test(sql)) {
        const codes = new Set(params[0]);
        const rows = state.questoes.filter((q) => codes.has(q.codigo));
        return { rows };
      }

      // Lookup single question for answer check
      if (/^SELECT codigo, indice_correta, comentario FROM questoes WHERE codigo = \$1 AND status = 'ativa'$/i.test(sql)) {
        const row = state.questoes.find((q) => q.codigo === params[0] && q.status === 'ativa');
        return {
          rows: row
            ? [{ codigo: row.codigo, indice_correta: row.indice_correta, comentario: row.comentario }]
            : [],
        };
      }

      // Dry-run lookup by hash or codigo
      if (/^SELECT codigo, hash_conteudo FROM questoes WHERE hash_conteudo = ANY\(\$1\) OR codigo = ANY\(\$2\)$/i.test(sql)) {
        const hashes = new Set(params[0] || []);
        const codigos = new Set(params[1] || []);
        const rows = state.questoes
          .filter((q) => hashes.has(q.hash_conteudo) || codigos.has(q.codigo))
          .map((q) => ({ codigo: q.codigo, hash_conteudo: q.hash_conteudo }));
        return { rows };
      }

      // Single duplicate lookup during batch insert
      if (/^SELECT id, codigo FROM questoes WHERE hash_conteudo = \$1 OR \(\$2::text IS NOT NULL AND codigo = \$2\) LIMIT 1$/i.test(sql)) {
        const row = state.questoes.find((q) => q.hash_conteudo === params[0] || (params[1] && q.codigo === params[1]));
        return { rows: row ? [{ id: row.id, codigo: row.codigo }] : [] };
      }

      // Insert importacoes_lote
      if (/^INSERT INTO importacoes_lote /i.test(sql)) {
        const [nome_arquivo, formato, modo, total_recebidas, total_erros] = params;
        const batch = {
          id: state.nextImportId++,
          nome_arquivo,
          formato,
          modo,
          total_recebidas,
          total_inseridas: 0,
          total_atualizadas: 0,
          total_ignoradas: 0,
          total_erros,
          criado_em: new Date((state.clockMs += 1000)),
        };
        state.importacoes.push(batch);
        return { rows: [{ id: batch.id }] };
      }

      // Update importacoes_lote
      if (/^UPDATE importacoes_lote SET total_inseridas = \$1/i.test(sql)) {
        const [ins, upd, ign, err, id] = params;
        const batch = state.importacoes.find((b) => b.id === id);
        if (batch) {
          batch.total_inseridas = ins;
          batch.total_atualizadas = upd;
          batch.total_ignoradas = ign;
          batch.total_erros = err;
        }
        return { rows: [], rowCount: batch ? 1 : 0 };
      }

      // Select importacoes_lote list
      if (/FROM importacoes_lote ORDER BY criado_em DESC/i.test(sql)) {
        const rows = [...state.importacoes].sort((a, b) => b.id - a.id).slice(0, 20);
        return { rows };
      }

      // Select importacoes_lote by id
      if (/^SELECT id FROM importacoes_lote WHERE id = \$1$/i.test(sql)) {
        const batch = state.importacoes.find((b) => b.id === params[0]);
        return { rows: batch ? [{ id: batch.id }] : [] };
      }

      // Delete questoes by importacao_id
      if (/^DELETE FROM questoes WHERE importacao_id = \$1$/i.test(sql)) {
        const before = state.questoes.length;
        state.questoes = state.questoes.filter((q) => q.importacao_id !== params[0]);
        return { rows: [], rowCount: before - state.questoes.length };
      }

      // Delete importacoes_lote by id
      if (/^DELETE FROM importacoes_lote WHERE id = \$1$/i.test(sql)) {
        const before = state.importacoes.length;
        state.importacoes = state.importacoes.filter((b) => b.id !== params[0]);
        return { rows: [], rowCount: before - state.importacoes.length };
      }

      // Admin insert questao
      if (/^INSERT INTO questoes /i.test(sql)) {
        const codigo = params[0];
        const hash = params[11];
        if (state.questoes.some((q) => q.codigo === codigo || (hash && q.hash_conteudo === hash))) {
          const err = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        const now = new Date((state.clockMs += 1000));
        const row = {
          id: state.nextQuestaoId++,
          codigo,
          materia_sigla: params[1],
          subtopico: params[2],
          dificuldade: params[3],
          enunciado: params[4],
          alternativas: JSON.parse(params[5]),
          indice_correta: params[6],
          comentario: params[7],
          referencia_normativa: params[8],
          origem: params[9],
          status: params[10],
          hash_conteudo: hash,
          importacao_id: params[12] || null,
          carreiras: [],
          criado_em: now,
          atualizado_em: now,
        };
        state.questoes.push(row);
        return { rows: [{ id: row.id, codigo: row.codigo }], rowCount: 1 };
      }

      // Admin update questao
      if (/^UPDATE questoes SET materia_sigla = \$1/i.test(sql)) {
        const targetId = params[11];
        const row = state.questoes.find((q) => q.id === targetId);
        if (!row) return { rows: [] };
        const hash = params[10];
        if (state.questoes.some((q) => q.id !== targetId && hash && q.hash_conteudo === hash)) {
          const err = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        row.materia_sigla = params[0];
        row.subtopico = params[1];
        row.dificuldade = params[2];
        row.enunciado = params[3];
        row.alternativas = JSON.parse(params[4]);
        row.indice_correta = params[5];
        row.comentario = params[6];
        row.referencia_normativa = params[7];
        row.origem = params[8];
        row.status = params[9];
        row.hash_conteudo = hash;
        row.atualizado_em = new Date((state.clockMs += 1000));
        return { rows: [{ ...row }] };
      }

      // Replace questao_carreiras
      if (/^DELETE FROM questao_carreiras WHERE questao_id = \$1$/i.test(sql)) {
        const q = state.questoes.find((item) => item.id === params[0]);
        if (q) q.carreiras = [];
        return { rows: [], rowCount: 1 };
      }
      if (/^INSERT INTO questao_carreiras \(questao_id, carreira_sigla\) VALUES \(\$1, \$2\)/i.test(sql)) {
        const q = state.questoes.find((item) => item.id === params[0]);
        if (q && !q.carreiras.includes(params[1])) {
          q.carreiras.push(params[1]);
        }
        return { rows: [], rowCount: 1 };
      }

      // Admin delete questao
      if (/^DELETE FROM questoes WHERE codigo=\$1$/i.test(sql)) {
        const before = state.questoes.length;
        state.questoes = state.questoes.filter((q) => q.codigo !== params[0]);
        return { rows: [], rowCount: before - state.questoes.length };
      }

      // Insert audit_log
      if (/^INSERT INTO audit_logs /i.test(sql)) {
        const [usuario_id, ator, acao, detalhesRaw] = params;
        state.auditLogs.push({
          id: state.nextAuditId++,
          usuario_id,
          ator,
          acao,
          detalhes: typeof detalhesRaw === 'string' ? JSON.parse(detalhesRaw) : detalhesRaw,
          criado_em: new Date((state.clockMs += 1000)),
        });
        return { rows: [], rowCount: 1 };
      }

      // Select user id by email
      if (/^SELECT id FROM usuarios WHERE email = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.email === params[0]);
        return { rows: user ? [{ id: user.id }] : [] };
      }

      // Select user senha_hash by id
      if (/^SELECT senha_hash FROM usuarios WHERE id = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[0]);
        return { rows: user ? [{ senha_hash: user.senha_hash }] : [] };
      }

      // Select user with senha_hash by email
      if (/^SELECT id, nome, email, senha_hash, carreira, nivelamento_concluido, token_version, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate FROM usuarios WHERE email = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.email === params[0]);
        return { rows: user ? [{ ...user }] : [] };
      }

      // Select user by id (requireAuth)
      if (/^SELECT id, nome, email, carreira, nivelamento_concluido, token_version, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate FROM usuarios WHERE id = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[0]);
        if (!user) return { rows: [] };
        return { rows: [{ ...user }] };
      }

      // Select user for export
      if (/^SELECT id, nome, email, carreira, nivelamento_concluido, privacidade_versao, privacidade_aceita_em, ultimo_acesso_em, criado_em FROM usuarios WHERE id = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[0]);
        if (!user) return { rows: [] };
        const {
          id, nome, email, carreira, nivelamento_concluido,
          privacidade_versao, privacidade_aceita_em, ultimo_acesso_em, criado_em,
        } = user;
        return {
          rows: [{
            id, nome, email, carreira, nivelamento_concluido,
            privacidade_versao, privacidade_aceita_em, ultimo_acesso_em, criado_em,
          }],
        };
      }

      // Insert user
      if (/^INSERT INTO usuarios /i.test(sql)) {
        const [nome, email, senha_hash, carreira, privacidade_versao] = params;
        if (state.usuarios.some((u) => u.email === email)) {
          const err = new Error('duplicate key value violates unique constraint');
          err.code = '23505';
          throw err;
        }
        const now = new Date((state.clockMs += 1000));
        const user = {
          id: state.nextUserId++,
          nome,
          email,
          senha_hash,
          carreira,
          nivelamento_concluido: false,
          token_version: 1,
          privacidade_aceita_em: now,
          privacidade_versao,
          pago_em: null,
          acesso_ate: null,
          ultimo_acesso_em: now,
          criado_em: now,
        };
        state.usuarios.push(user);
        return { rows: [{ ...user }] };
      }

      // Update user career + ultimo_acesso_em (login)
      if (/^UPDATE usuarios SET carreira = \$1, ultimo_acesso_em = NOW\(\) WHERE id = \$2/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[1]);
        if (!user) return { rows: [] };
        user.carreira = params[0];
        user.ultimo_acesso_em = new Date((state.clockMs += 1000));
        return { rows: [{ ...user }] };
      }

      // Update ultimo_acesso_em only
      if (/^UPDATE usuarios SET ultimo_acesso_em = NOW\(\) WHERE id = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[0]);
        if (user) user.ultimo_acesso_em = new Date((state.clockMs += 1000));
        return { rows: [], rowCount: user ? 1 : 0 };
      }

      // Update user career
      if (/^UPDATE usuarios SET carreira = \$1 WHERE id = \$2/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[1]);
        if (!user) return { rows: [] };
        user.carreira = params[0];
        return { rows: [{ ...user }] };
      }

      // Update user profile (nome, email)
      if (/^UPDATE usuarios SET nome = \$1, email = \$2 WHERE id = \$3/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[2]);
        if (!user) return { rows: [] };
        user.nome = params[0];
        user.email = params[1];
        return { rows: [{ ...user }] };
      }

      // Update password + increment token_version
      if (/^UPDATE usuarios SET senha_hash = \$1, token_version = token_version \+ 1 WHERE id = \$2/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[1]);
        if (!user) return { rows: [] };
        user.senha_hash = params[0];
        user.token_version += 1;
        return { rows: [{ token_version: user.token_version }] };
      }

      // Logout (increment token_version)
      if (/^UPDATE usuarios SET token_version = token_version \+ 1 WHERE id = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[0]);
        if (user) user.token_version += 1;
        return { rows: [], rowCount: user ? 1 : 0 };
      }

      // Delete user
      if (/^DELETE FROM usuarios WHERE id = \$1$/i.test(sql)) {
        const before = state.usuarios.length;
        state.usuarios = state.usuarios.filter((u) => u.id !== params[0]);
        state.tentativas = state.tentativas.filter((t) => t.usuario_id !== params[0]);
        return { rows: [], rowCount: before - state.usuarios.length };
      }

      // Mark nivelamento_concluido = TRUE
      if (/^UPDATE usuarios SET nivelamento_concluido = TRUE WHERE id = \$1$/i.test(sql)) {
        const user = state.usuarios.find((u) => u.id === params[0]);
        if (user) user.nivelamento_concluido = true;
        return { rows: [], rowCount: user ? 1 : 0 };
      }

      // Insert tentativa_simulado
      if (/^INSERT INTO tentativas_simulado /i.test(sql)) {
        const [usuario_id, tipo, carreira, total_questoes, total_acertos, percentual, detalhesRaw] = params;
        const row = {
          id: state.nextTentativaId++,
          usuario_id,
          tipo,
          carreira,
          total_questoes,
          total_acertos,
          percentual,
          detalhes_materias: typeof detalhesRaw === 'string' ? JSON.parse(detalhesRaw) : detalhesRaw,
          criado_em: new Date((state.clockMs += 1000)),
        };
        state.tentativas.push(row);
        return { rows: [{ id: row.id, criado_em: row.criado_em }] };
      }

      // Query tentativas_simulado by usuario_id
      if (/FROM tentativas_simulado WHERE usuario_id = \$1 ORDER BY criado_em DESC/i.test(sql)) {
        const rows = state.tentativas
          .filter((t) => t.usuario_id === params[0])
          .sort((a, b) => b.criado_em.getTime() - a.criado_em.getTime() || b.id - a.id);
        return { rows };
      }

      throw new Error(`Unexpected SQL in mockPool: ${sql}`);
    },
  };

  return pool;
}

async function startServer(t, extraOpts = {}) {
  assert.equal(typeof serverModule.createApp, 'function', 'server.js must export createApp');
  const pool = createMockPool();
  const app = serverModule.createApp({
    pool,
    authSecret: AUTH_SECRET,
    adminToken: ADMIN_TOKEN,
    frontendUrl: 'https://aerobanca.vercel.app',
    ...extraOpts,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function api(path, { method = 'GET', body, token, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
    if (token !== undefined) reqHeaders.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, headers: res.headers, body: json };
  }

  return { pool, app, baseUrl, api };
}

function getBalancedPP30(pool) {
  return ['MET', 'NAV', 'RPA', 'CT', 'TSV'].flatMap((sigla) =>
    pool.state.questoes.filter((q) => q.materia_sigla === sigla).slice(0, 6)
  );
}

function buildAll30Answers(questoes, overrides = {}) {
  const answers = {};
  for (const q of questoes) {
    answers[q.codigo] = q.indice_correta;
  }
  return { ...answers, ...overrides };
}

test('health, catalog, public routes, career filtering, N:N question sharing, CORS, and admin CRUD', async (t) => {
  const { api, pool } = await startServer(t);

  const health = await api('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const catalogo = await api('/catalogo');
  assert.equal(catalogo.status, 200);
  assert.equal(catalogo.body.carreiras.length, 8);
  assert.equal(catalogo.body.materias.length, 15);
  assert.equal(catalogo.body.carreiras.find((c) => c.sigla === 'PP').exame.maxQuestoes, 100);
  assert.equal(catalogo.body.carreiras.find((c) => c.sigla === 'PP').exame.maxTempoMin, 180);
  assert.equal(catalogo.body.carreiras.find((c) => c.sigla === 'INV').exame.maxQuestoes, 20);
  assert.equal(catalogo.body.carreiras.find((c) => c.sigla === 'INV').exame.maxTempoMin, 30);

  const corsPreflight = await api('/auth/career', {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://aerobanca.vercel.app',
      'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'Content-Type, Authorization',
    },
  });
  assert.equal(corsPreflight.status, 204);
  assert.match(corsPreflight.headers.get('access-control-allow-methods') || '', /PATCH/);
  assert.match(corsPreflight.headers.get('access-control-allow-headers') || '', /Authorization/i);

  const qAuth = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Leitor Ativo', email: 'leitor@anac.br', senha: 'Senha123', carreira: 'PP', aceite_privacidade: true },
  });
  pool.state.usuarios.find((u) => u.email === 'leitor@anac.br').acesso_ate = new Date(Date.now() + 30 * 86400000);
  const qToken = qAuth.body.token;

  const unauthQuestoes = await api('/questoes?materia=MET');
  assert.equal(unauthQuestoes.status, 401);

  const list = await api('/questoes?materia=MET', { token: qToken });
  assert.equal(list.status, 200);
  assert.ok(list.body.length >= 30);
  for (const q of list.body) {
    assert.equal(q.subject, 'MET');
    assert.equal('correct' in q, false);
    assert.equal('explanation' in q, false);
    assert.equal('indice_correta' in q, false);
    assert.equal('comentario' in q, false);
  }

  // Career filtering + shared subject verification
  const cmsList = await api('/questoes?carreira=CMS', { token: qToken });
  assert.equal(cmsList.status, 200);
  assert.ok(cmsList.body.length >= 100);
  assert.equal(cmsList.body.every((q) => ['ESS', 'LEGA', 'PSS', 'CGA'].includes(q.subject)), true);

  const mmaList = await api('/questoes?carreira=MMA', { token: qToken });
  assert.equal(mmaList.status, 200);
  assert.ok(mmaList.body.length >= 100);
  assert.equal(mmaList.body.every((q) => ['BAS', 'CEL', 'GMP', 'AVI'].includes(q.subject)), true);

  const dovMet = await api('/questoes?carreira=DOV&materia=MET', { token: qToken });
  const ppMet = await api('/questoes?carreira=PP&materia=MET', { token: qToken });
  assert.equal(dovMet.status, 200);
  assert.equal(ppMet.status, 200);
  assert.ok(dovMet.body.some((q) => q.id === 'MET-01'));
  assert.ok(ppMet.body.some((q) => q.id === 'MET-01'));

  const badCareerQuery = await api('/questoes?carreira=INVALID', { token: qToken });
  assert.equal(badCareerQuery.status, 400);

  for (const [career, expectedCount] of [['PP', 30], ['CMS', 30], ['MMA', 30], ['INV', 20]]) {
    const sim = await api(`/simulado?carreira=${career}`);
    assert.equal(sim.status, 200);
    assert.equal(sim.body.length, expectedCount, `GET /simulado?carreira=${career} must return ${expectedCount} questions`);
    for (const q of sim.body) {
      assert.equal('correct' in q, false);
      assert.equal('explanation' in q, false);
    }
  }

  const unauthAdmin = await api('/admin/check');
  assert.equal(unauthAdmin.status, 401);

  const okAdmin = await api('/admin/check', { token: ADMIN_TOKEN });
  assert.equal(okAdmin.status, 200);
  assert.equal(okAdmin.body.ok, true);

  const created = await api('/questoes', {
    method: 'POST',
    token: ADMIN_TOKEN,
    body: {
      subject: 'MET',
      carreiras: ['PP', 'PC', 'DOV'],
      topic: 'Teste Admin Compartilhado',
      stem: 'Pergunta de teste admin compartilhada entre carreiras?',
      options: ['Opcao Alpha', 'Opcao Beta', 'Opcao Gama', 'Opcao Delta'],
      correct: 2,
      explanation: 'Explicacao tecnica',
      referencia_normativa: 'ICA 100-12',
    },
  });
  assert.equal(created.status, 201);
  assert.match(created.body.id, /^MET-/);
  assert.deepEqual(created.body.carreiras, ['PP', 'PC', 'DOV']);

  const patched = await api(`/questoes/${created.body.id}`, {
    method: 'PATCH',
    token: ADMIN_TOKEN,
    body: { topic: 'Topico Atualizado', carreiras: ['PP', 'IFR'] },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.topic, 'Topico Atualizado');
  assert.deepEqual(patched.body.carreiras, ['PP', 'IFR']);

  const adminList = await api('/admin/questoes?carreira=IFR&materia=MET', { token: ADMIN_TOKEN });
  assert.equal(adminList.status, 200);
  const foundCreated = adminList.body.find((item) => item.id === created.body.id);
  assert.ok(foundCreated);
  assert.equal(foundCreated.correct, 2);

  const removed = await api(`/questoes/${created.body.id}`, {
    method: 'DELETE',
    token: ADMIN_TOKEN,
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removidas, 1);
});

test('POST /admin/questoes/lote supports dryRun, skip/upsert modes, CSV parser, and batch rollback', async (t) => {
  const { api } = await startServer(t);

  const csvSample = [
    'subject;carreiras;topic;difficulty;stem;alt_a;alt_b;alt_c;alt_d;correta;explanation;referencia_normativa;origem',
    'ESS;CMS;Combate ao Fogo;Essencial;"Qual extintor a bordo é indicado contra fogo em equipamentos elétricos energizados?";"Água pressurizada";"Halon / CO2";"Espuma comum";"Areia molhada";B;"Halon ou gás carbônico não conduzem eletricidade.";"RBAC 121";autoral',
    'MET;"PP|DOV";Nevoeiro;Banca ANAC;"Nevoeiro formado pelo resfriamento noturno da superfície terrestre sob céu claro é:";"Advecção";"Radiação";"Frontal";"Orográfico";1;"Resfriamento radiativo gera nevoeiro de radiação.";"ICA 100-12";autoral',
  ].join('\n');

  const csvItems = parseCsvQuestions(csvSample);
  assert.equal(csvItems.length, 2);
  const batchCheck = validateBatch(csvItems);
  assert.equal(batchCheck.validItems.length, 2);
  assert.equal(batchCheck.errors.length, 0);

  // 1) Dry-run
  const dryRes = await api('/admin/questoes/lote', {
    method: 'POST',
    token: ADMIN_TOKEN,
    body: { questoes: csvItems, dryRun: true, mode: 'skip', formato: 'csv' },
  });
  assert.equal(dryRes.status, 200);
  assert.equal(dryRes.body.dryRun, true);
  assert.equal(dryRes.body.novas, 2);
  assert.equal(dryRes.body.erros.length, 0);

  // 2) Real import (plus one invalid item)
  const importRes = await api('/admin/questoes/lote', {
    method: 'POST',
    token: ADMIN_TOKEN,
    body: {
      questoes: [...csvItems, { subject: 'BAD', stem: 'Invalida', options: ['A', 'A', 'B', 'C'], correct: 9 }],
      dryRun: false,
      mode: 'skip',
      nome_arquivo: 'lote-teste.csv',
      formato: 'csv',
    },
  });
  assert.equal(importRes.status, 201);
  assert.ok(importRes.body.importacaoId > 0);
  assert.equal(importRes.body.inseridas, 2);
  assert.equal(importRes.body.erros.length, 1);

  // 3) Re-import with skip ignores duplicates
  const skipDup = await api('/admin/questoes/lote', {
    method: 'POST',
    token: ADMIN_TOKEN,
    body: { questoes: csvItems, mode: 'skip' },
  });
  assert.equal(skipDup.status, 201);
  assert.equal(skipDup.body.inseridas, 0);
  assert.equal(skipDup.body.ignoradas, 2);

  // 4) Re-import with upsert updates existing items
  const updatedItems = [
    { ...csvItems[0], explanation: 'Explicacao atualizada via upsert' },
    csvItems[1],
  ];
  const upsertRes = await api('/admin/questoes/lote', {
    method: 'POST',
    token: ADMIN_TOKEN,
    body: { questoes: updatedItems, mode: 'upsert' },
  });
  assert.equal(upsertRes.status, 201);
  assert.equal(upsertRes.body.atualizadas, 2);

  // 5) History and rollback
  const hist = await api('/admin/importacoes', { token: ADMIN_TOKEN });
  assert.equal(hist.status, 200);
  assert.ok(hist.body.some((b) => b.id === importRes.body.importacaoId));

  const rollback = await api(`/admin/importacoes/${importRes.body.importacaoId}`, {
    method: 'DELETE',
    token: ADMIN_TOKEN,
  });
  assert.equal(rollback.status, 200);
  assert.equal(rollback.body.removidas, 2);
});

test('strict admin isolation: ADMIN_TOKEN cannot access user PII routes and user endpoints reject non-JWT', async (t) => {
  const { api } = await startServer(t);

  for (const call of [
    { method: 'GET', path: '/auth/me' },
    { method: 'GET', path: '/metricas' },
    { method: 'GET', path: '/auth/me/export' },
    { method: 'PATCH', path: '/auth/me', body: { nome: 'Hack' } },
    { method: 'DELETE', path: '/auth/me', body: { senha: 'x' } },
  ]) {
    const res = await api(call.path, { method: call.method, body: call.body, token: ADMIN_TOKEN });
    assert.equal(res.status, 401, `ADMIN_TOKEN must be rejected with 401 on ${call.method} ${call.path}`);
  }

  for (const forbiddenRoute of ['/admin/usuarios', '/admin/metricas', '/admin/alunos']) {
    const res = await api(forbiddenRoute, { token: ADMIN_TOKEN });
    assert.equal(res.status, 404, `${forbiddenRoute} must not exist`);
  }
});

test('POST /auth/register validates career/inputs, hashes password, rejects duplicates, omits senha_hash', async (t) => {
  const { api, pool } = await startServer(t);

  const missingCareer = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Comandante', email: 'cmd@anac.br', senha: 'Senha123' },
  });
  assert.equal(missingCareer.status, 400);

  const invalidCareer = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Comandante', email: 'cmd@anac.br', senha: 'Senha123', carreira: 'ATP' },
  });
  assert.equal(invalidCareer.status, 400);

  const shortPass = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Comandante', email: 'cmd@anac.br', senha: '1234567', carreira: 'PP', aceite_privacidade: true },
  });
  assert.equal(shortPass.status, 400);

  const missingConsent = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Comandante', email: 'cmd@anac.br', senha: 'Segredo123', carreira: 'PP' },
  });
  assert.equal(missingConsent.status, 400);

  const reg = await api('/auth/register', {
    method: 'POST',
    body: { nome: '  Ana Clara  ', email: ' Ana@ANAC.BR ', senha: 'Segredo123', carreira: 'PLA', aceite_privacidade: true },
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.body.token);
  assert.equal(reg.body.user.id, 1);
  assert.equal(reg.body.user.nome, 'Ana Clara');
  assert.equal(reg.body.user.email, 'ana@anac.br');
  assert.equal(reg.body.user.carreira, 'PLA');
  assert.equal(reg.body.user.nivelamento_concluido, false);
  assert.equal(reg.body.user.privacidade_versao, '2026-11');
  assert.ok(reg.body.user.privacidade_aceita_em);
  assert.equal('senha_hash' in reg.body.user, false);
  assert.equal('token_version' in reg.body.user, false);
  assert.match(pool.state.usuarios[0].senha_hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.equal(pool.state.auditLogs.some((l) => l.acao === 'conta_criada' && l.usuario_id === 1), true);

  const dup = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Outra', email: 'ANA@anac.br', senha: 'Segredo123', carreira: 'PC', aceite_privacidade: true },
  });
  assert.equal(dup.status, 409);
});

test('POST /auth/login requires career, verifies credentials, and updates career if changed', async (t) => {
  const { api } = await startServer(t);

  await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Marcos', email: 'marcos@anac.br', senha: 'VooSeguro99', carreira: 'PP', aceite_privacidade: true },
  });

  const missingCareer = await api('/auth/login', {
    method: 'POST',
    body: { email: 'marcos@anac.br', senha: 'VooSeguro99' },
  });
  assert.equal(missingCareer.status, 400);

  const invalidCareer = await api('/auth/login', {
    method: 'POST',
    body: { email: 'marcos@anac.br', senha: 'VooSeguro99', carreira: 'ATP' },
  });
  assert.equal(invalidCareer.status, 400);

  const wrongPass = await api('/auth/login', {
    method: 'POST',
    body: { email: 'marcos@anac.br', senha: 'Errada123', carreira: 'PP' },
  });
  assert.equal(wrongPass.status, 401);

  const unknownEmail = await api('/auth/login', {
    method: 'POST',
    body: { email: 'naoexiste@anac.br', senha: 'VooSeguro99', carreira: 'PP' },
  });
  assert.equal(unknownEmail.status, 401);
  assert.equal(wrongPass.body.erro, unknownEmail.body.erro);

  const loginChangedCareer = await api('/auth/login', {
    method: 'POST',
    body: { email: 'MARCOS@ANAC.BR', senha: 'VooSeguro99', carreira: 'MMA' },
  });
  assert.equal(loginChangedCareer.status, 200);
  assert.ok(loginChangedCareer.body.token);
  assert.equal(loginChangedCareer.body.user.carreira, 'MMA');
  assert.equal('senha_hash' in loginChangedCareer.body.user, false);
});

test('protected routes reject missing, malformed, tampered, and expired Bearer tokens with 401', async (t) => {
  const { api } = await startServer(t);
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Piloto', email: 'piloto@anac.br', senha: 'Senha123', carreira: 'PC', aceite_privacidade: true },
  });
  const validToken = reg.body.token;
  const tamperedToken = validToken.slice(0, -2) + (validToken.endsWith('aa') ? 'bb' : 'aa');
  const expiredToken = signToken({ uid: reg.body.user.id, tv: 1 }, AUTH_SECRET, -10);
  const ghostUserToken = signToken({ uid: 9999, tv: 1 }, AUTH_SECRET, 3600);

  const protectedCalls = [
    { method: 'GET', path: '/auth/me' },
    { method: 'PATCH', path: '/auth/career', body: { carreira: 'PP' } },
    { method: 'GET', path: '/simulado/personalizado' },
    { method: 'POST', path: '/simulado/corrigir', body: { tipo: 'personalizado', questoes: ['MET-01'], respostas: { 'MET-01': 1 } } },
    { method: 'POST', path: '/questoes/MET-01/responder', body: { alternativa: 1 } },
    { method: 'GET', path: '/metricas' },
  ];

  const badTokens = [undefined, '', 'not-a-jwt', tamperedToken, expiredToken, ghostUserToken];

  for (const call of protectedCalls) {
    for (const badToken of badTokens) {
      const res = await api(call.path, { method: call.method, body: call.body, token: badToken });
      assert.equal(res.status, 401, `Expected 401 on ${call.method} ${call.path} with token=${badToken}`);
    }
  }

  const nonBearer = await api('/auth/me', { headers: { Authorization: `Basic ${validToken}` } });
  assert.equal(nonBearer.status, 401);

  const me = await api('/auth/me', { token: validToken });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, 'piloto@anac.br');

  const badCareerPatch = await api('/auth/career', {
    method: 'PATCH',
    token: validToken,
    body: { carreira: 'INVALID' },
  });
  assert.equal(badCareerPatch.status, 400);

  const okCareerPatch = await api('/auth/career', {
    method: 'PATCH',
    token: validToken,
    body: { carreira: 'INV' },
  });
  assert.equal(okCareerPatch.status, 200);
  assert.equal(okCareerPatch.body.user.carreira, 'INV');
});

test('GET /simulado/personalizado scopes by user career and POST /questoes/:codigo/responder validates answers', async (t) => {
  const { api, pool } = await startServer(t);
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Aluno', email: 'aluno@anac.br', senha: 'Senha123', carreira: 'PP', aceite_privacidade: true },
  });
  pool.state.usuarios[0].acesso_ate = new Date(Date.now() + 30 * 86400000);
  const token = reg.body.token;

  const defaultCustom = await api('/simulado/personalizado', { token });
  assert.equal(defaultCustom.status, 200);
  assert.equal(defaultCustom.body.length, 20);

  const clampedMin = await api('/simulado/personalizado?quantidade=1', { token });
  assert.equal(clampedMin.status, 200);
  assert.equal(clampedMin.body.length, 5);

  const fullPP = await api('/simulado/personalizado?quantidade=120', { token });
  assert.equal(fullPP.status, 200);
  assert.equal(fullPP.body.length, 100);

  // Career-specific clamp & corrigir limits for INV (max 20q, max 30min) vs PP (max 100q, max 180min)
  const invReg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Instrutor', email: 'inv@anac.br', senha: 'Senha123', carreira: 'INV', aceite_privacidade: true },
  });
  pool.state.usuarios[1].acesso_ate = new Date(Date.now() + 30 * 86400000);
  const invToken = invReg.body.token;
  const invClamped = await api('/simulado/personalizado?quantidade=50', { token: invToken });
  assert.equal(invClamped.status, 200);
  assert.equal(invClamped.body.length, 20);

  const invOverLimit = await api('/simulado/corrigir', {
    method: 'POST',
    token: invToken,
    body: {
      tipo: 'personalizado',
      questoes: fullPP.body.slice(0, 21).map((q) => q.id),
      respostas: {},
    },
  });
  assert.equal(invOverLimit.status, 400);

  const invInvalidTime = await api('/simulado/corrigir', {
    method: 'POST',
    token: invToken,
    body: {
      tipo: 'personalizado',
      questoes: ['DID-01'],
      respostas: { 'DID-01': 1 },
      tempo_limite_min: 45,
    },
  });
  assert.equal(invInvalidTime.status, 400);

  const invOk = await api('/simulado/corrigir', {
    method: 'POST',
    token: invToken,
    body: {
      tipo: 'personalizado',
      questoes: ['DID-01'],
      respostas: { 'DID-01': 1 },
      tempo_limite_min: 25,
    },
  });
  assert.equal(invOk.status, 200);

  const custom = await api('/simulado/personalizado?materias=MET,NAV&quantidade=8', { token });
  assert.equal(custom.status, 200);
  assert.equal(custom.body.length, 8);
  for (const q of custom.body) {
    assert.ok(['MET', 'NAV'].includes(q.subject));
    assert.equal('correct' in q, false);
    assert.equal('explanation' in q, false);
    assert.equal('indice_correta' in q, false);
    assert.equal('comentario' in q, false);
  }

  // PP user cannot request CMS-only subject ESS
  const invalidSubjectForPP = await api('/simulado/personalizado?materias=ESS', { token });
  assert.equal(invalidSubjectForPP.status, 400);

  for (const badAlt of [4, -1, '1', null, undefined]) {
    const invalidAlt = await api('/questoes/MET-01/responder', {
      method: 'POST',
      token,
      body: { alternativa: badAlt },
    });
    assert.equal(invalidAlt.status, 400, `Expected 400 for alternativa=${JSON.stringify(badAlt)}`);
  }

  const notFound = await api('/questoes/NOPE-99/responder', {
    method: 'POST',
    token,
    body: { alternativa: 0 },
  });
  assert.equal(notFound.status, 404);

  const right = await api('/questoes/MET-01/responder', {
    method: 'POST',
    token,
    body: { alternativa: 1 },
  });
  assert.equal(right.status, 200);
  assert.equal(right.body.correta, true);
  assert.equal(right.body.indice_correta, 1);
  assert.ok(typeof right.body.comentario === 'string' && right.body.comentario.length > 0);

  const wrong = await api('/questoes/MET-01/responder', {
    method: 'POST',
    token,
    body: { alternativa: 0 },
  });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.correta, false);
  assert.equal(wrong.body.indice_correta, 1);
});

test('POST /simulado/corrigir enforces nivelamento integrity and counts blank personalizado answers as wrong', async (t) => {
  const { api, pool } = await startServer(t);
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Cadete', email: 'cadete@anac.br', senha: 'Senha123', carreira: 'PP', aceite_privacidade: true },
  });
  pool.state.usuarios[0].acesso_ate = new Date(Date.now() + 30 * 86400000);
  const token = reg.body.token;
  const all30 = getBalancedPP30(pool);
  const all30Codes = all30.map((q) => q.codigo);

  const emptyCustom = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: { tipo: 'personalizado', questoes: [], respostas: {} },
  });
  assert.equal(emptyCustom.status, 400);

  const shortNiv = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: {
      tipo: 'nivelamento',
      questoes: all30Codes.slice(0, 29),
      respostas: buildAll30Answers(all30.slice(0, 29)),
    },
  });
  assert.equal(shortNiv.status, 400);

  const partialAnswers = buildAll30Answers(all30);
  delete partialAnswers[all30Codes[29]];
  const partialNiv = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: { tipo: 'nivelamento', questoes: all30Codes, respostas: partialAnswers },
  });
  assert.equal(partialNiv.status, 400);

  const forgedCodes = [...all30Codes.slice(0, 29), 'FAKE-99'];
  const forgedNiv = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: {
      tipo: 'nivelamento',
      questoes: forgedCodes,
      respostas: { ...buildAll30Answers(all30.slice(0, 29)), 'FAKE-99': 0 },
    },
  });
  assert.equal(forgedNiv.status, 400);

  const stillLocked = await api('/auth/me', { token });
  assert.equal(stillLocked.body.user.nivelamento_concluido, false);
  assert.equal(pool.state.tentativas.length, 0);

  const nivAnswers = buildAll30Answers(all30, {
    'MET-01': (all30[0].indice_correta + 1) % 4,
    'MET-02': (all30[1].indice_correta + 1) % 4,
    'NAV-01': (all30[6].indice_correta + 1) % 4,
    'NAV-02': (all30[7].indice_correta + 1) % 4,
    'RPA-01': (all30[12].indice_correta + 1) % 4,
    'CT-01': (all30[18].indice_correta + 1) % 4,
  });
  const okNiv = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: { tipo: 'nivelamento', questoes: all30Codes, respostas: nivAnswers },
  });
  assert.equal(okNiv.status, 200);
  assert.equal(okNiv.body.tipo, 'nivelamento');
  assert.equal(okNiv.body.carreira, 'PP');
  assert.equal(okNiv.body.total_questoes, 30);
  assert.equal(okNiv.body.total_acertos, 24);
  assert.equal(okNiv.body.percentual, 80);
  assert.equal(okNiv.body.nivelamento_concluido, true);
  assert.ok(okNiv.body.tentativaId);
  assert.equal(okNiv.body.porMateria.MET.acertos, 4);
  assert.equal(okNiv.body.porMateria.MET.total, 6);
  assert.equal(okNiv.body.porMateria.MET.percentual, 67);

  const unlocked = await api('/auth/me', { token });
  assert.equal(unlocked.body.user.nivelamento_concluido, true);

  const customRes = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: {
      tipo: 'personalizado',
      questoes: ['MET-01', 'MET-01', 'MET-02', 'MET-04', 'NAV-01'],
      respostas: {
        'MET-01': 1,
        'MET-02': 0,
        'MET-04': null,
      },
    },
  });
  assert.equal(customRes.status, 200);
  assert.equal(customRes.body.total_questoes, 4);
  assert.equal(customRes.body.total_acertos, 1);
  assert.equal(customRes.body.percentual, 25);
});

test('GET /metricas scopes porMateria by career, keeps unified historico, and caps at 10', async (t) => {
  const { api, pool } = await startServer(t);

  const userAReg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Piloto A', email: 'a@anac.br', senha: 'Senha123', carreira: 'PP', aceite_privacidade: true },
  });
  pool.state.usuarios[0].acesso_ate = new Date(Date.now() + 30 * 86400000);
  const tokenA = userAReg.body.token;

  const userBReg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Comissario B', email: 'b@anac.br', senha: 'Senha123', carreira: 'CMS', aceite_privacidade: true },
  });
  pool.state.usuarios[1].acesso_ate = new Date(Date.now() + 30 * 86400000);
  const tokenB = userBReg.body.token;

  const emptyMetrics = await api('/metricas', { token: tokenA });
  assert.equal(emptyMetrics.status, 200);
  assert.equal(emptyMetrics.body.resumo.totalSimulados, 0);
  assert.equal(emptyMetrics.body.resumo.totalMaterias, 5);
  assert.equal(emptyMetrics.body.resumo.materiasAprovadas, 0);
  assert.equal(emptyMetrics.body.resumo.materiaCritica, null);

  // CMS has 4 subjects
  const emptyCmsMetrics = await api('/metricas', { token: tokenB });
  assert.equal(emptyCmsMetrics.status, 200);
  assert.equal(emptyCmsMetrics.body.resumo.totalMaterias, 4);
  assert.deepEqual(Object.keys(emptyCmsMetrics.body.porMateria), ['ESS', 'LEGA', 'PSS', 'CGA']);

  const all30 = getBalancedPP30(pool);
  const all30Codes = all30.map((q) => q.codigo);

  const wrongFirst = (list, count) => {
    const out = {};
    for (let i = 0; i < count; i++) out[list[i].codigo] = (list[i].indice_correta + 1) % 4;
    return out;
  };
  const nivA = buildAll30Answers(all30, {
    ...wrongFirst(all30.filter((q) => q.materia_sigla === 'MET'), 5),
    ...wrongFirst(all30.filter((q) => q.materia_sigla === 'NAV'), 4),
    ...wrongFirst(all30.filter((q) => q.materia_sigla === 'RPA'), 1),
    ...wrongFirst(all30.filter((q) => q.materia_sigla === 'TSV'), 1),
  });
  await api('/simulado/corrigir', {
    method: 'POST',
    token: tokenA,
    body: { tipo: 'nivelamento', questoes: all30Codes, respostas: nivA },
  });

  const met6 = all30.filter((q) => q.materia_sigla === 'MET');
  const rpa4 = all30.filter((q) => q.materia_sigla === 'RPA').slice(0, 4);
  const customA2 = buildAll30Answers([...met6, ...rpa4], {
    ...wrongFirst(rpa4, 2),
  });
  await api('/simulado/corrigir', {
    method: 'POST',
    token: tokenA,
    body: {
      tipo: 'personalizado',
      questoes: [...met6, ...rpa4].map((q) => q.codigo),
      respostas: customA2,
    },
  });

  const metricsA = await api('/metricas', { token: tokenA });
  assert.equal(metricsA.status, 200);
  assert.equal(metricsA.body.resumo.totalSimulados, 2);
  assert.equal(metricsA.body.porMateria.MET.ultimoPercentual, 100);
  assert.equal(metricsA.body.porMateria.MET.mediaAcumulada, 58);
  assert.equal(metricsA.body.porMateria.RPA.ultimoPercentual, 50);
  assert.equal(metricsA.body.porMateria.RPA.mediaAcumulada, 70);
  assert.equal(metricsA.body.resumo.materiasAprovadas, 3);
  assert.equal(metricsA.body.resumo.materiaCritica.sigla, 'NAV');
  assert.deepEqual(metricsA.body.pontosFracos.map((p) => p.sigla), ['NAV', 'RPA']);

  for (let i = 0; i < 10; i++) {
    await api('/simulado/corrigir', {
      method: 'POST',
      token: tokenA,
      body: {
        tipo: 'personalizado',
        questoes: ['CT-01'],
        respostas: { 'CT-01': 1 },
      },
    });
  }

  const capped = await api('/metricas', { token: tokenA });
  assert.equal(capped.body.resumo.totalSimulados, 12);
  assert.equal(capped.body.historico.length, 10);
});

test('authLimiter limits /auth/login and /auth/register to 20 requests per 15 min window', async (t) => {
  const { api } = await startServer(t);

  for (let i = 0; i < 20; i++) {
    const res = await api('/auth/login', {
      method: 'POST',
      body: { email: 'rate@anac.br', senha: 'WrongPassword', carreira: 'PP' },
    });
    assert.equal(res.status, 401);
  }

  const limited = await api('/auth/login', {
    method: 'POST',
    body: { email: 'rate@anac.br', senha: 'WrongPassword', carreira: 'PP' },
  });
  assert.equal(limited.status, 429);
});

test('LGPD Art. 18 rights: profile rectification, password change, export, server-side logout, and account deletion', async (t) => {
  const { api, pool } = await startServer(t);

  const reg = await api('/auth/register', {
    method: 'POST',
    body: {
      nome: 'Piloto LGPD',
      email: 'lgpd@anac.br',
      senha: 'SenhaInicial123',
      carreira: 'PP',
      aceite_privacidade: true,
    },
  });
  assert.equal(reg.status, 201);
  pool.state.usuarios[0].acesso_ate = new Date(Date.now() + 30 * 86400000);
  let token = reg.body.token;

  await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: { tipo: 'personalizado', questoes: ['MET-01'], respostas: { 'MET-01': 1 } },
  });

  const patchName = await api('/auth/me', {
    method: 'PATCH',
    token,
    body: { nome: 'Comandante LGPD' },
  });
  assert.equal(patchName.status, 200);
  assert.equal(patchName.body.user.nome, 'Comandante LGPD');

  const patchEmailNoPass = await api('/auth/me', {
    method: 'PATCH',
    token,
    body: { email: 'novo@anac.br' },
  });
  assert.equal(patchEmailNoPass.status, 400);

  const patchEmailOk = await api('/auth/me', {
    method: 'PATCH',
    token,
    body: { email: 'novo@anac.br', senha_atual: 'SenhaInicial123' },
  });
  assert.equal(patchEmailOk.status, 200);
  assert.equal(patchEmailOk.body.user.email, 'novo@anac.br');

  const oldToken = token;
  const passChange = await api('/auth/password', {
    method: 'PATCH',
    token,
    body: { senha_atual: 'SenhaInicial123', nova_senha: 'NovaSenhaForte99' },
  });
  assert.equal(passChange.status, 200);
  assert.ok(passChange.body.token);
  token = passChange.body.token;

  const oldTokenRejected = await api('/auth/me', { token: oldToken });
  assert.equal(oldTokenRejected.status, 401);

  const exp = await api('/auth/me/export', { token });
  assert.equal(exp.status, 200);
  assert.match(exp.headers.get('content-disposition') || '', /aerobanca-meus-dados\.json/);
  assert.equal(exp.body.titular.email, 'novo@anac.br');
  assert.equal('senha_hash' in exp.body.titular, false);
  assert.equal(exp.body.tentativas_simulado.length, 1);

  const logoutRes = await api('/auth/logout', { method: 'POST', token });
  assert.equal(logoutRes.status, 200);
  const afterLogout = await api('/auth/me', { token });
  assert.equal(afterLogout.status, 401);

  const relogin = await api('/auth/login', {
    method: 'POST',
    body: { email: 'novo@anac.br', senha: 'NovaSenhaForte99', carreira: 'PP' },
  });
  assert.equal(relogin.status, 200);
  token = relogin.body.token;

  const delWrongPass = await api('/auth/me', {
    method: 'DELETE',
    token,
    body: { senha: 'Errada' },
  });
  assert.equal(delWrongPass.status, 401);

  const delOk = await api('/auth/me', {
    method: 'DELETE',
    token,
    body: { senha: 'NovaSenhaForte99' },
  });
  assert.equal(delOk.status, 200);
  assert.equal(pool.state.usuarios.length, 0);
  assert.equal(pool.state.tentativas.length, 0);
  assert.equal(pool.state.auditLogs.some((l) => l.acao === 'conta_excluida'), true);

  const afterDel = await api('/auth/me', { token });
  assert.equal(afterDel.status, 401);
});

test('POST /simulado/corrigir returns ordered gabaritoErros with user choices, blank nulls, and commentary', async (t) => {
  const { api, pool } = await startServer(t);
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Gabarito Tester', email: 'gabarito@anac.br', senha: 'Senha123', carreira: 'PP', aceite_privacidade: true },
  });
  assert.equal(reg.status, 201);
  pool.state.usuarios[0].acesso_ate = new Date(Date.now() + 30 * 86400000);
  const token = reg.body.token;

  const resWithErrors = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: {
      tipo: 'personalizado',
      questoes: ['NAV-01', 'MET-01', 'MET-04', 'RPA-01'],
      respostas: {
        'NAV-01': 0,
        'MET-01': 1,
        'MET-04': null,
      },
    },
  });

  assert.equal(resWithErrors.status, 200);
  assert.equal(resWithErrors.body.total_questoes, 4);
  assert.equal(resWithErrors.body.total_acertos, 1);
  assert.equal(Array.isArray(resWithErrors.body.gabaritoErros), true);
  assert.equal(resWithErrors.body.gabaritoErros.length, 3);

  assert.deepEqual(
    resWithErrors.body.gabaritoErros.map((e) => ({ numero: e.numero, id: e.id, chosen: e.chosen, correct: e.correct })),
    [
      { numero: 1, id: 'NAV-01', chosen: 0, correct: 1 },
      { numero: 3, id: 'MET-04', chosen: null, correct: 0 },
      { numero: 4, id: 'RPA-01', chosen: null, correct: 1 },
    ]
  );

  for (const errItem of resWithErrors.body.gabaritoErros) {
    assert.ok(['MET', 'NAV', 'RPA', 'CT', 'TSV'].includes(errItem.subject));
    assert.equal(typeof errItem.topic, 'string');
    assert.equal(typeof errItem.stem, 'string');
    assert.ok(errItem.stem.length > 0);
    assert.equal(Array.isArray(errItem.options), true);
    assert.equal(errItem.options.length, 4);
    assert.equal(typeof errItem.explanation, 'string');
    assert.ok(errItem.explanation.length > 0);
    assert.notEqual(errItem.id, 'MET-01');
  }

  const resPerfect = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: {
      tipo: 'personalizado',
      questoes: ['MET-01', 'MET-04', 'NAV-01'],
      respostas: {
        'MET-01': 1,
        'MET-04': 0,
        'NAV-01': 1,
      },
    },
  });

  assert.equal(resPerfect.status, 200);
  assert.equal(resPerfect.body.total_acertos, 3);
  assert.equal(resPerfect.body.percentual, 100);
  assert.deepEqual(resPerfect.body.gabaritoErros, []);
});

test('monthly access gating: allows leveling exam and metrics without payment, blocks paid routes with 402 until active', async (t) => {
  const { api, pool } = await startServer(t);

  const reg = await api('/auth/register', {
    method: 'POST',
    body: { nome: 'Aluno Novo', email: 'novo@aerobanca.test', senha: 'password123', carreira: 'PP', aceite_privacidade: true },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.equal(reg.body.user.acesso_ativo, false);
  assert.equal(reg.body.user.dias_restantes, null);
  const token = reg.body.token;

  // Unpaid user can still fetch leveling exam, submit leveling exam, and view metrics
  const sim = await api('/simulado?carreira=PP');
  assert.equal(sim.status, 200);
  assert.equal(sim.body.length, 30);

  const levelingAnswers = {};
  for (const q of sim.body) levelingAnswers[q.id] = 0;
  const corrLeveling = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: {
      tipo: 'nivelamento',
      questoes: sim.body.map((q) => q.id),
      respostas: levelingAnswers,
    },
  });
  assert.equal(corrLeveling.status, 200);

  const metrics = await api('/metricas', { token });
  assert.equal(metrics.status, 200);

  // Unpaid user is blocked on paid routes with HTTP 402
  const blockedQuestoes = await api('/questoes?materia=MET', { token });
  assert.equal(blockedQuestoes.status, 402);
  assert.equal(blockedQuestoes.body.codigo, 'PAGAMENTO_PENDENTE_OU_EXPIRADO');
  assert.equal(blockedQuestoes.body.erro, 'Espere seu pagamento ser validado em até 24 horas.');
  assert.equal(blockedQuestoes.body.valor_mensal, '16,90');

  const blockedCustom = await api('/simulado/personalizado?materias=MET&quantidade=5', { token });
  assert.equal(blockedCustom.status, 402);

  const blockedAnswer = await api('/questoes/MET-01/responder', {
    method: 'POST',
    token,
    body: { alternativa: 1 },
  });
  assert.equal(blockedAnswer.status, 402);

  const blockedCustomGrade = await api('/simulado/corrigir', {
    method: 'POST',
    token,
    body: { tipo: 'personalizado', questoes: ['MET-01'], respostas: { 'MET-01': 1 } },
  });
  assert.equal(blockedCustomGrade.status, 402);

  // Simulate manual Railway activation for 5 days from now
  const userRow = pool.state.usuarios.find((u) => u.email === 'novo@aerobanca.test');
  userRow.pago_em = new Date(Date.now() - 25 * 86400000);
  userRow.acesso_ate = new Date(Date.now() + 5 * 86400000 - 1000);

  const meActive = await api('/auth/me', { token });
  assert.equal(meActive.status, 200);
  assert.equal(meActive.body.user.acesso_ativo, true);
  assert.equal(meActive.body.user.dias_restantes, 5);

  const allowedQuestoes = await api('/questoes?materia=MET', { token });
  assert.equal(allowedQuestoes.status, 200);
  const allowedCustom = await api('/simulado/personalizado?materias=MET&quantidade=5', { token });
  assert.equal(allowedCustom.status, 200);

  // Simulate expired access in the past
  userRow.acesso_ate = new Date(Date.now() - 60000);
  const meExpired = await api('/auth/me', { token });
  assert.equal(meExpired.status, 200);
  assert.equal(meExpired.body.user.acesso_ativo, false);
  assert.equal(meExpired.body.user.dias_restantes, 0);

  const expiredCustom = await api('/simulado/personalizado?materias=MET&quantidade=5', { token });
  assert.equal(expiredCustom.status, 402);
});
