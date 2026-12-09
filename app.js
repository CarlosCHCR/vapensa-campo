(() => {
  'use strict';

  // Register Service Worker when served over http(s)
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  const STORAGE_KEY = 'vapensa_campo_visits_v1';
  const STORAGE_PLANT = 'vapensa_campo_last_plant_v1';
  const STORAGE_LOANS = 'vapensa_campo_loans_v1';
  const STORAGE_ORDER = 'vapensa_campo_eq_order_v1';
  const STORAGE_CFG = 'vapensa_campo_cfg_v1';
  const STORAGE_DIRTY_ORDERS = 'vapensa_campo_dirty_orders_v1';
  const STORAGE_DRAFTS = 'vapensa_campo_drafts_v1';
  const IDB_NAME = 'vapensa_campo_idb_v1';
  const IDB_STORE = 'kv';

  let DATA = null; // Loaded offline from IndexedDB or downloaded from ApiCampo.gs
  let COMERCIAL_MEM = null; // Kept ONLY in session memory after PIN validation

  function loadApiCfg() {
    try { return JSON.parse(localStorage.getItem(STORAGE_CFG) || '{}'); } catch { return {}; }
  }
  function saveApiCfg(cfg) {
    try { localStorage.setItem(STORAGE_CFG, JSON.stringify(cfg)); } catch {}
  }

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, val) {
    const db = await idbOpen();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  function loadDirtyOrders() {
    try { return JSON.parse(localStorage.getItem(STORAGE_DIRTY_ORDERS) || '{}'); } catch { return {}; }
  }
  function saveDirtyOrders(obj) {
    try { localStorage.setItem(STORAGE_DIRTY_ORDERS, JSON.stringify(obj)); } catch {}
  }

  function loadStoredDrafts() {
    try { return JSON.parse(localStorage.getItem(STORAGE_DRAFTS) || '{}'); } catch { return {}; }
  }
  function saveDraft(plantId) {
    try {
      const all = loadStoredDrafts();
      if (state.visitDrafts[plantId]) {
        all[plantId] = state.visitDrafts[plantId];
        localStorage.setItem(STORAGE_DRAFTS, JSON.stringify(all));
      }
    } catch {}
  }
  function clearStoredDraft(plantId) {
    try {
      const all = loadStoredDrafts();
      delete all[plantId];
      localStorage.setItem(STORAGE_DRAFTS, JSON.stringify(all));
    } catch {}
  }

  function normRegion(r) {
    return (r || '').replace(/_/g, ' ').trim();
  }

  // Only these equipment types use chemical tanks / dosing pumps
  function equipoUsaDosificadora(tipo) {
    const t = (tipo || '').toLowerCase();
    return (
      t.includes('caldera') ||
      t.includes('torre') ||
      t.includes('condensador') ||
      t.includes('ósmosis') ||
      t.includes('osmosis') ||
      t.includes('clarificador')
    );
  }

  function plantUsesDosing(eqs) {
    return (eqs || []).some((e) => equipoUsaDosificadora(e.tipo));
  }

  function suggestedDosingSystems(eqs) {
    const list = [];
    const seen = new Set();
    (eqs || []).forEach((e) => {
      const t = (e.tipo || '').toLowerCase();
      let label = '';
      if (t.includes('caldera')) label = 'Caldera — Tanque químicos';
      else if (t.includes('torre')) label = 'Torre — Tanque químicos';
      else if (t.includes('condensador')) label = 'Condensador — Tanque químicos';
      else if (t.includes('ósmosis') || t.includes('osmosis')) label = 'Ósmosis — Antiincrustante';
      else if (t.includes('clarificador')) label = 'Clarificador — Coagulante / Floculante';
      if (label && !seen.has(label)) {
        seen.add(label);
        list.push(label);
      }
    });
    return list;
  }

  // Core field templates per Tipo_Equipo (based on Carlos's REAL Google Calendar visits!)
  const CORE_TEMPLATES = {
    caldera: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'ctrl', label: 'Lectura controlador', unit: 'µS/cm', type: 'number' },
      { id: 'presion', label: 'Presión', units: ['psi', 'bar'], type: 'number' },
      { id: 'temp', label: 'Temp. chimenea / vapor', units: ['°C', '°F'], type: 'number' },
      { id: 'apariencia', label: 'Apariencia agua', type: 'select', options: ['', 'Cristalina', 'Poco turbia', 'Turbia', 'Oscura / Herrumbre', 'Con espuma'] },
    ],
    alimentacion: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'dureza', label: 'Dureza total', unit: 'ppm', type: 'number', labKey: 'Dureza Total (ppm)' },
      { id: 'temp', label: 'Temperatura', unit: '°C', type: 'number' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
    ],
    suavizador: [
      { id: 'dureza', label: 'Dureza salida', unit: 'ppm', type: 'number', labKey: 'Dureza Total (ppm)' },
      { id: 'lectura', label: 'Lectura / Capacidad', units: ['gal', 'm³'], type: 'number' },
      { id: 'sal', label: 'Nivel de sal', type: 'select', options: ['', 'OK', 'Baja / Poca', 'Sin sal', '25%', '50%', '75%', '100%'] },
      { id: 'salmuera', label: 'Salmuera', units: ['%', '°Bé'], type: 'number' },
    ],
    retorno: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'dureza', label: 'Dureza', unit: 'ppm', type: 'number', labKey: 'Dureza Total (ppm)' },
      { id: 'temp', label: 'Temperatura', unit: '°C', type: 'number' },
    ],
    torre: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'ctrl', label: 'Lectura controlador', unit: 'µS/cm', type: 'number' },
      { id: 'temp', label: 'Temperatura agua', unit: '°C', type: 'number' },
      { id: 'setpoint', label: 'Setpoint purga', unit: 'µS/cm', type: 'text' },
      { id: 'apariencia', label: 'Apariencia agua', type: 'select', options: ['', 'Cristalina', 'Poco turbia', 'Turbia / Barro', 'Algas / Espuma'] },
    ],
    piscina: [
      { id: 'cloro', label: 'Cloro libre', unit: 'ppm', type: 'number', step: '0.01' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'acido', label: 'Ácido cianúrico', unit: 'ppm', type: 'number', labKey: 'Ácido Isocianúrico (ppm)' },
      { id: 'apariencia', label: 'Apariencia', type: 'select', options: ['', '100% Cristalina', '90% Cristalina', 'Poco turbia', 'Turbia', 'Con hojas'] },
      { id: 'presion', label: 'Presión filtro', unit: 'psi', type: 'number' },
      { id: 'medidor', label: 'Medidor agua', unit: 'm³', type: 'number' },
    ],
    chiller: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'temp', label: 'Temperatura', unit: '°C', type: 'number' },
    ],
    cruda: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'cloro', label: 'Cloro libre', unit: 'ppm', type: 'number', step: '0.01' },
      { id: 'orp', label: 'ORP', unit: 'mV', type: 'number' },
      { id: 'temp', label: 'Temperatura', unit: '°C', type: 'number' },
    ],
    osmosis: [
      { id: 'cond', label: 'Conductividad', unit: 'µS/cm', type: 'number', labKey: 'Conductividad (µS/cm)' },
      { id: 'presion', label: 'Presión', unit: 'psi', type: 'number' },
      { id: 'ph', label: 'pH', unit: 'u. pH', type: 'number', step: '0.1', labKey: 'pH' },
      { id: 'temp', label: 'Temperatura', unit: '°C', type: 'number' },
    ],
  };

  const QUICK_EXTRAS = [
    { var: 'Sulfitos (campo)', unidad: 'ppm' },
    { var: 'Alcalinidad parcial', unidad: 'ppm' },
    { var: 'Fosfatos (campo)', unidad: 'ppm' },
    { var: 'DEHA (campo)', unidad: 'ppm' },
    { var: '% Fuego / Carga', unidad: '%' },
    { var: 'Flujo de vapor', unidad: 'pph' },
    { var: 'Setpoint controlador', unidad: 'µS/cm' },
    { var: 'Consumo búnker', unidad: 'gal' },
    { var: 'Cloro total', unidad: 'ppm' },
    { var: 'Horas de operación', unidad: 'h' },
  ];

  function familyForTipo(tipo) {
    const t = (tipo || '').toLowerCase();
    if (t.includes('caldera')) return 'caldera';
    if (t.includes('alimentación') || t.includes('desaireador')) return 'alimentacion';
    if (t.includes('suavizador')) return 'suavizador';
    if (t.includes('retorno') || t.includes('vapor')) return 'retorno';
    if (t.includes('torre') || t.includes('condensador')) return 'torre';
    if (t.includes('piscina') || t.includes('jacuzzi')) return 'piscina';
    if (t.includes('chiller')) return 'chiller';
    if (t.includes('ósmosis') || t.includes('clarificador') || t.includes('sedimentador')) return 'osmosis';
    return 'cruda';
  }

  function hasEstadoToggle(tipo) {
    const fam = familyForTipo(tipo);
    return fam === 'caldera' || fam === 'torre' || fam === 'chiller' || fam === 'osmosis';
  }

  // Formatting helpers (Spanish comma decimals!)
  function fmtNum(val, decimals = null) {
    if (val === null || val === undefined || val === '') return '—';
    const n = Number(val);
    if (Number.isNaN(n)) return String(val);
    if (decimals !== null) {
      return n.toLocaleString('es-CR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    }
    const maxDec = Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2;
    return n.toLocaleString('es-CR', { maximumFractionDigits: maxDec });
  }

  function fmtDateShort(iso) {
    if (!iso) return '—';
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    const m = months[parseInt(parts[1], 10) - 1] || parts[1];
    return `${parseInt(parts[2], 10)} ${m} ${parts[0].slice(2)}`;
  }

  function parseUserNum(str) {
    if (str === null || str === undefined || str === '') return null;
    const cleaned = String(str).trim().replace(',', '.');
    const n = Number(cleaned);
    return Number.isNaN(n) ? null : n;
  }

  function normKey(s) {
    return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Evaluate parameter status against limits
  function evalLimit(val, lim) {
    if (val === null || val === undefined || !lim) return 'neutral';
    const hasMin = lim.min !== undefined && lim.min !== null;
    const hasMax = lim.max !== undefined && lim.max !== null;
    if (!hasMin && !hasMax) return 'neutral';
    if (hasMin && val < lim.min) return 'bad';
    if (hasMax && val > lim.max) return 'bad';
    return 'ok';
  }

  function getEquipmentStatus(eq) {
    const records = DATA.lab[eq.id] || [];
    if (!records.length) return { status: 'neutral', lastDate: null, badParams: [], okParams: [], preview: [], latest: null };
    const latest = records[records.length - 1];
    const badParams = [];
    const okParams = [];
    const preview = [];

    // Priority params for preview card
    const priorityNames = [
      'Conductividad (µS/cm)', 'pH', 'Dureza Total (ppm)', 'Sulfitos (ppm)',
      'Fosfatos (ppm)', 'Alcalinidad Parcial (ppm)', 'Sílice (ppm)',
      'Ácido Isocianúrico (ppm)', 'Hierro Total (ppm)', 'Cloruros (ppm)'
    ];

    Object.entries(latest.v).forEach(([idxStr, val]) => {
      const pInfo = DATA.params[Number(idxStr)];
      if (!pInfo) return;
      const lim = eq.limites[pInfo.key];
      const st = evalLimit(val, lim);
      const item = { key: pInfo.key, short: pInfo.short, unit: pInfo.unit, val, lim, status: st };
      if (st === 'bad') badParams.push(item);
      else if (st === 'ok') okParams.push(item);
      preview.push(item);
    });

    preview.sort((a, b) => {
      if (a.status === 'bad' && b.status !== 'bad') return -1;
      if (b.status === 'bad' && a.status !== 'bad') return 1;
      const pa = priorityNames.indexOf(a.key);
      const pb = priorityNames.indexOf(b.key);
      return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
    });

    const overall = badParams.length > 0 ? 'bad' : okParams.length > 0 ? 'ok' : 'neutral';
    return { status: overall, lastDate: latest.f, badParams, okParams, preview: preview.slice(0, 4), latest };
  }

  // Local persistence for saved prototype visits
  function loadSavedVisits() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    } catch {
      return [];
    }
  }

  function saveVisitsList(list) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    } catch {}
  }

  function getLatestVisitRef(ubiId) {
    const saved = loadSavedVisits().filter((v) => v.ubiId === ubiId);
    if (saved.length > 0) return saved[0];
    return DATA.seedVisits[ubiId] || null;
  }

  function loadLoanChecks() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_LOANS) || '{}');
    } catch {
      return {};
    }
  }

  function saveLoanChecks(map) {
    try {
      localStorage.setItem(STORAGE_LOANS, JSON.stringify(map));
    } catch {}
  }

  function loadEqOrders() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_ORDER) || '{}');
    } catch {
      return {};
    }
  }

  function saveEqOrders(map) {
    try {
      localStorage.setItem(STORAGE_ORDER, JSON.stringify(map));
    } catch {}
  }

  function getOrderedEquipos(plantId) {
    const raw = DATA.equipos[plantId] || [];
    const customIds = loadEqOrders()[plantId];
    if (!Array.isArray(customIds) || !customIds.length) return raw;
    const byId = new Map(raw.map((e) => [e.id, e]));
    const ordered = [];
    customIds.forEach((id) => {
      if (byId.has(id)) {
        ordered.push(byId.get(id));
        byId.delete(id);
      }
    });
    byId.forEach((e) => ordered.push(e));
    return ordered;
  }

  function fmtColones(val) {
    if (val === null || val === undefined || val === '') return '—';
    const n = Number(val);
    if (Number.isNaN(n)) return String(val);
    return '₡' + Math.round(n).toLocaleString('es-CR');
  }

  const state = {
    plantId: localStorage.getItem(STORAGE_PLANT) || '',
    tab: 'tendencias',
    showProtoBanner: false,
    eqFilter: 'ALL',
    selectedEqId: null,
    selectedParamKey: null,
    chartRange: '12m',
    selectedPointIdx: null,
    regionFilter: 'Todas',
    visitDrafts: {},
    expandedEqs: {},
    loanSearch: '',
    loanFilter: 'ALL',
    loanShowAll: false,
    showCustodia: false,
    comercialUnlocked: false,
    comercialView: 'anual',
    selectedComMonthIdx: null,
    reorderingVisitEqs: false,
    syncing: false,
  };

  function getActivePlant() {
    return DATA.clientes.find((c) => c.id === state.plantId) || DATA.clientes[0];
  }

  function getActiveEquipos() {
    return DATA.equipos[state.plantId] || [];
  }

  function getOrCreateDraft(plantId) {
    if (state.visitDrafts[plantId]) return state.visitDrafts[plantId];
    const eqs = DATA.equipos[plantId] || [];

    // Restore autosaved draft from localStorage if exists
    const stored = loadStoredDrafts()[plantId];
    if (stored && typeof stored === 'object') {
      stored.equipos = stored.equipos || {};
      eqs.forEach((eq) => {
        if (!stored.equipos[eq.id]) {
          stored.equipos[eq.id] = { estado: 'Operación', vals: {}, units: {}, extras: [], nota: '' };
        }
      });
      if (!Array.isArray(stored.dosificacion)) stored.dosificacion = [];
      if (!Array.isArray(stored.inventario)) stored.inventario = [];
      state.visitDrafts[plantId] = stored;
      return stored;
    }

    const ref = getLatestVisitRef(plantId);
    const today = new Date();
    const isoToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const usesDosing = plantUsesDosing(eqs);
    let initDosif = [];
    if (ref?.dosificacion && ref.dosificacion.length) {
      initDosif = ref.dosificacion.map((d) => ({ sistema: d.sistema, nivel: '', bomba: '', refNivel: d.nivel, refBomba: d.bomba }));
    } else if (usesDosing) {
      const sugg = suggestedDosingSystems(eqs);
      initDosif = (sugg.length ? sugg : ['Tanque químicos 1']).map((s) => ({
        sistema: s, nivel: '', bomba: '', refNivel: '', refBomba: '',
      }));
    }

    const draft = {
      fecha: isoToday,
      atendio: '',
      l15: ref ? Boolean(ref.l15) : true,
      clima: {
        cond: ref?.clima?.cond || 'Soleado',
        temp: '',
        hum: '',
        rocio: '',
        autoStatus: '',
      },
      equipos: {},
      dosificacion: initDosif,
      inventario: ref?.inventario
        ? ref.inventario.map((i) => ({
            producto: i.producto,
            unidad: i.unidad || 'L',
            anterior: i.ultimo,
            historial: i.historial || [],
            hoy: '',
          }))
        : [],
      reactivos: '',
      pendientes: '',
    };

    eqs.forEach((eq) => {
      const refEq = findRefEquipo(ref, eq.nombre);
      draft.equipos[eq.id] = {
        estado: refEq?.estado || 'Operación',
        vals: {},
        units: {},
        extras: [],
        nota: '',
      };
    });

    state.visitDrafts[plantId] = draft;
    return draft;
  }

  function findRefEquipo(ref, eqNombre) {
    if (!ref || !ref.equiposRef) return null;
    if (ref.equiposRef[eqNombre]) return ref.equiposRef[eqNombre];
    const target = normKey(eqNombre);
    for (const [k, v] of Object.entries(ref.equiposRef)) {
      if (normKey(k) === target) return v;
    }
    return null;
  }

  // Toast helper
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function countPendingSync() {
    const vCnt = loadSavedVisits().filter((v) => !v.synced).length;
    const lCnt = Object.values(loadLoanChecks()).filter((x) => x && x.dirty).length;
    const oCnt = Object.keys(loadDirtyOrders()).length;
    return { total: vCnt + lCnt + oCnt, visits: vCnt, loans: lCnt, orders: oCnt };
  }

  // Header & Sync status
  function updateHeader() {
    const plantBar = document.getElementById('plantBarWrap');
    const bottomNav = document.getElementById('bottomNav');
    const metaSub = document.getElementById('metaSub');
    const syncBtn = document.getElementById('syncBtn');
    const syncText = document.getElementById('syncText');
    const netDot = document.getElementById('netDot');
    const online = navigator.onLine !== false;
    netDot.className = 'dot' + (online ? '' : ' offline');

    if (!DATA || !DATA.clientes || !DATA.clientes.length) {
      if (plantBar) plantBar.style.display = 'none';
      if (bottomNav) bottomNav.style.display = 'none';
      if (metaSub) metaSub.textContent = 'Sin datos locales · Conectar API';
      syncBtn.className = 'sync-pill';
      syncText.textContent = 'Configurar';
      return;
    }

    if (plantBar) plantBar.style.display = '';
    if (bottomNav) bottomNav.style.display = '';
    if (metaSub) {
      const envTag = DATA.meta?.entorno ? ` · ${DATA.meta.entorno}` : '';
      metaSub.textContent = `${DATA.meta.totalClientes} plantas · ${DATA.meta.totalEquipos} eq.${envTag}`;
    }
    const pmTitle = document.getElementById('plantModalTitle');
    if (pmTitle) pmTitle.textContent = `Seleccionar cliente / planta (${DATA.clientes.length})`;

    const plant = getActivePlant();
    const eqs = getActiveEquipos();
    document.getElementById('activePlantName').textContent = plant.nombre;
    document.getElementById('activePlantMeta').textContent =
      `${plant.region || 'CR'} · ${eqs.length} equipos · ${plant.corp}`;

    const pend = countPendingSync();
    if (state.syncing) {
      syncBtn.className = 'sync-pill pending';
      syncText.textContent = 'Sincronizando...';
    } else if (pend.total > 0) {
      syncBtn.className = 'sync-pill pending';
      syncText.textContent = `${pend.total} pend. sync`;
    } else {
      syncBtn.className = 'sync-pill';
      syncText.textContent = online ? 'Offline listo' : 'Sin señal';
    }

    const lockBtn = document.getElementById('lockBtn');
    if (lockBtn) {
      lockBtn.textContent = state.comercialUnlocked ? '🔓' : '🔒';
      lockBtn.className = state.comercialUnlocked ? 'sync-pill pending' : 'sync-pill';
      lockBtn.title = state.comercialUnlocked ? 'Bloquear vista comercial' : 'Desbloquear vista comercial privada';
    }
  }

  function renderSetupScreen(container) {
    const cfg = loadApiCfg();
    container.innerHTML = `
      <div class="card" style="margin-top:10px;">
        <div style="font-weight:800;font-size:16px;color:var(--primary);margin-bottom:4px;">🔌 Conectar VAPENSA Campo</div>
        <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:12px;">
          Esta aplicación no guarda datos en internet. Pega tu enlace privado de <b>ApiCampo.gs</b> y tu clave para descargar tu base de datos offline a este dispositivo.
        </div>
        <div class="field-group">
          <label class="field-label">URL de la Aplicación Web (Apps Script)</label>
          <input type="url" id="cfgApiUrl" class="input-text" value="${escHtml(cfg.url || '')}" placeholder="https://script.google.com/macros/s/.../exec" />
        </div>
        <div class="field-group">
          <label class="field-label">Clave privada (PIN_APP)</label>
          <input type="password" id="cfgApiToken" class="input-text" value="${escHtml(cfg.token || '')}" placeholder="Ej. VAPENSA2026" />
        </div>
        <div id="setupErrMsg" style="color:var(--bad-fg);font-size:12px;font-weight:700;min-height:18px;margin-bottom:6px;"></div>
        <button type="button" class="btn btn-primary" id="connectNowBtn" style="width:100%;">
          ${state.syncing ? '⏳ Descargando base de datos...' : '🚀 Conectar y descargar BD offline'}
        </button>
      </div>
    `;

    document.getElementById('connectNowBtn').onclick = async () => {
      const url = (document.getElementById('cfgApiUrl').value || '').trim();
      const token = (document.getElementById('cfgApiToken').value || '').trim();
      const errEl = document.getElementById('setupErrMsg');
      if (!url.startsWith('https://script.google.com/')) {
        errEl.textContent = 'Pega la URL completa que empieza con https://script.google.com/...';
        return;
      }
      if (!token) {
        errEl.textContent = 'Ingresa tu clave privada (PIN_APP).';
        return;
      }
      saveApiCfg({ url, token });
      errEl.textContent = '';
      const ok = await runFullSync(false);
      if (!ok) {
        errEl.textContent = 'No se pudo conectar. Verifica la URL, la clave y que la implementación tenga acceso "Cualquier usuario".';
      }
    };
  }

  // Main render router
  function render() {
    updateHeader();
    const main = document.getElementById('mainView');
    if (!DATA || !DATA.clientes || !DATA.clientes.length) {
      renderSetupScreen(main);
      return;
    }

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });

    if (state.tab === 'tendencias') {
      if (state.selectedEqId) renderEquipoTrend(main);
      else renderTendenciasList(main);
    } else if (state.tab === 'visita') {
      renderVisitaForm(main);
    } else {
      renderClienteFicha(main);
    }
  }

  // =========================================================================
  // TAB 1: TENDENCIAS & SEMÁFOROS
  // =========================================================================
  function renderTendenciasList(container) {
    const eqs = getActiveEquipos();
    const evaluated = eqs.map((eq) => ({ eq, info: getEquipmentStatus(eq) }));

    const okCount = evaluated.filter((x) => x.info.status === 'ok').length;
    const badCount = evaluated.filter((x) => x.info.status === 'bad').length;
    const dates = evaluated.map((x) => x.info.lastDate).filter(Boolean).sort();
    const lastPlantDate = dates.length ? dates[dates.length - 1] : null;

    const tipos = [...new Set(eqs.map((e) => e.tipo).filter(Boolean))];

    // Sort: out of range first, then with data, then alphabetical
    evaluated.sort((a, b) => {
      const score = (s) => (s === 'bad' ? 0 : s === 'ok' ? 1 : 2);
      const diff = score(a.info.status) - score(b.info.status);
      if (diff !== 0) return diff;
      return a.eq.nombre.localeCompare(b.eq.nombre, 'es');
    });

    const filtered = evaluated.filter((x) => {
      if (state.eqFilter === 'BAD') return x.info.status === 'bad';
      if (state.eqFilter !== 'ALL') return x.eq.tipo === state.eqFilter;
      return true;
    });

    let html = '';
    if (state.showProtoBanner) {
      html += `
        <div class="proto-strip">
          <span><b>Modo Prototipo:</b> Datos reales de BD_Resultados_Análisis_v2 (2022–2026). Nada se escribe aún en producción.</span>
          <button id="dismissBannerBtn" title="Ocultar">✕</button>
        </div>`;
    }

    html += `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-val">${eqs.length}</div>
          <div class="kpi-lbl">Equipos</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val ok">${okCount}</div>
          <div class="kpi-lbl">En rango</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val bad">${badCount}</div>
          <div class="kpi-lbl">Fuera rango</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-val small">${lastPlantDate ? fmtDateShort(lastPlantDate) : '—'}</div>
          <div class="kpi-lbl">Último lab</div>
        </div>
      </div>

      <div class="chip-row">
        <button class="chip ${state.eqFilter === 'ALL' ? 'active' : ''}" data-eqfilter="ALL">Todos (${eqs.length})</button>
        ${badCount > 0 ? `<button class="chip bad-outline ${state.eqFilter === 'BAD' ? 'active' : ''}" data-eqfilter="BAD">🔴 Fuera de rango (${badCount})</button>` : ''}
        ${tipos.map((t) => `<button class="chip ${state.eqFilter === t ? 'active' : ''}" data-eqfilter="${escHtml(t)}">${escHtml(t)}</button>`).join('')}
      </div>
    `;

    if (!filtered.length) {
      html += `<div class="empty-state">No hay equipos en este filtro.</div>`;
    } else {
      html += filtered.map(({ eq, info }) => {
        const badgeHtml =
          info.status === 'bad'
            ? `<span class="badge bad">🔴 ${info.badParams.length} fuera</span>`
            : info.status === 'ok'
            ? `<span class="badge ok">🟢 En rango</span>`
            : `<span class="badge neutral">⚪ Sin límites</span>`;

        const metricsHtml = info.preview.length
          ? `<div class="eq-metrics">
              ${info.preview
                .map(
                  (m) => `<span class="metric-pill ${m.status === 'bad' ? 'bad' : m.status === 'ok' ? 'ok' : ''}">
                    ${escHtml(m.short)}: <b>${fmtNum(m.val)}</b>${m.unit ? ' ' + escHtml(m.unit) : ''}
                  </span>`
                )
                .join('')}
            </div>`
          : `<div style="font-size:11.5px;color:var(--text-muted);margin-top:6px;">Sin resultados de laboratorio registrados</div>`;

        const recCount = (DATA.lab[eq.id] || []).length;
        return `
          <div class="eq-card st-${info.status}" data-open-eq="${escHtml(eq.id)}">
            <div class="eq-head">
              <div>
                <div class="eq-name">${escHtml(eq.nombre)}</div>
                <div class="eq-type">${escHtml(eq.tipo || 'Equipo')}</div>
              </div>
              ${badgeHtml}
            </div>
            ${metricsHtml}
            <div class="eq-foot">
              <span>${info.lastDate ? 'Último lab: ' + fmtDateShort(info.lastDate) : 'Sin muestreos'} · ${recCount} análisis</span>
              <span style="color:var(--accent);font-weight:700;">Ver gráfico →</span>
            </div>
          </div>`;
      }).join('');
    }

    container.innerHTML = html;

    const dismiss = document.getElementById('dismissBannerBtn');
    if (dismiss) dismiss.onclick = () => { state.showProtoBanner = false; render(); };

    container.querySelectorAll('[data-eqfilter]').forEach((btn) => {
      btn.onclick = () => {
        state.eqFilter = btn.dataset.eqfilter;
        render();
      };
    });

    container.querySelectorAll('[data-open-eq]').forEach((card) => {
      card.onclick = () => {
        state.selectedEqId = card.dataset.openEq;
        state.selectedParamKey = null;
        state.selectedPointIdx = null;
        render();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
  }

  function renderEquipoTrend(container) {
    const eq = getActiveEquipos().find((e) => e.id === state.selectedEqId);
    if (!eq) {
      state.selectedEqId = null;
      return renderTendenciasList(container);
    }

    const records = DATA.lab[eq.id] || [];
    const info = getEquipmentStatus(eq);

    // Determine available parameters for this equipment
    const paramIndices = new Set();
    records.forEach((r) => Object.keys(r.v).forEach((k) => paramIndices.add(Number(k))));
    const availParams = [...paramIndices].map((idx) => {
      const p = DATA.params[idx];
      const latestVal = info.latest ? info.latest.v[idx] : undefined;
      const st = evalLimit(latestVal, eq.limites[p.key]);
      return { idx, ...p, latestVal, status: st };
    });

    // Sort: out-of-range first, then Conductivity/pH/Dureza/Sulfitos/Fosfatos
    const order = ['Conductividad (µS/cm)', 'pH', 'Dureza Total (ppm)', 'Sulfitos (ppm)', 'Fosfatos (ppm)', 'Alcalinidad Parcial (ppm)', 'Sílice (ppm)', 'Ácido Isocianúrico (ppm)', 'Hierro Total (ppm)'];
    availParams.sort((a, b) => {
      if (a.status === 'bad' && b.status !== 'bad') return -1;
      if (b.status === 'bad' && a.status !== 'bad') return 1;
      const oa = order.indexOf(a.key);
      const ob = order.indexOf(b.key);
      return (oa === -1 ? 99 : oa) - (ob === -1 ? 99 : ob);
    });

    if (!state.selectedParamKey || !availParams.some((p) => p.key === state.selectedParamKey)) {
      state.selectedParamKey = availParams.length ? availParams[0].key : null;
    }

    const activeParam = availParams.find((p) => p.key === state.selectedParamKey);
    const lim = activeParam ? eq.limites[activeParam.key] : null;

    // Filter series by period
    let series = [];
    if (activeParam) {
      series = records
        .filter((r) => r.v[activeParam.idx] !== undefined)
        .map((r) => ({ f: r.f, val: r.v[activeParam.idx], o: r.o || '' }));
    }

    const lastDateStr = series.length ? series[series.length - 1].f : '2026-12-01';
    const lastDateObj = new Date(lastDateStr + 'T12:00:00');

    let filteredSeries = series;
    if (state.chartRange === '12m' && series.length) {
      const cut = new Date(lastDateObj);
      cut.setMonth(cut.getMonth() - 12);
      const cutIso = cut.toISOString().slice(0, 10);
      filteredSeries = series.filter((pt) => pt.f >= cutIso);
      if (filteredSeries.length < 2) filteredSeries = series.slice(-8);
    } else if (state.chartRange === '24m' && series.length) {
      const cut = new Date(lastDateObj);
      cut.setMonth(cut.getMonth() - 24);
      const cutIso = cut.toISOString().slice(0, 10);
      filteredSeries = series.filter((pt) => pt.f >= cutIso);
    }

    // Annual averages if 'annual'
    let annualBars = [];
    if (state.chartRange === 'annual' && series.length) {
      const byYear = {};
      series.forEach((pt) => {
        const y = pt.f.slice(0, 4);
        byYear[y] = byYear[y] || [];
        byYear[y].push(pt.val);
      });
      annualBars = Object.keys(byYear)
        .sort()
        .map((y) => {
          const arr = byYear[y];
          const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
          return { year: y, avg, count: arr.length };
        });
    }

    // Find latest observation
    const latestWithObs = [...records].reverse().find((r) => r.o);

    const limText = lim
      ? `Rango óptimo: ${lim.min !== undefined ? fmtNum(lim.min) : '—'} a ${lim.max !== undefined ? fmtNum(lim.max) : '—'} ${activeParam?.unit || ''}`
      : 'Sin límites configurados en Límites_Equipos';

    const chartHtml =
      !activeParam || !series.length
        ? `<div class="empty-state">Este equipo aún no tiene análisis históricos de laboratorio.</div>`
        : state.chartRange === 'annual'
        ? buildAnnualBarSvg(annualBars, lim, activeParam)
        : buildLineChartSvg(filteredSeries, lim, activeParam);

    const selPt =
      state.chartRange !== 'annual' && filteredSeries.length
        ? filteredSeries[state.selectedPointIdx ?? filteredSeries.length - 1]
        : null;

    const latestStBadge =
      info.status === 'bad'
        ? `<span class="badge bad">🔴 ${info.badParams.length} fuera de rango</span>`
        : info.status === 'ok'
        ? `<span class="badge ok">🟢 En rango</span>`
        : `<span class="badge neutral">⚪ Sin límites</span>`;

    container.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <button class="back-btn" id="backToListBtn" style="margin-bottom:0;">← Equipos</button>
        <button class="btn btn-soft btn-sm" id="jumpToVisitEqBtn">📝 Registrar visita</button>
      </div>

      <div class="card" style="padding:11px 12px;">
        <div class="eq-head">
          <div>
            <div class="eq-name" style="font-size:16px;">${escHtml(eq.nombre)}</div>
            <div class="eq-type">${escHtml(eq.tipo)}${eq.marca ? ' · ' + escHtml(eq.marca) : ''}${eq.modelo ? ' ' + escHtml(eq.modelo) : ''}</div>
          </div>
          ${latestStBadge}
        </div>
      </div>

      ${availParams.length ? `
        <div class="chip-row">
          ${availParams.map((p) => {
            const dot = p.status === 'bad' ? '🔴 ' : p.status === 'ok' ? '🟢 ' : '';
            return `<button class="chip ${p.key === state.selectedParamKey ? 'active' : ''}" data-param="${escHtml(p.key)}">
              ${dot}${escHtml(p.short)}
            </button>`;
          }).join('')}
        </div>

        <div class="chart-box">
          <div class="chart-header">
            <div>
              <div class="chart-title">${escHtml(activeParam.short)} ${activeParam.unit ? `(${escHtml(activeParam.unit)})` : ''}</div>
              <div class="chart-range-lbl">${escHtml(limText)}</div>
            </div>
            <div class="seg-group">
              <button class="seg-btn ${state.chartRange === '12m' ? 'active-accent' : ''}" data-range="12m">12m</button>
              <button class="seg-btn ${state.chartRange === '24m' ? 'active-accent' : ''}" data-range="24m">24m</button>
              <button class="seg-btn ${state.chartRange === 'all' ? 'active-accent' : ''}" data-range="all">Todo</button>
              <button class="seg-btn ${state.chartRange === 'annual' ? 'active-accent' : ''}" data-range="annual">Anual</button>
            </div>
          </div>

          ${chartHtml}

          ${selPt ? `
            <div class="chart-selected">
              <div>
                <div style="font-size:11px;color:var(--text-muted);">Muestra seleccionada (toca cualquier punto)</div>
                <b>${fmtDateShort(selPt.f)}</b> — <span style="font-size:14px;font-weight:800;color:${evalLimit(selPt.val, lim) === 'bad' ? 'var(--bad-fg)' : 'var(--primary)'};">${fmtNum(selPt.val)} ${escHtml(activeParam.unit)}</span>
              </div>
              <span class="badge ${evalLimit(selPt.val, lim)}">${evalLimit(selPt.val, lim) === 'bad' ? 'Fuera' : evalLimit(selPt.val, lim) === 'ok' ? 'En rango' : 'Registrado'}</span>
            </div>` : ''}
        </div>
      ` : '<div class="card"><div class="empty-state">Sin análisis de laboratorio para este equipo.</div></div>'}

      ${latestWithObs ? `
        <div class="obs-box">
          <div style="font-weight:800;font-size:11.5px;margin-bottom:3px;">💬 Última observación de laboratorio (${fmtDateShort(latestWithObs.f)})</div>
          <div>${escHtml(latestWithObs.o)}</div>
        </div>` : ''}

      ${series.length ? `
        <div class="card">
          <div style="font-weight:800;font-size:13px;color:var(--primary);margin-bottom:6px;">
            Historial reciente — ${escHtml(activeParam.short)} (${series.length} muestras totales)
          </div>
          <table class="data-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th class="num">Valor (${escHtml(activeParam.unit || '—')})</th>
                <th class="num">Estado</th>
              </tr>
            </thead>
            <tbody>
              ${[...series].reverse().slice(0, 12).map((pt) => {
                const st = evalLimit(pt.val, lim);
                return `<tr>
                  <td>${fmtDateShort(pt.f)}</td>
                  <td class="num ${st}">${fmtNum(pt.val)}</td>
                  <td class="num"><span class="badge ${st}">${st === 'bad' ? 'Fuera' : st === 'ok' ? 'OK' : '—'}</span></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>` : ''}
    `;

    document.getElementById('backToListBtn').onclick = () => {
      state.selectedEqId = null;
      render();
    };

    document.getElementById('jumpToVisitEqBtn').onclick = () => {
      state.tab = 'visita';
      state.expandedEqs[eq.id] = true;
      render();
      setTimeout(() => {
        const target = document.getElementById('acc-' + eq.id);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
    };

    container.querySelectorAll('[data-param]').forEach((btn) => {
      btn.onclick = () => {
        state.selectedParamKey = btn.dataset.param;
        state.selectedPointIdx = null;
        render();
      };
    });

    container.querySelectorAll('[data-range]').forEach((btn) => {
      btn.onclick = () => {
        state.chartRange = btn.dataset.range;
        state.selectedPointIdx = null;
        render();
      };
    });

    container.querySelectorAll('[data-pt-idx]').forEach((el) => {
      el.onclick = () => {
        state.selectedPointIdx = Number(el.dataset.ptIdx);
        render();
      };
    });
  }

  function buildLineChartSvg(series, lim, param) {
    if (!series.length) return '';
    const W = 440, H = 205;
    const padL = 44, padR = 14, padT = 16, padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = series.map((s) => s.val);
    if (lim?.min !== undefined) vals.push(lim.min);
    if (lim?.max !== undefined) vals.push(lim.max);

    let minY = Math.min(...vals);
    let maxY = Math.max(...vals);
    if (minY === maxY) {
      minY = minY === 0 ? 0 : minY * 0.85;
      maxY = maxY === 0 ? 10 : maxY * 1.15;
    } else {
      const span = maxY - minY;
      minY = Math.max(0, minY - span * 0.12);
      maxY = maxY + span * 0.12;
    }

    const xOf = (i) =>
      series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW;
    const yOf = (v) => padT + plotH - ((v - minY) / (maxY - minY)) * plotH;

    // Gridlines (4 levels)
    let gridHtml = '';
    for (let g = 0; g <= 3; g++) {
      const v = minY + ((maxY - minY) * g) / 3;
      const y = yOf(v);
      gridHtml += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#e6eef1" stroke-width="1" />`;
      gridHtml += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748b">${fmtNum(v)}</text>`;
    }

    // Operating Min-Max band
    let bandHtml = '';
    if (lim && (lim.min !== undefined || lim.max !== undefined)) {
      const yTop = lim.max !== undefined ? yOf(lim.max) : padT;
      const yBot = lim.min !== undefined ? yOf(lim.min) : padT + plotH;
      const h = Math.max(0, yBot - yTop);
      bandHtml += `<rect x="${padL}" y="${yTop.toFixed(1)}" width="${plotW}" height="${h.toFixed(1)}" fill="#22c55e" opacity="0.11" />`;
      if (lim.max !== undefined) {
        bandHtml += `<line x1="${padL}" y1="${yTop.toFixed(1)}" x2="${W - padR}" y2="${yTop.toFixed(1)}" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="4 3" />`;
        bandHtml += `<text x="${W - padR - 2}" y="${(yTop - 3).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="#b91c1c">Máx ${fmtNum(lim.max)}</text>`;
      }
      if (lim.min !== undefined && lim.min > 0) {
        bandHtml += `<line x1="${padL}" y1="${yBot.toFixed(1)}" x2="${W - padR}" y2="${yBot.toFixed(1)}" stroke="#16a34a" stroke-width="1.2" stroke-dasharray="4 3" />`;
        bandHtml += `<text x="${W - padR - 2}" y="${(yBot - 3).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="700" fill="#15803d">Mín ${fmtNum(lim.min)}</text>`;
      }
    }

    // Polyline
    const ptsStr = series.map((pt, i) => `${xOf(i).toFixed(1)},${yOf(pt.val).toFixed(1)}`).join(' ');
    const lineHtml =
      series.length > 1
        ? `<polyline fill="none" stroke="#0b6e79" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" points="${ptsStr}" />`
        : '';

    // Points
    const selIdx = state.selectedPointIdx ?? series.length - 1;
    const ptsHtml = series
      .map((pt, i) => {
        const x = xOf(i);
        const y = yOf(pt.val);
        const st = evalLimit(pt.val, lim);
        const fill = st === 'bad' ? '#dc2626' : st === 'ok' ? '#16a34a' : '#0b6e79';
        const isSel = i === selIdx;
        return `
          <g style="cursor:pointer;" data-pt-idx="${i}">
            ${isSel ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="${fill}" opacity="0.2" />` : ''}
            <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isSel ? 5.2 : 3.6}" fill="${fill}" stroke="#fff" stroke-width="1.5" />
          </g>`;
      })
      .join('');

    // X-axis labels (first, middle, last)
    const xIndices = series.length <= 4
      ? series.map((_, i) => i)
      : [0, Math.floor((series.length - 1) / 3), Math.floor((2 * (series.length - 1)) / 3), series.length - 1];
    const xLabels = [...new Set(xIndices)]
      .map((i) => `<text x="${xOf(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#64748b">${fmtDateShort(series[i].f)}</text>`)
      .join('');

    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg">${gridHtml}${bandHtml}${lineHtml}${ptsHtml}${xLabels}</svg>`;
  }

  function buildAnnualBarSvg(bars, lim) {
    if (!bars.length) return '';
    const W = 440, H = 205;
    const padL = 44, padR = 14, padT = 20, padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const vals = bars.map((b) => b.avg);
    if (lim?.min !== undefined) vals.push(lim.min);
    if (lim?.max !== undefined) vals.push(lim.max);
    const maxY = Math.max(...vals, 1) * 1.15;
    const yOf = (v) => padT + plotH - (v / maxY) * plotH;

    let html = '';
    for (let g = 0; g <= 3; g++) {
      const v = (maxY * g) / 3;
      const y = yOf(v);
      html += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#e6eef1" />`;
      html += `<text x="${padL - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#64748b">${fmtNum(v)}</text>`;
    }

    if (lim && (lim.min !== undefined || lim.max !== undefined)) {
      const yTop = lim.max !== undefined ? yOf(lim.max) : padT;
      const yBot = lim.min !== undefined ? yOf(lim.min) : padT + plotH;
      html += `<rect x="${padL}" y="${yTop.toFixed(1)}" width="${plotW}" height="${Math.max(0, yBot - yTop).toFixed(1)}" fill="#22c55e" opacity="0.11" />`;
      if (lim.max !== undefined) {
        html += `<line x1="${padL}" y1="${yTop.toFixed(1)}" x2="${W - padR}" y2="${yTop.toFixed(1)}" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="4 3" />`;
      }
    }

    const slotW = plotW / bars.length;
    const barW = Math.min(48, slotW * 0.56);
    bars.forEach((b, i) => {
      const cx = padL + slotW * i + slotW / 2;
      const y = yOf(b.avg);
      const h = Math.max(2, padT + plotH - y);
      const st = evalLimit(b.avg, lim);
      const fill = st === 'bad' ? '#dc2626' : st === 'ok' ? '#0b6e79' : '#0c3a44';
      html += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${fill}" opacity="0.9" />`;
      html += `<text x="${cx.toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="800" fill="${fill}">${fmtNum(b.avg)}</text>`;
      html += `<text x="${cx.toFixed(1)}" y="${H - 16}" text-anchor="middle" font-size="11" font-weight="700" fill="#102a31">${b.year}</text>`;
      html += `<text x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle" font-size="9.5" fill="#64748b">(${b.count} m.)</text>`;
    });

    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg">${html}</svg>`;
  }

  // =========================================================================
  // TAB 2: REGISTRAR VISITA (ULTRA RÁPIDO)
  // =========================================================================
  function renderVisitaForm(container) {
    const plant = getActivePlant();
    const eqs = getOrderedEquipos(plant.id);
    const hasCustomOrder = Boolean(loadEqOrders()[plant.id]?.length);
    const draft = getOrCreateDraft(plant.id);
    const ref = getLatestVisitRef(plant.id);

    let html = '';
    if (ref) {
      html += `
        <div class="proto-strip" style="background:#e6f4f6;border-color:#a5d8e0;color:#0c3a44;">
          <span>📌 <b>Referencia última visita (${fmtDateShort(ref.fecha)}):</b> los valores anteriores aparecen en gris como guía.</span>
        </div>`;
    }

    // A. Cabecera & Clima
    html += `
      <div class="card">
        <div class="form-grid-2">
          <div class="field-group" style="margin-bottom:0;">
            <label class="field-label">Fecha de visita</label>
            <input type="date" class="input-text" id="vFecha" value="${escHtml(draft.fecha)}" />
          </div>
          <div class="field-group" style="margin-bottom:0;">
            <label class="field-label">Conductivímetro L15</label>
            <div class="seg-group" style="width:100%;justify-content:space-between;padding:3px;">
              <button type="button" class="seg-btn ${draft.l15 ? 'active-ok' : ''}" id="l15Yes" style="flex:1;">✓ Sí verif.</button>
              <button type="button" class="seg-btn ${!draft.l15 ? 'active-stop' : ''}" id="l15No" style="flex:1;">No</button>
            </div>
          </div>
        </div>
        <div class="field-group" style="margin-top:9px;margin-bottom:0;">
          <label class="field-label">
            <span>Quién atendió / Operadores</span>
            ${ref?.atendio ? `<span class="field-ref">Ant: ${escHtml(ref.atendio.slice(0, 34))}</span>` : ''}
          </label>
          <input type="text" class="input-text" id="vAtendio" value="${escHtml(draft.atendio)}" placeholder="${escHtml(ref?.atendio || 'Ej. Jefe de mantenimiento, operadores...')}" />
        </div>
      </div>

      <!-- CLIMA AUTOMÁTICO -->
      <div class="weather-card">
        <div class="weather-top">
          <div>
            <strong style="color:var(--primary);font-size:13px;">🌤️ Clima en planta</strong>
            <div style="font-size:11px;color:var(--text-muted);" id="weatherStatusLbl">
              ${draft.clima.autoStatus || (ref?.clima ? `Ant: ${ref.clima.cond}, ${ref.clima.temp} °C, ${ref.clima.hum}% HR, rocío ${ref.clima.rocio} °C` : '1 toque obtiene clima real por GPS')}
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="fetchWeatherBtn">📍 Clima auto</button>
        </div>
        <div class="weather-grid">
          <div>
            <div class="weather-sublbl">Condición</div>
            <select id="wCond">
              ${['Soleado', 'Parc. nublado', 'Nublado', 'Lluvia', 'Tormenta'].map((c) => `<option value="${c}" ${draft.clima.cond === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div>
            <div class="weather-sublbl">Temp (°C)</div>
            <input type="text" inputmode="decimal" id="wTemp" value="${escHtml(draft.clima.temp)}" placeholder="${ref?.clima?.temp ?? '28'}" />
          </div>
          <div>
            <div class="weather-sublbl">Hum. (%)</div>
            <input type="text" inputmode="decimal" id="wHum" value="${escHtml(draft.clima.hum)}" placeholder="${ref?.clima?.hum ?? '70'}" />
          </div>
          <div>
            <div class="weather-sublbl">Rocío (°C)</div>
            <input type="text" inputmode="decimal" id="wRocio" value="${escHtml(draft.clima.rocio)}" placeholder="${ref?.clima?.rocio ?? '22'}" />
          </div>
        </div>
      </div>

      <!-- B. EQUIPOS DEL CLIENTE -->
      <div class="section-title">
        <span>Equipos de la planta (${eqs.length})</span>
        <div style="display:flex;gap:5px;align-items:center;">
          ${state.reorderingVisitEqs && hasCustomOrder ? `<button type="button" class="btn btn-sm" style="background:transparent;color:var(--text-muted);padding:4px 6px;" id="resetEqOrderBtn">Restablecer</button>` : ''}
          <button type="button" class="btn ${state.reorderingVisitEqs ? 'btn-primary' : 'btn-soft'} btn-sm" id="toggleReorderBtn">
            ${state.reorderingVisitEqs ? '✓ Listo orden' : '↕ Ordenar recorrido'}
          </button>
        </div>
      </div>
      ${state.reorderingVisitEqs ? `
        <div class="proto-strip" style="background:#e6f4f6;border-color:#a5d8e0;color:#0c3a44;">
          <span>Usa <b>▲ / ▼</b> para acomodar los equipos en el orden físico de tu recorrido por esta planta. Se guarda automático por cliente.</span>
        </div>` : ''}
    `;

    eqs.forEach((eq, eqIdx) => {
      const fam = familyForTipo(eq.tipo);
      const fields = CORE_TEMPLATES[fam] || CORE_TEMPLATES.cruda;
      const eqDraft = draft.equipos[eq.id] || (draft.equipos[eq.id] = { estado: 'Operación', vals: {}, units: {}, extras: [], nota: '' });
      const refEq = findRefEquipo(ref, eq.nombre);
      const isOpen = !state.reorderingVisitEqs && Boolean(state.expandedEqs[eq.id]);

      const filledCount =
        fields.filter((f) => eqDraft.vals[f.id] !== undefined && String(eqDraft.vals[f.id]).trim() !== '').length +
        eqDraft.extras.filter((ex) => String(ex.val || '').trim() !== '').length;

      const labInfo = getEquipmentStatus(eq);

      if (state.reorderingVisitEqs) {
        html += `
          <div class="acc-card" style="padding:9px 11px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:9px;min-width:0;">
              <span class="badge accent" style="min-width:26px;justify-content:center;">#${eqIdx + 1}</span>
              <div style="min-width:0;">
                <div class="eq-name" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(eq.nombre)}</div>
                <div class="eq-type">${escHtml(eq.tipo || 'Equipo')}</div>
              </div>
            </div>
            <div style="display:flex;gap:5px;flex-shrink:0;">
              <button type="button" class="btn btn-soft btn-sm" data-move-eq="${eqIdx}" data-dir="-1" ${eqIdx === 0 ? 'disabled style="opacity:0.35;cursor:default;"' : ''}>▲</button>
              <button type="button" class="btn btn-soft btn-sm" data-move-eq="${eqIdx}" data-dir="1" ${eqIdx === eqs.length - 1 ? 'disabled style="opacity:0.35;cursor:default;"' : ''}>▼</button>
            </div>
          </div>`;
        return;
      }

      html += `
        <div class="acc-card ${filledCount > 0 || eqDraft.nota ? 'has-data' : ''}" id="acc-${escHtml(eq.id)}">
          <button type="button" class="acc-head" data-toggle-eq="${escHtml(eq.id)}">
            <div class="acc-head-left">
              <div class="eq-name">${escHtml(eq.nombre)}</div>
              <div class="eq-type">
                ${escHtml(eq.tipo || 'Equipo')}
                ${refEq?.cond ? ` · Ant: ${fmtNum(refEq.cond)} µS/cm` : ''}
                ${refEq?.cloro !== undefined ? ` · Ant Cl: ${fmtNum(refEq.cloro)}` : ''}
              </div>
            </div>
            <div class="acc-head-right">
              ${filledCount > 0 ? `<span class="badge ok">✓ ${filledCount}</span>` : `<span class="badge neutral">0/${fields.length}</span>`}
              <span style="font-size:13px;color:var(--accent);font-weight:800;">${isOpen ? '▴' : '▾'}</span>
            </div>
          </button>

          ${isOpen ? `
            <div class="acc-body">
              ${hasEstadoToggle(eq.tipo) ? `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px dashed #e6eef1;">
                  <span class="inline-label">Estado del equipo</span>
                  <div class="seg-group">
                    <button type="button" class="seg-btn ${eqDraft.estado === 'Operación' ? 'active-ok' : ''}" data-eq-estado="${escHtml(eq.id)}" data-val="Operación">En operación</button>
                    <button type="button" class="seg-btn ${eqDraft.estado === 'Detenida' ? 'active-stop' : ''}" data-eq-estado="${escHtml(eq.id)}" data-val="Detenida">Detenida</button>
                  </div>
                </div>` : ''}

              ${fields.map((f) => {
                const curVal = eqDraft.vals[f.id] ?? '';
                const refVal = refEq && refEq[f.id] !== undefined && refEq[f.id] !== null ? refEq[f.id] : null;
                const curUnit = eqDraft.units[f.id] || (f.units ? f.units[0] : f.unit || '');
                const lim = f.labKey ? eq.limites[f.labKey] : null;
                const parsed = parseUserNum(curVal);
                const liveSt = parsed !== null && lim ? evalLimit(parsed, lim) : 'neutral';
                const borderStyle = liveSt === 'bad' ? 'border-color:#dc2626;background:#fff5f5;' : liveSt === 'ok' ? 'border-color:#16a34a;' : '';

                // Also show limit range hint if exists
                let hintParts = [];
                if (refVal !== null) hintParts.push(`Ant: ${typeof refVal === 'number' ? fmtNum(refVal) : refVal}`);
                if (lim && (lim.min !== undefined || lim.max !== undefined)) {
                  hintParts.push(`Rango: ${lim.min ?? '—'}–${lim.max ?? '—'}`);
                }

                if (f.type === 'select') {
                  return `
                    <div class="inline-field">
                      <div class="inline-label">
                        ${escHtml(f.label)}
                        ${hintParts.length ? `<small>${escHtml(hintParts.join(' · '))}</small>` : ''}
                      </div>
                      <select class="input-select" style="padding:7px 8px;font-size:13px;" data-eq-field="${escHtml(eq.id)}" data-fid="${escHtml(f.id)}">
                        ${f.options.map((op) => `<option value="${escHtml(op)}" ${curVal === op ? 'selected' : ''}>${op || 'Seleccionar...'}</option>`).join('')}
                      </select>
                    </div>`;
                }

                return `
                  <div class="inline-field">
                    <div class="inline-label">
                      ${escHtml(f.label)}
                      ${hintParts.length ? `<small>${escHtml(hintParts.join(' · '))}</small>` : ''}
                    </div>
                    <div class="val-unit-wrap" style="${borderStyle}">
                      <input
                        type="text"
                        inputmode="${f.type === 'number' ? 'decimal' : 'text'}"
                        value="${escHtml(curVal)}"
                        placeholder="${refVal !== null ? escHtml(String(refVal)) : '—'}"
                        data-eq-field="${escHtml(eq.id)}"
                        data-fid="${escHtml(f.id)}"
                      />
                      ${f.units
                        ? `<select class="unit-select" data-eq-unit="${escHtml(eq.id)}" data-fid="${escHtml(f.id)}">
                            ${f.units.map((u) => `<option value="${escHtml(u)}" ${curUnit === u ? 'selected' : ''}>${escHtml(u)}</option>`).join('')}
                          </select>`
                        : curUnit
                        ? `<span class="unit-tag">${escHtml(curUnit)}</span>`
                        : ''}
                    </div>
                  </div>`;
              }).join('')}

              ${eqDraft.extras.map((ex, idx) => `
                <div class="inline-field">
                  <div class="inline-label">
                    ${escHtml(ex.var)}
                    <small><a href="#" data-del-extra="${escHtml(eq.id)}" data-idx="${idx}" style="color:#b91c1c;text-decoration:none;">Quitar</a></small>
                  </div>
                  <div class="val-unit-wrap">
                    <input type="text" inputmode="decimal" value="${escHtml(ex.val)}" placeholder="—" data-extra-val="${escHtml(eq.id)}" data-idx="${idx}" />
                    ${ex.unidad ? `<span class="unit-tag">${escHtml(ex.unidad)}</span>` : ''}
                  </div>
                </div>
              `).join('')}

              <div style="margin-top:8px;">
                <input type="text" class="input-text" style="font-size:12.5px;padding:7px 9px;"
                  value="${escHtml(eqDraft.nota)}"
                  placeholder="${escHtml(refEq?.nota ? 'Ant: ' + refEq.nota : 'Nota rápida o dictado por voz...')}"
                  data-eq-nota="${escHtml(eq.id)}" />
              </div>

              <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;">
                <button type="button" class="btn btn-soft btn-sm" data-add-extra="${escHtml(eq.id)}">+ Parámetro extra</button>
                ${labInfo.lastDate ? `<button type="button" class="btn btn-sm" style="background:transparent;color:var(--accent);" data-peek-trend="${escHtml(eq.id)}">📈 Ver tendencia</button>` : ''}
              </div>
            </div>` : ''}
        </div>`;
    });

    // C. QUÍMICOS Y DOSIFICADORAS (solo visible si la planta tiene equipos con dosificación o si ya se agregó un tanque)
    const showDosifSection = plantUsesDosing(eqs) || draft.dosificacion.length > 0;
    if (showDosifSection) {
      html += `
        <div class="section-title">
          <span>Químicos y dosificadoras (${draft.dosificacion.length})</span>
          <button type="button" class="btn btn-soft btn-sm" id="addDosifBtn">+ Tanque</button>
        </div>
        <div class="card">
          ${draft.dosificacion.length === 0
            ? `<div style="font-size:13.5px;color:var(--text-muted);text-align:center;padding:6px 0;">
                Sin tanques agregados. Toca <b>+ Tanque</b> para agregar de 1 hasta 5+ tanques de químicos.
              </div>`
            : draft.dosificacion.map((d, idx) => `
              <div style="padding-bottom:10px;margin-bottom:10px;border-bottom:${idx < draft.dosificacion.length - 1 ? '1px dashed #e2ecef' : 'none'};">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                  <input type="text" class="input-text" style="font-weight:700;padding:7px 9px;border-color:#e2ecef;"
                    value="${escHtml(d.sistema)}" data-dosif-idx="${idx}" data-dfield="sistema" placeholder="Tanque / Producto (ej. Caldera T1 - Vapen 320)" />
                  <button type="button" class="btn btn-sm" style="background:transparent;color:#b91c1c;" data-del-dosif="${idx}" title="Quitar tanque">✕</button>
                </div>
                <div class="form-grid-2">
                  <input type="text" class="input-text" style="padding:7px 9px;"
                    value="${escHtml(d.nivel)}" placeholder="${escHtml(d.refNivel ? 'Nivel ant: ' + d.refNivel : 'Nivel tanque (% o L)')}"
                    data-dosif-idx="${idx}" data-dfield="nivel" />
                  <input type="text" class="input-text" style="padding:7px 9px;"
                    value="${escHtml(d.bomba)}" placeholder="${escHtml(d.refBomba ? 'Bomba ant: ' + d.refBomba : 'Dosificadora (%)')}"
                    data-dosif-idx="${idx}" data-dfield="bomba" />
                </div>
              </div>
            `).join('')}
        </div>`;
    } else {
      html += `
        <div style="margin:10px 0;">
          <button type="button" class="btn btn-soft btn-sm" id="addDosifBtn" style="width:100%;">
            + Agregar tanque químico / dosificadora (opcional)
          </button>
        </div>`;
    }

    html += `

      <!-- D. INVENTARIO HISTÓRICO DE QUÍMICOS -->
      <div class="section-title">
        <span>Inventario de productos químicos</span>
        <button type="button" class="btn btn-soft btn-sm" id="addInvBtn">+ Producto</button>
      </div>
      <div class="card">
        ${draft.inventario.length === 0
          ? `<div style="font-size:12.5px;color:var(--text-muted);text-align:center;padding:8px 0;">
              Sin productos cargados aún para esta planta. Toca <b>+ Producto</b> para llevar el inventario histórico.
            </div>`
          : `
            <div style="display:grid;grid-template-columns:1.2fr 0.75fr 0.95fr;gap:6px;font-size:10.5px;font-weight:800;color:var(--text-muted);padding-bottom:5px;border-bottom:1px solid var(--border);">
              <div>Producto / Historial</div>
              <div style="text-align:center;">Anterior</div>
              <div style="text-align:center;">Hoy</div>
            </div>
            ${draft.inventario.map((item, idx) => {
              const isLow = item.anterior !== '' && item.anterior !== null && Number(item.anterior) <= 20;
              const histStr = (item.historial || []).slice(-4).join(' → ');
              return `
                <div class="inv-row">
                  <div>
                    <div style="font-weight:800;font-size:12.5px;color:var(--primary);">${escHtml(item.producto)}</div>
                    ${histStr ? `<div class="inv-hist">${escHtml(histStr)}</div>` : ''}
                  </div>
                  <div class="inv-prev ${isLow ? 'low' : ''}">
                    ${item.anterior !== '' && item.anterior !== null ? fmtNum(item.anterior) + ' ' + escHtml(item.unidad) : '—'}
                  </div>
                  <div class="val-unit-wrap">
                    <input type="text" inputmode="decimal" style="font-size:13px;padding:6px 7px;"
                      value="${escHtml(item.hoy)}" placeholder="${item.anterior ?? '—'}"
                      data-inv-idx="${idx}" />
                    <span class="unit-tag" style="padding:0 6px;font-size:11px;">${escHtml(item.unidad)}</span>
                  </div>
                </div>`;
            }).join('')}
          `}
      </div>

      <!-- E. REACTIVOS Y PENDIENTES -->
      <div class="section-title"><span>Reactivos, pendientes y notas</span></div>
      <div class="card">
        <div class="field-group">
          <label class="field-label">
            <span>Reactivos entregados</span>
            ${ref?.reactivos ? `<span class="field-ref">Ant: ${escHtml(ref.reactivos.slice(0, 30))}</span>` : ''}
          </label>
          <input type="text" class="input-text" id="vReactivos" value="${escHtml(draft.reactivos)}" placeholder="Ej. D2 120 mL, S1 120 mL, A1 250 mL..." />
        </div>
        <div class="field-group" style="margin-bottom:0;">
          <label class="field-label">
            <span>Pendientes / Observaciones generales</span>
          </label>
          <textarea class="input-textarea" id="vPendientes" placeholder="${escHtml(ref?.pendientes ? 'Pendiente anterior: ' + ref.pendientes : 'Pendientes, pedidos próximos, fallas mecánicas...')}">${escHtml(draft.pendientes)}</textarea>
        </div>
      </div>

      <!-- F. BOTONES FINALES -->
      <div style="font-size:12px;color:var(--ok-fg);text-align:center;margin-top:8px;font-weight:600;">
        ✓ Borrador guardado automáticamente en este dispositivo mientras escribes
      </div>
      <div class="action-bar">
        <button type="button" class="btn btn-soft" id="copyCalendarBtn">📋 Copiar Calendar</button>
        <button type="button" class="btn btn-primary" id="saveVisitBtn">💾 Finalizar visita</button>
      </div>
    `;

    container.innerHTML = html;

    // Bind header inputs (with continuous autosave)
    document.getElementById('vFecha').onchange = (e) => { draft.fecha = e.target.value; saveDraft(plant.id); };
    document.getElementById('vAtendio').oninput = (e) => { draft.atendio = e.target.value; saveDraft(plant.id); };
    document.getElementById('l15Yes').onclick = () => { draft.l15 = true; saveDraft(plant.id); render(); };
    document.getElementById('l15No').onclick = () => { draft.l15 = false; saveDraft(plant.id); render(); };

    // Bind weather
    document.getElementById('wCond').onchange = (e) => { draft.clima.cond = e.target.value; saveDraft(plant.id); };
    document.getElementById('wTemp').oninput = (e) => { draft.clima.temp = e.target.value; saveDraft(plant.id); };
    document.getElementById('wHum').oninput = (e) => { draft.clima.hum = e.target.value; saveDraft(plant.id); };
    document.getElementById('wRocio').oninput = (e) => { draft.clima.rocio = e.target.value; saveDraft(plant.id); };
    document.getElementById('fetchWeatherBtn').onclick = () => fetchAutoWeather(draft, plant.id);

    // Bind equipment reorder
    const reorderBtn = document.getElementById('toggleReorderBtn');
    if (reorderBtn) {
      reorderBtn.onclick = () => {
        state.reorderingVisitEqs = !state.reorderingVisitEqs;
        if (!state.reorderingVisitEqs) showToast('✓ Recorrido guardado para esta planta');
        render();
      };
    }

    const resetOrderBtn = document.getElementById('resetEqOrderBtn');
    if (resetOrderBtn) {
      resetOrderBtn.onclick = () => {
        const orders = loadEqOrders();
        delete orders[plant.id];
        saveEqOrders(orders);
        showToast('Orden original restablecido');
        render();
      };
    }

    container.querySelectorAll('[data-move-eq]').forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.moveEq);
        const dir = Number(btn.dataset.dir);
        const target = idx + dir;
        if (target < 0 || target >= eqs.length) return;
        const ids = eqs.map((e) => e.id);
        const tmp = ids[idx];
        ids[idx] = ids[target];
        ids[target] = tmp;
        const orders = loadEqOrders();
        orders[plant.id] = ids;
        saveEqOrders(orders);
        const dirtyO = loadDirtyOrders();
        dirtyO[plant.id] = ids;
        saveDirtyOrders(dirtyO);
        render();
      };
    });

    // Bind equipment accordions
    container.querySelectorAll('[data-toggle-eq]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.toggleEq;
        state.expandedEqs[id] = !state.expandedEqs[id];
        render();
      };
    });

    container.querySelectorAll('[data-eq-estado]').forEach((btn) => {
      btn.onclick = () => {
        draft.equipos[btn.dataset.eqEstado].estado = btn.dataset.val;
        saveDraft(plant.id);
        render();
      };
    });

    container.querySelectorAll('[data-eq-field]').forEach((el) => {
      const handler = (e) => {
        const eqId = el.dataset.eqField;
        const fid = el.dataset.fid;
        draft.equipos[eqId].vals[fid] = e.target.value;
        saveDraft(plant.id);
        // Live visual limit highlight without full re-render
        const eq = eqs.find((x) => x.id === eqId);
        const fam = familyForTipo(eq?.tipo);
        const fDef = (CORE_TEMPLATES[fam] || []).find((x) => x.id === fid);
        if (fDef?.labKey && eq?.limites[fDef.labKey]) {
          const wrap = el.closest('.val-unit-wrap');
          const parsed = parseUserNum(e.target.value);
          const st = parsed !== null ? evalLimit(parsed, eq.limites[fDef.labKey]) : 'neutral';
          if (wrap) {
            wrap.style.borderColor = st === 'bad' ? '#dc2626' : st === 'ok' ? '#16a34a' : '';
            wrap.style.background = st === 'bad' ? '#fff5f5' : '#fff';
          }
        }
      };
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', handler);
    });

    container.querySelectorAll('[data-eq-unit]').forEach((el) => {
      el.onchange = (e) => {
        draft.equipos[el.dataset.eqUnit].units[el.dataset.fid] = e.target.value;
        saveDraft(plant.id);
      };
    });

    container.querySelectorAll('[data-eq-nota]').forEach((el) => {
      el.oninput = (e) => { draft.equipos[el.dataset.eqNota].nota = e.target.value; saveDraft(plant.id); };
    });

    container.querySelectorAll('[data-extra-val]').forEach((el) => {
      el.oninput = (e) => {
        draft.equipos[el.dataset.extraVal].extras[Number(el.dataset.idx)].val = e.target.value;
        saveDraft(plant.id);
      };
    });

    container.querySelectorAll('[data-del-extra]').forEach((el) => {
      el.onclick = (e) => {
        e.preventDefault();
        draft.equipos[el.dataset.delExtra].extras.splice(Number(el.dataset.idx), 1);
        saveDraft(plant.id);
        render();
      };
    });

    container.querySelectorAll('[data-add-extra]').forEach((btn) => {
      btn.onclick = () => openExtraVarModal(btn.dataset.addExtra, draft);
    });

    container.querySelectorAll('[data-peek-trend]').forEach((btn) => {
      btn.onclick = () => {
        state.selectedEqId = btn.dataset.peekTrend;
        state.tab = 'tendencias';
        render();
      };
    });

    // Bind dosing
    container.querySelectorAll('[data-dosif-idx]').forEach((el) => {
      el.oninput = (e) => {
        draft.dosificacion[Number(el.dataset.dosifIdx)][el.dataset.dfield] = e.target.value;
        saveDraft(plant.id);
      };
    });
    container.querySelectorAll('[data-del-dosif]').forEach((btn) => {
      btn.onclick = () => {
        draft.dosificacion.splice(Number(btn.dataset.delDosif), 1);
        saveDraft(plant.id);
        render();
      };
    });
    document.getElementById('addDosifBtn').onclick = () => {
      const nextNum = draft.dosificacion.length + 1;
      draft.dosificacion.push({ sistema: `Tanque químicos ${nextNum}`, nivel: '', bomba: '', refNivel: '', refBomba: '' });
      saveDraft(plant.id);
      render();
    };

    // Bind inventory
    container.querySelectorAll('[data-inv-idx]').forEach((el) => {
      el.oninput = (e) => {
        draft.inventario[Number(el.dataset.invIdx)].hoy = e.target.value;
        saveDraft(plant.id);
      };
    });
    document.getElementById('addInvBtn').onclick = () => openAddProductModal(draft);

    // Bind reactivos / pendientes
    document.getElementById('vReactivos').oninput = (e) => { draft.reactivos = e.target.value; saveDraft(plant.id); };
    document.getElementById('vPendientes').oninput = (e) => { draft.pendientes = e.target.value; saveDraft(plant.id); };

    // Bind actions
    document.getElementById('copyCalendarBtn').onclick = () => openCalendarModal(buildCalendarSummary(plant, eqs, draft));
    document.getElementById('saveVisitBtn').onclick = () => saveCurrentVisit(plant, eqs, draft);
  }

  // Automatic Weather via Open-Meteo (free, no API key)
  async function fetchAutoWeather(draft, plantId = null) {
    const lbl = document.getElementById('weatherStatusLbl');
    if (lbl) lbl.textContent = 'Obteniendo ubicación y clima actual...';

    const fallbackCR = { lat: 9.998, lon: -84.211, label: 'Alajuela / GAM (ref.)' };

    const getCoords = () =>
      new Promise((resolve) => {
        if (!navigator.geolocation) return resolve(fallbackCR);
        navigator.geolocation.getCurrentPosition(
          (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude, label: 'GPS exacto' }),
          () => resolve(fallbackCR),
          { timeout: 6000 }
        );
      });

    try {
      const coords = await getCoords();
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat.toFixed(4)}&longitude=${coords.lon.toFixed(4)}&current=temperature_2m,relative_humidity_2m,dew_point_2m,weather_code&timezone=auto`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      const cur = data.current;
      const code = Number(cur.weather_code);
      let cond = 'Soleado';
      if (code >= 95) cond = 'Tormenta';
      else if (code >= 51) cond = 'Lluvia';
      else if (code >= 3) cond = 'Nublado';
      else if (code >= 1) cond = 'Parc. nublado';

      draft.clima.cond = cond;
      draft.clima.temp = String(Math.round(cur.temperature_2m));
      draft.clima.hum = String(Math.round(cur.relative_humidity_2m));
      draft.clima.rocio = String(Math.round(cur.dew_point_2m));
      draft.clima.autoStatus = `Actualizado (${coords.label}) · ${new Date().toLocaleTimeString('es-CR', { hour: '2-digit', minute: '2-digit' })}`;
      if (plantId) saveDraft(plantId);
      showToast('🌤️ Clima cargado automáticamente');
      render();
    } catch {
      draft.clima.autoStatus = 'Sin señal para clima automático — puedes digitarlo manualmente';
      showToast('Sin señal: edita el clima manualmente');
      render();
    }
  }

  function openExtraVarModal(eqId, draft) {
    const eq = getActiveEquipos().find((e) => e.id === eqId);
    const catList = DATA.catalogoVars[eq?.tipo] || [];
    const merged = [...QUICK_EXTRAS];
    catList.forEach((c) => {
      if (!merged.some((m) => m.var.toLowerCase() === c.var.toLowerCase())) {
        merged.push({ var: c.var, unidad: c.unidad });
      }
    });

    openGenericModal(
      `+ Parámetro extra — ${eq?.nombre || ''}`,
      `
        <input type="search" id="extraSearch" class="input-text" placeholder="Buscar variable (ej. Sulfitos, Fosfatos, Búnker)..." style="margin-bottom:8px;" />
        <div id="extraList"></div>
      `
    );

    const draw = (q) => {
      const box = document.getElementById('extraList');
      const items = merged.filter((m) => !q || m.var.toLowerCase().includes(q.toLowerCase())).slice(0, 28);
      box.innerHTML = items
        .map(
          (m) => `
          <button type="button" class="plant-item" data-pick-var="${escHtml(m.var)}" data-pick-unit="${escHtml(m.unidad)}">
            <strong>${escHtml(m.var)}</strong>
            <span class="badge neutral">${escHtml(m.unidad || 'dato')}</span>
          </button>`
        )
        .join('');
      box.querySelectorAll('[data-pick-var]').forEach((b) => {
        b.onclick = () => {
          draft.equipos[eqId].extras.push({ var: b.dataset.pickVar, val: '', unidad: b.dataset.pickUnit });
          saveDraft(state.plantId);
          closeGenericModal();
          render();
        };
      });
    };

    draw('');
    document.getElementById('extraSearch').oninput = (e) => draw(e.target.value);
  }

  function openAddProductModal(draft) {
    const commonProds = [
      ['Vapen 300', 'L'], ['Vapen 320', 'L'], ['Vapen 220', 'L'], ['Vapen 230', 'L'],
      ['Vapen 260', 'L'], ['Vapen 280', 'L'], ['Vapen 210', 'L'], ['Vapen 800', 'L'],
      ['Vapen 550', 'L'], ['Vapen 560', 'L'], ['V Clor 90T', 'kg'], ['V Clor 90G', 'kg'],
      ['V Floc', 'L'], ['Vapen AF', 'L'], ['Sal industrial', 'kg'],
    ];
    openGenericModal(
      '+ Agregar producto al inventario',
      `
        <div class="field-group">
          <label class="field-label">Nombre del producto</label>
          <input type="text" id="newProdName" class="input-text" placeholder="Ej. Vapen 300" />
        </div>
        <div class="field-group">
          <label class="field-label">Unidad</label>
          <select id="newProdUnit" class="input-select">
            <option value="L">L (litros)</option>
            <option value="kg">kg (kilogramos)</option>
            <option value="gal">gal (galones)</option>
          </select>
        </div>
        <button type="button" class="btn btn-primary" style="width:100%;margin-bottom:12px;" id="confirmNewProdBtn">Agregar producto</button>
        <div style="font-size:11.5px;font-weight:700;color:var(--text-muted);margin-bottom:6px;">O elige un producto frecuente:</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${commonProds.map(([p, u]) => `<button type="button" class="chip" data-quick-prod="${escHtml(p)}" data-quick-u="${escHtml(u)}">${escHtml(p)} (${u})</button>`).join('')}
        </div>
      `
    );

    const addIt = (name, unit) => {
      if (!name.trim()) return;
      draft.inventario.push({ producto: name.trim(), unidad: unit, anterior: '', historial: [], hoy: '' });
      saveDraft(state.plantId);
      closeGenericModal();
      render();
    };

    document.getElementById('confirmNewProdBtn').onclick = () =>
      addIt(document.getElementById('newProdName').value, document.getElementById('newProdUnit').value);
    document.querySelectorAll('[data-quick-prod]').forEach((b) => {
      b.onclick = () => addIt(b.dataset.quickProd, b.dataset.quickU);
    });
  }

  // Generate Carlos's exact Calendar-style text summary!
  function buildCalendarSummary(plant, eqs, draft) {
    const lines = [];
    lines.push(`${plant.nombre} — Visita técnica (${draft.fecha})`);
    if (draft.atendio.trim()) lines.push(`Atendió: ${draft.atendio.trim()}`);
    lines.push('');

    let anyEq = false;
    eqs.forEach((eq) => {
      const ed = draft.equipos[eq.id];
      if (!ed) return;
      const fam = familyForTipo(eq.tipo);
      const fields = CORE_TEMPLATES[fam] || CORE_TEMPLATES.cruda;
      const parts = [];
      if (hasEstadoToggle(eq.tipo) && ed.estado === 'Detenida') parts.push('Detenida');
      fields.forEach((f) => {
        const val = (ed.vals[f.id] ?? '').toString().trim();
        if (!val) return;
        const unit = ed.units[f.id] || (f.units ? f.units[0] : f.unit || '');
        if (f.id === 'ctrl') parts.push(`Ctrl: ${val}`);
        else if (f.id === 'apariencia') parts.push(val);
        else parts.push(`${f.label}: ${val}${unit ? ' ' + unit : ''}`);
      });
      ed.extras.forEach((ex) => {
        if ((ex.val || '').trim()) parts.push(`${ex.var}: ${ex.val.trim()}${ex.unidad ? ' ' + ex.unidad : ''}`);
      });

      if (parts.length || ed.nota.trim()) {
        anyEq = true;
        lines.push(`${eq.nombre}: ${parts.join(' | ')}`);
        if (ed.nota.trim()) lines.push(`  Nota: ${ed.nota.trim()}`);
      }
    });

    if (!anyEq) {
      lines.push('(Sin lecturas de equipos digitadas aún — completa los campos arriba para verlos aquí)');
    }

    const filledDosif = draft.dosificacion.filter((d) => d.nivel.trim() || d.bomba.trim());
    if (filledDosif.length) {
      lines.push('');
      lines.push('Químicos y dosificadoras:');
      filledDosif.forEach((d) => {
        lines.push(`- ${d.sistema || 'Sistema'}: Nivel ${d.nivel || '—'} | Bomba ${d.bomba || '—'}`);
      });
    }

    const filledInv = draft.inventario.filter((i) => String(i.hoy || '').trim() !== '');
    if (filledInv.length) {
      lines.push('');
      lines.push('Inventario:');
      filledInv.forEach((i) => {
        const hist = [...(i.historial || []).slice(-4), i.hoy.trim()].join(' ');
        lines.push(`${i.producto} (${i.unidad}): ${hist}`);
      });
    }

    if (draft.reactivos.trim()) {
      lines.push('');
      lines.push(`Reactivos entregados: ${draft.reactivos.trim()}`);
    }
    if (draft.pendientes.trim()) {
      lines.push('');
      lines.push(`Pendientes / Notas: ${draft.pendientes.trim()}`);
    }

    lines.push('');
    lines.push(`Verificación conductivímetro L15: ${draft.l15 ? 'Sí' : 'No'}`);

    const c = draft.clima;
    if (c.temp || c.hum || c.rocio) {
      lines.push(`${c.cond || 'Clima'}, ${c.temp || '—'} °C, humedad ${c.hum || '—'}%, punto de rocío ${c.rocio || '—'} °C`);
    }

    return lines.join('\n');
  }

  function openCalendarModal(text, visitMeta = null) {
    openGenericModal(
      '📋 Resumen de visita',
      `
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">
          Toca <b>Copiar texto</b> para pegarlo en Google Calendar o WhatsApp, o <b>Exportar PDF</b> para guardar un reporte imprimible.
        </div>
        <div class="calendar-preview" id="calPreviewText">${escHtml(text)}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px;">
          <button type="button" class="btn btn-primary" id="doCopyCalBtn">📋 Copiar texto</button>
          <button type="button" class="btn btn-dark" id="doVisitPdfBtn">📄 Exportar PDF</button>
        </div>
      `
    );
    document.getElementById('doCopyCalBtn').onclick = () => copyToClipboard(text);
    document.getElementById('doVisitPdfBtn').onclick = () => {
      closeGenericModal();
      exportSingleVisitPdf(getActivePlant(), text, visitMeta);
    };
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('✓ Copiado — listo para pegar en Calendar');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('✓ Copiado al portapapeles');
    }
  }

  function saveCurrentVisit(plant, eqs, draft) {
    const summaryText = buildCalendarSummary(plant, eqs, draft);

    // Build next reference snapshot + flat lecturas[] for Visitas_Lecturas
    const equiposRef = {};
    const lecturas = [];
    eqs.forEach((eq) => {
      const ed = draft.equipos[eq.id];
      if (!ed) return;
      const fam = familyForTipo(eq.tipo);
      const fields = CORE_TEMPLATES[fam] || CORE_TEMPLATES.cruda;
      const obj = { estado: ed.estado, nota: ed.nota };
      fields.forEach((f) => {
        const rawV = ed.vals[f.id];
        if (rawV !== undefined && String(rawV).trim() !== '') {
          const n = parseUserNum(rawV);
          const finalV = n !== null ? n : String(rawV).trim();
          obj[f.id] = finalV;
          const unit = ed.units[f.id] || (f.units ? f.units[0] : f.unit || '');
          lecturas.push({
            eqId: eq.id, eqNombre: eq.nombre, estado: ed.estado || '',
            param: f.label, valor: finalV, unidad: unit, nota: ed.nota || '',
          });
        }
      });
      (ed.extras || []).forEach((ex) => {
        if (String(ex.val || '').trim() !== '') {
          const n = parseUserNum(ex.val);
          lecturas.push({
            eqId: eq.id, eqNombre: eq.nombre, estado: ed.estado || '',
            param: ex.var, valor: n !== null ? n : String(ex.val).trim(),
            unidad: ex.unidad || '', nota: ed.nota || '',
          });
        }
      });
      if (!lecturas.some((x) => x.eqId === eq.id) && (ed.nota || '').trim()) {
        lecturas.push({
          eqId: eq.id, eqNombre: eq.nombre, estado: ed.estado || '',
          param: 'Nota', valor: '', unidad: '', nota: ed.nota.trim(),
        });
      }
      equiposRef[eq.nombre] = obj;
    });

    const nextInv = draft.inventario.map((i) => {
      const hoyVal = String(i.hoy || '').trim();
      const numHoy = parseUserNum(hoyVal);
      const ultimo = hoyVal !== '' ? (numHoy !== null ? numHoy : hoyVal) : i.anterior;
      const historial = hoyVal !== '' ? [...(i.historial || []), ultimo].slice(-6) : i.historial || [];
      return { producto: i.producto, unidad: i.unidad, anterior: i.anterior, ultimo, historial };
    });

    const record = {
      id: 'VIS-' + Date.now(),
      ubiId: plant.id,
      planta: plant.nombre,
      fecha: draft.fecha,
      atendio: draft.atendio,
      l15: draft.l15,
      clima: { ...draft.clima },
      dosificacion: draft.dosificacion.map((d) => ({
        sistema: d.sistema,
        nivel: d.nivel || d.refNivel || '',
        bomba: d.bomba || d.refBomba || '',
      })),
      inventario: nextInv,
      equiposRef,
      lecturas,
      reactivos: draft.reactivos,
      pendientes: draft.pendientes,
      summaryText,
      synced: false,
      savedAt: new Date().toISOString(),
    };

    const list = loadSavedVisits();
    list.unshift(record);
    saveVisitsList(list);

    // Reset draft so next visit uses this one as reference
    delete state.visitDrafts[plant.id];
    clearStoredDraft(plant.id);
    updateHeader();
    showToast('💾 Visita guardada offline en el dispositivo');
    openCalendarModal(summaryText);
    render();
  }

  // =========================================================================
  // TAB 3: FICHA DEL CLIENTE
  // =========================================================================
  function renderClienteFicha(container) {
    const plant = getActivePlant();
    const contacts = DATA.contactos[plant.id] || [];
    const eqs = getActiveEquipos();
    const localVisits = loadSavedVisits().filter((v) => v.ubiId === plant.id);
    const seed = DATA.seedVisits[plant.id];
    const loansAll = (DATA.equiposPrestados && DATA.equiposPrestados[plant.id]) || [];
    const loanChecks = loadLoanChecks();
    const custodia = DATA.enCustodia || [];

    // Loan KPIs & filtering
    let okLoans = 0;
    let badLoans = 0;
    let totalValorLoans = 0;
    const getLoanState = (l) => {
      if (loanChecks[l.id]) return loanChecks[l.id];
      const st = l.estadoCampo === 'Verificado' ? 'ok' : l.estadoCampo === 'No ubicado' ? 'bad' : undefined;
      return { status: st, nota: l.notaCampo || '' };
    };
    loansAll.forEach((l) => {
      if (l.valor) totalValorLoans += Number(l.valor) || 0;
      const chk = getLoanState(l);
      if (chk?.status === 'ok') okLoans++;
      else if (chk?.status === 'bad') badLoans++;
    });

    const qLoan = (state.loanSearch || '').trim().toLowerCase();
    const filteredLoans = loansAll.filter((l) => {
      const chk = getLoanState(l);
      if (state.loanFilter === 'OK' && chk?.status !== 'ok') return false;
      if (state.loanFilter === 'BAD' && chk?.status !== 'bad') return false;
      if (state.loanFilter === 'PENDING' && chk?.status) return false;
      if (!qLoan) return true;
      return (
        (l.equipo || '').toLowerCase().includes(qLoan) ||
        (l.serie || '').toLowerCase().includes(qLoan) ||
        (l.recibio || '').toLowerCase().includes(qLoan) ||
        (l.fecha || '').toLowerCase().includes(qLoan)
      );
    });

    const visibleLoans = state.loanShowAll || qLoan || state.loanFilter !== 'ALL'
      ? filteredLoans
      : filteredLoans.slice(0, 6);

    let html = `
      <div class="card">
        <div style="font-weight:800;font-size:16px;color:var(--primary);">${escHtml(plant.nombre)}</div>
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">${escHtml(plant.corp)}</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <span class="badge accent">📍 ${escHtml(plant.region || '—')}</span>
          ${plant.provincia ? `<span class="badge neutral">${escHtml(plant.provincia)}${plant.canton ? ', ' + escHtml(plant.canton) : ''}</span>` : ''}
          <span class="badge neutral">Informe: ${escHtml(plant.periodo || 'Anual')}</span>
          ${loansAll.length ? `<span class="badge accent">🔧 ${loansAll.length} prestados</span>` : ''}
          ${plant.zafraIni ? `<span class="badge warn">Zafra: mes ${escHtml(plant.zafraIni)}–${escHtml(plant.zafraFin)}</span>` : ''}
        </div>
        <div style="display:flex;gap:7px;margin-top:10px;padding-top:9px;border-top:1px solid #edf3f5;">
          <button type="button" class="btn btn-dark btn-sm" id="openPdfExportBtn" style="flex:1;">📄 Exportar PDF</button>
          <button type="button" class="btn btn-soft btn-sm" id="toggleComercialCardBtn" style="flex:1;">
            ${state.comercialUnlocked ? '🔓 Ocultar comercial' : '🔒 Seguimiento comercial'}
          </button>
        </div>
      </div>

      ${state.comercialUnlocked ? renderCommercialBlockHtml(plant.id) : ''}

      <div class="section-title"><span>Contactos registrados (${contacts.length})</span></div>
      <div class="card">
        ${contacts.length === 0
          ? `<div style="color:var(--text-muted);font-size:12.5px;">Sin contactos registrados en la BD.</div>`
          : contacts.map((c) => `
            <div class="contact-card">
              <div style="min-width:0;">
                <div style="font-weight:800;font-size:13px;color:var(--primary);">${escHtml(c.nombre)}</div>
                <div style="font-size:11.5px;color:var(--text-muted);">${escHtml(c.cargo || c.tipo || 'Contacto')}</div>
                ${c.email ? `<div style="font-size:11px;color:var(--accent);word-break:break-all;">${escHtml(c.email)}</div>` : ''}
              </div>
              <div style="display:flex;gap:5px;flex-shrink:0;">
                ${c.tel ? `<a class="btn btn-soft btn-sm" style="text-decoration:none;" href="tel:${escHtml(c.tel)}">📞</a>` : ''}
                ${c.email ? `<a class="btn btn-soft btn-sm" style="text-decoration:none;" href="mailto:${escHtml(c.email)}">✉️</a>` : ''}
              </div>
            </div>
          `).join('')}
      </div>

      <div class="section-title">
        <span>🔧 Equipos prestados por VAPENSA (${loansAll.length})</span>
        <span style="font-size:10.5px;font-weight:600;color:var(--text-muted);">Corte 30 sep 26</span>
      </div>
      <div class="card">
        ${loansAll.length === 0
          ? `<div style="color:var(--text-muted);font-size:12.5px;">Sin equipos en calidad de préstamo registrados para esta planta.</div>`
          : `
            <div class="loan-summary">
              <div class="loan-kpi">
                <div class="loan-kpi-val">${loansAll.length}</div>
                <div class="loan-kpi-lbl">Equipos</div>
              </div>
              <div class="loan-kpi">
                <div class="loan-kpi-val" style="color:var(--ok-fg);">${okLoans}✓ ${badLoans ? `<span style="color:var(--bad-fg);">/ ${badLoans}⚠</span>` : ''}</div>
                <div class="loan-kpi-lbl">Verificados</div>
              </div>
              <div class="loan-kpi">
                <div class="loan-kpi-val" style="font-size:12px;">${fmtColones(totalValorLoans)}</div>
                <div class="loan-kpi-lbl">Valor ref.</div>
              </div>
            </div>

            ${loansAll.length > 3 ? `
              <input type="search" id="loanSearchInput" class="input-text" style="font-size:12.5px;padding:7px 9px;margin-bottom:7px;"
                value="${escHtml(state.loanSearch)}" placeholder="Buscar por equipo, # de serie o quién recibió..." />
              <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px;">
                <button type="button" class="chip ${state.loanFilter === 'ALL' ? 'active' : ''}" data-loan-filter="ALL">Todos (${loansAll.length})</button>
                <button type="button" class="chip ${state.loanFilter === 'PENDING' ? 'active' : ''}" data-loan-filter="PENDING">Sin revisar (${loansAll.length - okLoans - badLoans})</button>
                <button type="button" class="chip ${state.loanFilter === 'OK' ? 'active' : ''}" data-loan-filter="OK">✓ En planta (${okLoans})</button>
                ${badLoans ? `<button type="button" class="chip ${state.loanFilter === 'BAD' ? 'active' : ''}" data-loan-filter="BAD">⚠ Revisar (${badLoans})</button>` : ''}
              </div>
            ` : ''}

            ${visibleLoans.length === 0
              ? `<div style="font-size:12.5px;color:var(--text-muted);padding:8px 0;text-align:center;">Sin coincidencias para ese filtro.</div>`
              : visibleLoans.map((l) => {
                  const chk = getLoanState(l);
                  return `
                    <div class="loan-card">
                      <div class="loan-top">
                        <div class="loan-title">${escHtml(l.equipo)}</div>
                        <div style="display:flex;gap:4px;flex-shrink:0;">
                          ${l.cond ? `<span class="badge neutral">${escHtml(l.cond)}</span>` : ''}
                          ${chk.status === 'ok' ? `<span class="badge ok">✓ En planta</span>` : ''}
                          ${chk.status === 'bad' ? `<span class="badge bad">⚠ No ubicado</span>` : ''}
                        </div>
                      </div>
                      <div class="loan-meta">
                        <span>Serie: <span class="loan-serie">${escHtml(l.serie || 'Sin serie')}</span></span>
                        <span>📅 ${fmtDateShort(l.fecha)}</span>
                        ${l.valor ? `<span>${fmtColones(l.valor)}</span>` : ''}
                      </div>
                      <div class="loan-meta">
                        ${l.recibio ? `<span>👤 Recibió: <b>${escHtml(l.recibio)}</b></span>` : ''}
                        ${l.entrego ? `<span>Entregó: ${escHtml(l.entrego)}</span>` : ''}
                      </div>
                      ${chk.nota ? `<div class="loan-note-box">📝 ${escHtml(chk.nota)}</div>` : ''}
                      <div class="loan-actions">
                        <button type="button" class="loan-btn ${chk.status === 'ok' ? 'active-ok' : ''}" data-loan-status="${escHtml(l.id)}" data-val="ok">✓ En planta</button>
                        <button type="button" class="loan-btn ${chk.status === 'bad' ? 'active-bad' : ''}" data-loan-status="${escHtml(l.id)}" data-val="bad">⚠ No ubicado</button>
                        <button type="button" class="loan-btn" data-loan-note="${escHtml(l.id)}">📝 ${chk.nota ? 'Editar nota' : 'Nota'}</button>
                      </div>
                    </div>`;
                }).join('')}

            ${filteredLoans.length > visibleLoans.length ? `
              <button type="button" class="btn btn-soft btn-sm" id="toggleShowAllLoans" style="width:100%;margin-top:8px;">
                Ver todos los equipos prestados (${filteredLoans.length})
              </button>` : ''}
            ${state.loanShowAll && !qLoan && state.loanFilter === 'ALL' && filteredLoans.length > 6 ? `
              <button type="button" class="btn btn-soft btn-sm" id="toggleShowAllLoans" style="width:100%;margin-top:8px;">
                Mostrar solo los 6 más recientes
              </button>` : ''}
          `}
      </div>

      ${custodia.length ? `
        <div class="card" style="background:#f8fbfc;border-style:dashed;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div>
              <div style="font-weight:800;font-size:12.5px;color:var(--primary);">🚗 Equipos a nombre de Carlos Coy (${custodia.length})</div>
              <div style="font-size:11px;color:var(--text-muted);">En custodia / tránsito según Excel de Mantenimiento</div>
            </div>
            <button type="button" class="btn btn-soft btn-sm" id="toggleCustodiaBtn">${state.showCustodia ? 'Ocultar' : 'Ver'}</button>
          </div>
          ${state.showCustodia ? `
            <div style="margin-top:8px;border-top:1px solid var(--border);padding-top:4px;">
              ${custodia.map((l) => `
                <div class="loan-card">
                  <div class="loan-top">
                    <div class="loan-title">${escHtml(l.equipo)}</div>
                    ${l.cond ? `<span class="badge neutral">${escHtml(l.cond)}</span>` : ''}
                  </div>
                  <div class="loan-meta">
                    <span>Serie: <span class="loan-serie">${escHtml(l.serie || 'Sin serie')}</span></span>
                    <span>📅 ${fmtDateShort(l.fecha)}</span>
                    ${l.valor ? `<span>${fmtColones(l.valor)}</span>` : ''}
                  </div>
                </div>`).join('')}
            </div>` : ''}
        </div>` : ''}

      <div class="section-title"><span>Bitácora de visitas (${localVisits.length + (seed ? 1 : 0)})</span></div>
      <div class="card">
        ${localVisits.map((v, i) => `
          <div style="padding:8px 0;border-bottom:1px solid #edf3f5;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>${fmtDateShort(v.fecha)}</strong>
              <span class="badge ${v.synced ? 'ok' : 'warn'}">${v.synced ? '✓ Sincronizada' : '⏳ Offline local'}</span>
            </div>
            ${v.atendio ? `<div style="font-size:11.5px;color:var(--text-muted);">Atendió: ${escHtml(v.atendio)}</div>` : ''}
            <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
              <button type="button" class="btn btn-soft btn-sm" data-copy-saved="${i}">📋 Ver / Copiar Calendar</button>
              <button type="button" class="btn btn-soft btn-sm" data-pdf-saved="${i}">📄 PDF</button>
            </div>
          </div>
        `).join('')}

        ${seed ? `
          <div style="padding:8px 0;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>${fmtDateShort(seed.fecha)}</strong>
              <span class="badge accent">Referencia Calendar</span>
            </div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">
              ${seed.atendio ? `Atendió: ${escHtml(seed.atendio)} · ` : ''}
              ${seed.clima ? `${escHtml(seed.clima.cond)}, ${seed.clima.temp} °C` : ''}
            </div>
            ${seed.pendientes ? `<div style="font-size:12px;margin-top:4px;color:var(--warn-fg);">📌 ${escHtml(seed.pendientes)}</div>` : ''}
          </div>` : ''}

        ${!localVisits.length && !seed ? `<div style="font-size:12.5px;color:var(--text-muted);">Aún no hay visitas guardadas para esta planta en el prototipo.</div>` : ''}
      </div>

      <div class="section-title"><span>Equipos y especificaciones (${eqs.length})</span></div>
      <div class="card">
        ${eqs.map((e) => `
          <div style="padding:7px 0;border-bottom:1px solid #edf3f5;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong style="color:var(--primary);font-size:13px;">${escHtml(e.nombre)}</strong>
              <span class="badge neutral">${escHtml(e.tipo || '—')}</span>
            </div>
            ${(e.marca || e.modelo) ? `<div style="font-size:11.5px;color:var(--text-muted);">${escHtml(e.marca)} ${escHtml(e.modelo)}</div>` : ''}
            ${e.notas ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:2px;">${escHtml(e.notas)}</div>` : ''}
            ${e.specs?.length ? `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">
              ${e.specs.map((s) => `<span class="extra-pill">${escHtml(s.campo)}: <b>${escHtml(s.valor)} ${escHtml(s.unidad)}</b></span>`).join('')}
            </div>` : ''}
          </div>
        `).join('')}
      </div>
    `;

    container.innerHTML = html;

    // Bind loan search & filters
    const loanSearchEl = document.getElementById('loanSearchInput');
    if (loanSearchEl) {
      loanSearchEl.oninput = (e) => {
        const pos = e.target.selectionStart;
        state.loanSearch = e.target.value;
        render();
        const nextEl = document.getElementById('loanSearchInput');
        if (nextEl) {
          nextEl.focus();
          try { nextEl.setSelectionRange(pos, pos); } catch {}
        }
      };
    }

    container.querySelectorAll('[data-loan-filter]').forEach((b) => {
      b.onclick = () => {
        state.loanFilter = b.dataset.loanFilter;
        render();
      };
    });

    const toggleLoansBtn = document.getElementById('toggleShowAllLoans');
    if (toggleLoansBtn) {
      toggleLoansBtn.onclick = () => {
        state.loanShowAll = !state.loanShowAll;
        render();
      };
    }

    const toggleCustBtn = document.getElementById('toggleCustodiaBtn');
    if (toggleCustBtn) {
      toggleCustBtn.onclick = () => {
        state.showCustodia = !state.showCustodia;
        render();
      };
    }

    container.querySelectorAll('[data-loan-status]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.loanStatus;
        const val = btn.dataset.val;
        const checks = loadLoanChecks();
        const cur = checks[id] || {};
        if (cur.status === val) {
          delete cur.status;
        } else {
          cur.status = val;
          cur.checkedAt = new Date().toISOString().slice(0, 10);
        }
        cur.dirty = true;
        checks[id] = cur;
        saveLoanChecks(checks);
        showToast(cur.status === 'ok' ? '✓ Marcado como verificado en planta' : cur.status === 'bad' ? '⚠ Marcado como no ubicado' : 'Marca removida');
        render();
      };
    });

    container.querySelectorAll('[data-loan-note]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.loanNote;
        const item = loansAll.find((x) => x.id === id);
        const checks = loadLoanChecks();
        const cur = checks[id] || {};
        openGenericModal(
          '📝 Nota sobre equipo prestado',
          `
            <div style="font-weight:800;font-size:13px;color:var(--primary);margin-bottom:2px;">${escHtml(item?.equipo || '')}</div>
            <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:9px;">Serie: ${escHtml(item?.serie || 'Sin serie')} · ${fmtDateShort(item?.fecha)}</div>
            <textarea id="loanNoteInput" class="input-textarea" placeholder="Ej. Instalada en Caldera 2 / Dañada, llevar a taller / Ya devuelta...">${escHtml(cur.nota || '')}</textarea>
            <div class="action-bar">
              <button type="button" class="btn btn-soft" id="cancelLoanNote">Cancelar</button>
              <button type="button" class="btn btn-primary" id="saveLoanNote">Guardar nota</button>
            </div>
          `
        );
        document.getElementById('cancelLoanNote').onclick = closeGenericModal;
        document.getElementById('saveLoanNote').onclick = () => {
          const txt = document.getElementById('loanNoteInput').value.trim();
          checks[id] = { ...cur, nota: txt, checkedAt: new Date().toISOString().slice(0, 10), dirty: true };
          saveLoanChecks(checks);
          closeGenericModal();
          showToast(txt ? '📝 Nota guardada localmente' : 'Nota borrada');
          render();
        };
      };
    });

    container.querySelectorAll('[data-copy-saved]').forEach((btn) => {
      btn.onclick = () => {
        const v = localVisits[Number(btn.dataset.copySaved)];
        if (v) openCalendarModal(v.summaryText, v);
      };
    });

    container.querySelectorAll('[data-pdf-saved]').forEach((btn) => {
      btn.onclick = () => {
        const v = localVisits[Number(btn.dataset.pdfSaved)];
        if (v) exportSingleVisitPdf(plant, v.summaryText, v);
      };
    });

    const pdfBtn = document.getElementById('openPdfExportBtn');
    if (pdfBtn) pdfBtn.onclick = () => openPdfExportModal(plant);

    const comToggleBtn = document.getElementById('toggleComercialCardBtn');
    if (comToggleBtn) {
      comToggleBtn.onclick = () => {
        if (state.comercialUnlocked) lockCommercial(false);
        else openPinModal();
      };
    }

    const radarBtn = document.getElementById('openRadarBtn');
    if (radarBtn) radarBtn.onclick = openCommercialRadarModal;

    container.querySelectorAll('[data-com-bar]').forEach((bar) => {
      bar.onclick = () => {
        state.selectedComMonthIdx = Number(bar.dataset.comBar);
        render();
      };
    });

    container.querySelectorAll('[data-com-view]').forEach((b) => {
      b.onclick = () => {
        state.comercialView = b.dataset.comView;
        state.selectedComMonthIdx = null;
        render();
      };
    });
  }

  // =========================================================================
  // PRIVATE COMMERCIAL MODULE (PIN-PROTECTED, HIDDEN BY DEFAULT)
  // =========================================================================
  function fmtMonthShort(ym) {
    if (!ym || !ym.includes('-')) return ym || '—';
    const [y, m] = ym.split('-');
    const names = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    return `${names[parseInt(m, 10) - 1] || m} ${y.slice(2)}`;
  }

  function fmtColonesCompact(val) {
    const n = Number(val) || 0;
    if (Math.abs(n) >= 1000000) {
      return '₡' + (n / 1000000).toLocaleString('es-CR', { maximumFractionDigits: 1 }) + 'M';
    }
    if (Math.abs(n) >= 1000) {
      return '₡' + Math.round(n / 1000).toLocaleString('es-CR') + 'k';
    }
    return '₡' + Math.round(n).toLocaleString('es-CR');
  }

  function analyzeCommercial(ubiId) {
    const rec = COMERCIAL_MEM && COMERCIAL_MEM[ubiId];
    if (!rec || !rec.meses || !rec.meses.length) return null;
    const meses = rec.meses;
    const meses2026 = rec.meses2026 || [];
    const anual = rec.anual || [];

    const vals25 = meses.map((x) => Number(x.v) || 0);
    const total25 = vals25.reduce((a, b) => a + b, 0);
    const avgMes25 = total25 / vals25.length;

    const byYear = {};
    anual.forEach((a) => { byYear[a.y] = Number(a.v) || 0; });
    const y2023 = byYear[2023] || 0;
    const y2024 = byYear[2024] || 0;
    const y2025 = byYear[2025] || total25;
    const total26Sample = meses2026.reduce((a, b) => a + (Number(b.v) || 0), 0);

    // Baseline = avg of 2023 & 2024 (whichever > 0)
    const refYears = [y2023, y2024].filter((v) => v > 0);
    const baseAnual = refYears.length ? refYears.reduce((a, b) => a + b, 0) / refYears.length : 0;
    const pctDiff = baseAnual > 0 ? Math.round(((y2025 - baseAnual) / baseAnual) * 100) : 0;

    // Count trailing zero months in 2025
    let zeroStreak = 0;
    for (let i = vals25.length - 1; i >= 0; i--) {
      if (vals25[i] === 0) zeroStreak++;
      else break;
    }

    let status = 'estable';
    let label = 'Estable';
    let badgeClass = 'ok';
    let priority = 2;

    if (y2025 === 0 && total26Sample > 0) {
      status = 'nuevo';
      label = '🆕 Activo en 2026';
      badgeClass = 'accent';
      priority = 2;
    } else if (y2025 === 0 && total26Sample === 0) {
      status = 'inactivo';
      label = '🔴 Sin compras 2025–26';
      badgeClass = 'bad';
      priority = 0;
    } else if (zeroStreak >= 4 && total26Sample === 0) {
      status = 'inactivo';
      label = `🔴 Inactivo (${zeroStreak}m sin compra)`;
      badgeClass = 'bad';
      priority = 0;
    } else if (baseAnual > 0 && pctDiff <= -15) {
      status = 'bajando';
      label = `⚠ En descenso (${pctDiff}%)`;
      badgeClass = 'warn';
      priority = 1;
    } else if (baseAnual > 0 && pctDiff >= 12) {
      status = 'creciendo';
      label = `📈 Creciendo (+${pctDiff}%)`;
      badgeClass = 'ok';
      priority = 3;
    } else if (baseAnual === 0 && y2025 > 0) {
      status = 'creciendo';
      label = '🆕 Cuenta nueva 2025';
      badgeClass = 'accent';
      priority = 3;
    } else {
      label = `✓ Estable (${pctDiff >= 0 ? '+' : ''}${pctDiff}%)`;
    }

    return {
      isDemo: Boolean(rec.isDemo),
      consolidado: rec.consolidado || '',
      facturas: rec.facturas || 0,
      meses,
      meses2026,
      anual,
      total25,
      avgMes25,
      baseAnual,
      total26Sample,
      pctDiff,
      status,
      label,
      badgeClass,
      priority,
    };
  }

  function renderCommercialBlockHtml(ubiId) {
    const info = analyzeCommercial(ubiId);
    if (!info) return '';

    const isAnual = state.comercialView === 'anual' && info.anual.length > 0;
    const series = isAnual
      ? info.anual.map((a) => ({ lbl: String(a.y), fullLbl: `Año ${a.y}`, v: a.v }))
      : info.meses.map((m) => ({ lbl: fmtMonthShort(m.m).split(' ')[0], fullLbl: fmtMonthShort(m.m), v: m.v }));

    const avgRef = isAnual
      ? (info.anual.filter((a) => a.v > 0).reduce((s, a) => s + a.v, 0) / Math.max(1, info.anual.filter((a) => a.v > 0).length))
      : info.avgMes25;

    const maxVal = Math.max(...series.map((s) => s.v), avgRef * 1.15, 1);
    const W = 440;
    const H = 148;
    const padL = 8;
    const padR = 8;
    const padT = 18;
    const padB = 24;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const step = plotW / series.length;
    const barW = isAnual ? Math.min(48, step * 0.56) : Math.max(12, step - 8);
    const avgY = padT + plotH * (1 - avgRef / maxVal);

    const selIdx = state.selectedComMonthIdx !== null && state.selectedComMonthIdx < series.length
      ? state.selectedComMonthIdx
      : series.length - 1;
    const selItem = series[selIdx] || series[series.length - 1];

    const barsSvg = series
      .map((item, i) => {
        const h = item.v > 0 ? Math.max(3, (item.v / maxVal) * plotH) : 2;
        const x = padL + i * step + (step - barW) / 2;
        const y = padT + plotH - h;
        const isSel = i === selIdx;
        let fill = '#0b6e79';
        if (item.v === 0) fill = '#dc2626';
        else if (avgRef > 0 && item.v < avgRef * 0.72) fill = '#d97706';
        if (isSel) fill = '#0c3a44';
        return `
          <g data-com-bar="${i}" style="cursor:pointer;">
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="${isAnual ? 6 : 4}" fill="${fill}" opacity="${isSel ? '1' : '0.84'}" />
            ${isAnual ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="800" fill="${fill}">${fmtColonesCompact(item.v)}</text>` : ''}
            <text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="${isAnual ? '11' : '9.5'}" font-weight="${isSel ? '800' : '600'}" fill="${isSel ? '#0c3a44' : '#64748b'}">${item.lbl}</text>
          </g>`;
      })
      .join('');

    const m26Badges = info.meses2026
      .map((m) => `<span class="extra-pill" style="margin:0;">${fmtMonthShort(m.m)}: <b>${fmtColones(m.v)}</b></span>`)
      .join('');

    return `
      <div class="com-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
          <div style="font-weight:800;font-size:13.5px;color:var(--primary);">💼 Compras reales (Subtotal ₡)</div>
          <span class="badge ${info.badgeClass}">${info.label}</span>
        </div>
        ${info.isDemo ? `<div class="com-demo-tag">🧪 DATOS DEMO</div>` : ''}
        ${info.consolidado ? `<div style="font-size:11px;background:#e6f4f6;color:#0c3a44;border-radius:6px;padding:4px 8px;margin-bottom:7px;font-weight:700;">🏢 ${escHtml(info.consolidado)}</div>` : ''}

        <div class="loan-summary">
          <div class="loan-kpi">
            <div class="loan-kpi-val" style="font-size:12px;">${fmtColonesCompact(info.total25)}</div>
            <div class="loan-kpi-lbl">Total 2025</div>
          </div>
          <div class="loan-kpi">
            <div class="loan-kpi-val" style="font-size:12px;">${fmtColonesCompact(info.avgMes25)}</div>
            <div class="loan-kpi-lbl">Prom/mes 25</div>
          </div>
          <div class="loan-kpi">
            <div class="loan-kpi-val" style="font-size:12px;">${fmtColonesCompact(info.baseAnual)}</div>
            <div class="loan-kpi-lbl">Base 23–24</div>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
          <div class="seg-group">
            <button type="button" class="seg-btn ${isAnual ? 'active-accent' : ''}" data-com-view="anual">Anual 21–25</button>
            <button type="button" class="seg-btn ${!isAnual ? 'active-accent' : ''}" data-com-view="mensual">Mensual 2025</button>
          </div>
          <span style="font-size:10.5px;color:var(--text-muted);">${info.facturas} fact.</span>
        </div>

        <div style="font-size:11px;color:var(--text-muted);margin-bottom:3px;display:flex;justify-content:space-between;">
          <span>${escHtml(selItem.fullLbl)}: <b>${fmtColones(selItem.v)}</b></span>
          <span>--- Promedio</span>
        </div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;">
          ${avgRef > 0 ? `<line x1="${padL}" y1="${avgY.toFixed(1)}" x2="${W - padR}" y2="${avgY.toFixed(1)}" stroke="#94a3b8" stroke-dasharray="4 3" stroke-width="1.3" />` : ''}
          ${barsSvg}
        </svg>

        ${m26Badges ? `
          <div style="margin-top:8px;padding-top:7px;border-top:1px dashed var(--border);">
            <div style="font-size:10.5px;font-weight:700;color:var(--text-muted);margin-bottom:4px;">Meses 2026 cargados (faltan Ene–Abr / Jun–Sep):</div>
            <div style="display:flex;flex-wrap:wrap;gap:5px;">${m26Badges}</div>
          </div>` : ''}

        <div style="display:flex;gap:6px;margin-top:9px;">
          <button type="button" class="btn btn-primary btn-sm" id="openRadarBtn" style="flex:1;">📊 Radar real de cartera (37 plantas)</button>
        </div>
      </div>`;
  }

  function openPinModal() {
    const cfg = loadApiCfg();
    if (!cfg.url || !cfg.token) {
      openSyncModal();
      return;
    }
    openGenericModal(
      '🔒 Acceso privado — Seguimiento comercial',
      `
        <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:10px;">
          Valida tu PIN contra tu hoja privada <b>BD_Comercial_Privada</b>. Los montos nunca se guardan en el repositorio y se ocultan solos al salir de Cliente.
        </div>
        <input type="password" inputmode="numeric" maxlength="4" id="comPinInput" class="pin-input" placeholder="••••" autocomplete="off" />
        <div id="pinErrMsg" style="color:var(--bad-fg);font-size:12px;font-weight:700;text-align:center;min-height:18px;margin-top:5px;"></div>
        <button type="button" class="btn btn-primary" id="unlockPinBtn" style="width:100%;">🔓 Validar PIN y cargar compras</button>
      `
    );

    const inp = document.getElementById('comPinInput');
    const err = document.getElementById('pinErrMsg');
    const btn = document.getElementById('unlockPinBtn');

    const tryUnlock = async () => {
      const pin = (inp.value || '').trim();
      if (!pin) return;
      btn.disabled = true;
      btn.textContent = '⏳ Validando PIN...';
      err.textContent = '';
      try {
        const u = `${cfg.url}?action=comercial&token=${encodeURIComponent(cfg.token)}&pin=${encodeURIComponent(pin)}`;
        const resp = await fetch(u);
        const json = await resp.json();
        if (!json.ok) throw new Error(json.error || 'PIN incorrecto');
        COMERCIAL_MEM = json.comercial || {};
        state.comercialUnlocked = true;
        state.selectedComMonthIdx = null;
        state.tab = 'cliente';
        closeGenericModal();
        showToast('🔓 Compras privadas cargadas');
        render();
      } catch (e) {
        btn.disabled = false;
        btn.textContent = '🔓 Validar PIN y cargar compras';
        err.textContent = e.message || 'Sin señal o PIN incorrecto';
        inp.value = '';
        inp.focus();
      }
    };

    btn.onclick = tryUnlock;
    inp.oninput = () => {
      err.textContent = '';
      if (inp.value.length === 4) tryUnlock();
    };
    setTimeout(() => inp.focus(), 60);
  }

  function lockCommercial(silent = false) {
    if (!state.comercialUnlocked && !COMERCIAL_MEM) return;
    state.comercialUnlocked = false;
    state.selectedComMonthIdx = null;
    COMERCIAL_MEM = null; // Clear private data from memory immediately
    if (!silent) {
      showToast('🔒 Vista comercial bloqueada');
      render();
    }
  }

  function openCommercialRadarModal() {
    const rows = DATA.clientes
      .map((c) => ({ client: c, info: analyzeCommercial(c.id) }))
      .filter((x) => x.info)
      .sort((a, b) => a.info.priority - b.info.priority || a.info.pctDiff - b.info.pctDiff);

    const inactiveCnt = rows.filter((r) => r.info.status === 'inactivo').length;
    const dropCnt = rows.filter((r) => r.info.status === 'bajando').length;
    const upCnt = rows.filter((r) => r.info.status === 'creciendo').length;

    openGenericModal(
      '📊 Radar comercial real (2025 vs 2023–24)',
      `
        <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:8px;">
          Basado en tus facturas reales de Contabilidad (<b>2013–2025</b> + <b>May/Oct 2026</b>, montos en Subtotal ₡).
        </div>
        <div class="loan-summary">
          <div class="loan-kpi"><div class="loan-kpi-val" style="color:var(--bad-fg);">${inactiveCnt}</div><div class="loan-kpi-lbl">Inactivos</div></div>
          <div class="loan-kpi"><div class="loan-kpi-val" style="color:var(--warn-fg);">${dropCnt}</div><div class="loan-kpi-lbl">En descenso</div></div>
          <div class="loan-kpi"><div class="loan-kpi-val" style="color:var(--ok-fg);">${upCnt}</div><div class="loan-kpi-lbl">Creciendo</div></div>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:6px;">Toca cualquier planta para abrir su evolución 2021–2025 y compras 2026:</div>
        <div>
          ${rows
            .map(
              (r) => `
              <button type="button" class="radar-row" data-radar-pick="${escHtml(r.client.id)}">
                <div style="min-width:0;">
                  <div style="font-weight:800;font-size:12.5px;color:var(--primary);">${escHtml(r.client.nombre)}</div>
                  <div style="font-size:11px;color:var(--text-muted);">2025: ${fmtColonesCompact(r.info.total25)} · Base 23–24: ${fmtColonesCompact(r.info.baseAnual)}</div>
                </div>
                <span class="badge ${r.info.badgeClass}" style="flex-shrink:0;">${r.info.label}</span>
              </button>`
            )
            .join('')}
        </div>
      `
    );

    document.querySelectorAll('[data-radar-pick]').forEach((b) => {
      b.onclick = () => {
        state.plantId = b.dataset.radarPick;
        localStorage.setItem(STORAGE_PLANT, state.plantId);
        state.selectedComMonthIdx = null;
        state.tab = 'cliente';
        closeGenericModal();
        render();
      };
    });
  }

  // =========================================================================
  // OFFLINE PDF EXPORT (NATIVE PRINT / SAVE AS PDF — NEVER INCLUDES COMMERCIAL)
  // =========================================================================
  function openPdfExportModal(plant) {
    const contacts = DATA.contactos[plant.id] || [];
    const eqs = DATA.equipos[plant.id] || [];
    const loans = (DATA.equiposPrestados && DATA.equiposPrestados[plant.id]) || [];
    const visits = loadSavedVisits().filter((v) => v.ubiId === plant.id);
    const seed = DATA.seedVisits[plant.id];

    openGenericModal(
      `📄 Exportar PDF — ${plant.nombre}`,
      `
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:10px;">
          Elige qué secciones incluir. Al pulsar <b>Generar PDF</b> elige <b>Guardar como PDF</b> en tu navegador o celular.
          <i>(Los datos comerciales privados nunca se exportan aquí).</i>
        </div>
        <label class="pdf-opt-row">
          <input type="checkbox" id="pdfOptContacts" checked />
          <span>Datos de planta y contactos (${contacts.length})</span>
        </label>
        <label class="pdf-opt-row">
          <input type="checkbox" id="pdfOptLoans" ${loans.length ? 'checked' : ''} />
          <span>Equipos prestados por VAPENSA (${loans.length})</span>
        </label>
        <label class="pdf-opt-row">
          <input type="checkbox" id="pdfOptVisits" ${visits.length || seed ? 'checked' : ''} />
          <span>Bitácora de visitas (${visits.length + (seed ? 1 : 0)})</span>
        </label>
        <label class="pdf-opt-row">
          <input type="checkbox" id="pdfOptSpecs" checked />
          <span>Equipos y especificaciones técnicas (${eqs.length})</span>
        </label>
        <div class="action-bar">
          <button type="button" class="btn btn-soft" id="cancelPdfBtn">Cancelar</button>
          <button type="button" class="btn btn-primary" id="runPdfBtn">🖨️ Generar PDF</button>
        </div>
      `
    );

    document.getElementById('cancelPdfBtn').onclick = closeGenericModal;
    document.getElementById('runPdfBtn').onclick = () => {
      const opts = {
        contacts: document.getElementById('pdfOptContacts').checked,
        loans: document.getElementById('pdfOptLoans').checked,
        visits: document.getElementById('pdfOptVisits').checked,
        specs: document.getElementById('pdfOptSpecs').checked,
      };
      if (!opts.contacts && !opts.loans && !opts.visits && !opts.specs) {
        showToast('Selecciona al menos una sección');
        return;
      }
      closeGenericModal();
      exportClientPdf(plant, opts);
    };
  }

  function triggerPrintDocument(title, bodyHtml) {
    const printArea = document.getElementById('printArea');
    const prevTitle = document.title;
    const todayStr = new Date().toLocaleDateString('es-CR', { year: 'numeric', month: 'long', day: 'numeric' });
    printArea.innerHTML = `
      <div class="pr-header">
        <div>
          <div class="pr-brand">VAPENSA — Asesoría Técnica en Tratamiento de Aguas</div>
          <div class="pr-sub">Ing. Carlos Coy · Reporte generado desde VAPENSA Campo</div>
        </div>
        <div class="pr-meta">
          <div><b>Fecha de emisión:</b> ${escHtml(todayStr)}</div>
          <div>Documento operativo</div>
        </div>
      </div>
      ${bodyHtml}
      <div class="pr-footer">
        <span>VAPENSA · BD_Resultados_Análisis_v2</span>
        <span>${escHtml(title)}</span>
      </div>
    `;
    document.title = title;
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        document.title = prevTitle;
      }, 500);
    }, 80);
  }

  function exportClientPdf(plant, opts) {
    const contacts = DATA.contactos[plant.id] || [];
    const eqs = DATA.equipos[plant.id] || [];
    const loans = (DATA.equiposPrestados && DATA.equiposPrestados[plant.id]) || [];
    const loanChecks = loadLoanChecks();
    const visits = loadSavedVisits().filter((v) => v.ubiId === plant.id);
    const seed = DATA.seedVisits[plant.id];

    let body = `
      <div class="pr-title">${escHtml(plant.nombre)}</div>
      <div style="font-size:11px;color:#475569;margin-bottom:10px;">
        ${escHtml(plant.corp)} · Región: ${escHtml(plant.region || '—')}
        ${plant.provincia ? ` · ${escHtml(plant.provincia)}${plant.canton ? ', ' + escHtml(plant.canton) : ''}` : ''}
      </div>
    `;

    if (opts.contacts) {
      body += `
        <div class="pr-section">
          <div class="pr-section-title">Contactos registrados (${contacts.length})</div>
          ${contacts.length === 0
            ? `<p>Sin contactos registrados.</p>`
            : `<table class="pr-table">
                <thead><tr><th>Nombre</th><th>Cargo / Tipo</th><th>Correo</th><th>Teléfono</th></tr></thead>
                <tbody>
                  ${contacts.map((c) => `<tr><td><b>${escHtml(c.nombre)}</b></td><td>${escHtml(c.cargo || c.tipo || '—')}</td><td>${escHtml(c.email || '—')}</td><td>${escHtml(c.tel || '—')}</td></tr>`).join('')}
                </tbody>
              </table>`}
        </div>`;
    }

    if (opts.loans) {
      const totalVal = loans.reduce((a, b) => a + (Number(b.valor) || 0), 0);
      body += `
        <div class="pr-section">
          <div class="pr-section-title">Equipos en calidad de préstamo por VAPENSA (${loans.length} · Total ref.: ${fmtColones(totalVal)})</div>
          ${loans.length === 0
            ? `<p>Sin equipos en préstamo registrados para esta planta.</p>`
            : `<table class="pr-table">
                <thead><tr><th>Fecha</th><th>Descripción del equipo</th><th># Serie</th><th>Recibió</th><th>Estado campo</th><th>Valor ref.</th></tr></thead>
                <tbody>
                  ${loans.map((l) => {
                    const chk = loanChecks[l.id] || {};
                    const stLbl = chk.status === 'ok' ? 'Verificado en planta' : chk.status === 'bad' ? 'No ubicado' : 'Registrado';
                    return `<tr>
                      <td style="white-space:nowrap;">${escHtml(l.fecha || '—')}</td>
                      <td><b>${escHtml(l.equipo)}</b>${l.cond ? ` (${escHtml(l.cond)})` : ''}${chk.nota ? `<br/><i>Nota: ${escHtml(chk.nota)}</i>` : ''}</td>
                      <td style="font-family:monospace;">${escHtml(l.serie || '—')}</td>
                      <td>${escHtml(l.recibio || '—')}</td>
                      <td>${escHtml(stLbl)}</td>
                      <td style="white-space:nowrap;">${fmtColones(l.valor)}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>`}
        </div>`;
    }

    if (opts.visits) {
      body += `
        <div class="pr-section">
          <div class="pr-section-title">Bitácora de visitas técnicas</div>
          ${visits.map((v) => `
            <div style="margin-bottom:8px;">
              <div style="font-weight:700;margin-bottom:3px;">Visita ${escHtml(v.fecha)} ${v.atendio ? `· Atendió: ${escHtml(v.atendio)}` : ''}</div>
              <div class="pr-pre">${escHtml(v.summaryText)}</div>
            </div>`).join('')}
          ${seed ? `
            <div style="margin-bottom:8px;">
              <div style="font-weight:700;margin-bottom:3px;">Última visita de referencia (${escHtml(seed.fecha)})</div>
              <div style="font-size:10.5px;">
                ${seed.atendio ? `<b>Atendió:</b> ${escHtml(seed.atendio)} · ` : ''}
                ${seed.clima ? `<b>Clima:</b> ${escHtml(seed.clima.cond)}, ${escHtml(seed.clima.temp)} °C` : ''}
                ${seed.pendientes ? `<br/><b>Pendientes:</b> ${escHtml(seed.pendientes)}` : ''}
              </div>
            </div>` : ''}
          ${!visits.length && !seed ? `<p>Sin visitas registradas aún.</p>` : ''}
        </div>`;
    }

    if (opts.specs) {
      body += `
        <div class="pr-section">
          <div class="pr-section-title">Equipos y especificaciones técnicas (${eqs.length})</div>
          <table class="pr-table">
            <thead><tr><th>Equipo</th><th>Tipo</th><th>Marca / Modelo</th><th>Especificaciones y notas</th></tr></thead>
            <tbody>
              ${eqs.map((e) => {
                const sp = (e.specs || []).map((s) => `${s.campo}: ${s.valor} ${s.unidad}`).join(' · ');
                const extra = [sp, e.notas].filter(Boolean).join(' — ');
                return `<tr><td><b>${escHtml(e.nombre)}</b></td><td>${escHtml(e.tipo || '—')}</td><td>${escHtml([e.marca, e.modelo].filter(Boolean).join(' ') || '—')}</td><td>${escHtml(extra || '—')}</td></tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    triggerPrintDocument(`Ficha_${plant.nombre.replace(/\s+/g, '_')}`, body);
  }

  function exportSingleVisitPdf(plant, summaryText, visitMeta) {
    const fecha = visitMeta?.fecha || new Date().toISOString().slice(0, 10);
    const body = `
      <div class="pr-title">Informe de Visita Técnica — ${escHtml(plant.nombre)}</div>
      <div style="font-size:11px;color:#475569;margin-bottom:10px;">
        ${escHtml(plant.corp)} · Fecha de visita: <b>${escHtml(fecha)}</b>
      </div>
      <div class="pr-section">
        <div class="pr-section-title">Resumen de lecturas, dosificación e inventario</div>
        <div class="pr-pre">${escHtml(summaryText)}</div>
      </div>
    `;
    triggerPrintDocument(`Visita_${plant.nombre.replace(/\s+/g, '_')}_${fecha}`, body);
  }

  // =========================================================================
  // MODALS (Plant Picker, Generic Modal, Sync Modal)
  // =========================================================================
  const plantModal = document.getElementById('plantModal');
  const genericModal = document.getElementById('genericModal');

  function openPlantModal() {
    plantModal.classList.remove('hidden');
    document.getElementById('plantSearchInput').value = '';
    renderPlantModalList('');
    setTimeout(() => document.getElementById('plantSearchInput').focus(), 60);
  }

  function closePlantModal() {
    plantModal.classList.add('hidden');
  }

  function renderPlantModalList(q) {
    const regions = ['Todas', ...new Set(DATA.clientes.map((c) => normRegion(c.region)).filter(Boolean)).values()].sort((a, b) =>
      a === 'Todas' ? -1 : b === 'Todas' ? 1 : a.localeCompare(b, 'es')
    );

    const regRow = document.getElementById('regionFilterRow');
    regRow.innerHTML = regions
      .map((r) => `<button type="button" class="chip ${state.regionFilter === r ? 'active' : ''}" data-reg="${escHtml(r)}">${escHtml(r)}</button>`)
      .join('');
    regRow.querySelectorAll('[data-reg]').forEach((b) => {
      b.onclick = () => {
        state.regionFilter = b.dataset.reg;
        renderPlantModalList(document.getElementById('plantSearchInput').value);
      };
    });

    const query = (q || '').trim().toLowerCase();
    const list = DATA.clientes.filter((c) => {
      if (state.regionFilter !== 'Todas' && normRegion(c.region) !== state.regionFilter) return false;
      if (!query) return true;
      return (
        c.nombre.toLowerCase().includes(query) ||
        c.corp.toLowerCase().includes(query) ||
        normRegion(c.region).toLowerCase().includes(query)
      );
    });

    // Put seeded clients at the top when no search query
    list.sort((a, b) => {
      const sa = DATA.seedVisits[a.id] ? 0 : 1;
      const sb = DATA.seedVisits[b.id] ? 0 : 1;
      if (!query && sa !== sb) return sa - sb;
      return a.nombre.localeCompare(b.nombre, 'es');
    });

    const box = document.getElementById('plantListContainer');
    box.innerHTML = list
      .map((c) => {
        const eqCount = (DATA.equipos[c.id] || []).length;
        const loanCount = (DATA.equiposPrestados && DATA.equiposPrestados[c.id] || []).length;
        const hasSeed = Boolean(DATA.seedVisits[c.id]);
        return `
          <button type="button" class="plant-item ${c.id === state.plantId ? 'selected' : ''}" data-pick-plant="${escHtml(c.id)}">
            <div style="min-width:0;">
              <div style="font-weight:800;font-size:13.5px;color:var(--primary);">${hasSeed ? '⭐ ' : ''}${escHtml(c.nombre)}</div>
              <div style="font-size:11px;color:var(--text-muted);">${escHtml(c.region || 'CR')} · ${eqCount} equipos${loanCount ? ` · ${loanCount} prest.` : ''}</div>
            </div>
            <span style="color:var(--accent);font-weight:800;">${c.id === state.plantId ? '✓' : '→'}</span>
          </button>`;
      })
      .join('');

    box.querySelectorAll('[data-pick-plant]').forEach((btn) => {
      btn.onclick = () => {
        state.plantId = btn.dataset.pickPlant;
        localStorage.setItem(STORAGE_PLANT, state.plantId);
        state.eqFilter = 'ALL';
        state.selectedEqId = null;
        state.selectedParamKey = null;
        state.loanSearch = '';
        state.loanFilter = 'ALL';
        state.loanShowAll = false;
        state.reorderingVisitEqs = false;
        closePlantModal();
        render();
      };
    });
  }

  function openGenericModal(title, bodyHtml) {
    document.getElementById('genericModalTitle').textContent = title;
    document.getElementById('genericModalBody').innerHTML = bodyHtml;
    genericModal.classList.remove('hidden');
  }

  function closeGenericModal() {
    genericModal.classList.add('hidden');
  }

  async function runFullSync(showSuccessToast = true) {
    const cfg = loadApiCfg();
    if (!cfg.url || !cfg.token) {
      showToast('Configura primero tu URL y clave');
      return false;
    }
    state.syncing = true;
    updateHeader();

    try {
      // 1. Push pending offline changes (visits, loan verifications, equipment orders)
      const allVisits = loadSavedVisits();
      const pendVisits = allVisits.filter((v) => !v.synced);
      const loanChecks = loadLoanChecks();
      const pendLoans = Object.entries(loanChecks)
        .filter(([, v]) => v && v.dirty)
        .map(([id, v]) => ({ id, status: v.status || '', nota: v.nota || '', checkedAt: v.checkedAt || '' }));
      const dirtyOrders = loadDirtyOrders();
      const pendOrders = Object.entries(dirtyOrders).map(([ubiId, orderIds]) => ({ ubiId, orderIds }));

      if (pendVisits.length || pendLoans.length || pendOrders.length) {
        const postResp = await fetch(cfg.url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            token: cfg.token,
            action: 'batch_sync',
            visits: pendVisits,
            loans: pendLoans,
            orders: pendOrders,
          }),
        });
        const postJson = await postResp.json();
        if (!postJson.ok) throw new Error(postJson.error || 'Error subiendo cambios');

        if (postJson.visitsOk && postJson.visitsOk.length) {
          const okSet = new Set(postJson.visitsOk);
          saveVisitsList(allVisits.map((v) => (okSet.has(v.id) ? { ...v, synced: true } : v)));
        }
        if (postJson.loansOk && postJson.loansOk.length) {
          postJson.loansOk.forEach((id) => {
            if (loanChecks[id]) delete loanChecks[id].dirty;
          });
          saveLoanChecks(loanChecks);
        }
        if (postJson.ordersOk && postJson.ordersOk.length) {
          postJson.ordersOk.forEach((u) => delete dirtyOrders[u]);
          saveDirtyOrders(dirtyOrders);
        }
      }

      // 2. Pull fresh operational snapshot
      const getResp = await fetch(`${cfg.url}?action=sync_down&token=${encodeURIComponent(cfg.token)}`);
      const getJson = await getResp.json();
      if (!getJson.ok || !getJson.data) throw new Error(getJson.error || 'Error descargando BD');

      DATA = getJson.data;
      await idbSet('bd_operativa', DATA);

      if (!state.plantId || !DATA.clientes.some((c) => c.id === state.plantId)) {
        state.plantId = (DATA.clientes.find((c) => c.id === 'UBI_H_CR_MARRIOTT_PL') || DATA.clientes[0]).id;
        localStorage.setItem(STORAGE_PLANT, state.plantId);
      }

      state.syncing = false;
      if (showSuccessToast) {
        showToast(`✓ Sincronizado (${DATA.meta.totalClientes} plantas · ${DATA.meta.totalLab} análisis)`);
      }
      render();
      return true;
    } catch (e) {
      state.syncing = false;
      updateHeader();
      showToast('⚠ Error sync: ' + (e.message || 'Sin señal'));
      return false;
    }
  }

  function openSyncModal() {
    const cfg = loadApiCfg();
    const pend = countPendingSync();
    const syncedTxt = DATA?.meta?.syncedAt
      ? new Date(DATA.meta.syncedAt).toLocaleString('es-CR', { dateStyle: 'short', timeStyle: 'short' })
      : 'Nunca';

    openGenericModal(
      '🔄 Sincronización y Conexión',
      `
        ${DATA ? `
          <div class="card" style="background:var(--surface-alt);margin-bottom:10px;">
            <div style="font-weight:800;color:var(--primary);margin-bottom:4px;">Base offline en este dispositivo (${escHtml(DATA.meta.entorno || 'PRUEBA')})</div>
            <div style="font-size:12.5px;color:var(--text-muted);">
              • <b>${DATA.meta.totalClientes}</b> plantas y <b>${DATA.meta.totalEquipos}</b> equipos<br/>
              • <b>${DATA.meta.totalLab.toLocaleString('es-CR')}</b> análisis de laboratorio (2022–2026)<br/>
              • <b>${DATA.meta.totalPrestados || 0}</b> equipos prestados<br/>
              • Última sincronización: <b>${escHtml(syncedTxt)}</b>
            </div>
          </div>
          <div class="card" style="margin-bottom:10px;">
            <div style="font-weight:800;color:var(--primary);margin-bottom:4px;">Pendientes de subir: ${pend.total}</div>
            <div style="font-size:12px;color:var(--text-muted);">
              Visitas: <b>${pend.visits}</b> · Equipos prestados: <b>${pend.loans}</b> · Recorridos: <b>${pend.orders}</b>
            </div>
          </div>
          <button type="button" class="btn btn-primary" style="width:100%;margin-bottom:10px;" id="doRealSyncBtn">
            🔄 Sincronizar ahora con Google Sheets
          </button>
        ` : ''}

        <div class="card" style="background:#f8fafc;">
          <div style="font-weight:800;font-size:12.5px;color:var(--primary);margin-bottom:6px;">Configuración de conexión privada</div>
          <div class="field-group">
            <label class="field-label">URL ApiCampo.gs</label>
            <input type="url" id="modalApiUrl" class="input-text" style="font-size:12px;" value="${escHtml(cfg.url || '')}" placeholder="https://script.google.com/macros/s/.../exec" />
          </div>
          <div class="field-group" style="margin-bottom:8px;">
            <label class="field-label">Clave privada (PIN_APP)</label>
            <input type="password" id="modalApiToken" class="input-text" style="font-size:12px;" value="${escHtml(cfg.token || '')}" />
          </div>
          <button type="button" class="btn btn-soft btn-sm" style="width:100%;" id="saveCfgSyncBtn">Guardar conexión y sincronizar</button>
        </div>
      `
    );

    const doBtn = document.getElementById('doRealSyncBtn');
    if (doBtn) {
      doBtn.onclick = async () => {
        closeGenericModal();
        await runFullSync(true);
      };
    }

    document.getElementById('saveCfgSyncBtn').onclick = async () => {
      const url = (document.getElementById('modalApiUrl').value || '').trim();
      const token = (document.getElementById('modalApiToken').value || '').trim();
      if (!url || !token) {
        showToast('Completa URL y clave');
        return;
      }
      saveApiCfg({ url, token });
      closeGenericModal();
      await runFullSync(true);
    };
  }

  // Global event listeners
  document.getElementById('openPlantModalBtn').onclick = openPlantModal;
  document.getElementById('closePlantModalBtn').onclick = closePlantModal;
  plantModal.onclick = (e) => { if (e.target === plantModal) closePlantModal(); };
  document.getElementById('plantSearchInput').oninput = (e) => renderPlantModalList(e.target.value);

  document.getElementById('closeGenericModalBtn').onclick = closeGenericModal;
  genericModal.onclick = (e) => { if (e.target === genericModal) closeGenericModal(); };

  document.getElementById('syncBtn').onclick = openSyncModal;
  document.getElementById('lockBtn').onclick = () => {
    if (state.comercialUnlocked) lockCommercial(false);
    else openPinModal();
  };

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.onclick = () => {
      state.tab = btn.dataset.tab;
      if (state.tab !== 'cliente' && state.comercialUnlocked) {
        lockCommercial(true);
      }
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
  });

  window.addEventListener('online', updateHeader);
  window.addEventListener('offline', updateHeader);

  // Boot: load offline snapshot from IndexedDB
  (async () => {
    try {
      const cached = await idbGet('bd_operativa');
      if (cached && cached.clientes && cached.clientes.length) {
        DATA = cached;
        if (!state.plantId || !DATA.clientes.some((c) => c.id === state.plantId)) {
          state.plantId = (DATA.clientes.find((c) => c.id === 'UBI_H_CR_MARRIOTT_PL') || DATA.clientes[0]).id;
        }
      }
    } catch {}
    render();
  })();
})();
