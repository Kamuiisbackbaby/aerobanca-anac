// api/tests/question-bank.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { CARREIRAS, MATERIAS, VALID_CAREERS, VALID_SUBJECTS, getRecommendedTimeMinutes } = require('../src/data/catalog');
const { loadQuestionBank } = require('../src/data/questions');

test('catalog defines all 8 ANAC careers, exam rules, and 15 subjects coherently', () => {
  assert.deepEqual(VALID_CAREERS, ['PP', 'PC', 'IFR', 'PLA', 'INV', 'CMS', 'MMA', 'DOV']);
  assert.equal(CARREIRAS.length, 8);
  assert.equal(MATERIAS.length, 15);
  for (const carreira of CARREIRAS) {
    assert.ok(Array.isArray(carreira.materias) && carreira.materias.length >= 3, `${carreira.sigla} must have >= 3 subjects`);
    for (const sigla of carreira.materias) {
      assert.equal(VALID_SUBJECTS.includes(sigla), true, `Unknown subject ${sigla} in career ${carreira.sigla}`);
    }
    const ex = carreira.exame;
    assert.ok(ex && typeof ex === 'object', `${carreira.sigla} must define exame rules`);
    assert.ok(ex.minQuestoes >= 1 && ex.minQuestoes <= ex.padraoQuestoes && ex.padraoQuestoes <= ex.maxQuestoes);
    assert.ok(ex.minTempoMin >= 1 && ex.minTempoMin <= ex.nivelamentoTempoMin && ex.nivelamentoTempoMin <= ex.maxTempoMin);
    assert.ok(ex.nivelamentoQuestoes >= ex.minQuestoes && ex.nivelamentoQuestoes <= 30);
    assert.ok(Array.isArray(ex.presetsQuestoes) && ex.presetsQuestoes.length >= 3);
    const rec = getRecommendedTimeMinutes(carreira.sigla, ex.maxQuestoes);
    assert.equal(rec, ex.maxTempoMin);
  }
});

test('question bank has at least 500 unique original authorial questions across all 15 subjects and 8 careers', () => {
  const bank = loadQuestionBank();
  assert.ok(bank.length >= 500, `Expected at least 500 questions, got ${bank.length}`);

  const ids = new Set();
  const hashes = new Set();
  const subjectCounts = new Map(VALID_SUBJECTS.map((s) => [s, 0]));
  const careerCounts = new Map(VALID_CAREERS.map((c) => [c, 0]));

  for (const q of bank) {
    assert.ok(q.id && typeof q.id === 'string', 'Every question needs a string id');
    assert.equal(ids.has(q.id), false, `Duplicate question id: ${q.id}`);
    ids.add(q.id);

    assert.equal(VALID_SUBJECTS.includes(q.subject), true, `Invalid subject in ${q.id}: ${q.subject}`);
    subjectCounts.set(q.subject, (subjectCounts.get(q.subject) || 0) + 1);

    assert.ok(Array.isArray(q.carreiras) && q.carreiras.length > 0, `${q.id} must link at least one career`);
    for (const c of q.carreiras) {
      assert.equal(VALID_CAREERS.includes(c), true, `Invalid career ${c} in ${q.id}`);
      careerCounts.set(c, (careerCounts.get(c) || 0) + 1);
    }

    assert.ok(q.topic.trim().length > 0 && q.topic.length <= 120, `${q.id} invalid topic`);
    assert.ok(q.stem.trim().length > 10 && q.stem.length <= 2000, `${q.id} invalid stem`);
    assert.ok(Array.isArray(q.options) && q.options.length === 4, `${q.id} must have 4 options`);

    const normalizedOpts = q.options.map((o) => String(o).trim().toLowerCase());
    for (const opt of normalizedOpts) {
      assert.ok(opt.length > 0, `${q.id} has empty option`);
    }
    assert.equal(new Set(normalizedOpts).size, 4, `${q.id} has duplicate options`);

    assert.equal(Number.isInteger(q.correct) && q.correct >= 0 && q.correct <= 3, true, `${q.id} invalid correct index`);
    assert.ok(q.explanation.trim().length > 10, `${q.id} must have explanation`);
    assert.ok(q.referencia_normativa.trim().length > 3, `${q.id} must cite normative reference`);
    assert.equal(q.origem, 'autoral', `${q.id} must be marked autoral`);

    assert.equal(hashes.has(q.hash_conteudo), false, `Duplicate content hash in ${q.id}`);
    hashes.add(q.hash_conteudo);

    const combinedText = [q.stem, ...q.options, q.explanation].join(' ');
    assert.equal(/Vamos ajustar|\bTODO\b|\bFIXME\b/.test(combinedText), false, `Draft note found in ${q.id}`);
  }

  for (const subject of VALID_SUBJECTS) {
    const count = subjectCounts.get(subject) || 0;
    assert.ok(count >= 30, `Subject ${subject} must have at least 30 questions, found ${count}`);
  }

  for (const carreira of CARREIRAS) {
    const count = careerCounts.get(carreira.sigla) || 0;
    assert.ok(
      count >= carreira.exame.maxQuestoes,
      `Career ${carreira.sigla} must have at least ${carreira.exame.maxQuestoes} accessible questions for full exam, found ${count}`
    );
  }
});
