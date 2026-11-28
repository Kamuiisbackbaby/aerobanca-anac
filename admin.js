// ============================================================================
// ADMIN (/admin) — Gestão exclusiva do banco de questões (API Railway)
// ============================================================================

const SUBJECT_DEFAULT_CAREERS = Object.freeze({
  MET: ['PP', 'PC', 'IFR', 'PLA', 'INV', 'DOV'],
  NAV: ['PP', 'PC', 'IFR', 'PLA', 'INV', 'DOV'],
  RPA: ['PP', 'PC', 'IFR', 'PLA', 'INV', 'DOV'],
  CT: ['PP', 'PC', 'PLA'],
  TSV: ['PP', 'PC', 'PLA', 'INV', 'DOV'],
  PPB: ['PC', 'PLA', 'DOV'],
  DID: ['INV'],
  ESS: ['CMS'],
  LEGA: ['CMS'],
  PSS: ['CMS'],
  CGA: ['CMS'],
  BAS: ['MMA'],
  CEL: ['MMA'],
  GMP: ['MMA'],
  AVI: ['MMA'],
});

const AdminApi = (() => {
  const API_URL = typeof window.AEROBANCA_API_URL === 'string' ? window.AEROBANCA_API_URL : '';
  const KEY = 'aerobanca_admin_token';

  const enabled = () => API_URL !== '';
  const getToken = () => {
    try {
      return sessionStorage.getItem(KEY) || '';
    } catch {
      return '';
    }
  };
  const setToken = (t) => {
    try {
      sessionStorage.setItem(KEY, t);
    } catch {
      // Ignora erro de armazenamento
    }
  };
  const logout = () => {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // Ignora erro de armazenamento
    }
  };

  async function call(path, options = {}) {
    if (!enabled()) {
      throw new Error('URL da API não configurada em config.js.');
    }
    const res = await fetch(API_URL + path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getToken()}`,
        ...(options.headers || {}),
      },
    });

    const data = await res.json().catch(() => null);
    if (res.status === 401) {
      logout();
      throw new Error((data && data.erro) || 'Token inválido ou expirado.');
    }
    if (!res.ok) {
      const details = data && Array.isArray(data.detalhes) ? ` (${data.detalhes.join('; ')})` : '';
      throw new Error(((data && data.erro) || `Erro na API (${res.status})`) + details);
    }
    return data;
  }

  return {
    url: API_URL,
    enabled,
    isLoggedIn: () => getToken() !== '',
    async login(token) {
      setToken(token);
      try {
        await call('/admin/check');
      } catch (e) {
        logout();
        throw e;
      }
    },
    logout,
    catalogo: () => fetch(API_URL + '/catalogo').then((r) => r.json()),
    list: (filters = {}) => {
      const params = new URLSearchParams();
      if (filters.carreira) params.set('carreira', filters.carreira);
      if (filters.materia) params.set('materia', filters.materia);
      if (filters.status) params.set('status', filters.status);
      if (filters.q) params.set('q', filters.q);
      const qs = params.toString();
      return call(`/admin/questoes${qs ? `?${qs}` : ''}`);
    },
    criar: (q) => call('/questoes', { method: 'POST', body: JSON.stringify(q) }),
    atualizar: (codigo, q) =>
      call(`/questoes/${encodeURIComponent(codigo)}`, { method: 'PATCH', body: JSON.stringify(q) }),
    remover: (codigo) => call(`/questoes/${encodeURIComponent(codigo)}`, { method: 'DELETE' }),
    importarLote: (payload) => call('/admin/questoes/lote', { method: 'POST', body: JSON.stringify(payload) }),
    listarImportacoes: () => call('/admin/importacoes'),
    reverterImportacao: (id) =>
      call(`/admin/importacoes/${encodeURIComponent(String(id))}`, { method: 'DELETE' }),
  };
})();

window.AdminApi = AdminApi;

// Parser CSV cliente compatível com o backend
function splitCsvRowsClient(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ''));
}

function parseBulkInput(rawText) {
  const clean = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!clean) {
    throw new Error('Cole um conteúdo JSON ou CSV ou selecione um arquivo primeiro.');
  }

  if (clean.startsWith('[') || clean.startsWith('{')) {
    const parsed = JSON.parse(clean);
    const items = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.questoes) ? parsed.questoes : null;
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('O JSON precisa conter um array não vazio de questões.');
    }
    return { formato: 'json', items };
  }

  const firstNewline = clean.search(/\r?\n/);
  const headerLine = firstNewline === -1 ? clean : clean.slice(0, firstNewline);
  const delimiter = (headerLine.match(/;/g) || []).length > (headerLine.match(/,/g) || []).length ? ';' : ',';
  const rows = splitCsvRowsClient(clean, delimiter);
  if (rows.length < 2) {
    throw new Error('O CSV deve conter cabeçalho e pelo menos uma linha de questão.');
  }

  const normalizeKey = (h) =>
    String(h || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '_');

  const aliases = {
    codigo: 'codigo',
    id: 'codigo',
    materia: 'subject',
    subject: 'subject',
    materia_sigla: 'subject',
    carreiras: 'carreiras',
    carreira: 'carreiras',
    subtopico: 'topic',
    topic: 'topic',
    dificuldade: 'difficulty',
    difficulty: 'difficulty',
    enunciado: 'stem',
    stem: 'stem',
    alt_a: 'alt_a',
    opt_a: 'alt_a',
    alternativa_a: 'alt_a',
    a: 'alt_a',
    alt_b: 'alt_b',
    opt_b: 'alt_b',
    alternativa_b: 'alt_b',
    b: 'alt_b',
    alt_c: 'alt_c',
    opt_c: 'alt_c',
    alternativa_c: 'alt_c',
    c: 'alt_c',
    alt_d: 'alt_d',
    opt_d: 'alt_d',
    alternativa_d: 'alt_d',
    d: 'alt_d',
    correta: 'correct',
    gabarito: 'correct',
    correct: 'correct',
    comentario: 'explanation',
    explanation: 'explanation',
    referencia: 'referencia_normativa',
    referencia_normativa: 'referencia_normativa',
    origem: 'origem',
    status: 'status',
  };

  const headers = rows[0].map((h) => aliases[normalizeKey(h)] || normalizeKey(h));
  const items = [];
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = cols[idx] !== undefined ? String(cols[idx]).trim() : '';
    });
    if (obj.alt_a !== undefined || obj.alt_b !== undefined || obj.alt_c !== undefined || obj.alt_d !== undefined) {
      obj.options = [obj.alt_a || '', obj.alt_b || '', obj.alt_c || '', obj.alt_d || ''];
    }
    items.push(obj);
  }
  return { formato: 'csv', items };
}

function downloadBlob(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

document.addEventListener('DOMContentLoaded', () => {
  const gate = document.getElementById('adminGate');
  if (!gate) return;

  const workspace = document.getElementById('adminWorkspace');
  const gateStatus = document.getElementById('adminGateStatus');
  const tokenInput = document.getElementById('adminTokenInput');
  const loginBtn = document.getElementById('adminLoginBtn');
  const logoutBtn = document.getElementById('adminLogoutBtn');

  const tabButtons = Array.from(document.querySelectorAll('[data-admin-tab]'));
  const panelSingle = document.getElementById('adminPanelSingle');
  const panelBulk = document.getElementById('adminPanelBulk');
  const panelBatches = document.getElementById('adminPanelBatches');

  const form = document.getElementById('addQuestionForm');
  const editCodeInput = document.getElementById('editQuestionCode');
  const editBanner = document.getElementById('editModeBanner');
  const editModeText = document.getElementById('editModeText');
  const cancelEditBtn = document.getElementById('cancelEditBtn');
  const singleFormTitle = document.getElementById('singleFormTitle');
  const saveQuestionBtn = document.getElementById('saveQuestionBtn');
  const formFeedback = document.getElementById('formFeedback');
  const subjectSelect = document.getElementById('newQSubject');
  const careerCheckboxes = Array.from(document.querySelectorAll('input[name="qCareer"]'));

  const filterCareer = document.getElementById('filterCareerSelect');
  const filterSubject = document.getElementById('filterSubjectSelect');
  const filterStatus = document.getElementById('filterStatusSelect');
  const filterSearch = document.getElementById('filterSearchInput');
  const exportJsonBtn = document.getElementById('exportJsonBtn');
  const listEl = document.getElementById('adminCloudList');

  const totalCountEl = document.getElementById('adminTotalCount');
  const activeCountEl = document.getElementById('adminActiveCount');
  const sharedCountEl = document.getElementById('adminSharedCount');

  const bulkFileInput = document.getElementById('bulkFileInput');
  const bulkModeSelect = document.getElementById('bulkModeSelect');
  const bulkPayloadInput = document.getElementById('bulkPayloadInput');
  const bulkDryRunBtn = document.getElementById('bulkDryRunBtn');
  const bulkImportBtn = document.getElementById('bulkImportBtn');
  const bulkFeedback = document.getElementById('bulkFeedback');
  const bulkResultBox = document.getElementById('bulkResultBox');
  const downloadJsonTemplateBtn = document.getElementById('downloadJsonTemplateBtn');
  const downloadCsvTemplateBtn = document.getElementById('downloadCsvTemplateBtn');

  const refreshBatchesBtn = document.getElementById('refreshBatchesBtn');
  const batchesListEl = document.getElementById('adminBatchesList');

  let currentLoadedItems = [];
  let activeFileName = '';
  let searchDebounce = null;

  function showBoxMessage(el, msg, tone = 'error') {
    if (!el) return;
    el.classList.remove('hidden', 'error', 'success');
    if (!msg) {
      el.textContent = '';
      el.classList.add('hidden');
      return;
    }
    el.textContent = msg;
    el.classList.add(tone === 'success' ? 'success' : 'error');
  }

  function applyCareerCheckboxes(selectedList) {
    const allowed = new Set(selectedList);
    careerCheckboxes.forEach((cb) => {
      cb.checked = allowed.has(cb.value);
    });
  }

  function syncDefaultCareersForSubject() {
    if (editCodeInput && editCodeInput.value) return;
    const subj = subjectSelect ? subjectSelect.value : 'MET';
    applyCareerCheckboxes(SUBJECT_DEFAULT_CAREERS[subj] || ['PP']);
  }

  function switchTab(tabName) {
    tabButtons.forEach((btn) => {
      const isMatch = btn.getAttribute('data-admin-tab') === tabName;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
    if (panelSingle) panelSingle.classList.toggle('hidden', tabName !== 'single');
    if (panelBulk) panelBulk.classList.toggle('hidden', tabName !== 'bulk');
    if (panelBatches) panelBatches.classList.toggle('hidden', tabName !== 'batches');
    if (tabName === 'batches') {
      renderBatchesList();
    }
  }

  function exitEditMode() {
    if (editCodeInput) editCodeInput.value = '';
    if (editBanner) editBanner.classList.add('hidden');
    if (singleFormTitle) singleFormTitle.textContent = 'Cadastrar Nova Questão Preparatória';
    if (saveQuestionBtn) saveQuestionBtn.textContent = 'Salvar Questão';
    if (form) form.reset();
    syncDefaultCareersForSubject();
  }

  function startEditQuestion(q) {
    switchTab('single');
    if (editCodeInput) editCodeInput.value = q.id;
    if (editBanner) editBanner.classList.remove('hidden');
    if (editModeText) editModeText.textContent = `Editando questão ${q.id} `;
    if (singleFormTitle) singleFormTitle.textContent = `Editar Questão ${q.id}`;
    if (saveQuestionBtn) saveQuestionBtn.textContent = 'Atualizar Questão';

    if (subjectSelect) subjectSelect.value = q.subject || 'MET';
    document.getElementById('newQTopic').value = q.topic || '';
    document.getElementById('newQDifficulty').value = q.difficulty || 'Banca ANAC';
    document.getElementById('newQStatus').value = q.status || 'ativa';
    document.getElementById('newQOrigin').value = q.origem || 'autoral';
    document.getElementById('newQRef').value = q.referencia_normativa || '';
    document.getElementById('newQStem').value = q.stem || '';
    const opts = Array.isArray(q.options) ? q.options : [];
    document.getElementById('newQOptA').value = opts[0] || '';
    document.getElementById('newQOptB').value = opts[1] || '';
    document.getElementById('newQOptC').value = opts[2] || '';
    document.getElementById('newQOptD').value = opts[3] || '';
    document.getElementById('newQCorrect').value = String(q.correct ?? 0);
    document.getElementById('newQExplanation').value = q.explanation || '';

    const careers = Array.isArray(q.carreiras) && q.carreiras.length > 0
      ? q.carreiras
      : SUBJECT_DEFAULT_CAREERS[q.subject] || ['PP'];
    applyCareerCheckboxes(careers);
    showBoxMessage(formFeedback, '');
  }

  function updateSummaryCounters(items) {
    if (totalCountEl) totalCountEl.textContent = String(items.length);
    if (activeCountEl) {
      activeCountEl.textContent = String(items.filter((q) => (q.status || 'ativa') === 'ativa').length);
    }
    if (sharedCountEl) {
      sharedCountEl.textContent = String(
        items.filter((q) => Array.isArray(q.carreiras) && q.carreiras.length > 1).length
      );
    }
  }

  async function renderList() {
    if (!listEl) return;
    listEl.textContent = 'Carregando questões...';
    try {
      const items = await AdminApi.list({
        carreira: filterCareer ? filterCareer.value : '',
        materia: filterSubject ? filterSubject.value : '',
        status: filterStatus ? filterStatus.value : '',
        q: filterSearch ? filterSearch.value.trim() : '',
      });
      currentLoadedItems = Array.isArray(items) ? items : [];
      updateSummaryCounters(currentLoadedItems);
      listEl.textContent = '';

      if (currentLoadedItems.length === 0) {
        const emptyMsg = document.createElement('p');
        emptyMsg.className = 'section-desc';
        emptyMsg.textContent = 'Nenhuma questão encontrada para os filtros selecionados.';
        listEl.appendChild(emptyMsg);
        return;
      }

      currentLoadedItems.forEach((q) => {
        const row = document.createElement('div');
        row.className = 'cloud-row admin-question-row';

        const info = document.createElement('div');
        info.className = 'admin-question-info';

        const meta = document.createElement('div');
        meta.className = 'admin-question-meta';

        const codeSpan = document.createElement('span');
        codeSpan.className = 'q-id-tag';
        codeSpan.textContent = q.id;

        const subjSpan = document.createElement('span');
        subjSpan.className = 'q-topic-tag';
        subjSpan.textContent = `${q.subject} • ${q.topic || ''}`;

        const statusSpan = document.createElement('span');
        statusSpan.className = `status-pill status-${q.status || 'ativa'}`;
        statusSpan.textContent = q.status || 'ativa';

        meta.append(codeSpan, subjSpan, statusSpan);
        (q.carreiras || []).forEach((c) => {
          const chip = document.createElement('span');
          chip.className = 'career-chip';
          chip.textContent = c;
          meta.appendChild(chip);
        });

        const stem = document.createElement('p');
        stem.className = 'admin-question-stem';
        const fullStem = String(q.stem || '');
        stem.textContent = fullStem.length > 130 ? `${fullStem.slice(0, 130)}…` : fullStem;

        info.append(meta, stem);

        const actions = document.createElement('div');
        actions.className = 'admin-row-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-secondary btn-sm';
        editBtn.textContent = 'Editar';
        editBtn.addEventListener('click', () => startEditQuestion(q));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-secondary btn-sm';
        delBtn.textContent = 'Excluir';
        delBtn.addEventListener('click', async () => {
          if (!confirm(`Excluir permanentemente a questão ${q.id}?`)) return;
          try {
            await AdminApi.remover(q.id);
            if (editCodeInput && editCodeInput.value === q.id) exitEditMode();
            await renderList();
          } catch (e) {
            showBoxMessage(gateStatus, e.message);
            refresh();
          }
        });

        actions.append(editBtn, delBtn);
        row.append(info, actions);
        listEl.appendChild(row);
      });
    } catch (e) {
      listEl.textContent = '';
      showBoxMessage(gateStatus, e.message);
      refresh();
    }
  }

  async function renderBatchesList() {
    if (!batchesListEl) return;
    batchesListEl.textContent = 'Carregando histórico de lotes...';
    try {
      const batches = await AdminApi.listarImportacoes();
      batchesListEl.textContent = '';
      if (!Array.isArray(batches) || batches.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'section-desc';
        empty.textContent = 'Nenhuma importação em lote registrada até o momento.';
        batchesListEl.appendChild(empty);
        return;
      }

      batches.forEach((b) => {
        const row = document.createElement('div');
        row.className = 'cloud-row admin-batch-row';

        const info = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = `#${b.id} • ${b.nome_arquivo || 'Lote'} (${String(b.formato || 'json').toUpperCase()} / ${b.modo || 'skip'})`;
        const stats = document.createElement('p');
        stats.className = 'section-desc';
        stats.textContent = `Recebidas: ${b.total_recebidas} • Inseridas: ${b.total_inseridas} • Atualizadas: ${b.total_atualizadas} • Ignoradas: ${b.total_ignoradas} • Erros: ${b.total_erros}`;
        info.append(title, stats);

        const revertBtn = document.createElement('button');
        revertBtn.type = 'button';
        revertBtn.className = 'btn btn-danger btn-sm';
        revertBtn.textContent = 'Desfazer Lote';
        revertBtn.addEventListener('click', async () => {
          if (!confirm(`Remover todas as questões inseridas pelo lote #${b.id}?`)) return;
          try {
            await AdminApi.reverterImportacao(b.id);
            await Promise.all([renderBatchesList(), renderList()]);
          } catch (e) {
            showBoxMessage(bulkFeedback, e.message);
          }
        });

        row.append(info, revertBtn);
        batchesListEl.appendChild(row);
      });
    } catch (e) {
      batchesListEl.textContent = '';
      const errP = document.createElement('p');
      errP.className = 'section-desc';
      errP.textContent = e.message;
      batchesListEl.appendChild(errP);
    }
  }

  function renderBulkSummary(summary, isDryRun) {
    if (!bulkResultBox) return;
    bulkResultBox.classList.remove('hidden');
    bulkResultBox.textContent = '';

    const box = document.createElement('div');
    box.className = 'card-panel';
    box.style.marginTop = '10px';

    const title = document.createElement('strong');
    title.textContent = isDryRun ? 'Resumo da Simulação (Dry-Run)' : 'Resultado da Importação';
    const desc = document.createElement('p');
    desc.className = 'section-desc';
    desc.style.marginTop = '6px';
    if (isDryRun) {
      desc.textContent = `Recebidas: ${summary.totalRecebidas} | Válidas: ${summary.validas} | Novas: ${summary.novas} | Atualizáveis: ${summary.atualizaveis} | Duplicadas no banco: ${summary.duplicadasNoBanco} | Duplicadas no lote: ${summary.duplicadasNoLote} | Erros: ${summary.erros.length}`;
    } else {
      desc.textContent = `Recebidas: ${summary.totalRecebidas} | Inseridas: ${summary.inseridas} | Atualizadas: ${summary.atualizadas} | Ignoradas: ${summary.ignoradas} | Erros: ${summary.erros.length}`;
    }
    box.append(title, desc);

    if (Array.isArray(summary.erros) && summary.erros.length > 0) {
      const list = document.createElement('ul');
      list.style.marginTop = '8px';
      list.style.paddingLeft = '18px';
      summary.erros.slice(0, 15).forEach((err) => {
        const li = document.createElement('li');
        li.textContent = `Item ${err.index + 1}${err.id ? ` (${err.id})` : ''}: ${(err.errors || []).join(' ')}`;
        list.appendChild(li);
      });
      box.appendChild(list);
    }

    bulkResultBox.appendChild(box);
  }

  async function runBulkOperation(dryRun) {
    showBoxMessage(bulkFeedback, '');
    if (bulkResultBox) bulkResultBox.classList.add('hidden');

    let parsed;
    try {
      parsed = parseBulkInput(bulkPayloadInput ? bulkPayloadInput.value : '');
    } catch (e) {
      showBoxMessage(bulkFeedback, e.message);
      return;
    }

    const mode = bulkModeSelect ? bulkModeSelect.value : 'skip';
    const items = parsed.items;
    const CHUNK_SIZE = 200;
    const totalChunks = Math.ceil(items.length / CHUNK_SIZE);

    const aggregate = {
      totalRecebidas: 0,
      validas: 0,
      novas: 0,
      atualizaveis: 0,
      duplicadasNoBanco: 0,
      duplicadasNoLote: 0,
      inseridas: 0,
      atualizadas: 0,
      ignoradas: 0,
      erros: [],
    };

    bulkDryRunBtn.disabled = true;
    bulkImportBtn.disabled = true;

    try {
      for (let c = 0; c < totalChunks; c++) {
        const start = c * CHUNK_SIZE;
        const slice = items.slice(start, start + CHUNK_SIZE);
        showBoxMessage(
          bulkFeedback,
          `${dryRun ? 'Simulando' : 'Importando'} bloco ${c + 1} de ${totalChunks} (${slice.length} questões)...`,
          'success'
        );

        const res = await AdminApi.importarLote({
          questoes: slice,
          dryRun,
          mode,
          formato: parsed.formato,
          nome_arquivo: activeFileName || `admin-web-${parsed.formato}`,
        });

        aggregate.totalRecebidas += res.totalRecebidas || 0;
        aggregate.validas += res.validas || 0;
        aggregate.novas += res.novas || 0;
        aggregate.atualizaveis += res.atualizaveis || 0;
        aggregate.duplicadasNoBanco += res.duplicadasNoBanco || 0;
        aggregate.duplicadasNoLote += res.duplicadasNoLote || 0;
        aggregate.inseridas += res.inseridas || 0;
        aggregate.atualizadas += res.atualizadas || 0;
        aggregate.ignoradas += res.ignoradas || 0;
        if (Array.isArray(res.erros)) {
          res.erros.forEach((e) => {
            aggregate.erros.push({ ...e, index: (e.index >= 0 ? e.index + start : -1) });
          });
        }
      }

      renderBulkSummary(aggregate, dryRun);
      showBoxMessage(
        bulkFeedback,
        dryRun
          ? `Simulação concluída: ${aggregate.novas} novas, ${aggregate.erros.length} com erro.`
          : `Importação concluída: ${aggregate.inseridas} inseridas, ${aggregate.atualizadas} atualizadas.`,
        aggregate.erros.length === 0 ? 'success' : 'error'
      );
      if (!dryRun) {
        await Promise.all([renderList(), renderBatchesList()]);
      }
    } catch (e) {
      showBoxMessage(bulkFeedback, e.message);
    } finally {
      bulkDryRunBtn.disabled = false;
      bulkImportBtn.disabled = false;
    }
  }

  function refresh() {
    const logged = AdminApi.isLoggedIn();
    gate.classList.toggle('hidden', logged);
    if (workspace) workspace.classList.toggle('hidden', !logged);
    if (logoutBtn) logoutBtn.classList.toggle('hidden', !logged);
    if (logged) {
      syncDefaultCareersForSubject();
      renderList();
    }
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-admin-tab')));
  });

  if (subjectSelect) {
    subjectSelect.addEventListener('change', syncDefaultCareersForSubject);
  }
  if (cancelEditBtn) {
    cancelEditBtn.addEventListener('click', exitEditMode);
  }

  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const selectedCareers = careerCheckboxes.filter((cb) => cb.checked).map((cb) => cb.value);
      if (selectedCareers.length === 0) {
        showBoxMessage(formFeedback, 'Selecione pelo menos uma área/carreira.');
        return;
      }

      const payload = {
        subject: subjectSelect.value,
        carreiras: selectedCareers,
        topic: document.getElementById('newQTopic').value.trim(),
        difficulty: document.getElementById('newQDifficulty').value,
        status: document.getElementById('newQStatus').value,
        origem: document.getElementById('newQOrigin').value,
        referencia_normativa: document.getElementById('newQRef').value.trim(),
        stem: document.getElementById('newQStem').value.trim(),
        options: [
          document.getElementById('newQOptA').value.trim(),
          document.getElementById('newQOptB').value.trim(),
          document.getElementById('newQOptC').value.trim(),
          document.getElementById('newQOptD').value.trim(),
        ],
        correct: Number.parseInt(document.getElementById('newQCorrect').value, 10),
        explanation: document.getElementById('newQExplanation').value.trim(),
      };

      saveQuestionBtn.disabled = true;
      showBoxMessage(formFeedback, '');
      const editingCode = editCodeInput ? editCodeInput.value.trim() : '';

      try {
        if (editingCode) {
          await AdminApi.atualizar(editingCode, payload);
          showBoxMessage(formFeedback, `✓ Questão ${editingCode} atualizada com sucesso.`, 'success');
          exitEditMode();
        } else {
          const res = await AdminApi.criar(payload);
          form.reset();
          syncDefaultCareersForSubject();
          showBoxMessage(formFeedback, `✓ Questão ${res.id} criada e vinculada a ${res.carreiras.join(', ')}.`, 'success');
        }
        await renderList();
      } catch (e) {
        showBoxMessage(formFeedback, `✗ ${e.message}`);
      } finally {
        saveQuestionBtn.disabled = false;
      }
    });
  }

  if (bulkFileInput) {
    bulkFileInput.addEventListener('change', async () => {
      const file = bulkFileInput.files && bulkFileInput.files[0];
      if (!file) return;
      activeFileName = file.name;
      const text = await file.text();
      if (bulkPayloadInput) bulkPayloadInput.value = text;
      showBoxMessage(bulkFeedback, `Arquivo "${file.name}" carregado (${text.length} caracteres).`, 'success');
    });
  }

  if (downloadJsonTemplateBtn) {
    downloadJsonTemplateBtn.addEventListener('click', () => {
      const sample = [
        {
          subject: 'MET',
          carreiras: ['PP', 'PC', 'IFR', 'PLA', 'INV', 'DOV'],
          topic: 'Altimetria QNH/QNE',
          difficulty: 'Banca ANAC',
          stem: 'Ao descer do FL085 para o tráfego local ajustando QNH 1018 hPa, a indicação do altímetro:',
          options: [
            'Diminui cerca de 150 pés.',
            'Aumenta cerca de 150 pés.',
            'Permanece constante em zero.',
            'Zera ao cruzar a altitude de transição.',
          ],
          correct: 1,
          explanation: 'Aumentar o ajuste de 1013,2 para 1018 hPa eleva a leitura em ~150 pés.',
          referencia_normativa: 'ICA 100-12 / Meteorologia Aeronáutica',
          origem: 'autoral',
        },
      ];
      downloadBlob('modelo-questoes-aerobanca.json', JSON.stringify(sample, null, 2), 'application/json');
    });
  }

  if (downloadCsvTemplateBtn) {
    downloadCsvTemplateBtn.addEventListener('click', () => {
      const csv = [
        'subject;carreiras;topic;difficulty;stem;alt_a;alt_b;alt_c;alt_d;correta;explanation;referencia_normativa;origem',
        'ESS;CMS;Evacuação de Emergência;Essencial;"Qual o limite regulamentar de evacuação em emergência com metade das saídas?";"30 segundos";"90 segundos";"180 segundos";"5 minutos";B;"RBAC 25/121 define 90 segundos.";"RBAC 25/121";autoral',
      ].join('\n');
      downloadBlob('modelo-questoes-aerobanca.csv', csv, 'text/csv;charset=utf-8');
    });
  }

  if (bulkDryRunBtn) bulkDryRunBtn.addEventListener('click', () => runBulkOperation(true));
  if (bulkImportBtn) bulkImportBtn.addEventListener('click', () => runBulkOperation(false));
  if (refreshBatchesBtn) refreshBatchesBtn.addEventListener('click', renderBatchesList);

  if (filterCareer) filterCareer.addEventListener('change', renderList);
  if (filterSubject) filterSubject.addEventListener('change', renderList);
  if (filterStatus) filterStatus.addEventListener('change', renderList);
  if (filterSearch) {
    filterSearch.addEventListener('input', () => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(renderList, 250);
    });
  }
  if (exportJsonBtn) {
    exportJsonBtn.addEventListener('click', () => {
      downloadBlob('questoes-aerobanca-export.json', JSON.stringify(currentLoadedItems, null, 2), 'application/json');
    });
  }

  loginBtn.addEventListener('click', async () => {
    const t = tokenInput.value.trim();
    if (!t) return showBoxMessage(gateStatus, 'Digite a chave ADMIN_TOKEN.');
    loginBtn.disabled = true;
    showBoxMessage(gateStatus, 'Validando chave...', 'success');
    try {
      await AdminApi.login(t);
      tokenInput.value = '';
      showBoxMessage(gateStatus, '');
    } catch (e) {
      showBoxMessage(gateStatus, e.message);
    }
    loginBtn.disabled = false;
    refresh();
  });

  tokenInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loginBtn.click();
  });

  logoutBtn.addEventListener('click', () => {
    AdminApi.logout();
    exitEditMode();
    showBoxMessage(gateStatus, '');
    refresh();
  });

  window.refreshAdminList = renderList;
  refresh();
});
