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
  const STORAGE_HIDDEN_EQS = 'vapensa_campo_hidden_eqs_v1';
  const STORAGE_HIDDEN_PARAMS = 'vapensa_campo_hidden_params_v1';
  const STORAGE_DIRTY_EQ_EDITS = 'vapensa_campo_dirty_eq_edits_v1';
  const STORAGE_DIRTY_INV_CFG = 'vapensa_campo_dirty_inv_cfg_v1';
  const STORAGE_DIRTY_CLIENT_EDITS = 'vapensa_campo_dirty_client_edits_v1';
  const STORAGE_COM_PIN_HASH = 'vapensa_campo_com_pin_hash_v1';
  const IDB_NAME = 'vapensa_campo_idb_v1';

  const TIPO_EQUIPO_CATALOG = [
    'Agua caliente', 'Alimentación', 'Banco de hielo', 'Caldera', 'Chiller',
    'Clarificador', 'Condensador evaporativo', 'Cruda', 'Desaireador', 'Jacuzzi',
    'Otro', 'Piscina', 'Potable', 'Pozo', 'Reposición', 'Retorno de condensado',
    'Sedimentador', 'Suavizador', 'Torre de enfriamiento', 'Vapor condensado',
    'Ósmosis inversa - Alimentación', 'Ósmosis inversa - CIP',
    'Ósmosis inversa - Interbanco', 'Ósmosis inversa - Permeado',
    'Ósmosis inversa - Rechazo',
  ];

  const DOSIF_UNITS_CARRERA = ['%', 'mm', 'L/h', 'gph'];
  const DOSIF_UNITS_FREC = ['%', 'spm', 'Hz', 'L/h', 'gph'];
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

  function loadHiddenEqsMap() {
    try { return JSON.parse(localStorage.getItem(STORAGE_HIDDEN_EQS) || '{}'); } catch { return {}; }
  }
  function saveHiddenEqsMap(obj) {
    try { localStorage.setItem(STORAGE_HIDDEN_EQS, JSON.stringify(obj)); } catch {}
  }
  function isEqHidden(plantId, eq) {
    if (!eq) return false;
    const map = loadHiddenEqsMap();
    if (Array.isArray(map[plantId])) return map[plantId].includes(eq.id);
    return Boolean(eq.oculto);
  }
  function getPlantHiddenIds(plantId) {
    const map = loadHiddenEqsMap();
    if (Array.isArray(map[plantId])) return [...map[plantId]];
    return (DATA?.equipos?.[plantId] || []).filter((e) => e.oculto).map((e) => e.id);
  }
  function setEqHidden(plantId, eqId, hidden) {
    const map = loadHiddenEqsMap();
    const set = new Set(getPlantHiddenIds(plantId));
    if (hidden) set.add(eqId);
    else set.delete(eqId);
    map[plantId] = [...set];
    saveHiddenEqsMap(map);
    const eq = (DATA?.equipos?.[plantId] || []).find((e) => e.id === eqId);
    if (eq) eq.oculto = Boolean(hidden);
    const dirtyO = loadDirtyOrders();
    dirtyO[plantId] = getOrderedEquipos(plantId).map((e) => e.id);
    saveDirtyOrders(dirtyO);
    updateHeader();
  }

  function loadHiddenParamsMap() {
    try { return JSON.parse(localStorage.getItem(STORAGE_HIDDEN_PARAMS) || '{}'); } catch { return {}; }
  }
  function saveHiddenParamsMap(obj) {
    try { localStorage.setItem(STORAGE_HIDDEN_PARAMS, JSON.stringify(obj)); } catch {}
  }
  function getHiddenParamsForEq(eqId) {
    return loadHiddenParamsMap()[eqId] || [];
  }

  function loadDirtyEqEdits() {
    try { return JSON.parse(localStorage.getItem(STORAGE_DIRTY_EQ_EDITS) || '[]'); } catch { return []; }
  }
  function saveDirtyEqEdits(arr) {
    try { localStorage.setItem(STORAGE_DIRTY_EQ_EDITS, JSON.stringify(arr)); } catch {}
  }

  function loadDirtyInvCfg() {
    try { return JSON.parse(localStorage.getItem(STORAGE_DIRTY_INV_CFG) || '{}'); } catch { return {}; }
  }
  function saveDirtyInvCfg(obj) {
    try { localStorage.setItem(STORAGE_DIRTY_INV_CFG, JSON.stringify(obj)); } catch {}
  }

  function loadDirtyClientEdits() {
    try { return JSON.parse(localStorage.getItem(STORAGE_DIRTY_CLIENT_EDITS) || '{}'); } catch { return {}; }
  }
  function saveDirtyClientEdits(obj) {
    try { localStorage.setItem(STORAGE_DIRTY_CLIENT_EDITS, JSON.stringify(obj)); } catch {}
  }

  function simplePinHash(pin) {
    const s = 'vapensa_com_v1_' + String(pin || '').trim();
    let h = 5381;
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h) ^ s.charCodeAt(i);
    }
    return 'H' + (h >>> 0).toString(36);
  }

  // Psychrometric Wet Bulb Temperature (Stull 2011) — 100% offline, ±0.3 °C
  function calcWetBulbC(tempC, rhPct) {
    const T = parseUserNum(tempC);
    const RH = parseUserNum(rhPct);
    if (T === null || RH === null || RH < 1 || RH > 100) return null;
    const tw =
      T * Math.atan(0.151977 * Math.sqrt(RH + 8.313659)) +
      Math.atan(T + RH) -
      Math.atan(RH - 1.676331) +
      0.00391838 * Math.pow(RH, 1.5) * Math.atan(0.023101 * RH) -
      4.686035;
    if (!Number.isFinite(tw)) return null;
    return Math.round(tw * 10) / 10;
  }

  function toCelsius(val, unit) {
    const n = parseUserNum(val);
    if (n === null) return null;
    if (unit === '°F') return (n - 32) * (5 / 9);
    return n;
  }

  function calcEquipmentApproach(eq, eqDraft, climaDraft) {
    if (!eq || !eqDraft) return null;
    const fam = familyForTipo(eq.tipo);
    if (fam === 'torre') {
      const tFriaC = toCelsius(eqDraft.vals?.tempFria, eqDraft.units?.tempFria || '°C');
      const tCalC = toCelsius(eqDraft.vals?.tempCal, eqDraft.units?.tempCal || '°C');
      const tbh = parseUserNum(climaDraft?.bulboHumedo);
      if (tFriaC === null || tbh === null) {
        const missing = tFriaC === null && tbh === null
          ? 'Temp. agua fría y Bulbo húmedo (Clima)'
          : tFriaC === null
          ? 'Temp. agua fría (cuenca)'
          : 'Bulbo húmedo en Clima';
        return { kind: 'torre', ready: false, missing };
      }
      const approachC = Math.round((tFriaC - tbh) * 10) / 10;
      const approachF = Math.round(approachC * 1.8 * 10) / 10;
      const rangeC = tCalC !== null ? Math.round((tCalC - tFriaC) * 10) / 10 : null;
      const status = approachC <= 5.5 ? 'ok' : approachC <= 8.0 ? 'warn' : 'bad';
      const label = approachC <= 5.5 ? 'Óptimo' : approachC <= 8.0 ? 'Revisar transferencia' : 'Alto — revisar relleno/flujo';
      return { kind: 'torre', ready: true, approachC, approachF, rangeC, status, label };
    }
    if (fam === 'chiller') {
      const lwtC = toCelsius(eqDraft.vals?.tempLwt, eqDraft.units?.tempLwt || '°C');
      const refC = toCelsius(eqDraft.vals?.tempRef, eqDraft.units?.tempRef || '°C');
      if (lwtC === null || refC === null) {
        const missing = lwtC === null && refC === null
          ? 'Temp. salida agua (LWT) y Temp. sat. refrigerante'
          : lwtC === null
          ? 'Temp. salida agua (LWT)'
          : 'Temp. sat. refrigerante';
        return { kind: 'chiller', ready: false, missing };
      }
      const approachC = Math.round(Math.abs(lwtC - refC) * 10) / 10;
      const approachF = Math.round(approachC * 1.8 * 10) / 10;
      const status = approachC <= 1.5 ? 'ok' : approachC <= 3.0 ? 'warn' : 'bad';
      const label = approachC <= 1.5 ? 'Óptimo' : approachC <= 3.0 ? 'Revisar tubos' : 'Alto — posible ensuciamiento';
      return { kind: 'chiller', ready: true, approachC, approachF, rangeC: null, status, label };
    }
    return null;
  }

  function renderApproachInnerHtml(ap) {
    if (!ap) return '';
    if (!ap.ready) {
      return `<span>🌡️ Approach: <span style="font-weight:500;">falta ${escHtml(ap.missing)}</span></span>`;
    }
    const rangeTxt = ap.rangeC !== null ? ` · Rango ΔT: ${fmtNum(ap.rangeC, 1)} °C` : '';
    return `
      <span>🌡️ Approach: <b>${fmtNum(ap.approachC, 1)} °C</b> (${fmtNum(ap.approachF, 1)} °F)${rangeTxt}</span>
      <span style="font-size:12px;">${escHtml(ap.label)}</span>
    `;
  }

  function renderApproachBoxHtml(eq, eqDraft, climaDraft) {
    const ap = calcEquipmentApproach(eq, eqDraft, climaDraft);
    if (!ap) return '';
    const cls = ap.ready ? ap.status : 'neutral';
    return `<div class="approach-box ${cls}" data-approach-box="${escHtml(eq.id)}">${renderApproachInnerHtml(ap)}</div>`;
  }

  function updateLiveApproachBoxes(container, eqs, draft) {
    container.querySelectorAll('[data-approach-box]').forEach((box) => {
      const eqId = box.dataset.approachBox;
      const eq = eqs.find((e) => e.id === eqId);
      const eqDraft = draft.equipos[eqId];
      const ap = calcEquipmentApproach(eq, eqDraft, draft.clima);
      if (!ap) return;
      box.className = 'approach-box ' + (ap.ready ? ap.status : 'neutral');
      box.innerHTML = renderApproachInnerHtml(ap);
    });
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
      { id: 'tempFria', label: 'Temp. agua fría (cuenca)', units: ['°C', '°F'], type: 'number' },
      { id: 'tempCal', label: 'Temp. agua caliente (ent.)', units: ['°C', '°F'], type: 'number' },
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
      { id: 'tempLwt', label: 'Temp. salida agua (LWT)', units: ['°C', '°F'], type: 'number' },
      { id: 'tempRef', label: 'Temp. sat. refrigerante', units: ['°C', '°F'], type: 'number' },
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
    showHiddenEqs: false,
    expandedLoans: {},
    comercialOffline: false,
    syncing: false,
  };

  function getActivePlant() {
    return DATA.clientes.find((c) => c.id === state.plantId) || DATA.clientes[0];
  }

  function getActiveEquipos() {
    return DATA.equipos[state.plantId] || [];
  }

  function normalizeDosifItem(d) {
    return {
      sistema: d.sistema || '',
      nivel: d.nivel || '',
      carrera: d.carrera !== undefined ? d.carrera : (d.bomba || ''),
      uCarrera: d.uCarrera || '%',
      frecuencia: d.frecuencia !== undefined ? d.frecuencia : '',
      uFrecuencia: d.uFrecuencia || '%',
      refNivel: d.refNivel || '',
      refBomba: d.refBomba || '',
    };
  }

  function mergePlantInventory(plantId, ref) {
    const cfgList = (DATA?.inventarioConfig && DATA.inventarioConfig[plantId]) || [];
    const dirtyCfg = (loadDirtyInvCfg()[plantId]) || {};
    const map = new Map();

    if (ref?.inventario && Array.isArray(ref.inventario)) {
      ref.inventario.forEach((i) => {
        const k = normKey(i.producto);
        map.set(k, {
          producto: i.producto,
          unidad: i.unidad || 'L',
          anterior: i.ultimo !== undefined && i.ultimo !== null ? i.ultimo : '',
          minimo: i.minimo !== undefined && i.minimo !== null ? String(i.minimo) : '',
          historial: i.historial || [],
          hoy: '',
        });
      });
    }

    cfgList.forEach((c) => {
      const k = normKey(c.producto);
      const cur = map.get(k);
      if (cur) {
        if (c.minimo !== null && c.minimo !== undefined) cur.minimo = String(c.minimo);
        if ((cur.anterior === '' || cur.anterior === null) && c.ultimo !== null && c.ultimo !== undefined) {
          cur.anterior = c.ultimo;
        }
      } else {
        map.set(k, {
          producto: c.producto,
          unidad: c.unidad || 'L',
          anterior: c.ultimo !== null && c.ultimo !== undefined ? c.ultimo : '',
          minimo: c.minimo !== null && c.minimo !== undefined ? String(c.minimo) : '',
          historial: [],
          hoy: '',
        });
      }
    });

    Object.values(dirtyCfg).forEach((dc) => {
      const k = normKey(dc.producto);
      const cur = map.get(k);
      if (cur) {
        if (dc.minimo !== undefined && dc.minimo !== null) cur.minimo = String(dc.minimo);
      } else {
        map.set(k, {
          producto: dc.producto,
          unidad: dc.unidad || 'L',
          anterior: '',
          minimo: dc.minimo !== undefined && dc.minimo !== null ? String(dc.minimo) : '',
          historial: [],
          hoy: '',
        });
      }
    });

    return [...map.values()];
  }

  function getOrCreateDraft(plantId) {
    if (state.visitDrafts[plantId]) {
      const existing = state.visitDrafts[plantId];
      (DATA.equipos[plantId] || []).forEach((eq) => {
        if (!existing.equipos[eq.id]) {
          existing.equipos[eq.id] = { estado: 'Operación', vals: {}, units: {}, extras: [], nota: '' };
        }
      });
      return existing;
    }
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
      stored.clima = stored.clima || { cond: 'Soleado', temp: '', hum: '', bulboHumedo: '', autoStatus: '' };
      if (stored.clima.bulboHumedo === undefined) {
        const wb = calcWetBulbC(stored.clima.temp, stored.clima.hum);
        stored.clima.bulboHumedo = wb !== null ? String(wb) : '';
      }
      stored.dosificacion = Array.isArray(stored.dosificacion) ? stored.dosificacion.map(normalizeDosifItem) : [];
      if (!Array.isArray(stored.inventario)) stored.inventario = [];
      stored.inventario.forEach((it) => { if (it.minimo === undefined) it.minimo = ''; });
      state.visitDrafts[plantId] = stored;
      return stored;
    }

    const ref = getLatestVisitRef(plantId);
    const today = new Date();
    const isoToday = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const visibleEqs = eqs.filter((e) => !isEqHidden(plantId, e));
    const usesDosing = plantUsesDosing(visibleEqs.length ? visibleEqs : eqs);
    let initDosif = [];
    if (ref?.dosificacion && ref.dosificacion.length) {
      initDosif = ref.dosificacion.map((d) => ({
        sistema: d.sistema,
        nivel: '',
        carrera: '',
        uCarrera: d.uCarrera || '%',
        frecuencia: '',
        uFrecuencia: d.uFrecuencia || '%',
        refNivel: d.nivel || '',
        refBomba: d.carrera || d.frecuencia
          ? [d.carrera ? `Carr ${d.carrera}${d.uCarrera || '%'}` : '', d.frecuencia ? `Frec ${d.frecuencia}${d.uFrecuencia || '%'}` : ''].filter(Boolean).join(' / ')
          : (d.bomba || ''),
      }));
    } else if (usesDosing) {
      const sugg = suggestedDosingSystems(visibleEqs.length ? visibleEqs : eqs);
      initDosif = (sugg.length ? sugg : ['Tanque químicos 1']).map((s) => ({
        sistema: s, nivel: '', carrera: '', uCarrera: '%', frecuencia: '', uFrecuencia: '%', refNivel: '', refBomba: '',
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
        bulboHumedo: '',
        autoStatus: '',
      },
      equipos: {},
      dosificacion: initDosif,
      inventario: mergePlantInventory(plantId, ref),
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
    const eCnt = loadDirtyEqEdits().length;
    const iCnt = Object.keys(loadDirtyInvCfg()).length;
    const cCnt = Object.keys(loadDirtyClientEdits()).length;
    return { total: vCnt + lCnt + oCnt + eCnt + iCnt + cCnt, visits: vCnt, loans: lCnt, orders: oCnt, eqEdits: eCnt, invConfigs: iCnt, clientEdits: cCnt };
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
    const allEqs = getActiveEquipos();
    const visEqs = allEqs.filter((e) => !isEqHidden(plant.id, e));
    document.getElementById('activePlantName').textContent = plant.nombre;
    document.getElementById('activePlantMeta').textContent =
      `${normRegion(plant.region) || 'CR'} · ${visEqs.length} equipos · ${plant.corp}`;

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
    const plant = getActivePlant();
    const allEqs = getActiveEquipos();
    const hiddenCount = allEqs.filter((e) => isEqHidden(plant.id, e)).length;
    const eqs = state.showHiddenEqs ? allEqs : allEqs.filter((e) => !isEqHidden(plant.id, e));
    const evaluated = eqs.map((eq) => ({ eq, info: getEquipmentStatus(eq), hidden: isEqHidden(plant.id, eq) }));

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
        ${hiddenCount > 0 ? `<button class="chip ${state.showHiddenEqs ? 'active' : ''}" id="toggleHiddenTrendBtn">${state.showHiddenEqs ? 'Esconder ocultos' : `Ver ocultos (${hiddenCount})`}</button>` : ''}
      </div>
    `;

    if (!filtered.length) {
      html += `<div class="empty-state">No hay equipos en este filtro.</div>`;
    } else {
      html += filtered.map(({ eq, info, hidden }) => {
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
                <div class="eq-name" style="${hidden ? 'opacity:0.65;' : ''}">${escHtml(eq.nombre)}${hidden ? ' <span class="badge neutral" style="font-size:10px;">Oculto</span>' : ''}</div>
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

    const togHidTr = document.getElementById('toggleHiddenTrendBtn');
    if (togHidTr) {
      togHidTr.onclick = () => { state.showHiddenEqs = !state.showHiddenEqs; render(); };
    }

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
    const allEqs = getOrderedEquipos(plant.id);
    const hiddenCount = allEqs.filter((e) => isEqHidden(plant.id, e)).length;
    const eqs = (state.reorderingVisitEqs || state.showHiddenEqs)
      ? allEqs
      : allEqs.filter((e) => !isEqHidden(plant.id, e));
    const hasCustomOrder = Boolean(loadEqOrders()[plant.id]?.length);
    const draft = getOrCreateDraft(plant.id);
    const ref = getLatestVisitRef(plant.id);
    const pastVisitsCount =
      loadSavedVisits().filter((v) => v.ubiId === plant.id).length +
      ((DATA.remoteVisits || []).filter((v) => v.ubiId === plant.id).length);

    let html = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
        <span style="font-size:12px;color:var(--text-muted);font-weight:600;">
          ${ref ? `📌 Última ref.: ${fmtDateShort(ref.fecha)}` : 'Nueva visita técnica'}
        </span>
        <button type="button" class="btn btn-soft btn-sm" id="openPastVisitsBtn">
          🗂️ Visitas anteriores${pastVisitsCount ? ` (${pastVisitsCount})` : ''}
        </button>
      </div>
    `;

    const refTbh = ref?.clima?.bulboHumedo || (ref?.clima ? calcWetBulbC(ref.clima.temp, ref.clima.hum) : null);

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

      <!-- CLIMA AUTOMÁTICO + BULBO HÚMEDO -->
      <div class="weather-card">
        <div class="weather-top">
          <div>
            <strong style="color:var(--primary);font-size:14px;">🌤️ Clima en planta</strong>
            <div style="font-size:12px;color:var(--text-muted);" id="weatherStatusLbl">
              ${draft.clima.autoStatus || (ref?.clima ? `Ant: ${ref.clima.cond}, ${ref.clima.temp} °C, ${ref.clima.hum}% HR${refTbh !== null ? `, Tbh ${refTbh} °C` : ''}` : 'Bulbo húmedo se calcula solo (100% offline) al digitar T y %HR')}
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
            <div class="weather-sublbl">Bulbo húm. (°C)</div>
            <input type="text" inputmode="decimal" id="wBulbo" value="${escHtml(draft.clima.bulboHumedo)}" placeholder="${refTbh !== null ? escHtml(String(refTbh)) : 'auto'}" />
          </div>
        </div>
      </div>

      <!-- B. EQUIPOS DEL CLIENTE -->
      <div class="section-title">
        <span>Equipos de la planta (${eqs.length})</span>
        <div style="display:flex;gap:5px;align-items:center;">
          ${state.reorderingVisitEqs && hasCustomOrder ? `<button type="button" class="btn btn-sm" style="background:transparent;color:var(--text-muted);padding:4px 6px;" id="resetEqOrderBtn">Restablecer</button>` : ''}
          ${!state.reorderingVisitEqs ? `<button type="button" class="btn btn-soft btn-sm" id="addVisitEqBtn">+ Nuevo</button>` : ''}
          <button type="button" class="btn ${state.reorderingVisitEqs ? 'btn-primary' : 'btn-soft'} btn-sm" id="toggleReorderBtn">
            ${state.reorderingVisitEqs ? '✓ Listo' : '↕ Ordenar / Ocultar'}
          </button>
        </div>
      </div>
      ${state.reorderingVisitEqs ? `
        <div class="proto-strip" style="background:#e6f4f6;border-color:#a5d8e0;color:#0c3a44;">
          <span>Usa <b>▲ / ▼</b> para el orden de tu recorrido y <b>Visible / Oculto</b> para mostrar u ocultar equipos en <b>Visita y Tendencias</b>.</span>
        </div>` : ''}
      ${!state.reorderingVisitEqs && hiddenCount > 0 ? `
        <div style="margin-bottom:8px;">
          <button type="button" class="chip ${state.showHiddenEqs ? 'active' : ''}" id="toggleHiddenVisitBtn">
            ${state.showHiddenEqs ? 'Esconder ocultos' : `Ver ocultos (${hiddenCount})`}
          </button>
        </div>` : ''}
    `;

    eqs.forEach((eq, eqIdx) => {
      const fam = familyForTipo(eq.tipo);
      const allFields = CORE_TEMPLATES[fam] || CORE_TEMPLATES.cruda;
      const hiddenP = getHiddenParamsForEq(eq.id);
      const fields = allFields.filter((f) => !hiddenP.includes(f.id));
      const eqDraft = draft.equipos[eq.id] || (draft.equipos[eq.id] = { estado: 'Operación', vals: {}, units: {}, extras: [], nota: '' });
      const refEq = findRefEquipo(ref, eq.nombre);
      const isOpen = !state.reorderingVisitEqs && Boolean(state.expandedEqs[eq.id]);
      const hiddenNow = isEqHidden(plant.id, eq);

      const filledCount =
        fields.filter((f) => eqDraft.vals[f.id] !== undefined && String(eqDraft.vals[f.id]).trim() !== '').length +
        eqDraft.extras.filter((ex) => String(ex.val || '').trim() !== '').length;

      const labInfo = getEquipmentStatus(eq);

      if (state.reorderingVisitEqs) {
        html += `
          <div class="acc-card" style="padding:9px 11px;display:flex;align-items:center;justify-content:space-between;gap:8px;${hiddenNow ? 'opacity:0.58;background:#f8fafc;' : ''}">
            <div style="display:flex;align-items:center;gap:9px;min-width:0;">
              <span class="badge ${hiddenNow ? 'neutral' : 'accent'}" style="min-width:26px;justify-content:center;">#${eqIdx + 1}</span>
              <div style="min-width:0;">
                <div class="eq-name" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(eq.nombre)}</div>
                <div class="eq-type">${escHtml(eq.tipo || 'Equipo')}${hiddenNow ? ' · Oculto' : ''}</div>
              </div>
            </div>
            <div style="display:flex;gap:5px;flex-shrink:0;">
              <button type="button" class="btn ${hiddenNow ? 'btn-dark' : 'btn-soft'} btn-sm" style="min-width:68px;" data-toggle-hide-eq="${escHtml(eq.id)}" title="${hiddenNow ? 'Mostrar equipo' : 'Ocultar equipo'}">${hiddenNow ? 'Oculto' : 'Visible'}</button>
              <button type="button" class="btn btn-soft btn-sm" data-move-eq="${eqIdx}" data-dir="-1" ${eqIdx === 0 ? 'disabled style="opacity:0.35;cursor:default;"' : ''}>▲</button>
              <button type="button" class="btn btn-soft btn-sm" data-move-eq="${eqIdx}" data-dir="1" ${eqIdx === eqs.length - 1 ? 'disabled style="opacity:0.35;cursor:default;"' : ''}>▼</button>
            </div>
          </div>`;
        return;
      }

      html += `
        <div class="acc-card ${filledCount > 0 || eqDraft.nota ? 'has-data' : ''}" id="acc-${escHtml(eq.id)}" style="${hiddenNow ? 'opacity:0.72;' : ''}">
          <button type="button" class="acc-head" data-toggle-eq="${escHtml(eq.id)}">
            <div class="acc-head-left">
              <div class="eq-name">${escHtml(eq.nombre)}${hiddenNow ? ' <span class="badge neutral" style="font-size:10px;">Oculto</span>' : ''}</div>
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

                let hintParts = [];
                if (refVal !== null) hintParts.push(`Ant: ${typeof refVal === 'number' ? fmtNum(refVal) : refVal}`);
                if (lim && (lim.min !== undefined || lim.max !== undefined)) {
                  hintParts.push(`Rango: ${lim.min ?? '—'}–${lim.max ?? '—'}`);
                }

                const rmBtn = `<button type="button" class="rm-param-btn" data-hide-param="${escHtml(eq.id)}" data-fid="${escHtml(f.id)}" title="Quitar este parámetro de este equipo">✕</button>`;

                if (f.type === 'select') {
                  return `
                    <div class="inline-field">
                      <div class="inline-label">
                        <div style="display:flex;align-items:center;gap:4px;">${rmBtn}<span>${escHtml(f.label)}</span></div>
                        ${hintParts.length ? `<small>${escHtml(hintParts.join(' · '))}</small>` : ''}
                      </div>
                      <select class="input-select" style="padding:7px 8px;font-size:14px;" data-eq-field="${escHtml(eq.id)}" data-fid="${escHtml(f.id)}">
                        ${f.options.map((op) => `<option value="${escHtml(op)}" ${curVal === op ? 'selected' : ''}>${op || 'Seleccionar...'}</option>`).join('')}
                      </select>
                    </div>`;
                }

                return `
                  <div class="inline-field">
                    <div class="inline-label">
                      <div style="display:flex;align-items:center;gap:4px;">${rmBtn}<span>${escHtml(f.label)}</span></div>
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

              ${renderApproachBoxHtml(eq, eqDraft, draft.clima)}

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
                <input type="text" class="input-text" style="font-size:13.5px;padding:7px 9px;"
                  value="${escHtml(eqDraft.nota)}"
                  placeholder="${escHtml(refEq?.nota ? 'Ant: ' + refEq.nota : 'Nota rápida o dictado por voz...')}"
                  data-eq-nota="${escHtml(eq.id)}" />
              </div>

              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;margin-top:8px;">
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-soft btn-sm" data-add-extra="${escHtml(eq.id)}">+ Parámetro extra</button>
                  ${hiddenP.length ? `<button type="button" class="btn btn-sm" style="background:transparent;color:var(--text-muted);" data-restore-params="${escHtml(eq.id)}">↺ Restaurar (${hiddenP.length})</button>` : ''}
                </div>
                ${labInfo.lastDate ? `<button type="button" class="btn btn-sm" style="background:transparent;color:var(--accent);" data-peek-trend="${escHtml(eq.id)}">📈 Ver tendencia</button>` : ''}
              </div>
            </div>` : ''}
        </div>`;
    });

    // C. QUÍMICOS Y DOSIFICADORAS (Carrera + Frecuencia con unidades editables)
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
                <div style="margin-bottom:6px;">
                  <input type="text" class="input-text" style="padding:7px 9px;"
                    value="${escHtml(d.nivel)}" placeholder="${escHtml(d.refNivel ? 'Nivel tanque ant: ' + d.refNivel : 'Nivel del tanque (% o L)')}"
                    data-dosif-idx="${idx}" data-dfield="nivel" />
                </div>
                <div class="form-grid-2">
                  <div>
                    <div class="weather-sublbl">Carrera dosificadora</div>
                    <div class="val-unit-wrap">
                      <input type="text" inputmode="decimal" style="padding:6px 7px;"
                        value="${escHtml(d.carrera || '')}" placeholder="0–100"
                        data-dosif-idx="${idx}" data-dfield="carrera" />
                      <select class="unit-select" data-dosif-unit="${idx}" data-dufield="uCarrera">
                        ${DOSIF_UNITS_CARRERA.map((u) => `<option value="${u}" ${(d.uCarrera || '%') === u ? 'selected' : ''}>${u}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                  <div>
                    <div class="weather-sublbl">Frecuencia dosificadora</div>
                    <div class="val-unit-wrap">
                      <input type="text" inputmode="decimal" style="padding:6px 7px;"
                        value="${escHtml(d.frecuencia || '')}" placeholder="0–100"
                        data-dosif-idx="${idx}" data-dfield="frecuencia" />
                      <select class="unit-select" data-dosif-unit="${idx}" data-dufield="uFrecuencia">
                        ${DOSIF_UNITS_FREC.map((u) => `<option value="${u}" ${(d.uFrecuencia || '%') === u ? 'selected' : ''}>${u}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                </div>
                ${d.refBomba ? `<div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;">Ant. bomba: ${escHtml(d.refBomba)}</div>` : ''}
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
      <!-- D. INVENTARIO HISTÓRICO DE QUÍMICOS (CON MÍNIMO MENSUAL) -->
      <div class="section-title">
        <span>Inventario de productos químicos</span>
        <button type="button" class="btn btn-soft btn-sm" id="addInvBtn">+ Producto</button>
      </div>
      <div class="card">
        ${draft.inventario.length === 0
          ? `<div style="font-size:13px;color:var(--text-muted);text-align:center;padding:8px 0;">
              Sin productos cargados aún para esta planta. Toca <b>+ Producto</b> para llevar el inventario histórico y mínimo mensual.
            </div>`
          : `
            <div style="display:grid;grid-template-columns:1.15fr 0.65fr 0.72fr 0.85fr;gap:5px;font-size:11px;font-weight:800;color:var(--text-muted);padding-bottom:5px;border-bottom:1px solid var(--border);">
              <div>Producto</div>
              <div style="text-align:center;">Ant.</div>
              <div style="text-align:center;">Mín. mes</div>
              <div style="text-align:center;">Hoy</div>
            </div>
            ${draft.inventario.map((item, idx) => {
              const minN = parseUserNum(item.minimo);
              const hoyN = parseUserNum(item.hoy);
              const antN = parseUserNum(item.anterior);
              const curStock = hoyN !== null ? hoyN : antN;
              const belowMin = minN !== null && curStock !== null && curStock < minN;
              const isLow = belowMin || (minN === null && antN !== null && antN <= 20);
              const histStr = (item.historial || []).slice(-3).join(' → ');
              return `
                <div class="inv-row-4 ${belowMin ? 'below-min' : ''}" data-inv-row="${idx}">
                  <div>
                    <div style="font-weight:800;font-size:13px;color:var(--primary);display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                      <span>${escHtml(item.producto)}</span>
                      ${belowMin ? `<span class="badge warn" style="font-size:10px;padding:1px 5px;">⚠ Pedir</span>` : ''}
                    </div>
                    <div class="inv-hist">${escHtml(item.unidad)}${histStr ? ' · ' + escHtml(histStr) : ''}</div>
                  </div>
                  <div class="inv-prev ${isLow ? 'low' : ''}">
                    ${item.anterior !== '' && item.anterior !== null ? fmtNum(item.anterior) : '—'}
                  </div>
                  <div>
                    <input type="text" inputmode="decimal" class="input-text" style="font-size:13px;padding:6px 5px;text-align:center;"
                      value="${escHtml(item.minimo ?? '')}" placeholder="Mín"
                      data-inv-min="${idx}" />
                  </div>
                  <div>
                    <input type="text" inputmode="decimal" class="input-text" style="font-size:13.5px;padding:6px 6px;text-align:center;font-weight:700;"
                      value="${escHtml(item.hoy)}" placeholder="${item.anterior !== '' && item.anterior !== null ? escHtml(String(item.anterior)) : '—'}"
                      data-inv-idx="${idx}" />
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
      <div style="font-size:12.5px;color:var(--ok-fg);text-align:center;margin-top:8px;font-weight:600;">
        ✓ Borrador guardado automáticamente en este dispositivo mientras escribes
      </div>
      <div class="action-bar">
        <button type="button" class="btn btn-soft" id="copyCalendarBtn">📋 Copiar Calendar</button>
        <button type="button" class="btn btn-primary" id="saveVisitBtn">💾 Finalizar visita</button>
      </div>
    `;

    container.innerHTML = html;

    // Past visits modal button
    document.getElementById('openPastVisitsBtn').onclick = () => openPastVisitsModal(plant);

    // Bind header inputs (with continuous autosave)
    document.getElementById('vFecha').onchange = (e) => { draft.fecha = e.target.value; saveDraft(plant.id); };
    document.getElementById('vAtendio').oninput = (e) => { draft.atendio = e.target.value; saveDraft(plant.id); };
    document.getElementById('l15Yes').onclick = () => { draft.l15 = true; saveDraft(plant.id); render(); };
    document.getElementById('l15No').onclick = () => { draft.l15 = false; saveDraft(plant.id); render(); };

    // Bind weather (auto-calculates Wet Bulb offline and refreshes Approach live!)
    const recalcWetBulb = () => {
      const wb = calcWetBulbC(draft.clima.temp, draft.clima.hum);
      if (wb !== null) {
        draft.clima.bulboHumedo = String(wb);
        const wbEl = document.getElementById('wBulbo');
        if (wbEl) wbEl.value = String(wb);
      }
      saveDraft(plant.id);
      updateLiveApproachBoxes(container, allEqs, draft);
    };
    document.getElementById('wCond').onchange = (e) => { draft.clima.cond = e.target.value; saveDraft(plant.id); };
    document.getElementById('wTemp').oninput = (e) => { draft.clima.temp = e.target.value; recalcWetBulb(); };
    document.getElementById('wHum').oninput = (e) => { draft.clima.hum = e.target.value; recalcWetBulb(); };
    document.getElementById('wBulbo').oninput = (e) => {
      draft.clima.bulboHumedo = e.target.value;
      saveDraft(plant.id);
      updateLiveApproachBoxes(container, allEqs, draft);
    };
    document.getElementById('fetchWeatherBtn').onclick = () => fetchAutoWeather(draft, plant.id);

    // Add new equipment from Visita
    const addVisitEqBtn = document.getElementById('addVisitEqBtn');
    if (addVisitEqBtn) {
      addVisitEqBtn.onclick = () => openEquipmentEditorModal(plant, null);
    }

    const togHidVis = document.getElementById('toggleHiddenVisitBtn');
    if (togHidVis) {
      togHidVis.onclick = () => { state.showHiddenEqs = !state.showHiddenEqs; render(); };
    }

    // Bind equipment reorder & hide
    const reorderBtn = document.getElementById('toggleReorderBtn');
    if (reorderBtn) {
      reorderBtn.onclick = () => {
        state.reorderingVisitEqs = !state.reorderingVisitEqs;
        if (!state.reorderingVisitEqs) showToast('✓ Recorrido y visibilidad guardados');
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

    container.querySelectorAll('[data-toggle-hide-eq]').forEach((btn) => {
      btn.onclick = () => {
        const eqId = btn.dataset.toggleHideEq;
        const eq = allEqs.find((e) => e.id === eqId);
        const nextHidden = !isEqHidden(plant.id, eq);
        setEqHidden(plant.id, eqId, nextHidden);
        showToast(nextHidden ? 'Equipo marcado como oculto (Visita y Tendencias)' : 'Equipo visible nuevamente');
        render();
      };
    });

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
        updateHeader();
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

    // Remove/hide default parameter for this equipment
    container.querySelectorAll('[data-hide-param]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const eqId = btn.dataset.hideParam;
        const fid = btn.dataset.fid;
        const map = loadHiddenParamsMap();
        const arr = new Set(map[eqId] || []);
        arr.add(fid);
        map[eqId] = [...arr];
        saveHiddenParamsMap(map);
        showToast('Parámetro ocultado para este equipo');
        render();
      };
    });

    container.querySelectorAll('[data-restore-params]').forEach((btn) => {
      btn.onclick = () => {
        const eqId = btn.dataset.restoreParams;
        const map = loadHiddenParamsMap();
        delete map[eqId];
        saveHiddenParamsMap(map);
        showToast('✓ Parámetros restaurados');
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
        const eq = allEqs.find((x) => x.id === eqId);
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
        // Live Approach update for towers, condensers & chillers
        if (fid === 'tempFria' || fid === 'tempCal' || fid === 'tempLwt' || fid === 'tempRef') {
          updateLiveApproachBoxes(container, allEqs, draft);
        }
      };
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', handler);
    });

    container.querySelectorAll('[data-eq-unit]').forEach((el) => {
      el.onchange = (e) => {
        draft.equipos[el.dataset.eqUnit].units[el.dataset.fid] = e.target.value;
        saveDraft(plant.id);
        updateLiveApproachBoxes(container, allEqs, draft);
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

    // Bind dosing (Carrera, Frecuencia + editable units)
    container.querySelectorAll('[data-dosif-idx]').forEach((el) => {
      el.oninput = (e) => {
        draft.dosificacion[Number(el.dataset.dosifIdx)][el.dataset.dfield] = e.target.value;
        saveDraft(plant.id);
      };
    });
    container.querySelectorAll('[data-dosif-unit]').forEach((el) => {
      el.onchange = (e) => {
        draft.dosificacion[Number(el.dataset.dosifUnit)][el.dataset.dufield] = e.target.value;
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
      draft.dosificacion.push({
        sistema: `Tanque químicos ${nextNum}`, nivel: '',
        carrera: '', uCarrera: '%', frecuencia: '', uFrecuencia: '%',
        refNivel: '', refBomba: '',
      });
      saveDraft(plant.id);
      render();
    };

    // Bind inventory (Hoy + Mínimo mensual)
    const refreshInvRowHighlight = (idx) => {
      const item = draft.inventario[idx];
      const row = container.querySelector(`[data-inv-row="${idx}"]`);
      if (!row || !item) return;
      const minN = parseUserNum(item.minimo);
      const hoyN = parseUserNum(item.hoy);
      const antN = parseUserNum(item.anterior);
      const curStock = hoyN !== null ? hoyN : antN;
      row.classList.toggle('below-min', minN !== null && curStock !== null && curStock < minN);
    };
    container.querySelectorAll('[data-inv-idx]').forEach((el) => {
      el.oninput = (e) => {
        const idx = Number(el.dataset.invIdx);
        draft.inventario[idx].hoy = e.target.value;
        saveDraft(plant.id);
        refreshInvRowHighlight(idx);
      };
    });
    container.querySelectorAll('[data-inv-min]').forEach((el) => {
      el.oninput = (e) => {
        const idx = Number(el.dataset.invMin);
        const item = draft.inventario[idx];
        item.minimo = e.target.value;
        saveDraft(plant.id);
        const dirtyInv = loadDirtyInvCfg();
        if (!dirtyInv[plant.id]) dirtyInv[plant.id] = {};
        dirtyInv[plant.id][item.producto] = {
          producto: item.producto,
          unidad: item.unidad || 'L',
          minimo: parseUserNum(item.minimo),
          ultimo: parseUserNum(item.hoy),
          fecha: draft.fecha,
        };
        saveDirtyInvCfg(dirtyInv);
        updateHeader();
        refreshInvRowHighlight(idx);
      };
    });
    document.getElementById('addInvBtn').onclick = () => openAddProductModal(draft, plant.id);

    // Bind reactivos / pendientes
    document.getElementById('vReactivos').oninput = (e) => { draft.reactivos = e.target.value; saveDraft(plant.id); };
    document.getElementById('vPendientes').oninput = (e) => { draft.pendientes = e.target.value; saveDraft(plant.id); };

    // Bind actions
    document.getElementById('copyCalendarBtn').onclick = () => openCalendarModal(buildCalendarSummary(plant, eqs, draft));
    document.getElementById('saveVisitBtn').onclick = () => saveCurrentVisit(plant, eqs, draft);
  }

  function openPastVisitsModal(plant) {
    const localVisits = loadSavedVisits().filter((v) => v.ubiId === plant.id);
    const localIds = new Set(localVisits.map((v) => v.id));
    const remoteVisits = (DATA.remoteVisits || []).filter((v) => v.ubiId === plant.id && !localIds.has(v.id));
    const seed = DATA.seedVisits[plant.id];
    const allList = [
      ...localVisits.map((v) => ({ ...v, _src: v.synced ? 'Sincronizada' : 'Offline local', _cls: v.synced ? 'ok' : 'warn' })),
      ...remoteVisits.map((v) => ({ ...v, _src: 'BD Sheets', _cls: 'accent' })),
    ];

    openGenericModal(
      `🗂️ Visitas anteriores — ${plant.nombre}`,
      allList.length === 0 && !seed
        ? `<div style="font-size:13.5px;color:var(--text-muted);text-align:center;padding:12px 0;">Aún no hay visitas registradas para esta planta.</div>`
        : `
          ${allList.map((v, i) => `
            <div style="padding:9px 0;border-bottom:1px solid #edf3f5;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>${fmtDateShort(v.fecha)}</strong>
                <span class="badge ${v._cls}">${escHtml(v._src)}</span>
              </div>
              ${v.atendio ? `<div style="font-size:12px;color:var(--text-muted);">Atendió: ${escHtml(v.atendio)}</div>` : ''}
              <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-soft btn-sm" data-pv-copy="${i}">📋 Ver / Copiar</button>
                <button type="button" class="btn btn-soft btn-sm" data-pv-pdf="${i}">📄 PDF</button>
              </div>
            </div>`).join('')}
          ${!allList.length && seed ? `
            <div style="padding:9px 0;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong>${fmtDateShort(seed.fecha)}</strong>
                <span class="badge accent">Referencia</span>
              </div>
              <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px;">
                ${seed.atendio ? `Atendió: ${escHtml(seed.atendio)} · ` : ''}
                ${seed.clima ? `${escHtml(seed.clima.cond)}, ${seed.clima.temp} °C` : ''}
              </div>
              ${seed.pendientes ? `<div style="font-size:12.5px;margin-top:4px;color:var(--warn-fg);">📌 ${escHtml(seed.pendientes)}</div>` : ''}
            </div>` : ''}
        `
    );

    document.querySelectorAll('[data-pv-copy]').forEach((btn) => {
      btn.onclick = () => {
        const v = allList[Number(btn.dataset.pvCopy)];
        if (v) openCalendarModal(v.summaryText || '(Sin resumen)', v);
      };
    });
    document.querySelectorAll('[data-pv-pdf]').forEach((btn) => {
      btn.onclick = () => {
        const v = allList[Number(btn.dataset.pvPdf)];
        if (v) {
          closeGenericModal();
          exportSingleVisitPdf(plant, v.summaryText || '(Sin resumen)', v);
        }
      };
    });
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
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat.toFixed(4)}&longitude=${coords.lon.toFixed(4)}&current=temperature_2m,relative_humidity_2m,weather_code&timezone=auto`;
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

      const tVal = Math.round(cur.temperature_2m * 10) / 10;
      const hVal = Math.round(cur.relative_humidity_2m);
      const wbVal = calcWetBulbC(tVal, hVal);
      draft.clima.cond = cond;
      draft.clima.temp = String(tVal);
      draft.clima.hum = String(hVal);
      draft.clima.bulboHumedo = wbVal !== null ? String(wbVal) : '';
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

  function openAddProductModal(draft, plantId = state.plantId) {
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
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label">Unidad</label>
            <select id="newProdUnit" class="input-select">
              <option value="L">L (litros)</option>
              <option value="kg">kg (kilogramos)</option>
              <option value="gal">gal (galones)</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label">Mínimo mensual (opc.)</label>
            <input type="text" inputmode="decimal" id="newProdMin" class="input-text" placeholder="Ej. 40" />
          </div>
        </div>
        <button type="button" class="btn btn-primary" style="width:100%;margin-bottom:12px;" id="confirmNewProdBtn">Agregar producto</button>
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:6px;">O elige un producto frecuente:</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          ${commonProds.map(([p, u]) => `<button type="button" class="chip" data-quick-prod="${escHtml(p)}" data-quick-u="${escHtml(u)}">${escHtml(p)} (${u})</button>`).join('')}
        </div>
      `
    );

    const addIt = (name, unit, minStr = '') => {
      if (!name.trim()) return;
      const cleanName = name.trim();
      draft.inventario.push({ producto: cleanName, unidad: unit, anterior: '', minimo: String(minStr || '').trim(), historial: [], hoy: '' });
      saveDraft(plantId);
      const minN = parseUserNum(minStr);
      if (minN !== null) {
        const dirtyInv = loadDirtyInvCfg();
        if (!dirtyInv[plantId]) dirtyInv[plantId] = {};
        dirtyInv[plantId][cleanName] = { producto: cleanName, unidad: unit, minimo: minN, ultimo: null, fecha: draft.fecha };
        saveDirtyInvCfg(dirtyInv);
        updateHeader();
      }
      closeGenericModal();
      render();
    };

    document.getElementById('confirmNewProdBtn').onclick = () =>
      addIt(document.getElementById('newProdName').value, document.getElementById('newProdUnit').value, document.getElementById('newProdMin').value);
    document.querySelectorAll('[data-quick-prod]').forEach((b) => {
      b.onclick = () => addIt(b.dataset.quickProd, b.dataset.quickU, document.getElementById('newProdMin').value);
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

      const ap = calcEquipmentApproach(eq, ed, draft.clima);
      if (ap && ap.ready) {
        parts.push(`Approach: ${fmtNum(ap.approachC, 1)} °C`);
        if (ap.rangeC !== null) parts.push(`Rango ΔT: ${fmtNum(ap.rangeC, 1)} °C`);
      }

      if (parts.length || ed.nota.trim()) {
        anyEq = true;
        lines.push(`${eq.nombre}: ${parts.join(' | ')}`);
        if (ed.nota.trim()) lines.push(`  Nota: ${ed.nota.trim()}`);
      }
    });

    if (!anyEq) {
      lines.push('(Sin lecturas de equipos digitadas aún — completa los campos arriba para verlos aquí)');
    }

    const filledDosif = draft.dosificacion.filter((d) =>
      String(d.nivel || '').trim() || String(d.carrera || '').trim() || String(d.frecuencia || '').trim()
    );
    if (filledDosif.length) {
      lines.push('');
      lines.push('Químicos y dosificadoras:');
      filledDosif.forEach((d) => {
        const bParts = [];
        if (String(d.carrera || '').trim()) bParts.push(`Carrera ${String(d.carrera).trim()} ${d.uCarrera || '%'}`);
        if (String(d.frecuencia || '').trim()) bParts.push(`Frec. ${String(d.frecuencia).trim()} ${d.uFrecuencia || '%'}`);
        lines.push(`- ${d.sistema || 'Sistema'}: Nivel ${d.nivel || '—'}${bParts.length ? ' | ' + bParts.join(' · ') : ''}`);
      });
    }

    const filledInv = draft.inventario.filter((i) => String(i.hoy || '').trim() !== '');
    if (filledInv.length) {
      lines.push('');
      lines.push('Inventario:');
      filledInv.forEach((i) => {
        const hist = [...(i.historial || []).slice(-4), i.hoy.trim()].join(' ');
        const minTag = String(i.minimo || '').trim() ? ` (Mín: ${String(i.minimo).trim()})` : '';
        lines.push(`${i.producto} (${i.unidad}): ${hist}${minTag}`);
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
    if (c.temp || c.hum || c.bulboHumedo) {
      lines.push(`${c.cond || 'Clima'}, ${c.temp || '—'} °C, humedad ${c.hum || '—'}%, bulbo húmedo ${c.bulboHumedo || '—'} °C`);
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
      const ap = calcEquipmentApproach(eq, ed, draft.clima);
      if (ap && ap.ready) {
        lecturas.push({
          eqId: eq.id, eqNombre: eq.nombre, estado: ed.estado || '',
          param: 'Approach', valor: ap.approachC, unidad: '°C', nota: ap.label || '',
        });
        if (ap.rangeC !== null) {
          lecturas.push({
            eqId: eq.id, eqNombre: eq.nombre, estado: ed.estado || '',
            param: 'Rango ΔT', valor: ap.rangeC, unidad: '°C', nota: '',
          });
        }
      }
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
      return {
        producto: i.producto,
        unidad: i.unidad,
        anterior: i.anterior,
        minimo: String(i.minimo || '').trim(),
        hoy: hoyVal,
        ultimo,
        historial,
      };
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
        carrera: d.carrera || '',
        uCarrera: d.uCarrera || '%',
        frecuencia: d.frecuencia || '',
        uFrecuencia: d.uFrecuencia || '%',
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
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
          <div style="min-width:0;">
            <div style="font-weight:800;font-size:16px;color:var(--primary);">${escHtml(plant.nombre)}</div>
            <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;">${escHtml(plant.corp)}</div>
          </div>
          <button type="button" class="btn btn-soft btn-sm" id="editClientDescBtn" title="Editar descripción operativa" style="flex-shrink:0;padding:5px 9px;">✏️</button>
        </div>
        ${plant.descripcion
          ? `<div style="font-size:13px;color:var(--text);background:var(--surface-alt);border-left:3px solid var(--accent);border-radius:6px;padding:6px 9px;margin-bottom:8px;white-space:pre-line;">${escHtml(plant.descripcion)}</div>`
          : `<div style="margin-bottom:8px;"><button type="button" id="addClientDescLink" style="background:none;border:none;padding:0;color:var(--accent);font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit;">+ Agregar descripción operativa (capacidad, proceso, habitaciones...)</button></div>`}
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
        <span>🔧 Equipos prestados (${loansAll.length})</span>
        ${loansAll.length ? `
          <div style="display:flex;gap:5px;">
            <button type="button" class="btn btn-soft btn-sm" id="copyLoansBtn">📋 Copiar</button>
            <button type="button" class="btn btn-soft btn-sm" id="pdfLoansBtn">📄 PDF</button>
          </div>` : ''}
      </div>
      <div class="card">
        ${loansAll.length === 0
          ? `<div style="color:var(--text-muted);font-size:13px;">Sin equipos en calidad de préstamo registrados para esta planta.</div>`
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
                <div class="loan-kpi-val" style="font-size:13px;">${fmtColones(totalValorLoans)}</div>
                <div class="loan-kpi-lbl">Valor ref.</div>
              </div>
            </div>

            ${loansAll.length > 3 ? `
              <input type="search" id="loanSearchInput" class="input-text" style="font-size:13.5px;padding:7px 9px;margin-bottom:7px;"
                value="${escHtml(state.loanSearch)}" placeholder="Buscar por equipo, # de serie o quién recibió..." />
              <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:6px;">
                <button type="button" class="chip ${state.loanFilter === 'ALL' ? 'active' : ''}" data-loan-filter="ALL">Todos (${loansAll.length})</button>
                <button type="button" class="chip ${state.loanFilter === 'PENDING' ? 'active' : ''}" data-loan-filter="PENDING">Sin revisar (${loansAll.length - okLoans - badLoans})</button>
                <button type="button" class="chip ${state.loanFilter === 'OK' ? 'active' : ''}" data-loan-filter="OK">✓ En planta (${okLoans})</button>
                ${badLoans ? `<button type="button" class="chip ${state.loanFilter === 'BAD' ? 'active' : ''}" data-loan-filter="BAD">⚠ Revisar (${badLoans})</button>` : ''}
              </div>
            ` : ''}

            ${visibleLoans.length === 0
              ? `<div style="font-size:13px;color:var(--text-muted);padding:8px 0;text-align:center;">Sin coincidencias para ese filtro.</div>`
              : visibleLoans.map((l) => {
                  const chk = getLoanState(l);
                  const isExp = Boolean(state.expandedLoans[l.id]);
                  const stIcon = chk.status === 'ok'
                    ? `<span style="color:var(--ok-fg);font-weight:800;">✓</span>`
                    : chk.status === 'bad'
                    ? `<span style="color:var(--bad-fg);font-weight:800;">⚠</span>`
                    : '';
                  return `
                    <div class="loan-card" style="padding:2px 0;">
                      <button type="button" class="loan-acc-head" data-toggle-loan="${escHtml(l.id)}">
                        <span class="loan-title">${escHtml(l.equipo)}</span>
                        <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;color:var(--accent);font-weight:800;">
                          ${stIcon}
                          <span>${isExp ? '▴' : '▾'}</span>
                        </span>
                      </button>
                      ${isExp ? `
                        <div class="loan-acc-body">
                          <div class="loan-meta">
                            <span><b>Serie:</b> <span class="loan-serie">${escHtml(l.serie || 'Sin serie')}</span></span>
                            <span>📅 ${fmtDateShort(l.fecha)}</span>
                            ${l.cond ? `<span>Condición: <b>${escHtml(l.cond)}</b></span>` : ''}
                            ${l.valor ? `<span>Valor: ${fmtColones(l.valor)}</span>` : ''}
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
                        </div>` : ''}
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
              <div style="font-weight:800;font-size:13px;color:var(--primary);">🚗 Equipos a nombre de Carlos Coy (${custodia.length})</div>
              <div style="font-size:11.5px;color:var(--text-muted);">En custodia / tránsito según Excel de Mantenimiento</div>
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

      <div class="section-title">
        <span>Equipos y especificaciones (${eqs.length})</span>
        <div style="display:flex;gap:5px;">
          <button type="button" class="btn btn-soft btn-sm" id="addClientEqBtn">+ Nuevo</button>
          <button type="button" class="btn btn-soft btn-sm" id="copySpecsBtn">📋 Copiar</button>
          <button type="button" class="btn btn-soft btn-sm" id="pdfSpecsBtn">📄 PDF</button>
        </div>
      </div>
      <div class="card">
        ${eqs.length === 0
          ? `<div style="color:var(--text-muted);font-size:13px;">Sin equipos registrados. Toca <b>+ Nuevo</b> para agregar uno.</div>`
          : eqs.map((e) => `
          <div style="padding:9px 0;border-bottom:1px solid #edf3f5;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <strong style="color:var(--primary);font-size:14px;">${escHtml(e.nombre)}${isEqHidden(plant.id, e) ? ' <span class="badge neutral" style="font-size:10px;">Oculto</span>' : ''}</strong>
              <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                <span class="badge neutral">${escHtml(e.tipo || '—')}</span>
                <button type="button" class="btn btn-soft btn-sm" style="padding:4px 8px;" data-edit-eq="${escHtml(e.id)}">✏️</button>
              </div>
            </div>
            ${(e.marca || e.modelo) ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:2px;">${escHtml(e.marca)} ${escHtml(e.modelo)}</div>` : ''}
            ${e.notas ? `<div style="font-size:12.5px;color:var(--text-muted);margin-top:2px;">${escHtml(e.notas)}</div>` : ''}
            ${e.specs?.length ? `<div style="margin-top:5px;display:flex;flex-wrap:wrap;gap:4px;">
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

    container.querySelectorAll('[data-toggle-loan]').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.toggleLoan;
        state.expandedLoans[id] = !state.expandedLoans[id];
        render();
      };
    });

    const copyLoansBtn = document.getElementById('copyLoansBtn');
    if (copyLoansBtn) {
      copyLoansBtn.onclick = () => copyToClipboard(buildLoansText(plant, loansAll, getLoanState));
    }
    const pdfLoansBtn = document.getElementById('pdfLoansBtn');
    if (pdfLoansBtn) {
      pdfLoansBtn.onclick = () => exportClientPdf(plant, { contacts: false, loans: true, visits: false, specs: false });
    }

    const addClientEqBtn = document.getElementById('addClientEqBtn');
    if (addClientEqBtn) {
      addClientEqBtn.onclick = () => openEquipmentEditorModal(plant, null);
    }
    const copySpecsBtn = document.getElementById('copySpecsBtn');
    if (copySpecsBtn) {
      copySpecsBtn.onclick = () => copyToClipboard(buildSpecsText(plant, eqs));
    }
    const pdfSpecsBtn = document.getElementById('pdfSpecsBtn');
    if (pdfSpecsBtn) {
      pdfSpecsBtn.onclick = () => exportClientPdf(plant, { contacts: false, loans: false, visits: false, specs: true });
    }
    container.querySelectorAll('[data-edit-eq]').forEach((btn) => {
      btn.onclick = () => {
        const eqObj = eqs.find((x) => x.id === btn.dataset.editEq);
        if (eqObj) openEquipmentEditorModal(plant, eqObj);
      };
    });

    const editDescBtn = document.getElementById('editClientDescBtn');
    if (editDescBtn) editDescBtn.onclick = () => openClientDescModal(plant);
    const addDescLink = document.getElementById('addClientDescLink');
    if (addDescLink) addDescLink.onclick = () => openClientDescModal(plant);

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

  function openClientDescModal(plant) {
    openGenericModal(
      `✏️ Descripción operativa — ${plant.nombre}`,
      `
        <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;">
          Anota datos clave de operación o capacidad de esta planta (ej. <i>«Ingenio · 100 T/h»</i>, <i>«Extractora de aceite · 100 T/día»</i>, <i>«Hotel · 100 habitaciones»</i>). Se guarda en la BD y aparece en el PDF de la ficha del cliente.
        </div>
        <textarea id="clientDescInput" class="input-textarea" rows="3" placeholder="Ej. Ingenio procesa 100 T/h, operación 24/7 en zafra...">${escHtml(plant.descripcion || '')}</textarea>
        <div class="action-bar">
          <button type="button" class="btn btn-soft" id="cancelClientDescBtn">Cancelar</button>
          <button type="button" class="btn btn-primary" id="saveClientDescBtn">💾 Guardar</button>
        </div>
      `
    );
    const inp = document.getElementById('clientDescInput');
    document.getElementById('cancelClientDescBtn').onclick = closeGenericModal;
    document.getElementById('saveClientDescBtn').onclick = async () => {
      const txt = (inp.value || '').trim();
      plant.descripcion = txt;
      try { await idbSet('bd_operativa', DATA); } catch {}
      const dirtyC = loadDirtyClientEdits();
      dirtyC[plant.id] = txt;
      saveDirtyClientEdits(dirtyC);
      closeGenericModal();
      showToast('✓ Descripción guardada offline');
      render();
    };
    setTimeout(() => inp.focus(), 60);
  }

  function buildLoansText(plant, loansAll, getLoanState) {
    const lines = [];
    lines.push(`${plant.nombre} — Equipos prestados por VAPENSA (${loansAll.length})`);
    const totalVal = loansAll.reduce((a, b) => a + (Number(b.valor) || 0), 0);
    if (totalVal > 0) lines.push(`Valor ref. total: ${fmtColones(totalVal)}`);
    lines.push('');
    loansAll.forEach((l, i) => {
      const chk = getLoanState(l);
      const st = chk.status === 'ok' ? ' [✓ En planta]' : chk.status === 'bad' ? ' [⚠ No ubicado]' : '';
      const meta = [
        l.serie ? `Serie: ${l.serie}` : '',
        l.fecha ? `Fecha: ${l.fecha}` : '',
        l.cond || '',
        l.recibio ? `Recibió: ${l.recibio}` : '',
      ].filter(Boolean).join(' · ');
      lines.push(`${i + 1}. ${l.equipo}${st}`);
      if (meta) lines.push(`   ${meta}`);
      if (chk.nota) lines.push(`   Nota: ${chk.nota}`);
    });
    return lines.join('\n');
  }

  function buildSpecsText(plant, eqs) {
    const lines = [];
    lines.push(`${plant.nombre} — Equipos y especificaciones (${eqs.length})`);
    lines.push('');
    eqs.forEach((e, i) => {
      const bm = [e.marca, e.modelo].filter(Boolean).join(' ');
      lines.push(`${i + 1}. ${e.nombre} (${e.tipo || 'Equipo'})${bm ? ' — ' + bm : ''}`);
      if (e.specs && e.specs.length) {
        lines.push('   ' + e.specs.map((s) => `${s.campo}: ${s.valor}${s.unidad ? ' ' + s.unidad : ''}`).join(' | '));
      }
      if (e.notas) lines.push(`   Notas: ${e.notas}`);
    });
    return lines.join('\n');
  }

  function openEquipmentEditorModal(plant, eqOrNull) {
    const isNew = !eqOrNull;
    const eq = eqOrNull || {
      id: '',
      nombre: '',
      tipo: 'Caldera',
      marca: '',
      modelo: '',
      notas: '',
      oculto: false,
      specs: [],
    };
    const workSpecs = (eq.specs || []).map((s) => ({ campo: s.campo || '', valor: s.valor || '', unidad: s.unidad || '' }));
    const tipoOpts = TIPO_EQUIPO_CATALOG.includes(eq.tipo) ? TIPO_EQUIPO_CATALOG : [eq.tipo, ...TIPO_EQUIPO_CATALOG];

    openGenericModal(
      isNew ? `+ Nuevo equipo — ${plant.nombre}` : `✏️ Editar equipo — ${eq.nombre}`,
      `
        <div class="field-group">
          <label class="field-label">Nombre del equipo *</label>
          <input type="text" id="edEqNombre" class="input-text" value="${escHtml(eq.nombre)}" placeholder="Ej. Caldera 3, Torre enfriamiento Sur..." />
        </div>
        <div class="field-group">
          <label class="field-label">Tipo de equipo</label>
          <select id="edEqTipo" class="input-select">
            ${tipoOpts.map((t) => `<option value="${escHtml(t)}" ${t === eq.tipo ? 'selected' : ''}>${escHtml(t)}</option>`).join('')}
          </select>
        </div>
        <div class="form-grid-2">
          <div class="field-group">
            <label class="field-label">Marca</label>
            <input type="text" id="edEqMarca" class="input-text" value="${escHtml(eq.marca || '')}" placeholder="Ej. Cleaver Brooks" />
          </div>
          <div class="field-group">
            <label class="field-label">Modelo</label>
            <input type="text" id="edEqModelo" class="input-text" value="${escHtml(eq.modelo || '')}" placeholder="Ej. CB-200" />
          </div>
        </div>
        <div class="field-group">
          <label class="field-label">Notas técnicas</label>
          <input type="text" id="edEqNotas" class="input-text" value="${escHtml(eq.notas || '')}" placeholder="Ubicación, observaciones..." />
        </div>
        <label class="pdf-opt-row" style="margin-bottom:10px;">
          <input type="checkbox" id="edEqOculto" ${isEqHidden(plant.id, eq) ? 'checked' : ''} />
          <span>Ocultar en pestañas Visita y Tendencias</span>
        </label>

        <div style="display:flex;justify-content:space-between;align-items:center;margin:10px 0 6px;">
          <strong style="font-size:13px;color:var(--primary);">Especificaciones técnicas</strong>
          <button type="button" class="btn btn-soft btn-sm" id="addSpecRowBtn">+ Especificación</button>
        </div>
        <div id="edSpecsList"></div>

        <div class="action-bar">
          <button type="button" class="btn btn-soft" id="cancelEqEditBtn">Cancelar</button>
          <button type="button" class="btn btn-primary" id="saveEqEditBtn">💾 Guardar equipo</button>
        </div>
      `
    );

    const drawSpecs = () => {
      const box = document.getElementById('edSpecsList');
      if (!workSpecs.length) {
        box.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);padding:4px 0 8px;">Sin especificaciones agregadas (ej. Capacidad, Presión, Combustible).</div>`;
        return;
      }
      box.innerHTML = workSpecs.map((sp, idx) => `
        <div style="display:grid;grid-template-columns:1.1fr 0.9fr 0.65fr auto;gap:5px;align-items:center;margin-bottom:6px;">
          <input type="text" class="input-text" style="padding:6px 7px;font-size:13px;" value="${escHtml(sp.campo)}" placeholder="Campo" data-sp-idx="${idx}" data-sp-f="campo" />
          <input type="text" class="input-text" style="padding:6px 7px;font-size:13px;" value="${escHtml(sp.valor)}" placeholder="Valor" data-sp-idx="${idx}" data-sp-f="valor" />
          <input type="text" class="input-text" style="padding:6px 7px;font-size:13px;" value="${escHtml(sp.unidad)}" placeholder="Unid." data-sp-idx="${idx}" data-sp-f="unidad" />
          <button type="button" class="rm-param-btn" data-sp-del="${idx}" title="Quitar">✕</button>
        </div>
      `).join('');

      box.querySelectorAll('[data-sp-idx]').forEach((inp) => {
        inp.oninput = (e) => { workSpecs[Number(inp.dataset.spIdx)][inp.dataset.spF] = e.target.value; };
      });
      box.querySelectorAll('[data-sp-del]').forEach((b) => {
        b.onclick = () => { workSpecs.splice(Number(b.dataset.spDel), 1); drawSpecs(); };
      });
    };

    drawSpecs();
    document.getElementById('addSpecRowBtn').onclick = () => {
      workSpecs.push({ campo: '', valor: '', unidad: '' });
      drawSpecs();
    };
    document.getElementById('cancelEqEditBtn').onclick = closeGenericModal;
    document.getElementById('saveEqEditBtn').onclick = async () => {
      const nombre = (document.getElementById('edEqNombre').value || '').trim();
      if (!nombre) {
        showToast('Escribe el nombre del equipo');
        return;
      }
      const tipo = document.getElementById('edEqTipo').value || 'Otro';
      const marca = (document.getElementById('edEqMarca').value || '').trim();
      const modelo = (document.getElementById('edEqModelo').value || '').trim();
      const notas = (document.getElementById('edEqNotas').value || '').trim();
      const oculto = document.getElementById('edEqOculto').checked;
      const cleanSpecs = workSpecs
        .map((s) => ({ campo: (s.campo || '').trim(), valor: (s.valor || '').trim(), unidad: (s.unidad || '').trim() }))
        .filter((s) => s.campo && s.valor);

      if (!DATA.equipos[plant.id]) DATA.equipos[plant.id] = [];
      let eqId = eq.id;
      if (isNew) {
        eqId = 'TMP_' + Date.now();
        const newObj = {
          id: eqId,
          nombre,
          tipo,
          marca,
          modelo,
          notas,
          orden: DATA.equipos[plant.id].length + 1,
          oculto,
          specs: cleanSpecs,
          limites: {},
        };
        DATA.equipos[plant.id].push(newObj);
        DATA.meta.totalEquipos = (DATA.meta.totalEquipos || 0) + 1;
      } else {
        const target = DATA.equipos[plant.id].find((x) => x.id === eqId);
        if (target) {
          target.nombre = nombre;
          target.tipo = tipo;
          target.marca = marca;
          target.modelo = modelo;
          target.notas = notas;
          target.oculto = oculto;
          target.specs = cleanSpecs;
        }
      }

      // Update local hidden list if changed
      const map = loadHiddenEqsMap();
      const hSet = new Set(getPlantHiddenIds(plant.id));
      if (oculto) hSet.add(eqId);
      else hSet.delete(eqId);
      map[plant.id] = [...hSet];
      saveHiddenEqsMap(map);

      // Persist updated DATA offline
      try { await idbSet('bd_operativa', DATA); } catch {}

      // Queue for Google Sheets sync (dedup by eqId)
      const queue = loadDirtyEqEdits().filter((op) => op.id !== eqId);
      queue.push({
        clientOpId: 'EQOP_' + Date.now(),
        ubiId: plant.id,
        id: eqId,
        isNew: isNew || eqId.startsWith('TMP_'),
        nombre,
        tipo,
        marca,
        modelo,
        notas,
        oculto,
        specs: cleanSpecs,
      });
      saveDirtyEqEdits(queue);

      closeGenericModal();
      showToast(isNew ? '✓ Equipo creado offline (sincroniza para subirlo a BD)' : '✓ Equipo actualizado offline');
      render();
    };
  }

  // =========================================================================
  // PRIVATE COMMERCIAL MODULE (PIN-PROTECTED, HIDDEN BY DEFAULT, OFFLINE-READY)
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
          <button type="button" class="btn btn-primary btn-sm" id="openRadarBtn" style="flex:1;">📊 Radar de cartera (${Object.keys(COMERCIAL_MEM || {}).length} plantas)${state.comercialOffline ? ' · Offline' : ''}</button>
        </div>
      </div>`;
  }

  function openPinModal() {
    const cfg = loadApiCfg();
    const hasOfflinePin = Boolean(localStorage.getItem(STORAGE_COM_PIN_HASH));
    if ((!cfg.url || !cfg.token) && !hasOfflinePin) {
      openSyncModal();
      return;
    }
    openGenericModal(
      '🔒 Acceso privado — Seguimiento comercial',
      `
        <div style="font-size:13px;color:var(--text-muted);margin-bottom:10px;">
          Ingresa tu PIN privado. Con señal actualiza desde <b>BD_Comercial_Privada</b> y guarda una copia protegida en este dispositivo para consultarla <b>sin señal</b>. Se oculta automáticamente al salir de Cliente.
        </div>
        <input type="password" inputmode="numeric" maxlength="4" id="comPinInput" class="pin-input" placeholder="••••" autocomplete="off" />
        <div id="pinErrMsg" style="color:var(--bad-fg);font-size:12.5px;font-weight:700;text-align:center;min-height:18px;margin-top:5px;"></div>
        <button type="button" class="btn btn-primary" id="unlockPinBtn" style="width:100%;">🔓 Validar PIN y ver compras</button>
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

      // 1. Try online first if connected
      if (navigator.onLine !== false && cfg.url && cfg.token) {
        try {
          const u = `${cfg.url}?action=comercial&token=${encodeURIComponent(cfg.token)}&pin=${encodeURIComponent(pin)}`;
          const resp = await fetch(u);
          const json = await resp.json();
          if (!json.ok) {
            btn.disabled = false;
            btn.textContent = '🔓 Validar PIN y ver compras';
            err.textContent = json.error || 'PIN incorrecto';
            inp.value = '';
            inp.focus();
            return;
          }
          COMERCIAL_MEM = json.comercial || {};
          state.comercialOffline = false;
          state.comercialUnlocked = true;
          state.selectedComMonthIdx = null;
          state.tab = 'cliente';
          try {
            await idbSet('comercial_offline', COMERCIAL_MEM);
            localStorage.setItem(STORAGE_COM_PIN_HASH, simplePinHash(pin));
          } catch {}
          closeGenericModal();
          showToast('🔓 Compras actualizadas y guardadas offline');
          render();
          return;
        } catch {
          // Network failed -> fall through to offline cache
        }
      }

      // 2. Offline fallback using cached IndexedDB + PIN hash
      try {
        const savedHash = localStorage.getItem(STORAGE_COM_PIN_HASH);
        if (!savedHash) {
          throw new Error('Sin señal: desbloquea una vez con internet para guardar copia offline.');
        }
        if (simplePinHash(pin) !== savedHash) {
          throw new Error('PIN comercial incorrecto.');
        }
        const cachedCom = await idbGet('comercial_offline');
        if (!cachedCom) {
          throw new Error('No hay copia offline comercial aún. Conecta a internet una vez.');
        }
        COMERCIAL_MEM = cachedCom;
        state.comercialOffline = true;
        state.comercialUnlocked = true;
        state.selectedComMonthIdx = null;
        state.tab = 'cliente';
        closeGenericModal();
        showToast('🔓 Compras cargadas (modo offline)');
        render();
      } catch (e) {
        btn.disabled = false;
        btn.textContent = '🔓 Validar PIN y ver compras';
        err.textContent = e.message || 'PIN incorrecto';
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
      <div style="font-size:11px;color:#475569;margin-bottom:${plant.descripcion ? '6px' : '10px'};">
        ${escHtml(plant.corp)} · Región: ${escHtml(plant.region || '—')}
        ${plant.provincia ? ` · ${escHtml(plant.provincia)}${plant.canton ? ', ' + escHtml(plant.canton) : ''}` : ''}
      </div>
      ${plant.descripcion ? `<div style="font-size:10.5px;color:#0f172a;background:#f1f7f9;border-left:3px solid #0b6e79;padding:5px 8px;margin-bottom:10px;white-space:pre-line;"><b>Descripción operativa:</b> ${escHtml(plant.descripcion)}</div>` : ''}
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
      // 1. Push pending offline changes (eqEdits, visits, loans, orders/hidden, invConfigs)
      const allVisits = loadSavedVisits();
      const pendVisits = allVisits.filter((v) => !v.synced);
      const loanChecks = loadLoanChecks();
      const pendLoans = Object.entries(loanChecks)
        .filter(([, v]) => v && v.dirty)
        .map(([id, v]) => ({ id, status: v.status || '', nota: v.nota || '', checkedAt: v.checkedAt || '' }));
      const dirtyOrders = loadDirtyOrders();
      const pendOrders = Object.entries(dirtyOrders).map(([ubiId, orderIds]) => ({
        ubiId,
        orderIds,
        hiddenIds: getPlantHiddenIds(ubiId),
      }));
      const pendEqEdits = loadDirtyEqEdits();
      const dirtyInvCfg = loadDirtyInvCfg();
      const pendInvConfigs = Object.entries(dirtyInvCfg).map(([ubiId, prodMap]) => ({
        ubiId,
        items: Object.values(prodMap || {}),
      })).filter((x) => x.items.length > 0);
      const dirtyClientEdits = loadDirtyClientEdits();
      const pendClientEdits = Object.entries(dirtyClientEdits).map(([ubiId, descripcion]) => ({ ubiId, descripcion }));

      if (pendVisits.length || pendLoans.length || pendOrders.length || pendEqEdits.length || pendInvConfigs.length || pendClientEdits.length) {
        const postResp = await fetch(cfg.url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            token: cfg.token,
            action: 'batch_sync',
            clientEdits: pendClientEdits,
            eqEdits: pendEqEdits,
            visits: pendVisits,
            loans: pendLoans,
            orders: pendOrders,
            invConfigs: pendInvConfigs,
          }),
        });
        const postJson = await postResp.json();
        if (!postJson.ok) throw new Error(postJson.error || 'Error subiendo cambios');

        if (postJson.clientEditsOk && postJson.clientEditsOk.length) {
          postJson.clientEditsOk.forEach((u) => delete dirtyClientEdits[u]);
          saveDirtyClientEdits(dirtyClientEdits);
        }

        if (postJson.eqEditsOk && postJson.eqEditsOk.length) {
          const okE = new Set(postJson.eqEditsOk);
          saveDirtyEqEdits(pendEqEdits.filter((op) => !okE.has(op.clientOpId) && !okE.has(op.id)));
        }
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
          const hMap = loadHiddenEqsMap();
          postJson.ordersOk.forEach((u) => {
            delete dirtyOrders[u];
            delete hMap[u];
          });
          saveDirtyOrders(dirtyOrders);
          saveHiddenEqsMap(hMap);
        }
        if (postJson.invConfigsOk && postJson.invConfigsOk.length) {
          postJson.invConfigsOk.forEach((u) => delete dirtyInvCfg[u]);
          saveDirtyInvCfg(dirtyInvCfg);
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
            <div style="font-size:12.5px;color:var(--text-muted);">
              Visitas: <b>${pend.visits}</b> · Prestados: <b>${pend.loans}</b> · Orden/Ocultos: <b>${pend.orders}</b><br/>
              Equipos/Specs: <b>${pend.eqEdits}</b> · Mín. inv.: <b>${pend.invConfigs}</b> · Clientes: <b>${pend.clientEdits}</b>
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
