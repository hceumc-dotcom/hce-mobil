/**
 * Módulo independiente para Gestión y Persistencia del Croquis del Área
 * Hospital de Clínicas del Este (HCE) - Google Apps Script
 *
 * Este archivo (.gs) es independiente y se integra automáticamente al proyecto
 * compartiendo el almacenamiento encriptado JSON (AREA_SKETCH_JSON),
 * CacheService y auditoría con Código.gs e Index.html.
 */

const AREA_SKETCH_DEFAULTS = {
  canvasWidth: 900,
  canvasHeight: 540,
  gridSize: 10,
};

const AREA_SKETCH_PRESETS = {
  cubiculo: {
    kind: 'cubiculo',
    typeLabel: 'Cubículo',
    defaultName: 'Cubículo',
    width: 110,
    height: 110,
    borderColor: '#0B2D52',
    fillColor: '#EFF6FF',
  },
  cama: {
    kind: 'cama',
    typeLabel: 'Cama',
    defaultName: 'Cama',
    width: 80,
    height: 80,
    borderColor: '#0D9488',
    fillColor: '#F0FDFA',
  },
  pasillo: {
    kind: 'pasillo',
    typeLabel: 'Pasillo',
    defaultName: 'Pasillo',
    width: 100,
    height: 100,
    borderColor: '#64748B',
    fillColor: '#F1F5F9',
  },
  acceso: {
    kind: 'acceso',
    typeLabel: 'Acceso',
    defaultName: 'Acceso',
    width: 76,
    height: 76,
    borderColor: '#D97706',
    fillColor: '#FFFBEB',
  },
  estacion: {
    kind: 'estacion',
    typeLabel: 'Estación de Control',
    defaultName: 'Estación de Control',
    width: 120,
    height: 120,
    borderColor: '#E11D2E',
    fillColor: '#FEF2F2',
  },
  configurable: {
    kind: 'configurable',
    typeLabel: 'Cubículo Configurable',
    defaultName: 'Área de Descanso',
    width: 100,
    height: 100,
    borderColor: '#7C3AED',
    fillColor: '#F5F3FF',
  },
};

const AREA_SKETCH_DEPENDENCY_TYPES = [
  'Área de Descanso',
  'Instalaciones Sanitarias',
  'Depósito / Suministros',
  'Oficina / Sala de Reportes',
  'Faena Limpia / Sucia',
  'Otra Dependencia de Trabajo',
];

function getSketchPresetByKind_(kind) {
  const cleanKind = String(kind || '').trim().toLowerCase();
  if (AREA_SKETCH_PRESETS[cleanKind]) return AREA_SKETCH_PRESETS[cleanKind];
  return AREA_SKETCH_PRESETS.cubiculo;
}

