// api/tests/db.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { SCHEMA, init } = require('../src/db');

test('SCHEMA defines multi-career tables, N:N sharing, import batches, and 8-career CHECK constraints', () => {
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS carreiras/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS materias/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS carreira_materias/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS importacoes_lote/i);
  assert.match(SCHEMA, /CREATE SEQUENCE IF NOT EXISTS seq_questoes_codigo/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS questoes/i);
  assert.match(SCHEMA, /CREATE UNIQUE INDEX IF NOT EXISTS uq_questoes_hash_conteudo/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS questao_carreiras/i);
  assert.match(SCHEMA, /CREATE INDEX IF NOT EXISTS idx_questao_carreiras_carreira/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS usuarios/i);
  assert.match(
    SCHEMA,
    /CHECK\s*\(carreira IN \('PP',\s*'PC',\s*'IFR',\s*'PLA',\s*'INV',\s*'CMS',\s*'MMA',\s*'DOV'\)\)/i
  );
  assert.match(SCHEMA, /ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_carreira_check/i);
  assert.match(SCHEMA, /token_version\s+INTEGER\s+NOT NULL\s+DEFAULT\s+1/i);
  assert.match(SCHEMA, /privacidade_aceita_em\s+TIMESTAMPTZ/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS tentativas_simulado/i);
  assert.match(SCHEMA, /ALTER TABLE tentativas_simulado DROP CONSTRAINT IF EXISTS tentativas_simulado_carreira_check/i);
  assert.match(SCHEMA, /CREATE TABLE IF NOT EXISTS audit_logs/i);
});

test('init runs SCHEMA and idempotently syncs 8 carreiras, 15 materias, >=500 questoes, and N:N links', async () => {
  const queries = [];
  const insertedQuestionCodes = new Set();
  const insertedCareerLinks = new Set();

  const mockPool = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (/^SELECT id, materia_sigla, enunciado, alternativas FROM questoes WHERE hash_conteudo IS NULL$/i.test(sql.trim())) {
        return { rows: [] };
      }
      if (/INSERT INTO questoes /i.test(sql)) {
        // 11 params per question row
        for (let i = 0; i < params.length; i += 11) {
          insertedQuestionCodes.add(params[i]);
        }
      }
      if (/INSERT INTO questao_carreiras /i.test(sql) && params.length > 0) {
        for (let i = 0; i < params.length; i += 2) {
          insertedCareerLinks.add(`${params[i]}::${params[i + 1]}`);
        }
      }
      return { rows: [] };
    },
  };

  await init(mockPool);

  assert.equal(queries[0].sql, SCHEMA);
  const careerUpserts = queries.filter((q) => q.sql.includes('INSERT INTO carreiras'));
  const materiaUpserts = queries.filter((q) => q.sql.includes('INSERT INTO materias'));
  assert.equal(careerUpserts.length, 8);
  assert.equal(materiaUpserts.length, 15);
  assert.ok(insertedQuestionCodes.size >= 500, `Expected >= 500 seeded questions, got ${insertedQuestionCodes.size}`);
  assert.ok(insertedCareerLinks.size > insertedQuestionCodes.size, 'Expected N:N career sharing links > question count');
});

test('SCHEMA defines pago_em, acesso_ate and trg_usuarios_calcula_acesso_ate on usuarios', () => {
  assert.match(SCHEMA, /ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS pago_em TIMESTAMPTZ/i);
  assert.match(SCHEMA, /ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS acesso_ate TIMESTAMPTZ/i);
  assert.match(SCHEMA, /CREATE OR REPLACE FUNCTION fn_usuarios_calcula_acesso_ate/i);
  assert.match(SCHEMA, /CREATE TRIGGER trg_usuarios_calcula_acesso_ate/i);
});
