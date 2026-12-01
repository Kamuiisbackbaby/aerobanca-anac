const CARREIRAS = Object.freeze([
  {
    sigla: "PP",
    nome: "Piloto Privado",
    subtitulo: "PPA / PPH • Avião e Helicóptero",
    grupo: "Pilotagem",
    ordem: 1,
    materias: ["MET", "NAV", "RPA", "CT", "TSV"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 100,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 180,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 54,
      presetsQuestoes: Object.freeze([10, 20, 30, 50, 100]),
      resumoRegra: "Prova ANAC PP: até 100 questões (5×20) • até 3h00 (180 min)",
    }),
  },
  {
    sigla: "PC",
    nome: "Piloto Comercial",
    subtitulo: "PCA / PCH • Operação Comercial",
    grupo: "Pilotagem",
    ordem: 2,
    materias: ["MET", "NAV", "RPA", "CT", "TSV", "PPB"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 100,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 225,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 68,
      presetsQuestoes: Object.freeze([10, 20, 30, 50, 100]),
      resumoRegra: "Prova ANAC PC: até 100 questões (5×20) • até 3h45 (225 min)",
    }),
  },
  {
    sigla: "IFR",
    nome: "Voo por Instrumentos",
    subtitulo: "Habilitação IFR • Regras & Navegação",
    grupo: "Pilotagem",
    ordem: 3,
    materias: ["MET", "NAV", "RPA"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 60,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 165,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 83,
      presetsQuestoes: Object.freeze([10, 20, 30, 60]),
      resumoRegra: "Prova ANAC IFR: até 60 questões (3×20) • até 2h45 (165 min)",
    }),
  },
  {
    sigla: "PLA",
    nome: "Linha Aérea",
    subtitulo: "PLA / PLH • Transporte Aéreo",
    grupo: "Pilotagem",
    ordem: 4,
    materias: ["MET", "NAV", "RPA", "CT", "TSV", "PPB"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 80,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 240,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 90,
      presetsQuestoes: Object.freeze([10, 20, 40, 80]),
      resumoRegra: "Prova ANAC PLA: até 80 questões • até 4h00 (240 min)",
    }),
  },
  {
    sigla: "INV",
    nome: "Instrutor de Voo",
    subtitulo: "INVA / INVH • Instrução Aérea",
    grupo: "Instrução",
    ordem: 5,
    materias: ["DID", "RPA", "MET", "NAV", "TSV"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 20,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 30,
      nivelamentoQuestoes: 20,
      nivelamentoTempoMin: 30,
      presetsQuestoes: Object.freeze([5, 10, 15, 20]),
      resumoRegra: "Prova ANAC INV: até 20 questões • até 30 min",
    }),
  },
  {
    sigla: "CMS",
    nome: "Comissário de Voo",
    subtitulo: "4 Blocos • Cabine & Emergência",
    grupo: "Tripulação de Cabine",
    ordem: 6,
    materias: ["ESS", "LEGA", "PSS", "CGA"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 80,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 120,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 45,
      presetsQuestoes: Object.freeze([10, 20, 40, 80]),
      resumoRegra: "Prova ANAC CMS: até 80 questões (4×20) • até 2h00 (120 min)",
    }),
  },
  {
    sigla: "MMA",
    nome: "Mecânico MMA",
    subtitulo: "Básico + CEL / GMP / AVI",
    grupo: "Manutenção",
    ordem: 7,
    materias: ["BAS", "CEL", "GMP", "AVI"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 80,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 120,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 45,
      presetsQuestoes: Object.freeze([10, 20, 40, 80]),
      resumoRegra: "Prova ANAC MMA: até 80 questões (4 módulos × 20) • até 2h00 (120 min)",
    }),
  },
  {
    sigla: "DOV",
    nome: "Despachante DOV",
    subtitulo: "Despacho Operacional de Voo",
    grupo: "Operações",
    ordem: 8,
    materias: ["MET", "NAV", "RPA", "PPB", "TSV"],
    exame: Object.freeze({
      minQuestoes: 5,
      maxQuestoes: 100,
      padraoQuestoes: 20,
      minTempoMin: 5,
      maxTempoMin: 240,
      nivelamentoQuestoes: 30,
      nivelamentoTempoMin: 72,
      presetsQuestoes: Object.freeze([10, 20, 30, 50, 100]),
      resumoRegra: "Prova ANAC DOV: até 100 questões (Mód. 1) • até 4h00 (240 min)",
    }),
  },
]);

