const { VALID_CAREERS, VALID_SUBJECTS, getDefaultCareersForSubject } = require("./data/catalog");
const { computeQuestionHash } = require("./data/questions");

const VALID_STATUSES = Object.freeze(["ativa", "revisao", "arquivada"]);
const VALID_ORIGINS = Object.freeze(["autoral", "publico_oficial", "parceiro"]);
const LETTER_TO_INDEX = Object.freeze({ A: 0, B: 1, C: 2, D: 3 });

function computeContentHash({ subject, stem, options }) {
  return computeQuestionHash({ subject, stem, options });
}

function parseCorrectIndex(raw) {
  if (Number.isInteger(raw) && raw >= 0 && raw <= 3) return raw;
  const s = String(raw ?? "").trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(LETTER_TO_INDEX, s)) {
    return LETTER_TO_INDEX[s];
  }
  if (/^[0-3]$/.test(s)) {
    return Number.parseInt(s, 10);
  }
  return null;
}

function parseCareersField(raw, subject) {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
    return { ok: true, carreiras: getDefaultCareersForSubject(subject) };
  }
  const tokens = Array.isArray(raw)
    ? raw.map((c) => String(c || "").trim().toUpperCase()).filter(Boolean)
    : String(raw)
        .split(/[|,;\s]+/)
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean);

  if (tokens.length === 0) {
    return { ok: true, carreiras: getDefaultCareersForSubject(subject) };
  }
  const invalid = tokens.filter((c) => !VALID_CAREERS.includes(c));
  if (invalid.length > 0) {
    return { ok: false, error: `Carreira(s) inválida(s): ${invalid.join(", ")}` };
  }
  return { ok: true, carreiras: [...new Set(tokens)] };
}

function normalizeQuestionInput(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["Item da questão deve ser um objeto."] };
  }

  const errors = [];

  const rawCodigo = raw.codigo !== undefined ? raw.codigo : raw.id;
  let codigo = null;
  if (rawCodigo !== undefined && rawCodigo !== null && String(rawCodigo).trim() !== "") {
    codigo = String(rawCodigo).trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,40}$/.test(codigo)) {
      errors.push("Código inválido (use 3 a 40 caracteres A-Z, 0-9, _ ou -).");
    }
  }

  const subject = String(raw.subject ?? raw.materia_sigla ?? raw.materia ?? "")
    .trim()
    .toUpperCase();
  if (!VALID_SUBJECTS.includes(subject)) {
    errors.push(`Matéria inválida "${subject || "(vazia)"}".`);
  }

  const topic = String(raw.topic ?? raw.subtopico ?? "").trim();
  if (!topic || topic.length > 120) {
    errors.push("Subtópico obrigatório (máx. 120 caracteres).");
  }

  const rawDiff = raw.difficulty ?? raw.dificuldade;
  const difficulty = (rawDiff !== undefined && rawDiff !== null && String(rawDiff).trim() !== ""
    ? String(rawDiff).trim()
    : "Banca ANAC"
  ).slice(0, 30);

  const stem = String(raw.stem ?? raw.enunciado ?? "").trim();
  if (!stem || stem.length > 2000) {
    errors.push("Enunciado obrigatório (máx. 2000 caracteres).");
  }

  let optionsRaw = raw.options ?? raw.alternativas;
  if (!Array.isArray(optionsRaw)) {
    const a = raw.optA ?? raw.alt_a ?? raw.alternativa_a ?? raw.a;
    const b = raw.optB ?? raw.alt_b ?? raw.alternativa_b ?? raw.b;
    const c = raw.optC ?? raw.alt_c ?? raw.alternativa_c ?? raw.c;
    const d = raw.optD ?? raw.alt_d ?? raw.alternativa_d ?? raw.d;
    if (a !== undefined || b !== undefined || c !== undefined || d !== undefined) {
      optionsRaw = [a, b, c, d];
    }
  }

  let options = [];
  if (!Array.isArray(optionsRaw) || optionsRaw.length !== 4) {
    errors.push("São obrigatórias exatamente 4 alternativas.");
  } else {
    options = optionsRaw.map((o) => String(o ?? "").trim());
    if (options.some((o) => !o || o.length > 500)) {
      errors.push("Cada alternativa deve ser preenchida e ter no máximo 500 caracteres.");
    } else {
      const uniqueNormalized = new Set(options.map((o) => o.toLowerCase()));
      if (uniqueNormalized.size !== 4) {
        errors.push("As 4 alternativas devem ser distintas entre si.");
      }
    }
  }

  const correct = parseCorrectIndex(raw.correct ?? raw.indice_correta ?? raw.correta ?? raw.gabarito);
  if (correct === null) {
    errors.push("Gabarito inválido (use 0–3 ou A–D).");
  }

  const explanation = String(raw.explanation ?? raw.comentario ?? "").trim();
  if (explanation.length > 2000) {
    errors.push("Comentário deve ter no máximo 2000 caracteres.");
  }

  const referencia_normativa = String(raw.referencia_normativa ?? raw.referencia ?? "")
    .trim()
    .slice(0, 200);

  const origemRaw = String(raw.origem ?? "autoral").trim().toLowerCase();
  const origem = VALID_ORIGINS.includes(origemRaw) ? origemRaw : "autoral";
  if (raw.origem !== undefined && !VALID_ORIGINS.includes(origemRaw)) {
    errors.push(`Origem inválida "${raw.origem}". Use: ${VALID_ORIGINS.join(", ")}.`);
  }

  const statusRaw = String(raw.status ?? "ativa").trim().toLowerCase();
  const status = VALID_STATUSES.includes(statusRaw) ? statusRaw : "ativa";
  if (raw.status !== undefined && !VALID_STATUSES.includes(statusRaw)) {
    errors.push(`Status inválido "${raw.status}". Use: ${VALID_STATUSES.join(", ")}.`);
  }

  let carreiras = [];
  if (VALID_SUBJECTS.includes(subject)) {
    const cRes = parseCareersField(raw.carreiras, subject);
    if (!cRes.ok) {
      errors.push(cRes.error);
    } else {
      carreiras = cRes.carreiras;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const hash_conteudo = computeContentHash({ subject, stem, options });

  return {
    ok: true,
    value: {
      codigo,
      subject,
      topic,
      difficulty,
      stem,
      options,
      correct,
      explanation,
      referencia_normativa,
      origem,
      status,
      carreiras,
      hash_conteudo,
    },
  };
}

function validateBatch(items) {
  if (!Array.isArray(items)) {
    return {
      validItems: [],
      errors: [{ index: -1, id: null, errors: ["O lote deve ser um array de questões."] }],
      duplicateCount: 0,
    };
  }

  const seenHashes = new Set();
  const seenCodes = new Set();
  const validItems = [];
  const errors = [];
  let duplicateCount = 0;

  items.forEach((item, index) => {
    const res = normalizeQuestionInput(item);
    if (!res.ok) {
      errors.push({
        index,
        id: item && typeof item === "object" ? item.id || item.codigo || null : null,
        errors: res.errors,
      });
      return;
    }

    const q = res.value;
    if (seenHashes.has(q.hash_conteudo) || (q.codigo && seenCodes.has(q.codigo))) {
      duplicateCount += 1;
      return;
    }

    seenHashes.add(q.hash_conteudo);
    if (q.codigo) seenCodes.add(q.codigo);
    validItems.push({ index, ...q });
  });

  return { validItems, errors, duplicateCount };
}

function splitCsvLines(text, delimiter) {
  const rows = [];
  let currentRow = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ""));
}

