const crypto = require("node:crypto");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { pool: defaultPool, init } = require("./db");
const {
  CARREIRAS,
  MATERIAS,
  VALID_CAREERS,
  VALID_SUBJECTS,
  SUBJECT_NAMES,
  CARREIRA_MATERIAS,
  getSubjectsForCareer,
  getExamConfigForCareer,
} = require("./data/catalog");
const {
  VALID_STATUSES,
  normalizeQuestionInput,
  validateBatch,
} = require("./question-importer");
const {
  PRIVACY_VERSION,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
  isValidEmail,
  isValidCareer,
  hashPassword,
  verifyPassword,
  resolveAuthSecret,
  signToken,
  verifyToken,
} = require("./auth");

const PASSING_THRESHOLD = 70;
const VALID_EXAM_TYPES = ["nivelamento", "personalizado"];
const MAX_BULK_ITEMS = 500;
const CAREERS_LIST_TEXT = VALID_CAREERS.join(", ");
const MONTHLY_PRICE_DISPLAY = "16,90";
const ACCESS_BLOCKED_PAYLOAD = {
  erro: "Espere seu pagamento ser validado em até 24 horas.",
  codigo: "PAGAMENTO_PENDENTE_OU_EXPIRADO",
  valor_mensal: MONTHLY_PRICE_DISPLAY,
};

function computeAccessStatus(row, nowMs = Date.now()) {
  const pagoEm = row && row.pago_em ? new Date(row.pago_em) : null;
  const acessoAte = row && row.acesso_ate ? new Date(row.acesso_ate) : null;
  const pagoIso = pagoEm && !Number.isNaN(pagoEm.getTime()) ? pagoEm.toISOString() : null;
  const acessoIso = acessoAte && !Number.isNaN(acessoAte.getTime()) ? acessoAte.toISOString() : null;

  if (!acessoIso) {
    return { pago_em: pagoIso, acesso_ate: null, acesso_ativo: false, dias_restantes: null };
  }

  const diffMs = acessoAte.getTime() - nowMs;
  if (diffMs > 0) {
    return {
      pago_em: pagoIso,
      acesso_ate: acessoIso,
      acesso_ativo: true,
      dias_restantes: Math.max(0, Math.ceil(diffMs / 86400000)),
    };
  }

  return { pago_em: pagoIso, acesso_ate: acessoIso, acesso_ativo: false, dias_restantes: 0 };
}

// Nunca envia o gabarito ao público
const publica = (r) => ({
  id: r.codigo,
  subject: r.materia_sigla,
  topic: r.subtopico,
  difficulty: r.dificuldade,
  stem: r.enunciado,
  options: r.alternativas,
});

// Serialização administrativa (exclusiva de questões, sem dados pessoais)
const adminQuestaoDto = (r) => ({
  id: r.codigo,
  subject: r.materia_sigla,
  carreiras: Array.isArray(r.carreiras) ? r.carreiras : [],
  topic: r.subtopico,
  difficulty: r.dificuldade,
  stem: r.enunciado,
  options: r.alternativas,
  correct: r.indice_correta,
  explanation: r.comentario || "",
  referencia_normativa: r.referencia_normativa || "",
  origem: r.origem || "autoral",
  status: r.status || "ativa",
  importacao_id: r.importacao_id || null,
  criado_em: r.criado_em || null,
  atualizado_em: r.atualizado_em || null,
});

// Nunca expõe senha_hash nem token_version ao cliente
const sanitizeUser = (row) => {
  const access = computeAccessStatus(row);
  return {
    id: row.id,
    nome: row.nome,
    email: row.email,
    carreira: row.carreira,
    nivelamento_concluido: Boolean(row.nivelamento_concluido),
    privacidade_versao: row.privacidade_versao || null,
    privacidade_aceita_em: row.privacidade_aceita_em || null,
    ...access,
  };
};

// Registro estruturado de auditoria LGPD (sem armazenar dados pessoais em texto claro)
async function recordAudit(db, { usuarioId = null, ator = "usuario", acao, detalhes = null }) {
  try {
    await db.query(
      `INSERT INTO audit_logs (usuario_id, ator, acao, detalhes)
       VALUES ($1, $2, $3, $4)`,
      [usuarioId, ator, acao, detalhes ? JSON.stringify(detalhes) : null]
    );
  } catch (e) {
    console.warn("Falha ao gravar audit_log:", e && e.code ? e.code : "erro");
  }
}

function parseSubjectsQuery(raw, allowedSubjects = VALID_SUBJECTS) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return [...allowedSubjects];
  }
  const selected = [
    ...new Set(
      String(raw)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s) => allowedSubjects.includes(s))
    ),
  ];
  return selected.length > 0 ? selected : null;
}

function parseQuantityQuery(raw, examCfg = { minQuestoes: 5, maxQuestoes: 100, padraoQuestoes: 20 }) {
  const minQ = Number.isInteger(examCfg.minQuestoes) ? examCfg.minQuestoes : 5;
  const maxQ = Number.isInteger(examCfg.maxQuestoes) ? examCfg.maxQuestoes : 100;
  const defaultQ = Math.min(maxQ, Math.max(minQ, Number.isInteger(examCfg.padraoQuestoes) ? examCfg.padraoQuestoes : 20));
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return defaultQ;
  }
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) return defaultQ;
  return Math.min(maxQ, Math.max(minQ, parsed));
}

function isValidOptionIndex(value) {
  return Number.isInteger(value) && value >= 0 && value <= 3;
}

function balanceExamRows(rows, subjects, targetTotal = 30) {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(subjects) || subjects.length === 0) {
    return [];
  }

  const bySubject = new Map(subjects.map((s) => [s, []]));
  const seenCodes = new Set();

  for (const row of rows) {
    if (!row || seenCodes.has(row.codigo)) continue;
    if (!bySubject.has(row.materia_sigla)) continue;
    seenCodes.add(row.codigo);
    bySubject.get(row.materia_sigla).push(row);
  }

  const selected = [];
  const selectedCodes = new Set();
  const baseQuota = Math.floor(targetTotal / subjects.length);
  const remainder = targetTotal % subjects.length;

  subjects.forEach((sigla, idx) => {
    const quota = baseQuota + (idx < remainder ? 1 : 0);
    const list = bySubject.get(sigla) || [];
    for (const row of list.slice(0, quota)) {
      selected.push(row);
      selectedCodes.add(row.codigo);
    }
  });

  if (selected.length < targetTotal) {
    for (const sigla of subjects) {
      for (const row of bySubject.get(sigla) || []) {
        if (selected.length >= targetTotal) break;
        if (!selectedCodes.has(row.codigo)) {
          selected.push(row);
          selectedCodes.add(row.codigo);
        }
      }
      if (selected.length >= targetTotal) break;
    }
  }

  const subjectOrder = new Map(subjects.map((s, i) => [s, i]));
  selected.sort((a, b) => (subjectOrder.get(a.materia_sigla) ?? 99) - (subjectOrder.get(b.materia_sigla) ?? 99));
  return selected;
}