const MATERIAS = Object.freeze([
  {
    sigla: "MET",
    nome: "Meteorologia Aeronáutica",
    descricao: "Análise de METAR/TAF, altimetria (QNH/QNE), massas de ar, frentes, gelo, turbulência e nuvens convectivas.",
    topicos: ["METAR & TAF", "Altimetria Bárica", "Nuvens & Nevoeiros", "Frentes & Trovoadas"],
    ordem: 1,
  },
  {
    sigla: "NAV",
    nome: "Navegação Aérea",
    descricao: "Proas e rumos, declinação magnética, fuso horário UTC, escalas, triângulo de vento e radionavegação/RNAV.",
    topicos: ["Magnetismo & Proas", "Fuso Horário UTC", "Velocidades & Vento", "VOR / RNAV / Cartas"],
    ordem: 2,
  },
  {
    sigla: "RPA",
    nome: "Regulamentos de Tráfego Aéreo",
    descricao: "Regras do ar (ICA 100-12), mínimos VFR/IFR, espaços aéreos (Classes A–G), plano de voo e fraseologia.",
    topicos: ["Espaços Aéreos", "Mínimos VFR & IFR", "Circuito & Precedência", "Plano de Voo & ATC"],
    ordem: 3,
  },
  {
    sigla: "CT",
    nome: "Conhecimentos Técnicos e Motores",
    descricao: "Motores a pistão e turbina, sistemas elétrico, hidráulico, combustível, magnetos e instrumentos Pitot-Estático.",
    topicos: ["Motores & Turbina", "Ignição & Mistura", "Pitot-Estático & Giro", "Sistemas da Aeronave"],
    ordem: 4,
  },
  {
    sigla: "TSV",
    nome: "Teoria de Voo",
    descricao: "Aerodinâmica de baixa e alta velocidade, sustentação, arrasto, estol, fator de carga, estabilidade e efeito solo.",
    topicos: ["Sustentação & Estol", "Arrasto & Flapes", "Fator de Carga", "Estabilidade & Mach"],
    ordem: 5,
  },
  {
    sigla: "PPB",
    nome: "Performance, Peso e Balanceamento",
    descricao: "Cálculo de CG (%CMA), limites estruturais (MTOW/MLW/MZFW), comprimentos de pista (TODA/ASDA) e planejamento.",
    topicos: ["Centro de Gravidade", "Limites Estruturais", "Distâncias de Pista", "Combustível & ETOPS"],
    ordem: 6,
  },
  {
    sigla: "DID",
    nome: "Didática e Pedagogia Aeronáutica",
    descricao: "Processo ensino-aprendizagem na aviação, briefing/debriefing, avaliação prática, CRM e fatores humanos na instrução.",
    topicos: ["Teorias de Aprendizagem", "Briefing & Debriefing", "Fatores Humanos & CRM", "Avaliação de Instrução"],
    ordem: 7,
  },
  {
    sigla: "ESS",
    nome: "Emergência, Segurança e Sobrevivência",
    descricao: "Evacuação em 90s, combate a incêndio a bordo, despressurização, equipamentos de emergência e sobrevivência.",
    topicos: ["Evacuação & Fogo", "Despressurização", "Equipamentos de Bordo", "Sobrevivência Selva/Mar"],
    ordem: 8,
  },
  {
    sigla: "LEGA",
    nome: "Regulamentação da Profissão e Aviação Civil",
    descricao: "Lei do Aeronauta (Lei 13.475/2017), CBAer (Lei 7.565/1986), RBAC 63/91/121, jornadas, folgas e AVSEC.",
    topicos: ["Lei do Aeronauta", "Jornada & Repouso", "CBAer & ANAC", "AVSEC & SGSO"],
    ordem: 9,
  },
  {
    sigla: "PSS",
    nome: "Primeiros Socorros e Medicina Aeroespacial",
    descricao: "Fisiologia da altitude, hipóxia, disbarismos, RCP, uso de DEA, engasgo, hemorragias e emergências médicas a bordo.",
    topicos: ["Hipóxia & Disbarismos", "RCP & DEA", "Traumas & Hemorragias", "Mal Súbito a Bordo"],
    ordem: 10,
  },
  {
    sigla: "CGA",
    nome: "Conhecimentos Gerais de Aeronaves",
    descricao: "Estrutura da aeronave, portas e saídas, sistemas de oxigênio, pressurização, ar-condicionado e princípios de voo para cabine.",
    topicos: ["Estrutura & Portas", "Pressurização & Oxigênio", "Sistemas de Cabine", "Motores & Aerodinâmica"],
    ordem: 11,
  },
  {
    sigla: "BAS",
    nome: "MMA — Módulo Básico",
    descricao: "Matemática e física aplicadas, desenho técnico, ferramentas, metrologia, materiais, corrosão, RBAC 43/65 e fatores humanos.",
    topicos: ["Física & Matemática", "Metrologia & Desenho", "Materiais & Corrosão", "RBAC 43 / 65 & Peso"],
    ordem: 12,
  },
  {
    sigla: "CEL",
    nome: "MMA — Célula",
    descricao: "Estruturas metálicas e compostas, superfícies de comando, trem de pouso, sistemas hidráulico, pneumático e proteção contra gelo.",
    topicos: ["Estruturas & Reparos", "Hidráulico & Pneumático", "Trem de Pouso & Freios", "Controles & Pressurização"],
    ordem: 13,
  },
  {
    sigla: "GMP",
    nome: "MMA — Grupo Motopropulsor",
    descricao: "Motores convencionais e a reação, sistemas de combustível, ignição, lubrificação, arrefecimento, hélices e inspeção.",
    topicos: ["Pistão & Turbina", "Ignição & Combustível", "Lubrificação & Hélices", "Operação & Inspeção"],
    ordem: 14,
  },
  {
    sigla: "AVI",
    nome: "MMA — Aviônicos",
    descricao: "Eletricidade e eletrônica digital, sistemas elétricos de bordo, instrumentos Pitot-Estático/giroscópicos, comunicação e navegação.",
    topicos: ["Eletricidade & Digital", "Instrumentos de Bordo", "Comunicação & Nav", "Piloto Automático"],
    ordem: 15,
  },
]);

