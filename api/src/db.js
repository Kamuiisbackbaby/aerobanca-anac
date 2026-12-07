const { Pool } = require("pg");
const { CARREIRAS, MATERIAS } = require("./data/catalog");
const { loadQuestionBank, computeQuestionHash } = require("./data/questions");

// O Railway injeta DATABASE_URL automaticamente quando você referencia o Postgres.
// Dentro do Railway a conexão é interna (sem SSL); localmente ou via URL pública exige SSL validado.
const dbUrl = process.env.DATABASE_URL || "";
const isInternal = dbUrl.includes(".railway.internal");
const isLocalDb = (dbUrl.includes("127.0.0.1") || dbUrl.includes("localhost")) && process.env.DATABASE_SSL !== "true";
const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false";
const sslConfig =
  dbUrl && !isInternal && !isLocalDb
    ? {
        rejectUnauthorized,
        ...(process.env.DATABASE_SSL_CA ? { ca: process.env.DATABASE_SSL_CA } : {}),
      }
    : false;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: sslConfig,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS carreiras (
  sigla     VARCHAR(10) PRIMARY KEY,
  nome      VARCHAR(100) NOT NULL,
  subtitulo VARCHAR(140) NOT NULL DEFAULT '',
  grupo     VARCHAR(60) NOT NULL DEFAULT '',
  ordem     SMALLINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS materias (
  sigla     VARCHAR(10) PRIMARY KEY,
  nome      VARCHAR(100) NOT NULL,
  descricao TEXT NOT NULL DEFAULT '',
  ordem     SMALLINT NOT NULL DEFAULT 0,
  ativa     BOOLEAN NOT NULL DEFAULT TRUE
);
ALTER TABLE materias ALTER COLUMN sigla TYPE VARCHAR(10);
ALTER TABLE materias ADD COLUMN IF NOT EXISTS descricao TEXT NOT NULL DEFAULT '';
ALTER TABLE materias ADD COLUMN IF NOT EXISTS ordem SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE materias ADD COLUMN IF NOT EXISTS ativa BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE IF NOT EXISTS carreira_materias (
  carreira_sigla VARCHAR(10) NOT NULL REFERENCES carreiras(sigla) ON DELETE CASCADE,
  materia_sigla  VARCHAR(10) NOT NULL REFERENCES materias(sigla) ON DELETE CASCADE,
  ordem          SMALLINT NOT NULL DEFAULT 0,
  PRIMARY KEY (carreira_sigla, materia_sigla)
);
CREATE TABLE IF NOT EXISTS importacoes_lote (
  id                SERIAL PRIMARY KEY,
  nome_arquivo      VARCHAR(180),
  formato           VARCHAR(10) NOT NULL DEFAULT 'json',
  modo              VARCHAR(10) NOT NULL DEFAULT 'skip',
  total_recebidas   INTEGER NOT NULL DEFAULT 0,
  total_inseridas   INTEGER NOT NULL DEFAULT 0,
  total_atualizadas INTEGER NOT NULL DEFAULT 0,
  total_ignoradas   INTEGER NOT NULL DEFAULT 0,
  total_erros       INTEGER NOT NULL DEFAULT 0,
  criado_em         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE SEQUENCE IF NOT EXISTS seq_questoes_codigo START WITH 1000;
CREATE TABLE IF NOT EXISTS questoes (
  id                   SERIAL PRIMARY KEY,
  codigo               VARCHAR(40) UNIQUE NOT NULL,
  materia_sigla        VARCHAR(10) NOT NULL REFERENCES materias(sigla),
  subtopico            VARCHAR(120) NOT NULL,
  dificuldade          VARCHAR(30) NOT NULL DEFAULT 'Banca ANAC',
  enunciado            TEXT NOT NULL,
  alternativas         JSONB NOT NULL,
  indice_correta       SMALLINT NOT NULL CHECK (indice_correta BETWEEN 0 AND 3),
  comentario           TEXT,
  referencia_normativa VARCHAR(200) NOT NULL DEFAULT '',
  origem               VARCHAR(30) NOT NULL DEFAULT 'autoral',
  status               VARCHAR(20) NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'revisao', 'arquivada')),
  hash_conteudo        CHAR(64),
  importacao_id        INTEGER REFERENCES importacoes_lote(id) ON DELETE SET NULL,
  criado_em            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE questoes ALTER COLUMN codigo TYPE VARCHAR(40);
ALTER TABLE questoes ALTER COLUMN materia_sigla TYPE VARCHAR(10);
ALTER TABLE questoes ADD COLUMN IF NOT EXISTS referencia_normativa VARCHAR(200) NOT NULL DEFAULT '';
ALTER TABLE questoes ADD COLUMN IF NOT EXISTS origem VARCHAR(30) NOT NULL DEFAULT 'autoral';
ALTER TABLE questoes ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ativa';
ALTER TABLE questoes ADD COLUMN IF NOT EXISTS hash_conteudo CHAR(64);
ALTER TABLE questoes ADD COLUMN IF NOT EXISTS importacao_id INTEGER REFERENCES importacoes_lote(id) ON DELETE SET NULL;
ALTER TABLE questoes ADD COLUMN IF NOT EXISTS atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_questoes_materia ON questoes(materia_sigla);
CREATE INDEX IF NOT EXISTS idx_questoes_ativas_materia ON questoes(materia_sigla) WHERE status = 'ativa';
CREATE UNIQUE INDEX IF NOT EXISTS uq_questoes_hash_conteudo ON questoes(hash_conteudo) WHERE hash_conteudo IS NOT NULL;
CREATE TABLE IF NOT EXISTS questao_carreiras (
  questao_id     INTEGER NOT NULL REFERENCES questoes(id) ON DELETE CASCADE,
  carreira_sigla VARCHAR(10) NOT NULL REFERENCES carreiras(sigla) ON DELETE CASCADE,
  PRIMARY KEY (questao_id, carreira_sigla)
);
CREATE INDEX IF NOT EXISTS idx_questao_carreiras_carreira ON questao_carreiras(carreira_sigla, questao_id);
CREATE TABLE IF NOT EXISTS usuarios (
  id                    SERIAL PRIMARY KEY,
  nome                  VARCHAR(120) NOT NULL,
  email                 VARCHAR(180) UNIQUE NOT NULL,
  senha_hash            TEXT NOT NULL,
  carreira              VARCHAR(10) NOT NULL CHECK (carreira IN ('PP', 'PC', 'IFR', 'PLA', 'INV', 'CMS', 'MMA', 'DOV')),
  nivelamento_concluido BOOLEAN NOT NULL DEFAULT FALSE,
  token_version         INTEGER NOT NULL DEFAULT 1,
  privacidade_aceita_em TIMESTAMPTZ,
  privacidade_versao    VARCHAR(20),
  pago_em               TIMESTAMPTZ,
  acesso_ate            TIMESTAMPTZ,
  ultimo_acesso_em      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  criado_em             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS privacidade_aceita_em TIMESTAMPTZ;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS privacidade_versao VARCHAR(20);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS pago_em TIMESTAMPTZ;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS acesso_ate TIMESTAMPTZ;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS ultimo_acesso_em TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_carreira_check;
ALTER TABLE usuarios ADD CONSTRAINT usuarios_carreira_check CHECK (carreira IN ('PP', 'PC', 'IFR', 'PLA', 'INV', 'CMS', 'MMA', 'DOV'));
CREATE OR REPLACE FUNCTION fn_usuarios_calcula_acesso_ate()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.pago_em IS NOT NULL THEN
    IF TG_OP = 'INSERT' AND NEW.acesso_ate IS NULL THEN
      NEW.acesso_ate := NEW.pago_em + INTERVAL '30 days';
    ELSIF TG_OP = 'UPDATE'
      AND NEW.pago_em IS DISTINCT FROM OLD.pago_em
      AND NEW.acesso_ate IS NOT DISTINCT FROM OLD.acesso_ate THEN
      NEW.acesso_ate := NEW.pago_em + INTERVAL '30 days';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_usuarios_calcula_acesso_ate ON usuarios;
CREATE TRIGGER trg_usuarios_calcula_acesso_ate
  BEFORE INSERT OR UPDATE ON usuarios
  FOR EACH ROW
  EXECUTE FUNCTION fn_usuarios_calcula_acesso_ate();
CREATE TABLE IF NOT EXISTS tentativas_simulado (
  id                SERIAL PRIMARY KEY,
  usuario_id        INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tipo              VARCHAR(20) NOT NULL CHECK (tipo IN ('nivelamento', 'personalizado')),
  carreira          VARCHAR(10) NOT NULL CHECK (carreira IN ('PP', 'PC', 'IFR', 'PLA', 'INV', 'CMS', 'MMA', 'DOV')),
  total_questoes    INTEGER NOT NULL CHECK (total_questoes > 0),
  total_acertos     INTEGER NOT NULL CHECK (total_acertos >= 0),
  percentual        INTEGER NOT NULL CHECK (percentual BETWEEN 0 AND 100),
  detalhes_materias JSONB NOT NULL,
  criado_em         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE tentativas_simulado DROP CONSTRAINT IF EXISTS tentativas_simulado_carreira_check;
ALTER TABLE tentativas_simulado ADD CONSTRAINT tentativas_simulado_carreira_check CHECK (carreira IN ('PP', 'PC', 'IFR', 'PLA', 'INV', 'CMS', 'MMA', 'DOV'));
CREATE INDEX IF NOT EXISTS idx_tentativas_usuario_data ON tentativas_simulado(usuario_id, criado_em DESC);
CREATE TABLE IF NOT EXISTS audit_logs (
  id          SERIAL PRIMARY KEY,
  usuario_id  INTEGER,
  ator        VARCHAR(20) NOT NULL CHECK (ator IN ('usuario', 'admin', 'sistema')),
  acao        VARCHAR(60) NOT NULL,
  detalhes    JSONB,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_usuario_data ON audit_logs(usuario_id, criado_em DESC);
`;

async function seedCatalog(targetPool) {
  for (const c of CARREIRAS) {
    await targetPool.query(
      `INSERT INTO carreiras (sigla, nome, subtitulo, grupo, ordem)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (sigla) DO UPDATE
       SET nome = EXCLUDED.nome, subtitulo = EXCLUDED.subtitulo, grupo = EXCLUDED.grupo, ordem = EXCLUDED.ordem`,
      [c.sigla, c.nome, c.subtitulo, c.grupo, c.ordem]
    );
  }

  for (const m of MATERIAS) {
    await targetPool.query(
      `INSERT INTO materias (sigla, nome, descricao, ordem, ativa)
       VALUES ($1, $2, $3, $4, TRUE)
       ON CONFLICT (sigla) DO UPDATE
       SET nome = EXCLUDED.nome, descricao = EXCLUDED.descricao, ordem = EXCLUDED.ordem, ativa = TRUE`,
      [m.sigla, m.nome, m.descricao, m.ordem]
    );
  }

  for (const c of CARREIRAS) {
    for (let idx = 0; idx < c.materias.length; idx++) {
      await targetPool.query(
        `INSERT INTO carreira_materias (carreira_sigla, materia_sigla, ordem)
         VALUES ($1, $2, $3)
         ON CONFLICT (carreira_sigla, materia_sigla) DO UPDATE SET ordem = EXCLUDED.ordem`,
        [c.sigla, c.materias[idx], idx + 1]
      );
    }
  }
}

async function backfillQuestionHashes(targetPool) {
  const { rows } = await targetPool.query(
    "SELECT id, materia_sigla, enunciado, alternativas FROM questoes WHERE hash_conteudo IS NULL"
  );
  for (const row of rows) {
    const hash = computeQuestionHash({
      subject: row.materia_sigla,
      stem: row.enunciado,
      options: Array.isArray(row.alternativas) ? row.alternativas : [],
    });
    try {
      await targetPool.query("UPDATE questoes SET hash_conteudo = $1 WHERE id = $2", [hash, row.id]);
    } catch (e) {
      if (!e || e.code !== "23505") throw e;
    }
  }
}

async function seedQuestionsBank(targetPool) {
  const bank = loadQuestionBank();
  const CHUNK_SIZE = 100;

  for (let i = 0; i < bank.length; i += CHUNK_SIZE) {
    const chunk = bank.slice(i, i + CHUNK_SIZE);
    const values = [];
    const params = [];
    chunk.forEach((q, idx) => {
      const base = idx * 11;
      values.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::jsonb, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`
      );
      params.push(
        q.id,
        q.subject,
        q.topic,
        q.difficulty,
        q.stem,
        JSON.stringify(q.options),
        q.correct,
        q.explanation,
        q.referencia_normativa,
        q.origem,
        q.hash_conteudo
      );
    });

    await targetPool.query(
      `INSERT INTO questoes (codigo, materia_sigla, subtopico, dificuldade, enunciado, alternativas, indice_correta, comentario, referencia_normativa, origem, hash_conteudo)
       VALUES ${values.join(", ")}
       ON CONFLICT DO NOTHING`,
      params
    );

    const updateValues = chunk.map((_, idx) => {
      const base = idx * 11;
      return `($${base + 1}::text, $${base + 2}::text, $${base + 3}::text, $${base + 4}::text, $${base + 5}::text, $${base + 6}::jsonb, $${base + 7}::smallint, $${base + 8}::text, $${base + 9}::text, $${base + 10}::text, $${base + 11}::text)`;
    });

    await targetPool.query(
      `UPDATE questoes AS q
       SET materia_sigla = v.materia_sigla,
           subtopico = v.subtopico,
           dificuldade = v.dificuldade,
           enunciado = v.enunciado,
           alternativas = v.alternativas,
           indice_correta = v.indice_correta,
           comentario = v.comentario,
           referencia_normativa = v.referencia_normativa,
           hash_conteudo = v.hash_conteudo,
           atualizado_em = NOW()
       FROM (VALUES ${updateValues.join(", ")}) AS v(codigo, materia_sigla, subtopico, dificuldade, enunciado, alternativas, indice_correta, comentario, referencia_normativa, origem, hash_conteudo)
       WHERE q.codigo = v.codigo
         AND q.origem = 'autoral'
         AND q.hash_conteudo IS DISTINCT FROM v.hash_conteudo
         AND NOT EXISTS (
           SELECT 1 FROM questoes q2 WHERE q2.hash_conteudo = v.hash_conteudo AND q2.id <> q.id
         )`,
      params
    );
  }

  const pairs = [];
  for (const q of bank) {
    for (const carreira of q.carreiras) {
      pairs.push([q.id, carreira]);
    }
  }

  const PAIR_CHUNK = 200;
  for (let i = 0; i < pairs.length; i += PAIR_CHUNK) {
    const chunk = pairs.slice(i, i + PAIR_CHUNK);
    const values = [];
    const params = [];
    chunk.forEach(([codigo, carreira], idx) => {
      const base = idx * 2;
      values.push(`($${base + 1}::text, $${base + 2}::text)`);
      params.push(codigo, carreira);
    });
    await targetPool.query(
      `INSERT INTO questao_carreiras (questao_id, carreira_sigla)
       SELECT q.id, v.carreira_sigla
       FROM (VALUES ${values.join(", ")}) AS v(codigo, carreira_sigla)
       JOIN questoes q ON q.codigo = v.codigo
       ON CONFLICT (questao_id, carreira_sigla) DO NOTHING`,
      params
    );
  }

  // Fallback para eventuais questões legadas sem vínculo em questao_carreiras
  await targetPool.query(
    `INSERT INTO questao_carreiras (questao_id, carreira_sigla)
     SELECT q.id, cm.carreira_sigla
     FROM questoes q
     JOIN carreira_materias cm ON cm.materia_sigla = q.materia_sigla
     WHERE NOT EXISTS (SELECT 1 FROM questao_carreiras qc WHERE qc.questao_id = q.id)
     ON CONFLICT (questao_id, carreira_sigla) DO NOTHING`
  );

  await backfillQuestionHashes(targetPool);
  return bank.length;
}

// Cria/atualiza o schema, catálogo e carrega de forma idempotente as questões autorais e seus vínculos por carreira.
async function init(targetPool = pool) {
  await targetPool.query(SCHEMA);
  await seedCatalog(targetPool);
  const seededCount = await seedQuestionsBank(targetPool);
  console.log(`Banco sincronizado: ${CARREIRAS.length} carreiras, ${MATERIAS.length} matérias, ${seededCount} questões no catálogo base.`);
}

module.exports = { pool, init, SCHEMA, seedCatalog, seedQuestionsBank };