function getDefaultAreaSketch_(existingBeds) {
  const items = [
    {
      id: 'sk_est_1',
      kind: 'estacion',
      label: 'Estación Central de Enfermería',
      borderColor: '#E11D2E',
      fillColor: '#FEF2F2',
      x: 340,
      y: 20,
      width: 120,
      height: 120,
      linkedBedCode: '',
    },
    {
      id: 'sk_acc_1',
      kind: 'acceso',
      label: 'Acceso Principal',
      borderColor: '#D97706',
      fillColor: '#FFFBEB',
      x: 20,
      y: 20,
      width: 76,
      height: 76,
      linkedBedCode: '',
      dependencyType: '',
    },
    {
      id: 'sk_dep_1',
      kind: 'configurable',
      label: 'Área de Descanso',
      borderColor: '#7C3AED',
      fillColor: '#F5F3FF',
      x: 620,
      y: 20,
      width: 100,
      height: 100,
      linkedBedCode: '',
      dependencyType: 'Área de Descanso',
    },
    {
      id: 'sk_dep_2',
      kind: 'configurable',
      label: 'Sanitarios',
      borderColor: '#0284C7',
      fillColor: '#F0F9FF',
      x: 750,
      y: 20,
      width: 100,
      height: 100,
      linkedBedCode: '',
      dependencyType: 'Instalaciones Sanitarias',
    },
    {
      id: 'sk_pas_1',
      kind: 'pasillo',
      label: 'Pasillo Central',
      borderColor: '#64748B',
      fillColor: '#F1F5F9',
      x: 20,
      y: 160,
      width: 860,
      height: 60,
      linkedBedCode: '',
      dependencyType: '',
    },
  ];

  const beds = Array.isArray(existingBeds) ? existingBeds : [];
  const cols = 5;
  beds.slice(0, 15).forEach(function (b, idx) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const code = String((b && (b.code || b.bedNumber)) || ('CAMA-' + (idx + 1)));
    const isIso = Boolean(b && b.isolation);
    items.push({
      id: 'sk_bed_' + (idx + 1),
      kind: 'cama',
      label: code,
      borderColor: isIso ? '#B91C1C' : '#0D9488',
      fillColor: isIso ? '#FEF2F2' : '#F0FDFA',
      x: 20 + col * 130,
      y: 240 + row * 110,
      width: 90,
      height: 90,
      linkedBedCode: code,
    });
  });

  return {
    canvasWidth: AREA_SKETCH_DEFAULTS.canvasWidth,
    canvasHeight: AREA_SKETCH_DEFAULTS.canvasHeight,
    gridSize: AREA_SKETCH_DEFAULTS.gridSize,
    items: items,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeAreaSketch_(raw, existingBeds) {
  const src = raw && typeof raw === 'object' ? raw : null;
  if (!src || !Array.isArray(src.items)) {
    return getDefaultAreaSketch_(existingBeds);
  }
  const canvasW = Math.max(600, Math.min(2000, Math.round(Number(src.canvasWidth) || AREA_SKETCH_DEFAULTS.canvasWidth)));
  const canvasH = Math.max(400, Math.min(1600, Math.round(Number(src.canvasHeight) || AREA_SKETCH_DEFAULTS.canvasHeight)));
  const gridSize = Math.max(5, Math.min(40, Math.round(Number(src.gridSize) || AREA_SKETCH_DEFAULTS.gridSize)));

  const items = [];
  const seenIds = {};
  src.items.slice(0, 120).forEach(function (it, idx) {
    if (!it || typeof it !== 'object') return;
    const preset = getSketchPresetByKind_(it.kind);
    let itemId = String(it.id || ('sk_' + idx + '_' + Date.now())).trim().slice(0, 64);
    if (seenIds[itemId]) itemId = itemId + '_' + idx;
    seenIds[itemId] = true;

    const w = Math.max(36, Math.min(canvasW, Math.round(Number(it.width) || preset.width)));
    const h = Math.max(36, Math.min(canvasH, Math.round(Number(it.height) || preset.height)));
    const x = Math.max(0, Math.min(canvasW - w, Math.round(Number(it.x) || 0)));
    const y = Math.max(0, Math.min(canvasH - h, Math.round(Number(it.y) || 0)));
    const label = String(it.label != null ? it.label : preset.defaultName).trim().slice(0, 80) || preset.defaultName;

    const depType = preset.kind === 'configurable'
      ? (String(it.dependencyType || '').trim().slice(0, 60) || AREA_SKETCH_DEPENDENCY_TYPES[0])
      : String(it.dependencyType || '').trim().slice(0, 60);

    items.push({
      id: itemId,
      kind: preset.kind,
      label: label,
      borderColor: sanitizeHexColor_(it.borderColor, preset.borderColor),
      fillColor: sanitizeHexColor_(it.fillColor, preset.fillColor),
      x: x,
      y: y,
      width: w,
      height: h,
      linkedBedCode: String(it.linkedBedCode || '').trim().slice(0, 32),
      dependencyType: depType,
    });
  });

  return {
    canvasWidth: canvasW,
    canvasHeight: canvasH,
    gridSize: gridSize,
    items: items,
    updatedAt: String(src.updatedAt || new Date().toISOString()),
  };
}

function getAreaSketch_(existingBeds) {
  const map = readConfigMap_();
  if (map.AREA_SKETCH_JSON) {
    try {
      return normalizeAreaSketch_(JSON.parse(String(map.AREA_SKETCH_JSON)), existingBeds);
    } catch (e) {}
  }
  return getDefaultAreaSketch_(existingBeds);
}

function autoOrganizeAreaSketchServer_(sketchInput) {
  const clean = normalizeAreaSketch_(sketchInput, null);
  const items = clean.items.map(function (it) { return Object.assign({}, it); });
  const gap = 20;
  const margin = 20;
  const maxW = clean.canvasWidth - margin;

  // Estandarizar tamaño cuadrado por tipo según predefinidos
  items.forEach(function (it) {
    const preset = getSketchPresetByKind_(it.kind);
    it.width = preset.width;
    it.height = preset.height;
  });

  const orderGroups = [
    items.filter(function (it) { return it.kind === 'estacion' || it.kind === 'acceso' || it.kind === 'configurable'; }),
    items.filter(function (it) { return it.kind === 'pasillo'; }),
    items.filter(function (it) { return it.kind === 'cubiculo' || it.kind === 'cama'; }),
  ];

  let curY = margin;
  orderGroups.forEach(function (grp) {
    if (grp.length === 0) return;
    let curX = margin;
    let rowMaxH = 0;
    grp.forEach(function (it) {
      if (curX + it.width > maxW && curX > margin) {
        curX = margin;
        curY += rowMaxH + gap;
        rowMaxH = 0;
      }
      it.x = Math.round(curX / clean.gridSize) * clean.gridSize;
      it.y = Math.round(curY / clean.gridSize) * clean.gridSize;
      curX += it.width + gap;
      if (it.height > rowMaxH) rowMaxH = it.height;
    });
    curY += rowMaxH + gap;
  });

  clean.canvasHeight = Math.max(AREA_SKETCH_DEFAULTS.canvasHeight, Math.min(1600, curY + margin));
  clean.items = items;
  clean.updatedAt = new Date().toISOString();
  return clean;
}

function saveAreaSketchConfig(sketchPayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const existingBeds = readTabObjects_(TABS.BEDS);
    const clean = normalizeAreaSketch_(sketchPayload, existingBeds);
    clean.updatedAt = new Date().toISOString();
    upsertConfigKey_('AREA_SKETCH_JSON', JSON.stringify(clean));
    logAudit_(
      admin.email,
      'AREA_SKETCH_CONFIG',
      'Croquis del Área (' + clean.items.length + ' piezas)',
      'Dimensiones ' + clean.canvasWidth + 'x' + clean.canvasHeight
    );
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}