function scoreExam(rows, respostas, orderedCodes = []) {
  const orderIndex = new Map(orderedCodes.map((code, idx) => [code, idx]));
  const orderedRows =
    orderedCodes.length > 0
      ? [...rows].sort(
          (a, b) =>
            (orderIndex.get(a.codigo) ?? Number.MAX_SAFE_INTEGER) -
            (orderIndex.get(b.codigo) ?? Number.MAX_SAFE_INTEGER)
        )
      : [...rows];

  const porMateria = {};
  const gabaritoErros = [];
  let totalAcertos = 0;

  orderedRows.forEach((r, idx) => {
    const m = (porMateria[r.materia_sigla] ||= { total: 0, acertos: 0, erradas: [] });
    m.total++;

    const ans = Object.prototype.hasOwnProperty.call(respostas, r.codigo) ? respostas[r.codigo] : undefined;
    const chosen = isValidOptionIndex(ans) ? ans : null;
    if (chosen !== null && chosen === r.indice_correta) {
      m.acertos++;
      totalAcertos++;
    } else {
      const erroItem = {
        numero: idx + 1,
        id: r.codigo,
        subject: r.materia_sigla,
        topic: r.subtopico,
        difficulty: r.dificuldade || "Banca ANAC",
        stem: r.enunciado,
        options: Array.isArray(r.alternativas) ? r.alternativas : [],
        chosen,
        correct: r.indice_correta,
        explanation: r.comentario || "",
      };
      m.erradas.push(erroItem);
      gabaritoErros.push(erroItem);
    }
  });

  const detalhesDb = {};
  for (const [sigla, m] of Object.entries(porMateria)) {
    m.percentual = Math.round((m.acertos / m.total) * 100);
    detalhesDb[sigla] = {
      total: m.total,
      acertos: m.acertos,
      percentual: m.percentual,
      erradas: m.erradas.map(({ id, topic }) => ({ id, topic })),
    };
  }

  const totalQuestoes = orderedRows.length;
  const percentual = Math.round((totalAcertos / totalQuestoes) * 100);
  return { totalQuestoes, totalAcertos, percentual, porMateria, detalhesDb, gabaritoErros };
}

function parseDetails(raw) {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === "object" ? raw : null;
}

function buildMetricsReport(rows, carreira = null) {
  const subjectsForCareer =
    carreira && VALID_CAREERS.includes(carreira) ? getSubjectsForCareer(carreira) : getSubjectsForCareer("PP");

  const porMateria = {};
  for (const sigla of subjectsForCareer) {
    porMateria[sigla] = {
      sigla,
      nome: SUBJECT_NAMES[sigla] || sigla,
      tentativas: 0,
      totalQuestoes: 0,
      totalAcertos: 0,
      ultimoPercentual: null,
      mediaAcumulada: null,
      aprovada: false,
      erradasRecentes: [],
    };
  }

  let totalQuestoes = 0;
  let totalAcertos = 0;

  // rows estão ordenadas da mais recente para a mais antiga (criado_em DESC, id DESC)
  for (const row of rows) {
    totalQuestoes += Number(row.total_questoes) || 0;
    totalAcertos += Number(row.total_acertos) || 0;

    const detalhes = parseDetails(row.detalhes_materias);
    if (!detalhes) continue;

    for (const sigla of subjectsForCareer) {
      const entry = detalhes[sigla];
      if (!entry || typeof entry !== "object") continue;
      const entryTotal = Number(entry.total) || 0;
      const entryAcertos = Number(entry.acertos) || 0;
      if (entryTotal <= 0) continue;

      const m = porMateria[sigla];
      m.tentativas += 1;
      m.totalQuestoes += entryTotal;
      m.totalAcertos += entryAcertos;

      if (m.ultimoPercentual === null) {
        m.ultimoPercentual =
          typeof entry.percentual === "number"
            ? entry.percentual
            : Math.round((entryAcertos / entryTotal) * 100);
      }

      if (Array.isArray(entry.erradas)) {
        for (const errItem of entry.erradas) {
          if (
            errItem &&
            typeof errItem === "object" &&
            m.erradasRecentes.length < 6 &&
            !m.erradasRecentes.some((e) => e.id === errItem.id && e.topic === errItem.topic)
          ) {
            m.erradasRecentes.push({
              id: String(errItem.id || ""),
              topic: String(errItem.topic || ""),
            });
          }
        }
      }
    }
  }

  let materiasAprovadas = 0;
  let materiaCritica = null;
  const pontosFracos = [];

  for (const sigla of subjectsForCareer) {
    const m = porMateria[sigla];
    if (m.totalQuestoes <= 0) continue;

    m.mediaAcumulada = Math.round((m.totalAcertos / m.totalQuestoes) * 100);
    m.aprovada = m.ultimoPercentual !== null && m.ultimoPercentual >= PASSING_THRESHOLD;

    if (m.aprovada) {
      materiasAprovadas += 1;
    } else {
      pontosFracos.push({
        sigla,
        nome: m.nome,
        ultimoPercentual: m.ultimoPercentual,
        mediaAcumulada: m.mediaAcumulada,
        subtopicosErrados: [...new Set(m.erradasRecentes.map((e) => e.topic).filter(Boolean))],
        erradasRecentes: m.erradasRecentes,
      });
    }

    if (
      materiaCritica === null ||
      m.ultimoPercentual < materiaCritica.ultimoPercentual ||
      (m.ultimoPercentual === materiaCritica.ultimoPercentual &&
        (m.mediaAcumulada ?? 0) < (materiaCritica.mediaAcumulada ?? 0))
    ) {
      materiaCritica = {
        sigla,
        nome: m.nome,
        ultimoPercentual: m.ultimoPercentual,
        mediaAcumulada: m.mediaAcumulada,
      };
    }
  }

  pontosFracos.sort(
    (a, b) =>
      a.ultimoPercentual - b.ultimoPercentual || (a.mediaAcumulada ?? 0) - (b.mediaAcumulada ?? 0)
  );

  const aproveitamentoGeral = totalQuestoes > 0 ? Math.round((totalAcertos / totalQuestoes) * 100) : 0;
  const historico = rows.slice(0, 10).map((r) => ({
    id: r.id,
    tipo: r.tipo,
    carreira: r.carreira,
    acertos: r.total_acertos,
    total: r.total_questoes,
    percentual: r.percentual,
    data: r.criado_em,
  }));

  return {
    resumo: {
      carreiraAtiva: carreira || "PP",
      totalSimulados: rows.length,
      totalQuestoes,
      totalAcertos,
      aproveitamentoGeral,
      materiasAprovadas,
      totalMaterias: subjectsForCareer.length,
      materiaCritica,
    },
    porMateria,
    pontosFracos,
    historico,
  };
}

async function replaceQuestionCareers(client, questaoId, carreiras) {
  await client.query("DELETE FROM questao_carreiras WHERE questao_id = $1", [questaoId]);
  for (const carreira of carreiras) {
    await client.query(
      "INSERT INTO questao_carreiras (questao_id, carreira_sigla) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [questaoId, carreira]
    );
  }
}

async function generateUniqueQuestionCode(client, subject) {
  const { rows } = await client.query("SELECT nextval('seq_questoes_codigo') AS n");
  const seqNum = rows[0] && rows[0].n ? rows[0].n : Date.now();
  return `${subject}-${String(seqNum).padStart(4, "0")}`;
}