function detectDelimiter(headerLine) {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === ",") commas++;
      else if (ch === ";") semis++;
    }
  }
  return semis > commas ? ";" : ",";
}

const HEADER_ALIASES = Object.freeze({
  codigo: "codigo",
  id: "codigo",
  materia: "subject",
  subject: "subject",
  materia_sigla: "subject",
  carreiras: "carreiras",
  carreira: "carreiras",
  subtopico: "topic",
  topic: "topic",
  dificuldade: "difficulty",
  difficulty: "difficulty",
  enunciado: "stem",
  stem: "stem",
  alt_a: "alt_a",
  opt_a: "alt_a",
  opta: "alt_a",
  alternativa_a: "alt_a",
  a: "alt_a",
  alt_b: "alt_b",
  opt_b: "alt_b",
  optb: "alt_b",
  alternativa_b: "alt_b",
  b: "alt_b",
  alt_c: "alt_c",
  opt_c: "alt_c",
  optc: "alt_c",
  alternativa_c: "alt_c",
  c: "alt_c",
  alt_d: "alt_d",
  opt_d: "alt_d",
  optd: "alt_d",
  alternativa_d: "alt_d",
  d: "alt_d",
  correta: "correct",
  gabarito: "correct",
  correct: "correct",
  indice_correta: "correct",
  comentario: "explanation",
  explanation: "explanation",
  referencia: "referencia_normativa",
  referencia_normativa: "referencia_normativa",
  origem: "origem",
  status: "status",
});

function parseCsvQuestions(csvText) {
  const clean = String(csvText || "").replace(/^\uFEFF/, "").trim();
  if (!clean) return [];

  const firstNewline = clean.search(/\r?\n/);
  const firstLine = firstNewline === -1 ? clean : clean.slice(0, firstNewline);
  const delimiter = detectDelimiter(firstLine);
  const rows = splitCsvLines(clean, delimiter);
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => {
    const key = String(h || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "_");
    return HEADER_ALIASES[key] || key;
  });

  const result = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = cols[idx] !== undefined ? String(cols[idx]).trim() : "";
    });
    if (
      obj.alt_a !== undefined ||
      obj.alt_b !== undefined ||
      obj.alt_c !== undefined ||
      obj.alt_d !== undefined
    ) {
      obj.options = [obj.alt_a || "", obj.alt_b || "", obj.alt_c || "", obj.alt_d || ""];
    }
    result.push(obj);
  }
  return result;
}

module.exports = {
  VALID_STATUSES,
  VALID_ORIGINS,
  computeContentHash,
  normalizeQuestionInput,
  validateBatch,
  parseCsvQuestions,
};