const VALID_CAREERS = Object.freeze(CARREIRAS.map((c) => c.sigla));
const VALID_SUBJECTS = Object.freeze(MATERIAS.map((m) => m.sigla));

const SUBJECT_NAMES = Object.freeze(
  MATERIAS.reduce((acc, m) => {
    acc[m.sigla] = m.nome;
    return acc;
  }, {})
);

const CARREIRA_MATERIAS = Object.freeze(
  CARREIRAS.reduce((acc, c) => {
    acc[c.sigla] = Object.freeze([...c.materias]);
    return acc;
  }, {})
);

const SUBJECT_DEFAULT_CAREERS = Object.freeze(
  VALID_SUBJECTS.reduce((acc, sigla) => {
    acc[sigla] = Object.freeze(CARREIRAS.filter((c) => c.materias.includes(sigla)).map((c) => c.sigla));
    return acc;
  }, {})
);

function getSubjectsForCareer(carreira) {
  const found = CARREIRAS.find((c) => c.sigla === carreira);
  return found ? [...found.materias] : [...CARREIRAS[0].materias];
}

function getDefaultCareersForSubject(sigla) {
  return SUBJECT_DEFAULT_CAREERS[sigla] ? [...SUBJECT_DEFAULT_CAREERS[sigla]] : [];
}

function getExamConfigForCareer(carreira) {
  const found = CARREIRAS.find((c) => c.sigla === carreira);
  return found ? found.exame : CARREIRAS[0].exame;
}

function getRecommendedTimeMinutes(carreira, quantidade) {
  const cfg = getExamConfigForCareer(carreira);
  const parsed = Number.parseInt(String(quantidade), 10);
  const qty = Number.isFinite(parsed)
    ? Math.min(cfg.maxQuestoes, Math.max(cfg.minQuestoes, parsed))
    : cfg.padraoQuestoes;
  return Math.min(
    cfg.maxTempoMin,
    Math.max(cfg.minTempoMin, Math.round((qty / cfg.maxQuestoes) * cfg.maxTempoMin))
  );
}

module.exports = {
  CARREIRAS,
  MATERIAS,
  VALID_CAREERS,
  VALID_SUBJECTS,
  SUBJECT_NAMES,
  CARREIRA_MATERIAS,
  SUBJECT_DEFAULT_CAREERS,
  getSubjectsForCareer,
  getDefaultCareersForSubject,
  getExamConfigForCareer,
  getRecommendedTimeMinutes,
};