/**
 * Builds and configures the Express application with injectable database pool and secrets.
 * @param {{ pool?: import("pg").Pool, authSecret?: string, adminToken?: string, frontendUrl?: string, setDbStatus?: string | ((s: string) => void), getDbStatus?: () => string }} [options]
 */
function createApp(options = {}) {
  const db = options.pool || defaultPool;
  const adminToken = options.adminToken !== undefined ? options.adminToken : process.env.ADMIN_TOKEN;
  const frontendUrl = options.frontendUrl !== undefined ? options.frontendUrl : process.env.FRONTEND_URL;

  const resolvedSecret = resolveAuthSecret({
    authSecret: options.authSecret !== undefined ? options.authSecret : process.env.AUTH_SECRET,
    adminToken,
    databaseUrl: process.env.DATABASE_URL,
  });
  const authSecret = resolvedSecret.secret;

  let dbStatus = typeof options.setDbStatus === "string" ? options.setDbStatus : "starting";
  const getDbStatus = () =>
    typeof options.getDbStatus === "function" ? options.getDbStatus() : dbStatus;

  const app = express();
  app.locals.usingFallbackAuthSecret = resolvedSecret.isFallback;
  app.setDbStatus = (status) => {
    dbStatus = status;
    if (typeof options.setDbStatus === "function") {
      options.setDbStatus(status);
    }
  };

  app.set("trust proxy", 1); // atrás do proxy do Railway (necessário p/ rate limit por IP)
  app.use(helmet());

  const defaultJsonParser = express.json({ limit: "20kb" });
  const bulkJsonParser = express.json({ limit: "2mb" });
  app.use((req, res, next) => {
    if (req.path === "/admin/questoes/lote") {
      return bulkJsonParser(req, res, next);
    }
    return defaultJsonParser(req, res, next);
  });

  // CORS: só os domínios permitidos podem chamar a API pelo navegador.
  const allowed = (frontendUrl || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || allowed.includes(origin)),
      methods: ["GET", "POST", "PATCH", "DELETE"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );

  app.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { erro: "Muitas tentativas de autenticação. Aguarde alguns minutos." },
  });

  // Proteção das rotas administrativas (restrito ao banco de questões)
  function requireAdmin(req, res, next) {
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const a = Buffer.from(token);
    const b = Buffer.from(adminToken || "");
    if (!adminToken || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ erro: "Não autorizado" });
    }
    next();
  }

  // Proteção das rotas autenticadas do aluno
  async function requireAuth(req, res, next) {
    try {
      const header = req.headers.authorization;
      if (typeof header !== "string" || !header.startsWith("Bearer ")) {
        return res.status(401).json({ erro: "Não autorizado" });
      }
      const token = header.slice(7).trim();
      if (!token) {
        return res.status(401).json({ erro: "Não autorizado" });
      }
      const payload = verifyToken(token, authSecret);
      if (!payload || !Number.isInteger(payload.uid) || payload.uid <= 0) {
        return res.status(401).json({ erro: "Token inválido ou expirado" });
      }
      const { rows } = await db.query(
        "SELECT id, nome, email, carreira, nivelamento_concluido, token_version, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate FROM usuarios WHERE id = $1",
        [payload.uid]
      );
      if (rows.length === 0) {
        return res.status(401).json({ erro: "Usuário não encontrado" });
      }
      const currentVersion = Number.isInteger(rows[0].token_version) ? rows[0].token_version : 1;
      if (payload.tv !== currentVersion) {
        return res.status(401).json({ erro: "Sessão encerrada ou revogada. Entre novamente." });
      }
      req.user = sanitizeUser(rows[0]);
      next();
    } catch (e) {
      next(e);
    }
  }

  function requireActiveAccess(req, res, next) {
    if (!req.user || !req.user.acesso_ativo) {
      return res.status(402).json(ACCESS_BLOCKED_PAYLOAD);
    }
    next();
  }

  // ---- Rotas Públicas & Saúde ----
  app.get("/", (_req, res) =>
    res.json({
      status: "AeroBanca API Online — Simulados Preparatórios ANAC",
      db: getDbStatus(),
      privacidade_versao: PRIVACY_VERSION,
      rotas: [
        "/health",
        "/catalogo",
        "/questoes",
        "/simulado",
        "/simulado/personalizado",
        "/simulado/corrigir",
        "/auth/register",
        "/auth/login",
        "/auth/logout",
        "/auth/me",
        "/auth/me/export",
        "/auth/password",
        "/auth/career",
        "/metricas",
      ],
    })
  );
  app.get("/health", (_req, res) => res.json({ ok: true, db: getDbStatus() }));

  app.get("/catalogo", (_req, res) =>
    res.json({
      carreiras: CARREIRAS,
      materias: MATERIAS,
      carreiraMaterias: CARREIRA_MATERIAS,
    })
  );

  // ---- Autenticação de Alunos & Direitos LGPD ----
  app.post("/auth/register", authLimiter, async (req, res, next) => {
    try {
      const { nome, email, senha, carreira, aceite_privacidade } = req.body || {};
      const nomeTrim = typeof nome === "string" ? nome.trim() : "";
      const emailNorm = normalizeEmail(email);

      if (!nomeTrim || nomeTrim.length > 120) {
        return res.status(400).json({ erro: "Nome obrigatório (máx. 120 caracteres)." });
      }
      if (!isValidEmail(emailNorm)) {
        return res.status(400).json({ erro: "E-mail inválido." });
      }
      if (typeof senha !== "string" || senha.length < MIN_PASSWORD_LENGTH || senha.length > 128) {
        return res
          .status(400)
          .json({ erro: `Senha deve ter entre ${MIN_PASSWORD_LENGTH} e 128 caracteres.` });
      }
      if (!isValidCareer(carreira)) {
        return res.status(400).json({ erro: `Carreira inválida. Selecione uma das opções: ${CAREERS_LIST_TEXT}.` });
      }
      if (aceite_privacidade !== true) {
        return res.status(400).json({
          erro: "É necessário aceitar a Política de Privacidade e os Termos de Uso.",
        });
      }

      const existing = await db.query("SELECT id FROM usuarios WHERE email = $1", [emailNorm]);
      if (existing.rows.length > 0) {
        return res.status(409).json({ erro: "E-mail já cadastrado." });
      }

      const senhaHash = hashPassword(senha);
      const { rows } = await db.query(
        `INSERT INTO usuarios (nome, email, senha_hash, carreira, privacidade_aceita_em, privacidade_versao, ultimo_acesso_em)
         VALUES ($1, $2, $3, $4, NOW(), $5, NOW())
         RETURNING id, nome, email, carreira, nivelamento_concluido, token_version, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate`,
        [nomeTrim, emailNorm, senhaHash, carreira, PRIVACY_VERSION]
      );
      const user = sanitizeUser(rows[0]);
      const tv = Number.isInteger(rows[0].token_version) ? rows[0].token_version : 1;
      const token = signToken({ uid: user.id, tv }, authSecret);
      await recordAudit(db, {
        usuarioId: user.id,
        ator: "usuario",
        acao: "conta_criada",
        detalhes: { privacidade_versao: PRIVACY_VERSION, carreira },
      });
      return res.status(201).json({ token, user });
    } catch (e) {
      if (e && e.code === "23505") {
        return res.status(409).json({ erro: "E-mail já cadastrado." });
      }
      next(e);
    }
  });

  app.post("/auth/login", authLimiter, async (req, res, next) => {
    try {
      const { email, senha, carreira } = req.body || {};
      const emailNorm = normalizeEmail(email);

      if (!isValidEmail(emailNorm)) {
        return res.status(400).json({ erro: "E-mail inválido." });
      }
      if (typeof senha !== "string" || senha.length === 0 || senha.length > 128) {
        return res.status(400).json({ erro: "Senha obrigatória." });
      }
      if (!isValidCareer(carreira)) {
        return res.status(400).json({ erro: `Carreira obrigatória. Selecione uma das opções: ${CAREERS_LIST_TEXT}.` });
      }

      const { rows } = await db.query(
        "SELECT id, nome, email, senha_hash, carreira, nivelamento_concluido, token_version, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate FROM usuarios WHERE email = $1",
        [emailNorm]
      );
      if (rows.length === 0 || !verifyPassword(senha, rows[0].senha_hash)) {
        return res.status(401).json({ erro: "E-mail ou senha inválidos." });
      }

      let current = rows[0];
      if (current.carreira !== carreira) {
        const updated = await db.query(
          "UPDATE usuarios SET carreira = $1, ultimo_acesso_em = NOW() WHERE id = $2 RETURNING id, nome, email, carreira, nivelamento_concluido, token_version, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate",
          [carreira, current.id]
        );
        current = updated.rows[0];
      } else {
        await db.query("UPDATE usuarios SET ultimo_acesso_em = NOW() WHERE id = $1", [current.id]);
      }

      const user = sanitizeUser(current);
      const tv = Number.isInteger(current.token_version) ? current.token_version : 1;
      const token = signToken({ uid: user.id, tv }, authSecret);
      return res.json({ token, user });
    } catch (e) {
      next(e);
    }
  });

  // Revogação server-side de sessão (invalida tokens emitidos anteriormente)
  app.post("/auth/logout", requireAuth, async (req, res, next) => {
    try {
      await db.query("UPDATE usuarios SET token_version = token_version + 1 WHERE id = $1", [
        req.user.id,
      ]);
      await recordAudit(db, { usuarioId: req.user.id, ator: "usuario", acao: "logout" });
      return res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  app.get("/auth/me", requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // LGPD Art. 18, III — Retificação de dados pessoais (nome e/ou e-mail)
  app.patch("/auth/me", requireAuth, async (req, res, next) => {
    try {
      const { nome, email, senha_atual } = req.body || {};
      const nextNome = nome !== undefined ? (typeof nome === "string" ? nome.trim() : "") : req.user.nome;
      const nextEmail = email !== undefined ? normalizeEmail(email) : req.user.email;

      if (!nextNome || nextNome.length > 120) {
        return res.status(400).json({ erro: "Nome obrigatório (máx. 120 caracteres)." });
      }
      if (!isValidEmail(nextEmail)) {
        return res.status(400).json({ erro: "E-mail inválido." });
      }

      const emailChanged = nextEmail !== req.user.email;
      const nomeChanged = nextNome !== req.user.nome;

      if (!emailChanged && !nomeChanged) {
        return res.json({ user: req.user });
      }

      if (emailChanged) {
        if (typeof senha_atual !== "string" || !senha_atual) {
          return res.status(400).json({ erro: "Informe sua senha atual para alterar o e-mail." });
        }
        const authRow = await db.query("SELECT senha_hash FROM usuarios WHERE id = $1", [req.user.id]);
        if (authRow.rows.length === 0 || !verifyPassword(senha_atual, authRow.rows[0].senha_hash)) {
          return res.status(401).json({ erro: "Senha atual incorreta." });
        }
        const existing = await db.query("SELECT id FROM usuarios WHERE email = $1", [nextEmail]);
        if (existing.rows.length > 0 && existing.rows[0].id !== req.user.id) {
          return res.status(409).json({ erro: "E-mail já cadastrado por outra conta." });
        }
      }

      const { rows } = await db.query(
        `UPDATE usuarios SET nome = $1, email = $2
         WHERE id = $3
         RETURNING id, nome, email, carreira, nivelamento_concluido, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate`,
        [nextNome, nextEmail, req.user.id]
      );
      if (rows.length === 0) {
        return res.status(401).json({ erro: "Usuário não encontrado." });
      }

      const campos = [];
      if (nomeChanged) campos.push("nome");
      if (emailChanged) campos.push("email");
      await recordAudit(db, {
        usuarioId: req.user.id,
        ator: "usuario",
        acao: "dados_atualizados",
        detalhes: { campos },
      });

      return res.json({ user: sanitizeUser(rows[0]) });
    } catch (e) {
      if (e && e.code === "23505") {
        return res.status(409).json({ erro: "E-mail já cadastrado por outra conta." });
      }
      next(e);
    }
  });

  // Alteração de senha com revogação de sessões anteriores
  app.patch("/auth/password", authLimiter, requireAuth, async (req, res, next) => {
    try {
      const { senha_atual, nova_senha } = req.body || {};
      if (typeof senha_atual !== "string" || !senha_atual) {
        return res.status(400).json({ erro: "Informe sua senha atual." });
      }
      if (
        typeof nova_senha !== "string" ||
        nova_senha.length < MIN_PASSWORD_LENGTH ||
        nova_senha.length > 128
      ) {
        return res
          .status(400)
          .json({ erro: `Nova senha deve ter entre ${MIN_PASSWORD_LENGTH} e 128 caracteres.` });
      }

      const authRow = await db.query("SELECT senha_hash FROM usuarios WHERE id = $1", [req.user.id]);
      if (authRow.rows.length === 0 || !verifyPassword(senha_atual, authRow.rows[0].senha_hash)) {
        return res.status(401).json({ erro: "Senha atual incorreta." });
      }

      const newHash = hashPassword(nova_senha);
      const { rows } = await db.query(
        "UPDATE usuarios SET senha_hash = $1, token_version = token_version + 1 WHERE id = $2 RETURNING token_version",
        [newHash, req.user.id]
      );
      const nextTv = rows[0] && Number.isInteger(rows[0].token_version) ? rows[0].token_version : 2;
      const token = signToken({ uid: req.user.id, tv: nextTv }, authSecret);

      await recordAudit(db, { usuarioId: req.user.id, ator: "usuario", acao: "senha_alterada" });
      return res.json({ ok: true, token });
    } catch (e) {
      next(e);
    }
  });

  // LGPD Art. 18, II e V — Acesso completo e portabilidade dos dados do titular
  app.get("/auth/me/export", requireAuth, async (req, res, next) => {
    try {
      const userRes = await db.query(
        `SELECT id, nome, email, carreira, nivelamento_concluido, privacidade_versao, privacidade_aceita_em, ultimo_acesso_em, criado_em
         FROM usuarios WHERE id = $1`,
        [req.user.id]
      );
      if (userRes.rows.length === 0) {
        return res.status(401).json({ erro: "Usuário não encontrado." });
      }
      const attemptsRes = await db.query(
        `SELECT id, tipo, carreira, total_questoes, total_acertos, percentual, detalhes_materias, criado_em
         FROM tentativas_simulado
         WHERE usuario_id = $1
         ORDER BY criado_em DESC, id DESC`,
        [req.user.id]
      );

      await recordAudit(db, {
        usuarioId: req.user.id,
        ator: "usuario",
        acao: "dados_exportados",
        detalhes: { total_tentativas: attemptsRes.rows.length },
      });

      res.setHeader("Content-Disposition", 'attachment; filename="aerobanca-meus-dados.json"');
      return res.json({
        exportado_em: new Date().toISOString(),
        controlador: "AeroBanca",
        versao_privacidade: PRIVACY_VERSION,
        titular: userRes.rows[0],
        tentativas_simulado: attemptsRes.rows,
      });
    } catch (e) {
      next(e);
    }
  });

  // LGPD Art. 18, VI — Eliminação da conta e dos dados pessoais (com CASCADE em tentativas_simulado)
  app.delete("/auth/me", authLimiter, requireAuth, async (req, res, next) => {
    try {
      const { senha } = req.body || {};
      if (typeof senha !== "string" || !senha) {
        return res.status(400).json({ erro: "Confirme sua senha para excluir a conta." });
      }
      const authRow = await db.query("SELECT senha_hash FROM usuarios WHERE id = $1", [req.user.id]);
      if (authRow.rows.length === 0 || !verifyPassword(senha, authRow.rows[0].senha_hash)) {
        return res.status(401).json({ erro: "Senha incorreta." });
      }

      const deletedId = req.user.id;
      await db.query("DELETE FROM usuarios WHERE id = $1", [deletedId]);
      await recordAudit(db, {
        usuarioId: deletedId,
        ator: "usuario",
        acao: "conta_excluida",
      });

      return res.json({ ok: true, mensagem: "Conta e dados pessoais eliminados com sucesso." });
    } catch (e) {
      next(e);
    }
  });

  app.patch("/auth/career", requireAuth, async (req, res, next) => {
    try {
      const { carreira } = req.body || {};
      if (!isValidCareer(carreira)) {
        return res.status(400).json({ erro: `Carreira inválida. Selecione uma das opções: ${CAREERS_LIST_TEXT}.` });
      }
      const { rows } = await db.query(
        "UPDATE usuarios SET carreira = $1 WHERE id = $2 RETURNING id, nome, email, carreira, nivelamento_concluido, privacidade_versao, privacidade_aceita_em, pago_em, acesso_ate",
        [carreira, req.user.id]
      );
      if (rows.length === 0) {
        return res.status(401).json({ erro: "Usuário não encontrado." });
      }
      return res.json({ user: sanitizeUser(rows[0]) });
    } catch (e) {
      next(e);
    }
  });

  // ---- Questões & Simulados (Filtrados por Rota de Carreira) ----
  app.get("/questoes", requireAuth, requireActiveAccess, async (req, res, next) => {
    try {
      const carreira = String(req.query.carreira || "").trim().toUpperCase();
      const materia = String(req.query.materia || "").trim().toUpperCase();

      if (carreira && !VALID_CAREERS.includes(carreira)) {
        return res.status(400).json({ erro: `Carreira inválida. Selecione uma das opções: ${CAREERS_LIST_TEXT}.` });
      }
      if (materia && !VALID_SUBJECTS.includes(materia)) {
        return res.status(400).json({ erro: "Matéria inválida." });
      }

      let rows;
      if (carreira && materia) {
        ({ rows } = await db.query(
          `SELECT q.*
           FROM questoes q
           INNER JOIN questao_carreiras qc ON qc.questao_id = q.id
           WHERE q.status = 'ativa' AND qc.carreira_sigla = $1 AND q.materia_sigla = $2
           ORDER BY q.codigo`,
          [carreira, materia]
        ));
      } else if (carreira) {
        ({ rows } = await db.query(
          `SELECT q.*
           FROM questoes q
           INNER JOIN questao_carreiras qc ON qc.questao_id = q.id
           WHERE q.status = 'ativa' AND qc.carreira_sigla = $1
           ORDER BY q.materia_sigla, q.codigo`,
          [carreira]
        ));
      } else if (materia) {
        ({ rows } = await db.query(
          "SELECT q.* FROM questoes q WHERE q.status = 'ativa' AND q.materia_sigla = $1 ORDER BY q.codigo",
          [materia]
        ));
      } else {
        ({ rows } = await db.query(
          "SELECT q.* FROM questoes q WHERE q.status = 'ativa' ORDER BY q.materia_sigla, q.codigo"
        ));
      }

      res.json(rows.map(publica));
    } catch (e) {
      next(e);
    }
  });

  // Simulado de nivelamento: questões equilibradas entre as matérias da carreira selecionada (30 padrão; 20 para INV)
  app.get("/simulado", async (req, res, next) => {
    try {
      const rawCarreira = req.query.carreira !== undefined ? String(req.query.carreira).trim().toUpperCase() : "";
      const carreira = rawCarreira || "PP";
      if (!VALID_CAREERS.includes(carreira)) {
        return res.status(400).json({ erro: `Carreira inválida. Selecione uma das opções: ${CAREERS_LIST_TEXT}.` });
      }

      const subjects = getSubjectsForCareer(carreira);
      const examCfg = getExamConfigForCareer(carreira);
      const targetTotal = examCfg.nivelamentoQuestoes || 30;
      const { rows } = await db.query(
        `SELECT * FROM (
           SELECT q.*, ROW_NUMBER() OVER (PARTITION BY q.materia_sigla ORDER BY RANDOM()) AS rn
           FROM questoes q
           INNER JOIN questao_carreiras qc ON qc.questao_id = q.id
           WHERE q.status = 'ativa' AND qc.carreira_sigla = $1 AND q.materia_sigla = ANY($2)
         ) s WHERE rn <= 30 ORDER BY materia_sigla, rn`,
        [carreira, subjects]
      );

      const balanced = balanceExamRows(rows, subjects, targetTotal);
      res.json(balanced.map(publica));
    } catch (e) {
      next(e);
    }
  });

  app.get("/simulado/personalizado", requireAuth, requireActiveAccess, async (req, res, next) => {
    try {
      const carreira = req.user.carreira;
      const careerSubjects = getSubjectsForCareer(carreira);
      const examCfg = getExamConfigForCareer(carreira);
      const materias = parseSubjectsQuery(req.query.materias, careerSubjects);
      if (!materias) {
        return res.status(400).json({ erro: "Nenhuma matéria válida selecionada para sua área." });
      }
      const quantidade = parseQuantityQuery(req.query.quantidade, examCfg);
      const { rows } = await db.query(
        `SELECT q.*
         FROM questoes q
         INNER JOIN questao_carreiras qc ON qc.questao_id = q.id
         WHERE q.status = 'ativa' AND qc.carreira_sigla = $1 AND q.materia_sigla = ANY($2)
         ORDER BY RANDOM()
         LIMIT $3`,
        [carreira, materias, quantidade]
      );
      return res.json(rows.map(publica));
    } catch (e) {
      next(e);
    }
  });

  app.post("/questoes/:codigo/responder", requireAuth, requireActiveAccess, async (req, res, next) => {
    try {
      const codigo = typeof req.params.codigo === "string" ? req.params.codigo.trim() : "";
      const alternativa = req.body ? req.body.alternativa : undefined;
      if (!codigo || !isValidOptionIndex(alternativa)) {
        return res.status(400).json({ erro: "Alternativa inválida." });
      }
      const { rows } = await db.query(
        "SELECT codigo, indice_correta, comentario FROM questoes WHERE codigo = $1 AND status = 'ativa'",
        [codigo]
      );
      if (rows.length === 0) {
        return res.status(404).json({ erro: "Questão não encontrada." });
      }
      const q = rows[0];
      return res.json({
        correta: alternativa === q.indice_correta,
        indice_correta: q.indice_correta,
        comentario: q.comentario || "",
      });
    } catch (e) {
      next(e);
    }
  });

  app.post("/simulado/corrigir", requireAuth, async (req, res, next) => {
    try {
      const { respostas, questoes, tipo, tempo_limite_min } = req.body || {};
      const examCfg = getExamConfigForCareer(req.user.carreira);
      if (!VALID_EXAM_TYPES.includes(tipo)) {
        return res.status(400).json({ erro: "Tipo de simulado inválido." });
      }
      if (tipo === "personalizado" && !req.user.acesso_ativo) {
        return res.status(402).json(ACCESS_BLOCKED_PAYLOAD);
      }
      if (!respostas || typeof respostas !== "object" || Array.isArray(respostas)) {
        return res.status(400).json({ erro: "Respostas inválidas." });
      }
      if (!Array.isArray(questoes)) {
        return res.status(400).json({ erro: "Lista de questões inválida." });
      }

      if (tempo_limite_min !== undefined && tempo_limite_min !== null) {
        if (
          !Number.isInteger(tempo_limite_min) ||
          tempo_limite_min < examCfg.minTempoMin ||
          tempo_limite_min > examCfg.maxTempoMin
        ) {
          return res.status(400).json({
            erro: `Tempo limite inválido. Para ${req.user.carreira}, escolha entre ${examCfg.minTempoMin} e ${examCfg.maxTempoMin} minutos.`,
          });
        }
      }

      const codigos = [
        ...new Set(questoes.filter((c) => typeof c === "string").map((c) => c.trim()).filter(Boolean)),
      ];
      if (codigos.length === 0 || codigos.length > examCfg.maxQuestoes) {
        return res.status(400).json({
          erro: `Lista de questões deve conter entre 1 e ${examCfg.maxQuestoes} códigos para a área ${req.user.carreira}.`,
        });
      }

      const levelingTarget = examCfg.nivelamentoQuestoes || 30;
      if (tipo === "nivelamento") {
        if (codigos.length !== levelingTarget) {
          return res.status(400).json({ erro: `O simulado de nivelamento exige exatamente ${levelingTarget} questões.` });
        }
        const allAnswered = codigos.every((codigo) => {
          const ans = Object.prototype.hasOwnProperty.call(respostas, codigo) ? respostas[codigo] : undefined;
          return isValidOptionIndex(ans);
        });
        if (!allAnswered) {
          return res.status(400).json({ erro: `Todas as ${levelingTarget} questões do nivelamento devem ser respondidas.` });
        }
      }

      const { rows } = await db.query("SELECT * FROM questoes WHERE codigo = ANY($1)", [codigos]);
      if (rows.length === 0) {
        return res.status(400).json({ erro: "Nenhuma questão válida encontrada." });
      }
      if (tipo === "nivelamento" && rows.length !== levelingTarget) {
        return res.status(400).json({ erro: `O simulado de nivelamento exige ${levelingTarget} questões válidas.` });
      }

      const { totalQuestoes, totalAcertos, percentual, porMateria, detalhesDb, gabaritoErros } = scoreExam(
        rows,
        respostas,
        codigos
      );

      const inserted = await db.query(
        `INSERT INTO tentativas_simulado (usuario_id, tipo, carreira, total_questoes, total_acertos, percentual, detalhes_materias)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, criado_em`,
        [
          req.user.id,
          tipo,
          req.user.carreira,
          totalQuestoes,
          totalAcertos,
          percentual,
          JSON.stringify(detalhesDb),
        ]
      );

      let nivelamentoConcluido = req.user.nivelamento_concluido;
      if (tipo === "nivelamento") {
        await db.query("UPDATE usuarios SET nivelamento_concluido = TRUE WHERE id = $1", [req.user.id]);
        nivelamentoConcluido = true;
      }

      return res.json({
        tentativaId: inserted.rows[0].id,
        tipo,
        carreira: req.user.carreira,
        total_questoes: totalQuestoes,
        total_acertos: totalAcertos,
        percentual,
        nivelamento_concluido: nivelamentoConcluido,
        porMateria,
        gabaritoErros,
      });
    } catch (e) {
      next(e);
    }
  });

  app.get("/metricas", requireAuth, async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT id, tipo, carreira, total_questoes, total_acertos, percentual, detalhes_materias, criado_em
         FROM tentativas_simulado
         WHERE usuario_id = $1
         ORDER BY criado_em DESC, id DESC`,
        [req.user.id]
      );
      return res.json(buildMetricsReport(rows, req.user.carreira));
    } catch (e) {
      next(e);
    }
  });

  // ---- Admin (Acesso restrito ao banco de questões; sem acesso a usuários ou métricas) ----
  app.get("/admin/check", authLimiter, requireAdmin, (_req, res) => res.json({ ok: true }));

  app.get("/admin/questoes", requireAdmin, async (req, res, next) => {
    try {
      const carreira = String(req.query.carreira || "").trim().toUpperCase();
      const materia = String(req.query.materia || "").trim().toUpperCase();
      const status = String(req.query.status || "").trim().toLowerCase();
      const search = String(req.query.q || "").trim();

      const conditions = [];
      const params = [];

      if (carreira) {
        if (!VALID_CAREERS.includes(carreira)) {
          return res.status(400).json({ erro: "Filtro de carreira inválido." });
        }
        params.push(carreira);
        conditions.push(
          `EXISTS (SELECT 1 FROM questao_carreiras qcf WHERE qcf.questao_id = q.id AND qcf.carreira_sigla = $${params.length})`
        );
      }

      if (materia) {
        if (!VALID_SUBJECTS.includes(materia)) {
          return res.status(400).json({ erro: "Filtro de matéria inválido." });
        }
        params.push(materia);
        conditions.push(`q.materia_sigla = $${params.length}`);
      }

      if (status) {
        if (!VALID_STATUSES.includes(status)) {
          return res.status(400).json({ erro: "Filtro de status inválido." });
        }
        params.push(status);
        conditions.push(`q.status = $${params.length}`);
      }

      if (search) {
        params.push(`%${search}%`);
        conditions.push(
          `(q.codigo ILIKE $${params.length} OR q.subtopico ILIKE $${params.length} OR q.enunciado ILIKE $${params.length})`
        );
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const { rows } = await db.query(
        `SELECT q.*, COALESCE(ARRAY_AGG(qc.carreira_sigla ORDER BY qc.carreira_sigla) FILTER (WHERE qc.carreira_sigla IS NOT NULL), '{}') AS carreiras
         FROM questoes q
         LEFT JOIN questao_carreiras qc ON qc.questao_id = q.id
         ${whereClause}
         GROUP BY q.id
         ORDER BY q.criado_em DESC, q.codigo`,
        params
      );
      res.json(rows.map(adminQuestaoDto));
    } catch (e) {
      next(e);
    }
  });

  app.post("/questoes", requireAdmin, async (req, res, next) => {
    try {
      const normalized = normalizeQuestionInput(req.body);
      if (!normalized.ok) {
        return res.status(400).json({ erro: "dados inválidos", detalhes: normalized.errors });
      }
      const q = normalized.value;
      const codigo = q.codigo || (await generateUniqueQuestionCode(db, q.subject));

      const { rows } = await db.query(
        `INSERT INTO questoes (codigo, materia_sigla, subtopico, dificuldade, enunciado, alternativas, indice_correta, comentario, referencia_normativa, origem, status, hash_conteudo)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)
         RETURNING id, codigo`,
        [
          codigo,
          q.subject,
          q.topic,
          q.difficulty,
          q.stem,
          JSON.stringify(q.options),
          q.correct,
          q.explanation,
          q.referencia_normativa,
          q.origem,
          q.status,
          q.hash_conteudo,
        ]
      );
      const questaoId = rows[0].id;
      await replaceQuestionCareers(db, questaoId, q.carreiras);
      await recordAudit(db, {
        ator: "admin",
        acao: "questao_criada",
        detalhes: { codigo, subject: q.subject, carreiras: q.carreiras },
      });
      return res.status(201).json({ id: codigo, carreiras: q.carreiras });
    } catch (e) {
      if (e && e.code === "23505") {
        return res.status(409).json({ erro: "Questão duplicada (código ou conteúdo já cadastrado)." });
      }
      next(e);
    }
  });

  app.patch("/questoes/:codigo", requireAdmin, async (req, res, next) => {
    try {
      const codigo = typeof req.params.codigo === "string" ? req.params.codigo.trim() : "";
      if (!codigo) {
        return res.status(400).json({ erro: "Código inválido." });
      }
      const existingRes = await db.query(
        `SELECT q.*, COALESCE(ARRAY_AGG(qc.carreira_sigla ORDER BY qc.carreira_sigla) FILTER (WHERE qc.carreira_sigla IS NOT NULL), '{}') AS carreiras
         FROM questoes q
         LEFT JOIN questao_carreiras qc ON qc.questao_id = q.id
         WHERE q.codigo = $1
         GROUP BY q.id`,
        [codigo]
      );
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ erro: "Questão não encontrada." });
      }
      const cur = existingRes.rows[0];
      const mergedPayload = {
        codigo: cur.codigo,
        subject: req.body?.subject ?? cur.materia_sigla,
        topic: req.body?.topic ?? cur.subtopico,
        difficulty: req.body?.difficulty ?? cur.dificuldade,
        stem: req.body?.stem ?? cur.enunciado,
        options: req.body?.options ?? cur.alternativas,
        correct: req.body?.correct !== undefined ? req.body.correct : cur.indice_correta,
        explanation: req.body?.explanation !== undefined ? req.body.explanation : cur.comentario || "",
        referencia_normativa:
          req.body?.referencia_normativa !== undefined
            ? req.body.referencia_normativa
            : cur.referencia_normativa || "",
        origem: req.body?.origem ?? cur.origem ?? "autoral",
        status: req.body?.status ?? cur.status ?? "ativa",
        carreiras: req.body?.carreiras !== undefined ? req.body.carreiras : cur.carreiras,
      };

      const normalized = normalizeQuestionInput(mergedPayload);
      if (!normalized.ok) {
        return res.status(400).json({ erro: "dados inválidos", detalhes: normalized.errors });
      }
      const q = normalized.value;

      const updated = await db.query(
        `UPDATE questoes
         SET materia_sigla = $1, subtopico = $2, dificuldade = $3, enunciado = $4,
             alternativas = $5::jsonb, indice_correta = $6, comentario = $7,
             referencia_normativa = $8, origem = $9, status = $10, hash_conteudo = $11,
             atualizado_em = NOW()
         WHERE id = $12
         RETURNING *`,
        [
          q.subject,
          q.topic,
          q.difficulty,
          q.stem,
          JSON.stringify(q.options),
          q.correct,
          q.explanation,
          q.referencia_normativa,
          q.origem,
          q.status,
          q.hash_conteudo,
          cur.id,
        ]
      );
      await replaceQuestionCareers(db, cur.id, q.carreiras);
      await recordAudit(db, {
        ator: "admin",
        acao: "questao_atualizada",
        detalhes: { codigo, subject: q.subject, status: q.status },
      });

      const dto = adminQuestaoDto({ ...updated.rows[0], carreiras: q.carreiras });
      return res.json(dto);
    } catch (e) {
      if (e && e.code === "23505") {
        return res.status(409).json({ erro: "Já existe outra questão com o mesmo conteúdo." });
      }
      next(e);
    }
  });

  app.delete("/questoes/:codigo", requireAdmin, async (req, res, next) => {
    try {
      const r = await db.query("DELETE FROM questoes WHERE codigo=$1", [req.params.codigo]);
      if (r.rowCount > 0) {
        await recordAudit(db, {
          ator: "admin",
          acao: "questao_excluida",
          detalhes: { codigo: req.params.codigo },
        });
      }
      res.json({ removidas: r.rowCount });
    } catch (e) {
      next(e);
    }
  });

  app.post("/admin/questoes/lote", authLimiter, requireAdmin, async (req, res, next) => {
    try {
      const { questoes, dryRun = false, mode = "skip", nome_arquivo = "", formato = "json" } = req.body || {};
      if (!Array.isArray(questoes) || questoes.length === 0) {
        return res.status(400).json({ erro: "Envie um array não vazio em 'questoes'." });
      }
      if (questoes.length > MAX_BULK_ITEMS) {
        return res.status(400).json({ erro: `Limite máximo de ${MAX_BULK_ITEMS} questões por lote.` });
      }
      if (!["skip", "upsert"].includes(mode)) {
        return res.status(400).json({ erro: "Modo inválido. Use 'skip' ou 'upsert'." });
      }

      const { validItems, errors, duplicateCount } = validateBatch(questoes);

      if (dryRun) {
        const hashes = validItems.map((q) => q.hash_conteudo);
        const codigos = validItems.map((q) => q.codigo).filter(Boolean);
        let existingHashSet = new Set();
        let existingCodeSet = new Set();

        if (hashes.length > 0 || codigos.length > 0) {
          const existingRes = await db.query(
            "SELECT codigo, hash_conteudo FROM questoes WHERE hash_conteudo = ANY($1) OR codigo = ANY($2)",
            [hashes, codigos]
          );
          existingHashSet = new Set(existingRes.rows.map((r) => r.hash_conteudo).filter(Boolean));
          existingCodeSet = new Set(existingRes.rows.map((r) => r.codigo).filter(Boolean));
        }

        let duplicadasNoBanco = 0;
        let novas = 0;
        for (const q of validItems) {
          if (existingHashSet.has(q.hash_conteudo) || (q.codigo && existingCodeSet.has(q.codigo))) {
            duplicadasNoBanco += 1;
          } else {
            novas += 1;
          }
        }

        return res.json({
          dryRun: true,
          mode,
          totalRecebidas: questoes.length,
          validas: validItems.length,
          novas,
          atualizaveis: mode === "upsert" ? duplicadasNoBanco : 0,
          duplicadasNoBanco,
          duplicadasNoLote: duplicateCount,
          erros: errors,
        });
      }

      const client = typeof db.connect === "function" ? await db.connect() : db;
      const releaseClient = typeof client.release === "function" ? () => client.release() : () => {};
      let inTx = false;

      try {
        await client.query("BEGIN");
        inTx = true;

        const batchRes = await client.query(
          `INSERT INTO importacoes_lote (nome_arquivo, formato, modo, total_recebidas, total_erros)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [
            String(nome_arquivo || "lote-admin").slice(0, 180),
            formato === "csv" ? "csv" : "json",
            mode,
            questoes.length,
            errors.length,
          ]
        );
        const importacaoId = batchRes.rows[0].id;

        let inseridas = 0;
        let atualizadas = 0;
        let ignoradas = duplicateCount;

        for (const q of validItems) {
          const existing = await client.query(
            "SELECT id, codigo FROM questoes WHERE hash_conteudo = $1 OR ($2::text IS NOT NULL AND codigo = $2) LIMIT 1",
            [q.hash_conteudo, q.codigo]
          );

          if (existing.rows.length > 0) {
            if (mode === "upsert") {
              const questaoId = existing.rows[0].id;
              await client.query(
                `UPDATE questoes
                 SET materia_sigla = $1, subtopico = $2, dificuldade = $3, enunciado = $4,
                     alternativas = $5::jsonb, indice_correta = $6, comentario = $7,
                     referencia_normativa = $8, origem = $9, status = $10, hash_conteudo = $11,
                     atualizado_em = NOW()
                 WHERE id = $12`,
                [
                  q.subject,
                  q.topic,
                  q.difficulty,
                  q.stem,
                  JSON.stringify(q.options),
                  q.correct,
                  q.explanation,
                  q.referencia_normativa,
                  q.origem,
                  q.status,
                  q.hash_conteudo,
                  questaoId,
                ]
              );
              await replaceQuestionCareers(client, questaoId, q.carreiras);
              atualizadas += 1;
            } else {
              ignoradas += 1;
            }
            continue;
          }

          const codigo = q.codigo || (await generateUniqueQuestionCode(client, q.subject));
          const inserted = await client.query(
            `INSERT INTO questoes (codigo, materia_sigla, subtopico, dificuldade, enunciado, alternativas, indice_correta, comentario, referencia_normativa, origem, status, hash_conteudo, importacao_id)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13)
             RETURNING id`,
            [
              codigo,
              q.subject,
              q.topic,
              q.difficulty,
              q.stem,
              JSON.stringify(q.options),
              q.correct,
              q.explanation,
              q.referencia_normativa,
              q.origem,
              q.status,
              q.hash_conteudo,
              importacaoId,
            ]
          );
          await replaceQuestionCareers(client, inserted.rows[0].id, q.carreiras);
          inseridas += 1;
        }

        await client.query(
          `UPDATE importacoes_lote
           SET total_inseridas = $1, total_atualizadas = $2, total_ignoradas = $3, total_erros = $4
           WHERE id = $5`,
          [inseridas, atualizadas, ignoradas, errors.length, importacaoId]
        );
        await recordAudit(client, {
          ator: "admin",
          acao: "lote_importado",
          detalhes: { importacaoId, mode, inseridas, atualizadas, ignoradas, erros: errors.length },
        });
        await client.query("COMMIT");
        inTx = false;

        return res.status(201).json({
          importacaoId,
          mode,
          totalRecebidas: questoes.length,
          inseridas,
          atualizadas,
          ignoradas,
          duplicadasNoLote: duplicateCount,
          erros: errors,
        });
      } catch (err) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => {});
        }
        throw err;
      } finally {
        releaseClient();
      }
    } catch (e) {
      next(e);
    }
  });

  app.get("/admin/importacoes", requireAdmin, async (_req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT id, nome_arquivo, formato, modo, total_recebidas, total_inseridas, total_atualizadas, total_ignoradas, total_erros, criado_em
         FROM importacoes_lote
         ORDER BY criado_em DESC, id DESC
         LIMIT 20`
      );
      res.json(rows);
    } catch (e) {
      next(e);
    }
  });

  app.delete("/admin/importacoes/:id", requireAdmin, async (req, res, next) => {
    try {
      const importacaoId = Number.parseInt(req.params.id, 10);
      if (!Number.isInteger(importacaoId) || importacaoId <= 0) {
        return res.status(400).json({ erro: "ID de importação inválido." });
      }
      const existing = await db.query("SELECT id FROM importacoes_lote WHERE id = $1", [importacaoId]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ erro: "Importação não encontrada." });
      }
      const deletedQuestions = await db.query("DELETE FROM questoes WHERE importacao_id = $1", [importacaoId]);
      await db.query("DELETE FROM importacoes_lote WHERE id = $1", [importacaoId]);
      await recordAudit(db, {
        ator: "admin",
        acao: "lote_revertido",
        detalhes: { importacaoId, removidas: deletedQuestions.rowCount },
      });
      return res.json({ ok: true, removidas: deletedQuestions.rowCount });
    } catch (e) {
      next(e);
    }
  });

  app.use((_req, res) => res.status(404).json({ erro: "Rota não encontrada" }));
  // Não vaza detalhes de erro ao cliente nem dados pessoais nos logs
  app.use((err, _req, res, _next) => {
    if (err && err.type === "entity.too.large") {
      return res.status(413).json({ erro: "Payload excede o limite permitido." });
    }
    if (err && err.type === "entity.parse.failed") {
      return res.status(400).json({ erro: "JSON inválido" });
    }
    console.error("Erro interno na API:", {
      name: err && err.name ? err.name : "Error",
      code: err && err.code ? err.code : undefined,
    });
    return res.status(500).json({ erro: "Erro interno" });
  });

  return app;
}

const app = createApp();

if (require.main === module) {
  const PORT = process.env.PORT || 3000; // O Railway define PORT sozinho
  if (app.locals.usingFallbackAuthSecret) {
    console.warn(
      "Aviso: AUTH_SECRET não definido; usando segredo fallback derivado. Configure AUTH_SECRET em produção."
    );
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`API escutando em 0.0.0.0:${PORT}`);
    init()
      .then(() => {
        app.setDbStatus("connected");
        console.log("Banco PostgreSQL inicializado com sucesso");
      })
      .catch((e) => {
        app.setDbStatus("error");
        console.error("Aviso ao conectar no banco:", e.message);
      });
  });
}

module.exports = { createApp, app };
