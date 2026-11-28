const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { VALID_CAREERS, VALID_SUBJECTS, getDefaultCareersForSubject } = require("../catalog");

const QUESTIONS_DIR = __dirname;

function normalizeHashText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function computeQuestionHash({ subject, stem, options }) {
  const payload = [
    normalizeHashText(subject),
    normalizeHashText(stem),
    ...(Array.isArray(options) ? options.map(normalizeHashText) : []),
  ].join("|");
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

function loadQuestionBank() {
  const files = fs
    .readdirSync(QUESTIONS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const bank = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(QUESTIONS_DIR, file), "utf8");
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) {
      throw new Error(`Question bank file ${file} must export an array`);
    }
    for (const item of list) {
      const subject = String(item.subject || "").trim().toUpperCase();
      if (!VALID_SUBJECTS.includes(subject)) {
        throw new Error(`Invalid subject "${subject}" in ${file} (${item.id})`);
      }
      const rawCareers = Array.isArray(item.carreiras) && item.carreiras.length > 0
        ? item.carreiras
        : getDefaultCareersForSubject(subject);
      const carreiras = [...new Set(rawCareers.map((c) => String(c).trim().toUpperCase()).filter((c) => VALID_CAREERS.includes(c)))];

      const options = Array.isArray(item.options) ? item.options.map((o) => String(o)) : [];
      const hash_conteudo = computeQuestionHash({ subject, stem: item.stem, options });

      bank.push({
        id: String(item.id),
        subject,
        carreiras: carreiras.length > 0 ? carreiras : getDefaultCareersForSubject(subject),
        topic: String(item.topic || ""),
        difficulty: String(item.difficulty || "Banca ANAC"),
        stem: String(item.stem || ""),
        options,
        correct: Number(item.correct),
        explanation: String(item.explanation || ""),
        referencia_normativa: String(item.referencia_normativa || ""),
        origem: String(item.origem || "autoral"),
        status: String(item.status || "ativa"),
        hash_conteudo,
      });
    }
  }
  return bank;
}

module.exports = { loadQuestionBank, computeQuestionHash };
