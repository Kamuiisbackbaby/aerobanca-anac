#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { pool, init } = require("../src/db");
const { parseCsvQuestions, validateBatch } = require("../src/question-importer");

function parseArgs(argv) {
  const opts = { file: "", dryRun: false, mode: "skip" };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--file" && argv[i + 1]) {
      opts.file = argv[++i];
    } else if (arg.startsWith("--file=")) {
      opts.file = arg.slice(7);
    } else if (arg.startsWith("--mode=")) {
      opts.mode = arg.slice(7);
    } else if (arg === "--mode" && argv[i + 1]) {
      opts.mode = argv[++i];
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.file) {
    console.error("Uso: node api/scripts/import-questions.js --file <caminho.json|csv> [--dry-run] [--mode=skip|upsert]");
    process.exitCode = 1;
    return;
  }
  if (!["skip", "upsert"].includes(opts.mode)) {
    console.error("Modo inválido. Use --mode=skip ou --mode=upsert.");
    process.exitCode = 1;
    return;
  }

  const resolved = path.resolve(process.cwd(), opts.file);
  if (!fs.existsSync(resolved)) {
    console.error(`Arquivo não encontrado: ${resolved}`);
    process.exitCode = 1;
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const rawContent = fs.readFileSync(resolved, "utf8");
  let rawItems;
  let formato = "json";

  if (ext === ".csv") {
    formato = "csv";
    rawItems = parseCsvQuestions(rawContent);
  } else {
    const parsed = JSON.parse(rawContent);
    rawItems = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.questoes) ? parsed.questoes : null;
  }

  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    console.error("Nenhuma questão válida encontrada no arquivo.");
    process.exitCode = 1;
    return;
  }

  const { validItems, errors, duplicateCount } = validateBatch(rawItems);
  console.log(`Arquivo: ${path.basename(resolved)} (${formato})`);
  console.log(`Recebidas: ${rawItems.length} | Válidas: ${validItems.length} | Duplicadas no lote: ${duplicateCount} | Erros: ${errors.length}`);

  if (errors.length > 0) {
    console.log("Primeiros erros de validação:", JSON.stringify(errors.slice(0, 10), null, 2));
  }

  if (opts.dryRun) {
    console.log("Dry-run concluído sem gravar no banco.");
    return;
  }

  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL não configurada. Defina DATABASE_URL ou use --dry-run.");
    process.exitCode = 1;
    return;
  }

  await init(pool);
  const client = await pool.connect();
  let inseridas = 0;
  let atualizadas = 0;
  let ignoradas = duplicateCount;

  try {
    await client.query("BEGIN");
    const batchRes = await client.query(
      `INSERT INTO importacoes_lote (nome_arquivo, formato, modo, total_recebidas, total_erros)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [path.basename(resolved), formato, opts.mode, rawItems.length, errors.length]
    );
    const importacaoId = batchRes.rows[0].id;

    for (const q of validItems) {
      const existing = await client.query(
        "SELECT id, codigo FROM questoes WHERE hash_conteudo = $1 OR ($2::text IS NOT NULL AND codigo = $2) LIMIT 1",
        [q.hash_conteudo, q.codigo]
      );

      let questaoId;
      if (existing.rows.length > 0) {
        if (opts.mode === "upsert") {
          questaoId = existing.rows[0].id;
          await client.query(
            `UPDATE questoes
             SET materia_sigla = $1, subtopico = $2, dificuldade = $3, enunciado = $4,
                 alternativas = $5::jsonb, indice_correta = $6, comentario = $7,
                 referencia_normativa = $8, origem = $9, status = $10, hash_conteudo = $11, atualizado_em = NOW()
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
          await client.query("DELETE FROM questao_carreiras WHERE questao_id = $1", [questaoId]);
          for (const carreira of q.carreiras) {
            await client.query(
              "INSERT INTO questao_carreiras (questao_id, carreira_sigla) VALUES ($1, $2) ON CONFLICT DO NOTHING",
              [questaoId, carreira]
            );
          }
          atualizadas += 1;
        } else {
          ignoradas += 1;
        }
        continue;
      }

      let codigo = q.codigo;
      if (!codigo) {
        const seq = await client.query("SELECT nextval('seq_questoes_codigo') AS n");
        codigo = `${q.subject}-${String(seq.rows[0].n).padStart(4, "0")}`;
      }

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
      questaoId = inserted.rows[0].id;
      for (const carreira of q.carreiras) {
        await client.query(
          "INSERT INTO questao_carreiras (questao_id, carreira_sigla) VALUES ($1, $2) ON CONFLICT DO NOTHING",
          [questaoId, carreira]
        );
      }
      inseridas += 1;
    }

    await client.query(
      `UPDATE importacoes_lote
       SET total_inseridas = $1, total_atualizadas = $2, total_ignoradas = $3, total_erros = $4
       WHERE id = $5`,
      [inseridas, atualizadas, ignoradas, errors.length, importacaoId]
    );
    await client.query(
      `INSERT INTO audit_logs (ator, acao, detalhes) VALUES ('sistema', 'lote_importado_cli', $1::jsonb)`,
      [JSON.stringify({ importacaoId, inseridas, atualizadas, ignoradas, erros: errors.length })]
    );
    await client.query("COMMIT");
    console.log(`Importação #${importacaoId} concluída -> inseridas: ${inseridas}, atualizadas: ${atualizadas}, ignoradas: ${ignoradas}, erros: ${errors.length}`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Falha na importação:", err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
