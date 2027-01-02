/**
 * Hospital de Clínicas del Este (HCE) - Unidad de Terapia Intensiva
 * Backend 100% gratuito sobre Google Apps Script + Google Sheets + Google Groups
 * Sondeo en tiempo real cada 3 segundos optimizado con CacheService y LockService.
 */

const CONFIG = {
  // Opcional: pega aquí el ID de una Hoja de Cálculo existente, o déjalo vacío ''
  // para que setupDatabase() cree automáticamente "HCE_UTI_Base_Datos" en tu Drive.
  SPREADSHEET_ID: '',
  BOOTSTRAP_ADMIN_EMAIL: 'hceumc@gmail.com',
  DEFAULT_GROUPS: {
    admin: '',   // Ej: 'uti-jefatura@hce.com.ve' o 'hce-uti-admin@googlegroups.com'
    doctor: '',  // Ej: 'uti-medicos@hce.com.ve'
    nurse: '',   // Ej: 'uti-enfermeria@hce.com.ve'
  },
  CACHE_TTL_SEC: 25,
};

const TABS = {
  STAFF: 'Staff_Users',
  BEDS: 'Icu_Beds',
  PATIENTS: 'Patients',
  FLOWSHEETS: 'Flowsheets',
  RECORDS: 'Medical_Records',
  MESSAGES: 'Case_Messages',
  ALERTS: 'Urgent_Alerts',
  TELEMETRY: 'Telemetry_State',
  INTERNAL_PHONES: 'Internal_Directory',
  FINANCIAL: 'Financial_Statements',
  AUDIT: 'Audit_Logs',
  ACCESS_LOG: 'Access_Logs',
  NORMATIVA_DOCS: 'Normativa_Docs',
  STATS: 'Estadisticas',
  VERIFY_CHALLENGES: 'Verify_Challenges',
  MOBILE_SYNC: 'Mobile_Portal_Sync',
};

const LEGACY_CONFIG_TAB_NAME_ = 'Config';
const ENCRYPTED_CONFIG_FILE_NAME_ = 'HCE_UTI_Config_Encriptado.json';
const ENCRYPTED_CONFIG_KEY_PROP_ = 'HCE_CONFIG_ENC_KEY_V1';
const ENCRYPTED_CONFIG_FILE_ID_PROP_ = 'HCE_CONFIG_ENC_FILE_ID';
const ENCRYPTED_CONFIG_CHUNK_PREFIX_ = 'HCE_CONFIG_ENC_C_';
const ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_ = 'HCE_CONFIG_ENC_COUNT';
const ENCRYPTED_CONFIG_CACHE_KEY_ = 'hce_enc_cfg_env_v1';

const PATIENTS_HEADERS_ = [
  'id', 'bedId', 'fullName', 'documentId', 'historyNumber',
  'birthDate', 'age', 'ageMonths', 'ageDays',
  'isPreterm', 'gestationalWeeks', 'ageGroup', 'ageGroupManual',
  'sex', 'bloodType', 'admissionDiagnosis', 'diagnosisCategory', 'severity', 'careLevel',
  'apacheScore', 'sofaScore', 'sapsIIScore', 'prismIIIScore',
  'ventilated', 'vasoactives', 'isolation', 'isolationType',
  'originUnit', 'allergies', 'informedConsent',
  'authorizedCompanion', 'companionPhone',
  'attendingDoctor', 'treatingDoctorsJson',
  'status', 'admittedAt', 'dischargeDestination', 'dischargedAt', 'referralEntity',
  'dischargeOutcome', 'deathCause', 'weightKg', 'heightCm', 'broselowZone',
];

function traceLog_(step, info) {
  try {
    const msg = '[HCE-GAS] ' + step + (info !== undefined ? ' | ' + JSON.stringify(info) : '');
    console.log(msg);
  } catch (e) {}
}

function safeInlineJson_(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\//g, '\\/')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};
  traceLog_('doGet.start', { params: params });
  if (params.action === 'launcherSummary') {
    return buildJsonResponse_(getLauncherSummaryPublic_(params));
  }
  if (params.action === 'verifyPending') {
    return buildJsonResponse_(getVerifyPendingPublic_(params.email));
  }
  if (params.verify_session) {
    const cid = String(params.verify_session).trim();
    const vcode = String(params.code || '').trim();
    const vdec = String(params.decision || '').trim().toLowerCase();
    const isDirect = String(params.direct || '') === '1' && (vdec === 'approve' || vdec === 'deny');
    if (isDirect) {
      return buildDirectVerifyResultHtmlOutput_(cid, vcode, vdec);
    }
    return buildMobileVerifyHtmlOutput_(cid, vcode);
  }

  let bootDataLiteral = 'null';
  let bootErrLiteral = 'null';
  let pageBranding = null;
  try {
    ensureDatabaseReady_();
    traceLog_('doGet.dbReady');
    const bootBundle = getInitialBundle(true, true);
    pageBranding = bootBundle && bootBundle.snapshot && bootBundle.snapshot.branding ? bootBundle.snapshot.branding : null;
    traceLog_('doGet.bundleReady', {
      email: bootBundle && bootBundle.user ? bootBundle.user.email : '',
      isBootAdmin: Boolean(bootBundle && bootBundle.user && bootBundle.user.isBootstrapAdmin),
      hasSnapshot: Boolean(bootBundle && bootBundle.snapshot),
    });
    bootDataLiteral = safeInlineJson_(bootBundle);
  } catch (err) {
    const errMsg = err && err.message ? err.message : String(err);
    traceLog_('doGet.bundleError', { message: errMsg });
    bootErrLiteral = safeInlineJson_(errMsg);
  }

  const rawHtml = HtmlService.createHtmlOutputFromFile('Index').getContent();
  const hasJsonToken = rawHtml.indexOf('"__HCE_BOOT_JSON_TOKEN__"') !== -1;
  const hasErrToken = rawHtml.indexOf('"__HCE_BOOT_ERR_TOKEN__"') !== -1;
  traceLog_('doGet.tokens', { hasJsonToken: hasJsonToken, hasErrToken: hasErrToken, rawLen: rawHtml.length });

  let finalHtml = rawHtml;
  if (hasJsonToken) {
    finalHtml = finalHtml.replace('"__HCE_BOOT_JSON_TOKEN__"', function () { return bootDataLiteral; });
  }
  if (hasErrToken) {
    finalHtml = finalHtml.replace('"__HCE_BOOT_ERR_TOKEN__"', function () { return bootErrLiteral; });
  }
  if (!hasJsonToken) {
    const fallbackTag = '<script>window.__HCE_BOOT_DATA__=' + bootDataLiteral + ';window.__HCE_BOOT_ERROR__=' + bootErrLiteral + ';</script>';
    finalHtml = finalHtml.indexOf('</body>') !== -1
      ? finalHtml.replace('</body>', function () { return fallbackTag + '</body>'; })
      : (finalHtml + fallbackTag);
  }

  let branding = pageBranding;
  if (!branding) {
    try {
      branding = getBrandingConfig_();
    } catch (brandErr) {
      branding = getDefaultBranding_();
    }
  }
  const pageTitle = (branding.centerName || 'Centro Clínico') + ' · ' + (branding.areaName || 'Área Asistencial');
  const html = HtmlService.createHtmlOutput(finalHtml)
    .setTitle(pageTitle)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  traceLog_('doGet.end');
  return html;
}

/**
 * Ejecuta esta función una vez desde el editor de Apps Script si deseas
 * inicializar la base de datos manualmente y ver el ID del Google Sheet creado.
 */
function setupDatabase() {
  const ss = getSpreadsheet_();
  ensureDatabaseReady_(true);
  Logger.log('Base de datos Google Sheets lista: ' + ss.getUrl());
  Logger.log('ID del Spreadsheet: ' + ss.getId());
  return { url: ss.getUrl(), id: ss.getId() };
}

let _cachedSpreadsheet = null;
let _cachedSpreadsheetEmail = '';
let _cachedActiveEmail = null;

function resetSpreadsheetCache_() {
  _cachedSpreadsheet = null;
  _cachedSpreadsheetEmail = '';
  _cachedActiveEmail = null;
}

function getActiveEmailLower_() {
  if (_cachedActiveEmail !== null) {
    return _cachedActiveEmail;
  }
  let email = '';
  try {
    email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  } catch (e) {}

  if (!email) {
    try {
      if (typeof People !== 'undefined' && People.People && typeof People.People.get === 'function') {
        const me = People.People.get('people/me', { personFields: 'emailAddresses' });
        const addrs = me && Array.isArray(me.emailAddresses) ? me.emailAddresses : [];
        for (let i = 0; i < addrs.length; i++) {
          const val = String((addrs[i] && addrs[i].value) || '').trim().toLowerCase();
          if (val && val.indexOf('@') !== -1) {
            email = val;
            break;
          }
        }
      }
    } catch (e) {}
  }

  if (!email) {
    try {
      if (typeof ScriptApp !== 'undefined' && typeof UrlFetchApp !== 'undefined') {
        const token = ScriptApp.getOAuthToken();
        if (token) {
          const resp = UrlFetchApp.fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: 'Bearer ' + token },
            muteHttpExceptions: true,
          });
          if (resp && resp.getResponseCode() === 200) {
            const info = JSON.parse(resp.getContentText() || '{}');
            if (info && info.email) {
              email = String(info.email).trim().toLowerCase();
            }
          }
        }
      }
    } catch (e) {}
  }

  _cachedActiveEmail = email;
  return email;
}

function getMatrixOriginEmail_() {
  return String(CONFIG.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
}

function isBootAdminEmail_(email) {
  return Boolean(email && String(email).trim().toLowerCase() === getMatrixOriginEmail_());
}

function isMatrixAccountSession_() {
  return isBootAdminEmail_(getActiveEmailLower_());
}

function resolveMatrixCalendarId_(rawCalId) {
  const clean = String(rawCalId || '').trim();
  if (!clean || clean.toLowerCase() === 'primary') {
    return getMatrixOriginEmail_();
  }
  return clean;
}

function saveChunkedConfigJson_(baseKey, obj) {
  const jsonStr = JSON.stringify(obj);
  const chunkSize = 40000;
  const chunks = [];
  for (let i = 0; i < jsonStr.length; i += chunkSize) {
    chunks.push(jsonStr.slice(i, i + chunkSize));
  }
  if (chunks.length === 0) chunks.push('null');

  const updates = {};
  for (let idx = 0; idx < chunks.length; idx++) {
    const key = idx === 0 ? baseKey : (baseKey + '__' + (idx + 1));
    updates[key] = chunks[idx];
  }

  const deleteKeys = [];
  try {
    const map = readConfigMap_();
    const prefix = baseKey + '__';
    Object.keys(map).forEach(function (k) {
      if (k.indexOf(prefix) === 0) {
        const partNum = Number(k.slice(prefix.length));
        if (!isNaN(partNum) && partNum > chunks.length && map[k]) {
          deleteKeys.push(k);
        }
      }
    });
  } catch (e) {}

  upsertConfigKeys_(updates, deleteKeys);

  try {
    if (jsonStr.length < 95000) {
      CacheService.getScriptCache().put('hce_cfg_chunk_' + baseKey, jsonStr, 1800);
    } else {
      CacheService.getScriptCache().remove('hce_cfg_chunk_' + baseKey);
    }
  } catch (e) {}
  _cachedChunkedConfig_[baseKey] = obj;
  return obj;
}

let _cachedConfigMap_ = null;
let _cachedChunkedConfig_ = {};

function resetConfigMemoryCache_() {
  _cachedConfigMap_ = null;
  _cachedChunkedConfig_ = {};
}

function readChunkedConfigJson_(baseKey) {
  if (Object.prototype.hasOwnProperty.call(_cachedChunkedConfig_, baseKey)) {
    return _cachedChunkedConfig_[baseKey];
  }
  const cache = CacheService.getScriptCache();
  try {
    const cached = cache.get('hce_cfg_chunk_' + baseKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  try {
    const cfgMap = readConfigMap_();
    const map = {};
    const prefix = baseKey + '__';
    const partNums = [];
    Object.keys(cfgMap).forEach(function (k) {
      const val = cfgMap[k];
      if (k === baseKey) {
        map[1] = String(val || '');
      } else if (k.indexOf(prefix) === 0) {
        const num = Number(k.slice(prefix.length));
        if (!isNaN(num) && num >= 2 && val) {
          map[num] = String(val || '');
          partNums.push(num);
        }
      }
    });
    if (!map[1]) return null;
    partNums.sort(function (a, b) { return a - b; });
    let combined = map[1];
    partNums.forEach(function (n) {
      combined += (map[n] || '');
    });
    if (!combined) return null;
    const parsed = JSON.parse(combined);
    try {
      if (combined.length < 95000) {
        cache.put('hce_cfg_chunk_' + baseKey, combined, 1800);
      }
    } catch (e2) {}
    _cachedChunkedConfig_[baseKey] = parsed;
    return parsed;
  } catch (e) {
    return null;
  }
}

function getBackupSpreadsheetIds_() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('HCE_BACKUP_SPREADSHEET_IDS');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(function (id) { return String(id).trim(); });
    }
  } catch (e) {}
  return [];
}

function recordBackupSpreadsheetId_(id) {
  const cleanId = String(id || '').trim();
  if (!cleanId) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const list = getBackupSpreadsheetIds_();
    if (list.indexOf(cleanId) === -1) {
      list.unshift(cleanId);
      props.setProperty('HCE_BACKUP_SPREADSHEET_IDS', JSON.stringify(list.slice(0, 25)));
    }
  } catch (e) {}
}

function scoreSpreadsheetCandidate_(ss) {
  if (!ss) return null;
  try {
    const id = ss.getId();
    const cfgSheet = ss.getSheetByName(LEGACY_CONFIG_TAB_NAME_);
    const bedSheet = ss.getSheetByName(TABS.BEDS);
    const patSheet = ss.getSheetByName(TABS.PATIENTS);
    const staffSheet = ss.getSheetByName(TABS.STAFF);
    const auditSheet = ss.getSheetByName(TABS.AUDIT);

    const cfgRows = cfgSheet ? cfgSheet.getLastRow() : 0;
    const bedRows = bedSheet ? bedSheet.getLastRow() : 0;
    const patRows = patSheet ? patSheet.getLastRow() : 0;
    const staffRows = staffSheet ? staffSheet.getLastRow() : 0;
    const auditRows = auditSheet ? auditSheet.getLastRow() : 0;

    let score = 0;
    if (bedSheet && bedRows >= 2) score += 800 + Math.min(bedRows, 40) * 15;
    if (patSheet && patRows >= 2) score += 600 + Math.min(patRows, 40) * 15;
    if (staffSheet && staffRows >= 2) score += 400 + Math.min(staffRows, 40) * 12;
    if (auditSheet && auditRows > 1) score += Math.min(auditRows - 1, 50) * 120;
    if (cfgSheet && cfgRows >= 2) score += 300 + Math.min(cfgRows, 40) * 10;

    let ownerEmail = '';
    let lastUpdatedMs = 0;
    let trashed = false;
    try {
      const file = DriveApp.getFileById(id);
      trashed = file.isTrashed();
      const owner = file.getOwner();
      ownerEmail = owner ? String(owner.getEmail() || '').trim().toLowerCase() : '';
      lastUpdatedMs = file.getLastUpdated() ? file.getLastUpdated().getTime() : 0;
      if (trashed) score -= 50000;
      if (isBootAdminEmail_(ownerEmail)) score += 250;
    } catch (e) {}

    return {
      ss: ss,
      id: id,
      name: ss.getName(),
      score: score,
      cfgRows: cfgRows,
      auditRows: auditRows,
      hasConfig: Boolean(cfgSheet && cfgRows >= 2),
      ownerEmail: ownerEmail,
      lastUpdatedMs: lastUpdatedMs,
      trashed: trashed,
    };
  } catch (e) {
    return null;
  }
}

function recoverBestDatabaseSpreadsheetForOwner_(preferredId) {
  const seenIds = {};
  const candidateIds = [];
  const pushId = function (idVal) {
    const clean = String(idVal || '').trim();
    if (clean && !seenIds[clean]) {
      seenIds[clean] = true;
      candidateIds.push(clean);
    }
  };

  const props = PropertiesService.getScriptProperties();
  pushId(preferredId);
  pushId(props.getProperty('HCE_OWNER_SPREADSHEET_ID'));
  pushId(props.getProperty('HCE_UTI_SPREADSHEET_ID'));
  getBackupSpreadsheetIds_().forEach(pushId);

  try {
    const files = DriveApp.getFilesByName('HCE_UTI_Base_Datos');
    let count = 0;
    while (files.hasNext() && count < 30) {
      const f = files.next();
      count++;
      if (!f.isTrashed()) {
        pushId(f.getId());
      }
    }
  } catch (e) {
    traceLog_('recoverBestDb.driveScanWarn', { message: e && e.message ? e.message : String(e) });
  }

  let best = null;
  candidateIds.forEach(function (cid) {
    try {
      const candSs = SpreadsheetApp.openById(cid);
      const scored = scoreSpreadsheetCandidate_(candSs);
      if (!scored || scored.trashed) return;
      recordBackupSpreadsheetId_(cid);
      if (!best || scored.score > best.score || (scored.score === best.score && scored.lastUpdatedMs > best.lastUpdatedMs)) {
        best = scored;
      }
    } catch (e) {}
  });

  return best;
}

function getSpreadsheet_() {
  const activeEmail = getActiveEmailLower_();
  if (_cachedSpreadsheet && _cachedSpreadsheetEmail === activeEmail) {
    return _cachedSpreadsheet;
  }

  if (CONFIG.SPREADSHEET_ID) {
    const fixed = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    _cachedSpreadsheet = fixed;
    _cachedSpreadsheetEmail = activeEmail;
    return fixed;
  }

  const props = PropertiesService.getScriptProperties();
  const isBootAdmin = isBootAdminEmail_(activeEmail);
  const ownerId = String(props.getProperty('HCE_OWNER_SPREADSHEET_ID') || '').trim();
  const savedId = String(props.getProperty('HCE_UTI_SPREADSHEET_ID') || '').trim();

  if (savedId) recordBackupSpreadsheetId_(savedId);
  if (ownerId) recordBackupSpreadsheetId_(ownerId);

  // Para usuarios distintos a Jefatura Inicial: JAMÁS crear hojas nuevas ni sobrescribir el ID compartido si falla el acceso Drive.
  if (!isBootAdmin) {
    const tryIds = [];
    if (ownerId) tryIds.push(ownerId);
    if (savedId && savedId !== ownerId) tryIds.push(savedId);

    for (let i = 0; i < tryIds.length; i++) {
      try {
        const opened = SpreadsheetApp.openById(tryIds[i]);
        _cachedSpreadsheet = opened;
        _cachedSpreadsheetEmail = activeEmail;
        return opened;
      } catch (e) {
        traceLog_('getSpreadsheet_.nonAdminOpenError', { email: activeEmail, id: tryIds[i], message: e && e.message ? e.message : String(e) });
      }
    }

    if (tryIds.length > 0) {
      throw new Error(
        'Tu cuenta (' + (activeEmail || 'no identificada') + ') no tiene permisos de acceso en Google Drive sobre la hoja de cálculo institucional. ' +
        'No se creará ninguna base separada. Solicita a Jefatura (' + CONFIG.BOOTSTRAP_ADMIN_EMAIL + ') que agregue tu correo en Autorizaciones RBAC o ejecute "Sincronizar Permisos con Cuentas RBAC".'
      );
    }

    const activeFallback = SpreadsheetApp.getActiveSpreadsheet();
    if (activeFallback) {
      _cachedSpreadsheet = activeFallback;
      _cachedSpreadsheetEmail = activeEmail;
      return activeFallback;
    }
    throw new Error(
      'La base de datos institucional aún no ha sido inicializada por Jefatura (' + CONFIG.BOOTSTRAP_ADMIN_EMAIL + '). ' +
      'Inicia sesión primero con la cuenta principal de administración.'
    );
  }

  // Flujo protegido para Jefatura Inicial (hceumc@gmail.com): intenta abrir la hoja principal y recupera automáticamente si fue reemplazada o quedó sin pestañas.
  let currentSs = null;
  let needsRecoveryScan = props.getProperty('HCE_RECOVERY_CHECKED_V2') !== 'done';
  const adminTryIds = [];
  if (ownerId) adminTryIds.push(ownerId);
  if (savedId && savedId !== ownerId) adminTryIds.push(savedId);

  for (let i = 0; i < adminTryIds.length; i++) {
    try {
      currentSs = SpreadsheetApp.openById(adminTryIds[i]);
      break;
    } catch (e) {
      needsRecoveryScan = true;
    }
  }

  if (currentSs) {
    const bedSheetChk = currentSs.getSheetByName(TABS.BEDS);
    const patSheetChk = currentSs.getSheetByName(TABS.PATIENTS);
    if (!bedSheetChk || !patSheetChk) {
      needsRecoveryScan = true;
    }
  } else {
    needsRecoveryScan = true;
  }

  if (needsRecoveryScan) {
    const recovered = recoverBestDatabaseSpreadsheetForOwner_(ownerId || savedId);
    if (recovered && recovered.ss) {
      const recoveredId = recovered.id;
      const changed = recoveredId !== savedId || recoveredId !== ownerId;
      props.setProperty('HCE_OWNER_SPREADSHEET_ID', recoveredId);
      props.setProperty('HCE_UTI_SPREADSHEET_ID', recoveredId);
      props.setProperty('HCE_RECOVERY_CHECKED_V2', 'done');
      recordBackupSpreadsheetId_(recoveredId);
      if (changed) {
        traceLog_('getSpreadsheet_.recoveredOriginalSheet', {
          recoveredId: recoveredId,
          previousSavedId: savedId,
          score: recovered.score,
          cfgRows: recovered.cfgRows,
          auditRows: recovered.auditRows,
        });
        invalidateCache_();
      }
      _cachedSpreadsheet = recovered.ss;
      _cachedSpreadsheetEmail = activeEmail;
      return recovered.ss;
    }
  }

  if (currentSs) {
    const curId = currentSs.getId();
    if (ownerId !== curId) props.setProperty('HCE_OWNER_SPREADSHEET_ID', curId);
    if (savedId !== curId) props.setProperty('HCE_UTI_SPREADSHEET_ID', curId);
    props.setProperty('HCE_RECOVERY_CHECKED_V2', 'done');
    recordBackupSpreadsheetId_(curId);
    _cachedSpreadsheet = currentSs;
    _cachedSpreadsheetEmail = activeEmail;
    return currentSs;
  }

  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    const actId = active.getId();
    props.setProperty('HCE_OWNER_SPREADSHEET_ID', actId);
    props.setProperty('HCE_UTI_SPREADSHEET_ID', actId);
    props.setProperty('HCE_RECOVERY_CHECKED_V2', 'done');
    recordBackupSpreadsheetId_(actId);
    _cachedSpreadsheet = active;
    _cachedSpreadsheetEmail = activeEmail;
    return active;
  }

  const created = SpreadsheetApp.create('HCE_UTI_Base_Datos');
  const createdId = created.getId();
  props.setProperty('HCE_OWNER_SPREADSHEET_ID', createdId);
  props.setProperty('HCE_UTI_SPREADSHEET_ID', createdId);
  props.setProperty('HCE_RECOVERY_CHECKED_V2', 'done');
  recordBackupSpreadsheetId_(createdId);
  _cachedSpreadsheet = created;
  _cachedSpreadsheetEmail = activeEmail;
  return created;
}

function ensureDatabaseReady_(forceVerify) {
  const ss = getSpreadsheet_();
  const ssId = ss.getId();
  const cache = CacheService.getScriptCache();
  const schemaCacheKey = 'hce_schema_ok_v8_' + ssId;

  if (!forceVerify) {
    const quickLegacyCfg = ss.getSheetByName(LEGACY_CONFIG_TAB_NAME_);
    const quickBeds = ss.getSheetByName(TABS.BEDS);
    const quickPat = ss.getSheetByName(TABS.PATIENTS);
    const quickStaff = ss.getSheetByName(TABS.STAFF);
    const quickAccess = ss.getSheetByName(TABS.ACCESS_LOG);
    const quickNorm = ss.getSheetByName(TABS.NORMATIVA_DOCS);
    if (!quickLegacyCfg && quickBeds && quickPat && quickStaff && quickAccess && quickNorm && cache.get(schemaCacheKey) === '1') {
      return ss;
    }
  }

  const props = PropertiesService.getScriptProperties();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const ssLocked = getSpreadsheet_();

    const schemas = [
      {
        name: TABS.STAFF,
        headers: [
          'email', 'displayName', 'role', 'specialty', 'phone',
          'canAccessClinicalHistory', 'canEditMedicalOrders',
          'canEditNursingFlowsheet', 'canBroadcastUrgentAlerts',
          'canManageCalendarShifts', 'authSource', 'updatedAt',
          'customAllowedSections',
        ],
        rows: [
          [
            CONFIG.BOOTSTRAP_ADMIN_EMAIL, 'Jefatura Médica', 'admin',
            'Medicina Crítica', '+58 414 789 4410',
            true, true, true, true, true, 'Bootstrap Admin', new Date().toISOString(), '',
          ],
        ],
      },
      {
        name: TABS.BEDS,
        headers: [
          'id', 'bedNumber', 'code', 'area', 'status', 'patientId', 'patientName',
          'severity', 'ventilated', 'isolation', 'attendingDoctor', 'assignedNurse', 'updatedAt',
        ],
        rows: [
          ['UTI-01', 1, 'UTI-01', 'Polivalente', 'occupied', 'pat_01', 'Carlos Eduardo Marcano', 'Vigilancia', false, false, 'Dr. Alejandro Vargas', 'Lcda. María Flores', new Date().toISOString()],
          ['UTI-02', 2, 'UTI-02', 'Polivalente', 'occupied', 'pat_02', 'Carmen Teresa Salazar', 'Crítico', true, false, 'Dr. Alejandro Vargas', 'Lcda. María Flores', new Date().toISOString()],
          ['UTI-03', 3, 'UTI-03', 'Pediátrica', 'occupied', 'pat_03', 'Mateo Alejandro Velásquez', 'Estable', false, false, 'Dra. Sofía Mendoza', 'Lcdo. Luis Rodríguez', new Date().toISOString()],
          ['UTI-04', 4, 'UTI-04', 'Coronaria', 'occupied', 'pat_04', 'Yolanda del Valle Rivas', 'Vigilancia', true, false, 'Dra. Sofía Mendoza', 'Lcdo. Luis Rodríguez', new Date().toISOString()],
          ['UTI-05', 5, 'UTI-05', 'Neonatal', 'occupied', 'pat_05', 'RN Sofía Valentina Guerra', 'Vigilancia', false, false, 'Dr. Alejandro Vargas', 'Lcda. Carmen Díaz', new Date().toISOString()],
          ['UTI-06', 6, 'UTI-06', 'Polivalente', 'available', '', '', 'Disponible', false, false, '', 'Lcda. Carmen Díaz', new Date().toISOString()],
          ['UTI-07', 7, 'UTI-07', 'Aislamiento', 'occupied', 'pat_07', 'Milagros Josefina Acosta', 'Crítico', true, true, 'Dra. Sofía Mendoza', 'Lcda. María Flores', new Date().toISOString()],
          ['UTI-08', 8, 'UTI-08', 'Coronaria', 'occupied', 'pat_08', 'Héctor Ramón Patiño', 'Estable', false, false, 'Dr. Alejandro Vargas', 'Lcdo. Luis Rodríguez', new Date().toISOString()],
          ['UTI-09', 9, 'UTI-09', 'Polivalente', 'cleaning', '', '', 'Disponible', false, false, '', 'Lcda. Carmen Díaz', new Date().toISOString()],
          ['UTI-10', 10, 'UTI-10', 'Aislamiento', 'available', '', '', 'Disponible', false, true, '', 'Lcda. María Flores', new Date().toISOString()],
        ],
      },
      {
        name: TABS.PATIENTS,
        headers: PATIENTS_HEADERS_.slice(),
        rows: [
          ['pat_01', 'UTI-01', 'Carlos Eduardo Marcano', 'V-11.428.910', 'HC-2026-0101', '', 64, '', '', '', '', 'Adulto', false, 'M', 'O+', 'Postoperatorio inmediato de revascularización miocárdica + HTA', 'Cardiovascular / Postoperatorio', 'Vigilancia', 'Cuidados Intermedios', 14, 4, 9, '', false, false, false, '', 'Quirófano', 'Dipirona', true, '', '', 'Dr. Alejandro Vargas', JSON.stringify([{ name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
          ['pat_02', 'UTI-02', 'Carmen Teresa Salazar', 'V-13.892.341', 'HC-2026-0102', '', 71, '', '', '', '', 'Adulto', false, 'F', 'A+', 'Choque séptico de foco pulmonar + SDRA moderado', 'Séptico / Infeccioso', 'Crítico', 'Cuidados Intensivos', 26, 11, 48, '', true, true, false, '', 'Emergencia', 'Penicilinas', true, '', '', 'Dr. Alejandro Vargas, Dr. Ricardo Quintero', JSON.stringify([{ name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }, { name: 'Dr. Ricardo Quintero', role: 'Cardiología Intervencionista', specialty: 'Cardiología', phone: '+58 414 877 6204', email: 'rquintero@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
          ['pat_03', 'UTI-03', 'Mateo Alejandro Velásquez', 'H-09.812.004', 'HC-2026-0103', '', 8, 0, '', false, '', 'Pediátrico', false, 'M', 'B+', 'Crisis asmática severa en destete de soporte ventilatorio no invasivo', 'Respiratorio', 'Estable', 'Cuidados Intermedios', '', '', '', 12, false, false, false, '', 'Emergencia', 'Ninguna conocida', true, '', '', 'Dra. Sofía Mendoza', JSON.stringify([{ name: 'Dra. Sofía Mendoza', role: 'Intensivistas · Médico Adjunto', specialty: 'Terapia Intensiva', phone: '+58 424 812 9045', email: 'smendoza@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
          ['pat_04', 'UTI-04', 'Yolanda del Valle Rivas', 'V-10.344.219', 'HC-2026-0104', '', 67, '', '', '', '', 'Adulto', false, 'F', 'O-', 'Edema agudo de pulmón cardiogénico + Fibrilación auricular', 'Cardiovascular', 'Vigilancia', 'Cuidados Coronarios', 18, 6, 22, '', true, false, false, '', 'Hospitalización', 'Sulfamidas', true, '', '', 'Dra. Sofía Mendoza', JSON.stringify([{ name: 'Dra. Sofía Mendoza', role: 'Intensivistas · Médico Adjunto', specialty: 'Terapia Intensiva', phone: '+58 424 812 9045', email: 'smendoza@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
          ['pat_05', 'UTI-05', 'RN Sofía Valentina Guerra', 'RN-2026-005', 'HC-2026-0105', '', 0, 1, 5, true, 34, 'Neonato', false, 'F', 'A-', 'Prematuro 34 sem (35d cronológicos / edad corregida -7d) en monitorización', 'Respiratorio', 'Vigilancia', 'Cuidados Intermedios', '', '', '', 14, false, false, false, '', 'Trauma Shock', 'Ninguna conocida', true, '', '', 'Dr. Alejandro Vargas', JSON.stringify([{ name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
          ['pat_07', 'UTI-07', 'Milagros Josefina Acosta', 'V-12.665.308', 'HC-2026-0107', '', 61, '', '', '', '', 'Adulto', false, 'F', 'O+', 'Neumonía nosocomial por K. pneumoniae BLEE + Insuficiencia respiratoria', 'Respiratorio', 'Crítico', 'Cuidados Intensivos', 28, 12, 52, '', true, true, true, 'Infectocontagioso', 'Hospitalización', 'AINEs', true, '', '', 'Dra. Sofía Mendoza', JSON.stringify([{ name: 'Dra. Sofía Mendoza', role: 'Intensivistas · Médico Adjunto', specialty: 'Terapia Intensiva', phone: '+58 424 812 9045', email: 'smendoza@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
          ['pat_08', 'UTI-08', 'Héctor Ramón Patiño', 'V-8.441.520', 'HC-2026-0108', '', 69, '', '', '', '', 'Adulto', false, 'M', 'AB+', 'Bloqueo AV completo con marcapasos transitorio estable', 'Cardiovascular', 'Estable', 'Cuidados Coronarios', 11, 3, 8, '', false, false, false, '', 'Emergencia', 'Ninguna conocida', true, '', '', 'Dr. Alejandro Vargas', JSON.stringify([{ name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }]), 'active', new Date().toISOString(), '', '', '', '', '', '', '', ''],
        ],
      },
      {
        name: TABS.FLOWSHEETS,
        headers: [
          'id', 'patientId', 'hr', 'sbp', 'dbp', 'map', 'spo2', 'rr', 'temp',
          'fio2', 'peep', 'urineOutputMl', 'fluidBalanceMl', 'lactate', 'ph',
          'vasopressors', 'nursingNote', 'recordedByName', 'createdAt',
        ],
        rows: [
          ['flow_01', 'pat_02', 118, 88, 52, 64, 91, 24, 38.4, 65, 12, 35, 420, 3.4, 7.29, 'Norepinefrina 0.28 mcg/kg/min', 'Aspiración de secreciones purulentas moderadas; cabecera a 35 grados.', 'Lcda. María Flores', new Date().toISOString()],
        ],
      },
      {
        name: TABS.RECORDS,
        headers: [
          'id', 'patientId', 'entryType', 'title', 'subjective', 'objective',
          'assessment', 'plan', 'authorName', 'authorRole', 'createdAt',
        ],
        rows: [
          [
            'rec_01', 'pat_02', 'historia_ingreso', 'Historia Clínica de Ingreso',
            'Paciente femenina de 71 años referida desde Emergencia por disnea progresiva e hipotensión.',
            'Intubada bajo VCV (Vt 6 ml/kg, PEEP 12, FiO2 65%). Crepitantes bibasales. PAM 64 mmHg con norepinefrina.',
            'Choque séptico de foco pulmonar con SDRA moderado. APACHE II 26 pts, SOFA 11 pts.',
            '1. Meropenem + Vancomicina. 2. Norepinefrina para PAM >= 65 mmHg. 3. Control gasométrico en 2h.',
            'Dr. Alejandro Vargas', 'doctor', new Date().toISOString(),
          ],
        ],
      },
      {
        name: TABS.MESSAGES,
        headers: ['id', 'channelId', 'patientName', 'senderEmail', 'senderName', 'senderRole', 'body', 'priority', 'createdAt', 'messageType', 'audioUrl', 'durationSec'],
        rows: [
          ['msg_1', 'general', 'Canal General del Área', CONFIG.BOOTSTRAP_ADMIN_EMAIL, 'Jefatura Médica', 'admin', 'Entrega de guardia completada. Camas 02 y 07 bajo soporte ventilatorio invasivo.', 'normal', new Date().toISOString(), 'text', '', ''],
          ['msg_2', 'pat_02', 'Carmen Teresa Salazar (UTI-02)', CONFIG.BOOTSTRAP_ADMIN_EMAIL, 'Jefatura Médica', 'admin', 'Titular norepinefrina para meta de PAM >= 65 mmHg y reevaluar gasometría en 2h.', 'urgent', new Date().toISOString(), 'text', '', ''],
        ],
      },
      {
        name: TABS.ALERTS,
        headers: ['id', 'alertType', 'bedCode', 'patientName', 'message', 'severity', 'status', 'createdByName', 'acknowledgedByName', 'createdAt'],
        rows: [
          ['alert_1', 'Desaturación / Ajuste Ventilatorio', 'UTI-07', 'Milagros Josefina Acosta', 'SpO2 89% con FiO2 75%. Evaluar reclutamiento alveolar.', 'high', 'active', 'Dra. Sofía Mendoza', '', new Date().toISOString()],
        ],
      },
      {
        name: TABS.TELEMETRY,
        headers: ['bedCode', 'hr', 'sbp', 'dbp', 'map', 'spo2', 'rr', 'temp', 'fio2', 'peep', 'rhythm', 'updatedAt'],
        rows: [],
      },
      {
        name: TABS.INTERNAL_PHONES,
        headers: ['id', 'area', 'extension', 'phone', 'contactName', 'location', 'notes', 'updatedAt'],
        rows: [
          ['int_1', 'Central Telefónica / Recepción', '1000', '0295-260-1000', 'Operadora de Turno', 'Planta Baja · Hall Principal', 'Atención 24 horas y transferencias', new Date().toISOString()],
          ['int_2', 'Estación de Enfermería del Área', '2101', '0295-260-2101', 'Supervisión de Guardia', 'Piso 2 · Control Central', 'Línea prioritaria de cubículos', new Date().toISOString()],
          ['int_3', 'Emergencia y Triaje', '1110', '0295-260-1110', 'Médico Coordinador Emergencia', 'Planta Baja · Ala Norte', 'Código rojo / traslados inmediatos', new Date().toISOString()],
          ['int_4', 'Laboratorio Clínico', '1320', '0295-260-1320', 'Bioanálisis de Guardia', 'Piso 1 · Laboratorio', 'Gasometrías, hematología y cultivos STAT', new Date().toISOString()],
          ['int_5', 'Imagenología / Rayos X y TAC', '1410', '0295-260-1410', 'Técnico Radiólogo', 'Planta Baja · Imagenología', 'Portátil de Rx y tomografía urgente', new Date().toISOString()],
          ['int_6', 'Banco de Sangre', '1355', '0295-260-1355', 'Hemoterapia', 'Piso 1 · Ala Este', 'Pruebas cruzadas y hemoderivados', new Date().toISOString()],
          ['int_7', 'Farmacia Interna', '1280', '0295-260-1280', 'Farmacéutico de Turno', 'Piso 1 · Suministros', 'Unidosis y reposición de carros', new Date().toISOString()],
          ['int_8', 'Quirófano Central', '2200', '0295-260-2200', 'Coordinación Quirúrgica', 'Piso 2 · Área Quirúrgica', 'Recepción postoperatoria', new Date().toISOString()],
        ],
      },
      {
        name: TABS.FINANCIAL,
        headers: [
          'id', 'doctorEmail', 'doctorName', 'period', 'concept', 'patientRef', 'bedCode',
          'grossAmount', 'retentionPct', 'retentionAmount', 'netAmount', 'currency',
          'status', 'paymentDate', 'notes', 'createdAt',
        ],
        rows: [
          ['fin_1', CONFIG.BOOTSTRAP_ADMIN_EMAIL, 'Jefatura Médica', '2026-11', 'Honorarios por Coordinación y Guardias Clínicas', 'Carlos Eduardo Marcano (HC-2026-0101)', 'UTI-01', 1250, 10, 125, 1125, 'USD', 'Pagado', '2026-11-20', 'Liquidación quincenal aprobada', new Date().toISOString()],
          ['fin_2', CONFIG.BOOTSTRAP_ADMIN_EMAIL, 'Jefatura Médica', '2026-11', 'Procedimientos Invasivos e Interconsultas', 'Carmen Teresa Salazar (HC-2026-0102)', 'UTI-02', 840, 10, 84, 756, 'USD', 'Pendiente', '', 'Corte administrativo vigente', new Date().toISOString()],
          ['fin_3', 'avargas@hce.com.ve', 'Dr. Alejandro Vargas', '2026-11', 'Guardia Intensivista y Evoluciones Diarias', 'Carlos Eduardo Marcano (HC-2026-0101)', 'UTI-01', 960, 10, 96, 864, 'USD', 'Pagado', '2026-11-18', 'Transferencia confirmada', new Date().toISOString()],
          ['fin_4', 'avargas@hce.com.ve', 'Dr. Alejandro Vargas', '2026-11', 'Atención Paciente Crítico Ventilado', 'Carmen Teresa Salazar (HC-2026-0102)', 'UTI-02', 780, 10, 78, 702, 'USD', 'En Proceso', '', 'En revisión de seguros', new Date().toISOString()],
          ['fin_5', 'smendoza@hce.com.ve', 'Dra. Sofía Mendoza', '2026-11', 'Guardia Adjunta y Soporte Ventilatorio', 'Milagros Josefina Acosta (HC-2026-0107)', 'UTI-07', 1100, 10, 110, 990, 'USD', 'Pendiente', '', 'Pendiente por cierre de mes', new Date().toISOString()],
        ],
      },
      {
        name: TABS.AUDIT,
        headers: ['id', 'action', 'target', 'details', 'actorEmail', 'createdAt'],
        rows: [],
      },
      {
        name: TABS.ACCESS_LOG,
        headers: [
          'id', 'userEmail', 'displayName', 'userRole', 'connectedAt',
          'lastSeenAt', 'durationSec', 'durationLabel', 'changesCount',
          'changeTypes', 'changesSummary', 'dateYmd', 'sessionStatus',
        ],
        rows: [],
      },
      {
        name: TABS.NORMATIVA_DOCS,
        headers: [
          'id', 'title', 'category', 'audience', 'summary', 'keywords',
          'sourceFileName', 'htmlContent', 'createdByEmail', 'createdByName',
          'createdAt', 'status',
        ],
        rows: [],
      },
      {
        name: TABS.VERIFY_CHALLENGES,
        headers: [
          'challengeId', 'email', 'code', 'deviceInfo', 'networkLabel',
          'status', 'attempts', 'createdAt', 'expiresAt', 'respondedAt',
        ],
        rows: [],
      },
      {
        name: TABS.MOBILE_SYNC,
        headers: ['key', 'valueJson', 'updatedAt'],
        rows: [],
      },
    ];

    schemas.forEach(function (schema) {
      let sheet = ssLocked.getSheetByName(schema.name);
      if (!sheet) {
        sheet = ssLocked.insertSheet(schema.name);
      }
      if (sheet.getLastRow() === 0) {
        sheet.appendRow(schema.headers);
        if (schema.rows.length > 0) {
          sheet.getRange(2, 1, schema.rows.length, schema.headers.length).setValues(schema.rows);
        }
      }
    });

    // 1) Migrar hoja Config -> JSON encriptado y eliminar la pestaña Config de Google Sheets
    try {
      migrateLegacyConfigSheetToEncryptedJson_(ssLocked);
    } catch (cfgMigErr) {
      traceLog_('ensureDatabaseReady_.configEncryptErr', { message: String(cfgMigErr && cfgMigErr.message || cfgMigErr) });
    }

    // 2) Reparar/reorganizar hoja Patients (desplazamientos históricos, birthDate, edades exactas y EG solo pediátrico)
    try {
      repairPatientsSheet_(ssLocked);
    } catch (patMigErr) {
      traceLog_('ensureDatabaseReady_.patientsRepairErr', { message: String(patMigErr && patMigErr.message || patMigErr) });
    }

    // 3) Asegurar columna sessionStatus en Access_Logs y customAllowedSections en Staff_Users
    try {
      const accSheet = ssLocked.getSheetByName(TABS.ACCESS_LOG);
      if (accSheet && accSheet.getLastRow() >= 1) {
        const accLastCol = accSheet.getLastColumn();
        const accHeaders = accLastCol > 0 ? accSheet.getRange(1, 1, 1, accLastCol).getValues()[0] : [];
        if (accHeaders.indexOf('sessionStatus') === -1) {
          accSheet.getRange(1, accSheet.getLastColumn() + 1).setValue('sessionStatus');
        }
      }
      const staffMigSheet = ssLocked.getSheetByName(TABS.STAFF);
      if (staffMigSheet && staffMigSheet.getLastRow() >= 1) {
        const stLastCol = staffMigSheet.getLastColumn();
        const stHeaders = stLastCol > 0 ? staffMigSheet.getRange(1, 1, 1, stLastCol).getValues()[0] : [];
        if (stHeaders.indexOf('customAllowedSections') === -1) {
          staffMigSheet.getRange(1, staffMigSheet.getLastColumn() + 1).setValue('customAllowedSections');
        }
      }
    } catch (migErr) {}

    const defaultSheet = ssLocked.getSheetByName('Hoja 1') || ssLocked.getSheetByName('Sheet1');
    if (defaultSheet && ssLocked.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
      ssLocked.deleteSheet(defaultSheet);
    }

    SpreadsheetApp.flush();
    try {
      cache.put(schemaCacheKey, '1', 60);
    } catch (e) {}

    props.setProperty('HCE_UTI_SCHEMA_V1', 'ready');
    props.setProperty('HCE_PORTAL_SCHEMA_V2', 'ready');
    props.setProperty('HCE_PORTAL_SCHEMA_V3', 'ready');
    props.setProperty('HCE_PORTAL_SCHEMA_V4', 'ready');
    props.setProperty('HCE_PORTAL_SCHEMA_V5', 'ready');
    return ssLocked;
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// AUTORIZACIÓN CON GOOGLE GROUPS / CORREOS + SECCIONES + GOOGLE SHEETS RBAC
// ============================================================================

const MENU_SECTIONS = [
  { key: 'ocupacion', label: 'Pacientes y Ocupación' },
  { key: 'estadisticas', label: 'Estadísticas' },
  { key: 'guardias', label: 'Roles de Guardia' },
  { key: 'directorio', label: 'Directorio Médico' },
  { key: 'directorio_interno', label: 'Directorio Interno' },
  { key: 'clinico', label: 'Acceso Clínico y Telemetría' },
  { key: 'chat', label: 'Chat y Alertas' },
  { key: 'normativa', label: 'Normativa y Reglamentos' },
  { key: 'financiero', label: 'Estado Financiero' },
  { key: 'admin', label: 'Configuración y RBAC' },
];

const VALID_SECTION_KEYS = MENU_SECTIONS.map(function (s) { return s.key; });

function sanitizeHexColor_(val, fallback) {
  const clean = String(val || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : fallback;
}

const DEFAULT_TELEMETRY_VIEWER_URL = 'https://script.google.com/macros/s/AKfycbyuvcwYRFo-cV9dqm6VlBkuUo-HO2171qfEJnNOoMTXgKrrythJwz6jRVRNDNPq1Zo5/exec';
const DEFAULT_TELEMETRY_ROT_SEC = 30;

function sanitizeHttpUrl_(val, fallback) {
  const clean = String(val || '').trim();
  if (!clean) return fallback;
  return /^https?:\/\/[^\s"'<>]+$/i.test(clean) ? clean : fallback;
}

function extractDriveFileId_(rawInput) {
  const txt = String(rawInput || '').trim();
  if (!txt) return '';
  const m1 = txt.match(/\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m1 && m1[1]) return m1[1];
  const m2 = txt.match(/\/projects\/([a-zA-Z0-9_-]{10,})/);
  if (m2 && m2[1]) return m2[1];
  const m3 = txt.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (m3 && m3[1]) return m3[1];
  const clean = txt.replace(/[^a-zA-Z0-9_-]/g, '');
  return clean.length >= 10 ? clean : '';
}

function clampTelemetryRotSec_(val, fallback) {
  const fb = typeof fallback === 'number' ? fallback : DEFAULT_TELEMETRY_ROT_SEC;
  if (val === '' || val === null || val === undefined) return fb;
  const n = Number(val);
  if (isNaN(n)) return fb;
  return Math.max(5, Math.min(300, Math.round(n)));
}

function getDefaultTelemetryConfig_() {
  return {
    telemetryUrl: DEFAULT_TELEMETRY_VIEWER_URL,
    telemetryScriptId: '',
    telemetrySheetId: '',
    defaultRotSec: DEFAULT_TELEMETRY_ROT_SEC,
  };
}

function normalizeTelemetryConfig_(raw) {
  const def = getDefaultTelemetryConfig_();
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    telemetryUrl: sanitizeHttpUrl_(src.telemetryUrl, def.telemetryUrl),
    telemetryScriptId: extractDriveFileId_(src.telemetryScriptId != null ? src.telemetryScriptId : def.telemetryScriptId),
    telemetrySheetId: extractDriveFileId_(src.telemetrySheetId != null ? src.telemetrySheetId : def.telemetrySheetId),
    defaultRotSec: clampTelemetryRotSec_(src.defaultRotSec, def.defaultRotSec),
  };
}

function getTelemetryConfig_() {
  const map = readConfigMap_();
  if (map.TELEMETRY_CONFIG_JSON) {
    try {
      return normalizeTelemetryConfig_(JSON.parse(String(map.TELEMETRY_CONFIG_JSON)));
    } catch (e) {}
  }
  return getDefaultTelemetryConfig_();
}

function buildTelemetryViewerUrl_(baseUrl, modeInput, bedInput, rotInput) {
  let rawBase = sanitizeHttpUrl_(baseUrl, DEFAULT_TELEMETRY_VIEWER_URL);
  let hashPart = '';
  const hashIdx = rawBase.indexOf('#');
  if (hashIdx !== -1) {
    hashPart = rawBase.slice(hashIdx);
    rawBase = rawBase.slice(0, hashIdx);
  }
  const existingQuery = [];
  const qIdx = rawBase.indexOf('?');
  const cleanBase = qIdx !== -1 ? rawBase.slice(0, qIdx) : rawBase;
  if (qIdx !== -1) {
    const qStr = rawBase.slice(qIdx + 1);
    if (qStr) {
      qStr.split('&').forEach(function (pair) {
        if (!pair) return;
        const eqIdx = pair.indexOf('=');
        const k = (eqIdx !== -1 ? pair.slice(0, eqIdx) : pair).toLowerCase();
        if (k === 'mode' || k === 'modo' || k === 'view' || k === 'vista' || k === 'bed' || k === 'cama' || k === 'cubicle' || k === 'cubiculo' || k === 'rot' || k === 'wall') {
          return;
        }
        existingQuery.push(pair);
      });
    }
  }

  const reqBed = String(bedInput || '').trim();
  const rawMode = String(modeInput || '').trim().toLowerCase();
  let finalMode = 'central';
  if (rawMode === 'visor' || rawMode === 'wall') {
    finalMode = 'visor';
  } else if (rawMode === 'visor_por_cama' || (reqBed && rawMode !== 'central')) {
    finalMode = reqBed ? 'visor_por_cama' : 'central';
  } else {
    finalMode = 'central';
  }

  const params = existingQuery.slice();
  params.push('mode=' + encodeURIComponent(finalMode));
  if (finalMode === 'visor_por_cama') {
    params.push('bed=' + encodeURIComponent(reqBed));
  } else if (finalMode === 'visor' && rotInput !== undefined && rotInput !== null && rotInput !== '') {
    const rSec = clampTelemetryRotSec_(rotInput, DEFAULT_TELEMETRY_ROT_SEC);
    if (rSec !== DEFAULT_TELEMETRY_ROT_SEC) {
      params.push('rot=' + encodeURIComponent(String(rSec)));
    }
  }
  return cleanBase + '?' + params.join('&') + hashPart;
}

function getDefaultGlobalCenterBranding_() {
  return {
    centerName: 'Hospital de Clínicas del Este',
    locationLabel: 'Av. La Auyama, Los Robles · Porlamar',
    logoUrl: 'https://hce.com.ve/wp-content/uploads/2026/04/IMG_1890.jpg',
    colors: {
      primary: '#0B2D52',
      primaryDark: '#071F3A',
      accent: '#0D9488',
      stripe1: '#E11D2E',
      stripe2: '#091D3E',
    },
  };
}

function normalizeGlobalCenterBranding_(raw) {
  const def = getDefaultGlobalCenterBranding_();
  const src = raw && typeof raw === 'object' ? raw : {};
  const srcColors = src.colors && typeof src.colors === 'object' ? src.colors : {};
  return {
    centerName: String(src.centerName != null ? src.centerName : def.centerName).trim().slice(0, 120) || def.centerName,
    locationLabel: String(src.locationLabel != null ? src.locationLabel : def.locationLabel).trim().slice(0, 140) || def.locationLabel,
    logoUrl: String(src.logoUrl != null ? src.logoUrl : def.logoUrl).trim() || def.logoUrl,
    colors: {
      primary: sanitizeHexColor_(srcColors.primary, def.colors.primary),
      primaryDark: sanitizeHexColor_(srcColors.primaryDark, def.colors.primaryDark),
      accent: sanitizeHexColor_(srcColors.accent, def.colors.accent),
      stripe1: sanitizeHexColor_(srcColors.stripe1, def.colors.stripe1),
      stripe2: sanitizeHexColor_(srcColors.stripe2, def.colors.stripe2),
    },
  };
}

function getDefaultBranding_() {
  const globalDef = getDefaultGlobalCenterBranding_();
  return {
    useGlobalBranding: true,
    centerName: globalDef.centerName,
    areaName: 'Unidad de Terapia Intensiva',
    locationLabel: globalDef.locationLabel,
    logoUrl: globalDef.logoUrl,
    carouselImages: [
      'https://hce.com.ve/wp-content/uploads/2026/04/UTI-I--1024x682.png',
      'https://hce.com.ve/wp-content/uploads/2026/04/UTI-II--1024x682.png',
      'https://hce.com.ve/wp-content/uploads/2026/04/UTI-III-1024x682.png',
    ],
    driveFolderId: '',
    driveFolderName: 'Portal_Clinico_Imagenes',
    driveFolderUrl: '',
    colors: Object.assign({}, globalDef.colors),
  };
}

function normalizeBranding_(raw) {
  const def = getDefaultBranding_();
  const src = raw && typeof raw === 'object' ? raw : {};
  const srcColors = src.colors && typeof src.colors === 'object' ? src.colors : {};
  const slides = Array.isArray(src.carouselImages)
    ? src.carouselImages.map(function (u) { return String(u || '').trim(); }).filter(Boolean).slice(0, 8)
    : [];
  const useGlobal = src.useGlobalBranding === undefined ? true : toBool_(src.useGlobalBranding);
  return {
    useGlobalBranding: useGlobal,
    centerName: String(src.centerName != null ? src.centerName : def.centerName).trim().slice(0, 120) || def.centerName,
    areaName: String(src.areaName != null ? src.areaName : def.areaName).trim().slice(0, 120) || def.areaName,
    locationLabel: String(src.locationLabel != null ? src.locationLabel : def.locationLabel).trim().slice(0, 140) || def.locationLabel,
    logoUrl: String(src.logoUrl != null ? src.logoUrl : def.logoUrl).trim() || def.logoUrl,
    carouselImages: slides.length > 0 ? slides : def.carouselImages.slice(),
    driveFolderId: String(src.driveFolderId || '').trim().slice(0, 120),
    driveFolderName: String(src.driveFolderName || def.driveFolderName).trim().slice(0, 100) || def.driveFolderName,
    driveFolderUrl: String(src.driveFolderUrl || '').trim().slice(0, 240),
    colors: {
      primary: sanitizeHexColor_(srcColors.primary, def.colors.primary),
      primaryDark: sanitizeHexColor_(srcColors.primaryDark, def.colors.primaryDark),
      accent: sanitizeHexColor_(srcColors.accent, def.colors.accent),
      stripe1: sanitizeHexColor_(srcColors.stripe1, def.colors.stripe1),
      stripe2: sanitizeHexColor_(srcColors.stripe2, def.colors.stripe2),
    },
  };
}

function getGlobalCenterBranding_(configMap) {
  const map = configMap || readConfigMap_();
  if (map.GLOBAL_CENTER_BRANDING_JSON) {
    try {
      return normalizeGlobalCenterBranding_(JSON.parse(String(map.GLOBAL_CENTER_BRANDING_JSON)));
    } catch (e) {}
  }
  try {
    const propVal = PropertiesService.getScriptProperties().getProperty('HCE_GLOBAL_CENTER_BRANDING_JSON');
    if (propVal) return normalizeGlobalCenterBranding_(JSON.parse(propVal));
  } catch (e) {}
  if (map.SITE_BRANDING_JSON) {
    try {
      return normalizeGlobalCenterBranding_(JSON.parse(String(map.SITE_BRANDING_JSON)));
    } catch (e) {}
  }
  return getDefaultGlobalCenterBranding_();
}

function getBrandingConfig_() {
  const map = readConfigMap_();
  const globalCenter = getGlobalCenterBranding_(map);
  let unitBrand = getDefaultBranding_();
  if (map.SITE_BRANDING_JSON) {
    try {
      unitBrand = normalizeBranding_(JSON.parse(String(map.SITE_BRANDING_JSON)));
    } catch (e) {}
  }
  if (unitBrand.useGlobalBranding) {
    return Object.assign({}, unitBrand, {
      useGlobalBranding: true,
      centerName: globalCenter.centerName,
      locationLabel: globalCenter.locationLabel,
      logoUrl: globalCenter.logoUrl,
      colors: Object.assign({}, globalCenter.colors),
    });
  }
  return unitBrand;
}

function getDefaultAreaLayout_() {
  return {
    floorLocation: 'Piso 2 · Torre Clínica',
    wings: [
      { id: 'wing_polivalente', name: 'Polivalente', floorNote: 'Piso 2 · Ala Central' },
      { id: 'wing_pediatrica', name: 'Pediátrica', floorNote: 'Piso 2 · Ala Pediátrica' },
      { id: 'wing_coronaria', name: 'Coronaria', floorNote: 'Piso 2 · Ala Cardiovascular' },
      { id: 'wing_neonatal', name: 'Neonatal', floorNote: 'Piso 2 · Ala Neonatal' },
      { id: 'wing_aislamiento', name: 'Aislamiento', floorNote: 'Piso 2 · Presión Negativa' },
    ],
  };
}

function normalizeAreaLayout_(raw, existingBeds) {
  const def = getDefaultAreaLayout_();
  const src = raw && typeof raw === 'object' ? raw : {};
  const floorLocation = String(src.floorLocation != null ? src.floorLocation : def.floorLocation).trim().slice(0, 120) || def.floorLocation;
  const rawWings = Array.isArray(src.wings) ? src.wings : [];
  const seenNames = {};
  const wings = [];
  rawWings.forEach(function (w, idx) {
    const name = String(typeof w === 'string' ? w : (w && w.name) || '').trim().slice(0, 80);
    if (!name || seenNames[name.toLowerCase()]) return;
    seenNames[name.toLowerCase()] = true;
    wings.push({
      id: (w && w.id) ? String(w.id).slice(0, 48) : ('wing_' + sanitizeSlugKey_(name, 'ala', idx)),
      name: name,
      floorNote: String((w && w.floorNote) || '').trim().slice(0, 100),
    });
  });
  if (wings.length === 0) {
    def.wings.forEach(function (dw) {
      seenNames[dw.name.toLowerCase()] = true;
      wings.push(Object.assign({}, dw));
    });
  }
  if (Array.isArray(existingBeds)) {
    existingBeds.forEach(function (b, idx) {
      const areaName = String((b && b.area) || '').trim();
      if (areaName && !seenNames[areaName.toLowerCase()]) {
        seenNames[areaName.toLowerCase()] = true;
        wings.push({
          id: 'wing_' + sanitizeSlugKey_(areaName, 'ala', wings.length + idx),
          name: areaName,
          floorNote: '',
        });
      }
    });
  }
  return {
    floorLocation: floorLocation,
    wings: wings,
  };
}

function getAreaLayout_(existingBeds) {
  const map = readConfigMap_();
  const beds = existingBeds || readTabObjects_(TABS.BEDS);
  if (map.AREA_LAYOUT_JSON) {
    try {
      return normalizeAreaLayout_(JSON.parse(String(map.AREA_LAYOUT_JSON)), beds);
    } catch (e) {}
  }
  return normalizeAreaLayout_(getDefaultAreaLayout_(), beds);
}

function getDefaultAgeConfig_() {
  // Corte oficial según Normativa Preliminar UTI HCE Versión 5 (2025): 16 años cumplidos
  return {
    neonatalChronologicalMaxDays: 28,
    pretermWeeksThreshold: 37,
    neonatalCorrectedMaxDays: 28,
    pediatricMaxYears: 15,
    pediatricMaxMonths: 11,
    adultMinYears: 16,
    adultMinMonths: 0,
  };
}

function normalizeAgeConfig_(raw) {
  const def = getDefaultAgeConfig_();
  const src = raw && typeof raw === 'object' ? raw : {};
  const clampInt = function (val, min, max, fb) {
    const n = Number(val);
    if (val === '' || val === null || val === undefined || isNaN(n)) return fb;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  const pedMaxYears = clampInt(src.pediatricMaxYears, 0, 25, def.pediatricMaxYears);
  let pedMaxMonths;
  if (src.pediatricMaxMonths !== '' && src.pediatricMaxMonths !== null && src.pediatricMaxMonths !== undefined && !isNaN(Number(src.pediatricMaxMonths))) {
    pedMaxMonths = clampInt(src.pediatricMaxMonths, 0, 11, def.pediatricMaxMonths);
  } else if (src.adultMinYears != null && Number(src.adultMinYears) > pedMaxYears) {
    pedMaxMonths = 11;
  } else {
    pedMaxMonths = def.pediatricMaxMonths;
  }
  const pedTotalMonths = pedMaxYears * 12 + pedMaxMonths;
  const adultTotalMonths = pedTotalMonths + 1;
  return {
    neonatalChronologicalMaxDays: clampInt(src.neonatalChronologicalMaxDays, 1, 180, def.neonatalChronologicalMaxDays),
    pretermWeeksThreshold: clampInt(src.pretermWeeksThreshold, 22, 40, def.pretermWeeksThreshold),
    neonatalCorrectedMaxDays: clampInt(src.neonatalCorrectedMaxDays, 1, 180, def.neonatalCorrectedMaxDays),
    pediatricMaxYears: pedMaxYears,
    pediatricMaxMonths: pedMaxMonths,
    adultMinYears: Math.floor(adultTotalMonths / 12),
    adultMinMonths: adultTotalMonths % 12,
  };
}

function getAgeConfig_() {
  const map = readConfigMap_();
  if (map.AGE_CONFIG_JSON) {
    try {
      return normalizeAgeConfig_(JSON.parse(String(map.AGE_CONFIG_JSON)));
    } catch (e) {}
  }
  return getDefaultAgeConfig_();
}

function sanitizeSlugKey_(text, fallbackPrefix, idx) {
  const base = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return base || (fallbackPrefix + '_' + (idx + 1));
}

function extractCleanEmail_(raw) {
  const txt = String(raw || '').trim().toLowerCase().replace(/[<>"'()]/g, ' ');
  const m = txt.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return m ? m[0] : '';
}

function normalizeEmailCanonical_(email) {
  const clean = extractCleanEmail_(email);
  if (!clean) return '';
  const parts = clean.split('@');
  if (parts.length !== 2) return clean;
  let local = parts[0];
  let domain = parts[1];
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') {
    const plusIdx = local.indexOf('+');
    if (plusIdx !== -1) local = local.slice(0, plusIdx);
    local = local.replace(/\./g, '');
  }
  return local + '@' + domain;
}

function emailsEquivalent_(a, b) {
  const ca = extractCleanEmail_(a);
  const cb = extractCleanEmail_(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  return normalizeEmailCanonical_(ca) === normalizeEmailCanonical_(cb);
}

function parseEntryEmails_(raw) {
  const seen = {};
  const out = [];
  String(raw || '')
    .split(/[\s,;]+/)
    .forEach(function (tok) {
      const clean = extractCleanEmail_(tok);
      if (clean && !seen[clean]) {
        seen[clean] = true;
        out.push(clean);
      }
    });
  return out;
}

function normalizeSectionList_(arr, fallbackArr) {
  if (!Array.isArray(arr)) return (fallbackArr || []).slice();
  const seen = {};
  const out = [];
  arr.forEach(function (k) {
    const clean = String(k || '').trim();
    if (VALID_SECTION_KEYS.indexOf(clean) !== -1 && !seen[clean]) {
      seen[clean] = true;
      out.push(clean);
    }
  });
  return out;
}

function getDefaultAccessGroups_(legacyMap) {
  const leg = legacyMap || {};
  return [
    {
      key: 'admin',
      name: 'Jefatura / Admin',
      baseRole: 'admin',
      entries: String(leg.GROUP_ADMIN != null ? leg.GROUP_ADMIN : (CONFIG.DEFAULT_GROUPS.admin || '')).trim().toLowerCase(),
      allowedSections: VALID_SECTION_KEYS.slice(),
    },
    {
      key: 'doctor',
      name: 'Médicos',
      baseRole: 'doctor',
      entries: String(leg.GROUP_DOCTOR != null ? leg.GROUP_DOCTOR : (CONFIG.DEFAULT_GROUPS.doctor || '')).trim().toLowerCase(),
      allowedSections: ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa', 'financiero'],
    },
    {
      key: 'nurse',
      name: 'Enfermería',
      baseRole: 'nurse',
      entries: String(leg.GROUP_NURSE != null ? leg.GROUP_NURSE : (CONFIG.DEFAULT_GROUPS.nurse || '')).trim().toLowerCase(),
      allowedSections: ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa'],
    },
  ];
}

function normalizeAccessGroupsArray_(rawList, legacyMap) {
  const defaults = getDefaultAccessGroups_(legacyMap);
  if (!Array.isArray(rawList) || rawList.length === 0) return defaults;
  const usedKeys = {};
  const out = [];
  rawList.forEach(function (item, idx) {
    if (!item) return;
    const name = String(item.name || item.label || '').trim().slice(0, 80) || ('Rubro ' + (idx + 1));
    let key = String(item.key || '').trim() || sanitizeSlugKey_(name, 'acceso', idx);
    if (usedKeys[key]) key = key + '_' + (idx + 1);
    usedKeys[key] = true;
    const rawBase = String(item.baseRole || '').trim().toLowerCase();
    const baseRole = ['admin', 'doctor', 'nurse', 'viewer'].indexOf(rawBase) !== -1
      ? rawBase
      : (key === 'admin' ? 'admin' : key === 'nurse' ? 'nurse' : 'doctor');
    const entries = parseEntryEmails_(item.entries != null ? item.entries : item.groupEmail).join(', ');
    const fallbackSecs = baseRole === 'admin'
      ? VALID_SECTION_KEYS.slice()
      : ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa'];
    const allowedSections = normalizeSectionList_(item.allowedSections, fallbackSecs);
    if (baseRole === 'admin' && allowedSections.indexOf('normativa') === -1) {
      allowedSections.push('normativa');
    }
    out.push({
      key: key,
      name: name,
      baseRole: baseRole,
      entries: entries,
      allowedSections: allowedSections,
    });
  });
  return out.length > 0 ? out : defaults;
}

function getAccessGroupsConfig_() {
  const map = readConfigMap_();
  if (map.ACCESS_GROUPS_JSON) {
    try {
      const parsed = JSON.parse(String(map.ACCESS_GROUPS_JSON));
      if (Array.isArray(parsed) && parsed.length > 0) {
        return normalizeAccessGroupsArray_(parsed, map);
      }
    } catch (e) {}
  }
  return getDefaultAccessGroups_(map);
}

function getGroupConfig_() {
  const list = getAccessGroupsConfig_();
  const findEntries = function (k) {
    const found = list.find(function (g) { return g.key === k || g.baseRole === k; });
    return found ? found.entries : '';
  };
  return {
    admin: findEntries('admin'),
    doctor: findEntries('doctor'),
    nurse: findEntries('nurse'),
  };
}

function getDefaultCalendarRoles_(legacyMap) {
  const leg = legacyMap || {};
  return [
    { key: 'intensivistas', label: 'Intensivistas', calendarId: String(leg.CAL_INTENSIVISTAS || '').trim(), shiftGroup: 'interno', assignedEntries: '' },
    { key: 'residentes', label: 'Residentes', calendarId: String(leg.CAL_RESIDENTES || '').trim(), shiftGroup: 'interno', assignedEntries: '' },
    { key: 'enfermeria', label: 'Personal de Enfermería', calendarId: String(leg.CAL_ENFERMERIA || '').trim(), shiftGroup: 'interno', assignedEntries: '' },
    { key: 'otras', label: 'Otras especialidades', calendarId: String(leg.CAL_OTRAS || '').trim(), shiftGroup: 'otros', assignedEntries: '' },
  ];
}

function normalizeCalendarRolesArray_(rawList, legacyMap) {
  if (!Array.isArray(rawList)) return getDefaultCalendarRoles_(legacyMap);
  const usedKeys = {};
  const out = [];
  rawList.forEach(function (item, idx) {
    if (!item) return;
    const label = String(item.label || item.name || '').trim().slice(0, 80);
    const rawCid = String(item.calendarId || item.id || '').trim();
    const calendarId = rawCid.toLowerCase() === 'primary' ? getMatrixOriginEmail_() : rawCid;
    if (!label && !calendarId) return;
    const finalLabel = label || ('Rubro ' + (idx + 1));
    let key = String(item.key || '').trim() || sanitizeSlugKey_(finalLabel, 'cal', idx);
    if (usedKeys[key]) key = key + '_' + (idx + 1);
    usedKeys[key] = true;
    const rawGroup = String(item.shiftGroup || '').trim().toLowerCase();
    const shiftGroup = (rawGroup === 'otros' || key === 'otras') ? 'otros' : 'interno';
    const assignedEntries = String(item.assignedEntries || '').trim().slice(0, 500);
    out.push({
      key: key,
      label: finalLabel,
      calendarId: calendarId,
      shiftGroup: shiftGroup,
      assignedEntries: assignedEntries,
    });
  });
  return out;
}

function getCalendarRolesConfig_() {
  const map = readConfigMap_();
  if (map.CALENDAR_ROLES_JSON) {
    try {
      const parsed = JSON.parse(String(map.CALENDAR_ROLES_JSON));
      if (Array.isArray(parsed)) {
        return normalizeCalendarRolesArray_(parsed, map);
      }
    } catch (e) {}
  }
  return getDefaultCalendarRoles_(map);
}

function getCalendarConfig_() {
  const roles = getCalendarRolesConfig_();
  const cfg = {};
  roles.forEach(function (r) {
    cfg[r.key] = r.calendarId || '';
  });
  return cfg;
}

function getMatrixGroupMembersMap_() {
  const saved = readChunkedConfigJson_('MATRIX_GROUP_MEMBERS_JSON');
  if (saved && saved.byGroup && typeof saved.byGroup === 'object') {
    return saved;
  }
  return { sourceAccount: getMatrixOriginEmail_(), syncedAt: '', byGroup: {} };
}

function collectGroupMembersRecursive_(grp, depth, seenGroups, outMap) {
  if (!grp || depth > 2) return;
  let gEmail = '';
  try { gEmail = String(grp.getEmail() || '').trim().toLowerCase(); } catch (e) {}
  if (gEmail && seenGroups[gEmail]) return;
  if (gEmail) seenGroups[gEmail] = true;

  try {
    const users = grp.getUsers() || [];
    for (let i = 0; i < users.length; i++) {
      const em = extractCleanEmail_(users[i] && users[i].getEmail ? users[i].getEmail() : '');
      if (em) outMap[normalizeEmailCanonical_(em)] = em;
    }
  } catch (e) {}

  try {
    const childGroups = grp.getGroups() || [];
    for (let j = 0; j < childGroups.length; j++) {
      collectGroupMembersRecursive_(childGroups[j], depth + 1, seenGroups, outMap);
    }
  } catch (e) {}
}

function syncMatrixGroupMembers_(accessGroupsInput) {
  const existing = getMatrixGroupMembersMap_();
  if (!isMatrixAccountSession_()) {
    return existing;
  }
  const accessGroups = Array.isArray(accessGroupsInput) ? accessGroupsInput : getAccessGroupsConfig_();
  const byGroup = {};
  const checked = {};

  accessGroups.forEach(function (grpCfg) {
    parseEntryEmails_(grpCfg && grpCfg.entries).forEach(function (addr) {
      const lower = String(addr || '').trim().toLowerCase();
      if (!lower || checked[lower]) return;
      checked[lower] = true;
      // Saltar cuentas personales Gmail individuales para evitar consultas innecesarias a GroupsApp
      if (/@(gmail|googlemail|hotmail|outlook|yahoo)\.com$/i.test(lower)) return;
      try {
        const gObj = GroupsApp.getGroupByEmail(lower);
        if (!gObj) return;
        const memberByCanon = {};
        collectGroupMembersRecursive_(gObj, 0, {}, memberByCanon);
        const members = Object.keys(memberByCanon).map(function (c) { return memberByCanon[c]; });
        if (members.length > 0) {
          byGroup[lower] = members;
        }
      } catch (e) {}
    });
  });

  const payload = {
    sourceAccount: getMatrixOriginEmail_(),
    syncedAt: new Date().toISOString(),
    byGroup: byGroup,
  };
  try {
    saveChunkedConfigJson_('MATRIX_GROUP_MEMBERS_JSON', payload);
  } catch (e) {}
  return payload;
}

function getUserGroupEmails_() {
  const emails = [];
  try {
    const groups = GroupsApp.getGroups();
    for (let i = 0; i < groups.length; i++) {
      emails.push(String(groups[i].getEmail() || '').toLowerCase());
    }
  } catch (e) {
    // Si el usuario aún no autorizó GroupsApp o no pertenece a grupos
  }
  return emails;
}

function isMemberOfGroup_(userEmail, userGroupList, targetGroupEmail, matrixGroupMembersMap) {
  if (!targetGroupEmail) return false;
  const targetLower = String(targetGroupEmail || '').trim().toLowerCase();
  const matrixMap = matrixGroupMembersMap || getMatrixGroupMembersMap_();
  const cachedMembers = matrixMap && matrixMap.byGroup ? matrixMap.byGroup[targetLower] : null;
  if (Array.isArray(cachedMembers)) {
    for (let i = 0; i < cachedMembers.length; i++) {
      if (emailsEquivalent_(cachedMembers[i], userEmail)) return true;
    }
  }
  if (userGroupList && userGroupList.indexOf(targetLower) !== -1) return true;
  try {
    const grp = GroupsApp.getGroupByEmail(targetLower);
    return grp.hasUser(userEmail);
  } catch (e) {
    return false;
  }
}

function getRbacVersion_() {
  const cache = CacheService.getScriptCache();
  let ver = cache.get('hce_uti_rbac_ver');
  if (!ver) {
    ver = PropertiesService.getScriptProperties().getProperty('HCE_UTI_RBAC_VER') || '1';
    cache.put('hce_uti_rbac_ver', ver, 600);
  }
  return ver;
}

function bumpRbacVersion_() {
  const ver = String(Date.now());
  PropertiesService.getScriptProperties().setProperty('HCE_UTI_RBAC_VER', ver);
  CacheService.getScriptCache().put('hce_uti_rbac_ver', ver, 600);
}

function mergeAllowedSections_(rubrosList) {
  const seen = {};
  (rubrosList || []).forEach(function (r) {
    (r.allowedSections || []).forEach(function (s) {
      if (VALID_SECTION_KEYS.indexOf(s) !== -1) seen[s] = true;
    });
  });
  return VALID_SECTION_KEYS.filter(function (k) { return Boolean(seen[k]); });
}

function pickHigherBaseRole_(rolesArr) {
  const rank = { admin: 4, doctor: 3, nurse: 2, viewer: 1, pending: 0 };
  let best = 'pending';
  (rolesArr || []).forEach(function (r) {
    const clean = String(r || '').toLowerCase();
    if ((rank[clean] || 0) > (rank[best] || 0)) best = clean;
  });
  return best;
}

function getSpreadsheetUrlSafe_() {
  try {
    return getSpreadsheet_().getUrl();
  } catch (e) {
    return '';
  }
}

function getDatabaseInfoSafe_() {
  try {
    const ss = getSpreadsheet_();
    const id = ss.getId();
    const legacyCfgSheet = ss.getSheetByName(LEGACY_CONFIG_TAB_NAME_);
    const auditSheet = ss.getSheetByName(TABS.AUDIT);
    const bedSheet = ss.getSheetByName(TABS.BEDS);
    const patSheet = ss.getSheetByName(TABS.PATIENTS);
    const encMeta = getEncryptedConfigMetaSafe_();
    let ownerEmail = '';
    try {
      const scOwner = CacheService.getScriptCache();
      const ownerKey = 'hce_ss_owner_' + id;
      const cachedOwner = scOwner.get(ownerKey);
      if (cachedOwner !== null) {
        ownerEmail = cachedOwner;
      } else {
        const owner = DriveApp.getFileById(id).getOwner();
        ownerEmail = owner ? String(owner.getEmail() || '').trim().toLowerCase() : '';
        scOwner.put(ownerKey, ownerEmail, 600);
      }
    } catch (e) {}
    return {
      spreadsheetId: id,
      spreadsheetName: ss.getName(),
      spreadsheetUrl: ss.getUrl(),
      ownerEmail: ownerEmail,
      configRows: encMeta.keyCount,
      encryptedConfigEnabled: true,
      encryptedConfigFileName: encMeta.fileName,
      encryptedConfigFileUrl: encMeta.fileUrl,
      encryptedConfigKeyCount: encMeta.keyCount,
      encryptedConfigUpdatedAt: encMeta.updatedAt,
      encryptedConfigAlg: encMeta.alg,
      legacyConfigSheetPresent: Boolean(legacyCfgSheet),
      auditRows: auditSheet ? Math.max(0, auditSheet.getLastRow() - 1) : 0,
      bedsCount: bedSheet ? Math.max(0, bedSheet.getLastRow() - 1) : 0,
      patientsCount: patSheet ? Math.max(0, patSheet.getLastRow() - 1) : 0,
      hasRequiredTabs: Boolean(!legacyCfgSheet && bedSheet && patSheet),
      knownBackupsCount: getBackupSpreadsheetIds_().length,
    };
  } catch (e) {
    return {
      spreadsheetId: '',
      spreadsheetName: '',
      spreadsheetUrl: '',
      ownerEmail: '',
      configRows: 0,
      encryptedConfigEnabled: true,
      encryptedConfigFileName: ENCRYPTED_CONFIG_FILE_NAME_,
      encryptedConfigFileUrl: '',
      encryptedConfigKeyCount: 0,
      encryptedConfigUpdatedAt: '',
      encryptedConfigAlg: 'HCE-SHA256-CTR-HMAC256',
      legacyConfigSheetPresent: false,
      auditRows: 0,
      bedsCount: 0,
      patientsCount: 0,
      hasRequiredTabs: false,
      knownBackupsCount: getBackupSpreadsheetIds_().length,
    };
  }
}

function resolveCurrentUser_() {
  traceLog_('resolveCurrentUser_.start');
  ensureDatabaseReady_();
  const activeEmail = getActiveEmailLower_();
  const isBootAdmin = Boolean(activeEmail && emailsEquivalent_(activeEmail, CONFIG.BOOTSTRAP_ADMIN_EMAIL));
  traceLog_('resolveCurrentUser_.identity', { activeEmail: activeEmail || '(empty)', isBootAdmin: isBootAdmin });
  if (!activeEmail) {
    return {
      email: '',
      displayName: 'Sesión no identificada',
      role: 'pending',
      roleKey: 'pending',
      roleLabel: 'Sin identificar',
      specialty: 'Sin identificar',
      isBootstrapAdmin: false,
      allowedSections: [],
      canAccessClinicalHistory: false,
      canEditMedicalOrders: false,
      canEditNursingFlowsheet: false,
      canBroadcastUrgentAlerts: false,
      canManageCalendarShifts: false,
      authSource: 'Publica la app como "Ejecutar como: Usuario que accede"',
      matchedGroups: [],
      spreadsheetUrl: getSpreadsheetUrlSafe_(),
      diagReason: 'Google Apps Script no devolvió el correo de la sesión activa (Session/UserInfo vacío). Abre el enlace en una ventana de Incógnito o perfil de Chrome dedicado únicamente a tu cuenta.',
    };
  }

  const userCache = CacheService.getUserCache();
  const userCacheKey = 'hce_user_v4_' + getRbacVersion_() + '_' + activeEmail;
  let cachedUserJson = null;
  try {
    cachedUserJson = userCache.get(userCacheKey);
  } catch (e) {}
  if (cachedUserJson) {
    try {
      const parsedCache = JSON.parse(cachedUserJson);
      if (parsedCache && Array.isArray(parsedCache.allowedSections) && (isBootAdmin || (parsedCache.role !== 'pending' && parsedCache.allowedSections.length > 0))) {
        if (isBootAdmin) {
          parsedCache.isBootstrapAdmin = true;
          parsedCache.role = 'admin';
          parsedCache.allowedSections = VALID_SECTION_KEYS.slice();
          parsedCache.canAccessClinicalHistory = true;
          parsedCache.canEditMedicalOrders = true;
          parsedCache.canEditNursingFlowsheet = true;
          parsedCache.canBroadcastUrgentAlerts = true;
          parsedCache.canManageCalendarShifts = true;
        }
        parsedCache.spreadsheetUrl = getSpreadsheetUrlSafe_();
        return parsedCache;
      }
    } catch (e) {
      // Si el JSON en caché está corrupto o desactualizado, recalcula abajo
    }
  }

  const staffRows = readTabObjects_(TABS.STAFF);
  const sheetUser = staffRows.find(function (u) {
    return emailsEquivalent_(u.email, activeEmail);
  });

  const accessGroups = getAccessGroupsConfig_();
  const matchedRubros = [];
  const matchedEntries = [];

  if (!isBootAdmin) {
    const userGroups = getUserGroupEmails_();
    const matrixGroupMap = getMatrixGroupMembersMap_();
    accessGroups.forEach(function (grp) {
      const entries = parseEntryEmails_(grp.entries);
      let grpMatched = false;
      entries.forEach(function (addr) {
        if (emailsEquivalent_(addr, activeEmail) || isMemberOfGroup_(activeEmail, userGroups, addr, matrixGroupMap)) {
          grpMatched = true;
          if (matchedEntries.indexOf(addr) === -1) matchedEntries.push(addr);
        }
      });
      if (grpMatched) matchedRubros.push(grp);
    });
  }

  const isManualOverride = Boolean(sheetUser && sheetUser.authSource === 'Aprobado manualmente por Jefatura');
  const manualKey = isManualOverride ? String(sheetUser.role || 'pending').trim() : '';
  const hasManualApproval = isManualOverride && manualKey && manualKey !== 'pending';

  let finalRole = 'pending';
  let finalRoleKey = 'pending';
  let finalRoleLabel = 'Pendiente';
  let allowedSections = [];
  let authSource = 'Hoja Staff_Users';

  if (isBootAdmin) {
    const adminRubro = accessGroups.find(function (g) { return g.key === 'admin' || g.baseRole === 'admin'; });
    finalRole = 'admin';
    finalRoleKey = adminRubro ? adminRubro.key : 'admin';
    finalRoleLabel = adminRubro ? adminRubro.name : 'Jefatura / Admin';
    // El administrador predefinido tiene acceso irrestricto a todos los ítems del menú incluyendo Configuración
    allowedSections = VALID_SECTION_KEYS.slice();
    authSource = 'Jefatura Inicial (Acceso Irrestricto)';
  } else if (hasManualApproval) {
    const assignedRubro = accessGroups.find(function (g) { return g.key === manualKey || g.baseRole === manualKey; });
    if (assignedRubro) {
      finalRole = assignedRubro.baseRole;
      finalRoleKey = assignedRubro.key;
      finalRoleLabel = assignedRubro.name;
      allowedSections = normalizeSectionList_(assignedRubro.allowedSections, []);
    } else {
      finalRole = ['admin', 'doctor', 'nurse', 'viewer'].indexOf(manualKey) !== -1 ? manualKey : 'doctor';
      finalRoleKey = manualKey;
      finalRoleLabel = manualKey;
      allowedSections = finalRole === 'admin'
        ? VALID_SECTION_KEYS.slice()
        : ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa'];
    }
    authSource = 'Aprobado manualmente por Jefatura';
  } else if (matchedRubros.length > 0) {
    allowedSections = mergeAllowedSections_(matchedRubros);
    finalRole = pickHigherBaseRole_(matchedRubros.map(function (r) {
      return (r.allowedSections || []).indexOf('admin') !== -1 ? 'admin' : r.baseRole;
    }));
    finalRoleKey = matchedRubros[0].key;
    finalRoleLabel = matchedRubros.map(function (r) { return r.name; }).join(' / ');
    authSource = 'Autorizado (' + matchedEntries.join(', ') + ')';
  } else if (sheetUser && sheetUser.role && sheetUser.role !== 'pending') {
    const fallbackKey = String(sheetUser.role).trim();
    const assignedRubro = accessGroups.find(function (g) { return g.key === fallbackKey || g.baseRole === fallbackKey; });
    if (assignedRubro) {
      finalRole = assignedRubro.baseRole;
      finalRoleKey = assignedRubro.key;
      finalRoleLabel = assignedRubro.name;
      allowedSections = normalizeSectionList_(assignedRubro.allowedSections, []);
    } else {
      finalRole = ['admin', 'doctor', 'nurse', 'viewer'].indexOf(fallbackKey) !== -1 ? fallbackKey : 'doctor';
      finalRoleKey = fallbackKey;
      finalRoleLabel = fallbackKey;
      allowedSections = finalRole === 'admin'
        ? VALID_SECTION_KEYS.slice()
        : ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa'];
    }
    authSource = sheetUser.authSource || 'Hoja Staff_Users';
  }

  // Sobreescritura personalizada de secciones por usuario (si Jefatura la configuró explícitamente)
  if (!isBootAdmin && sheetUser && sheetUser.customAllowedSections != null && String(sheetUser.customAllowedSections).trim() !== '') {
    const rawCustom = String(sheetUser.customAllowedSections).trim();
    if (rawCustom === '__NONE__') {
      allowedSections = [];
    } else {
      try {
        const parsedCustom = JSON.parse(rawCustom);
        if (Array.isArray(parsedCustom)) {
          allowedSections = normalizeSectionList_(parsedCustom, []);
        }
      } catch (e) {
        allowedSections = normalizeSectionList_(rawCustom.split(','), []);
      }
    }
    if (finalRole === 'pending' && allowedSections.length > 0) {
      finalRole = 'viewer';
      finalRoleLabel = 'Personalizado';
    }
  }

  if (allowedSections.indexOf('admin') !== -1 && finalRole !== 'admin') {
    finalRole = 'admin';
  }

  const roleDefaults = getRoleDefaults_(finalRole);
  const canOverrideBool = !isBootAdmin && hasManualApproval;
  const diagReason = (finalRole === 'pending' || allowedSections.length === 0)
    ? ('Cuenta "' + activeEmail + '" sin coincidencia en rubros RBAC (' + accessGroups.map(function (g) { return g.name; }).join(', ') + ') ni rol activo en Staff_Users.')
    : '';
  const rawSheetName = sheetUser && sheetUser.displayName ? String(sheetUser.displayName).trim() : '';
  const resolvedTrueName = isBootAdmin
    ? (isEmailPrefixPlaceholder_(rawSheetName, activeEmail) ? 'Jefatura Medicina Crítica HCE' : rawSheetName)
    : resolveTrueDisplayName_(activeEmail, rawSheetName);
  const profile = {
    email: activeEmail,
    displayName: resolvedTrueName || (isBootAdmin ? 'Jefatura Medicina Crítica HCE' : activeEmail.split('@')[0]),
    role: finalRole,
    roleKey: finalRoleKey,
    roleLabel: finalRoleLabel,
    phone: normalizePhoneE164_((sheetUser && sheetUser.phone) || ''),
    specialty: (sheetUser && sheetUser.specialty) || (finalRole === 'doctor' ? 'Medicina Crítica' : finalRole === 'nurse' ? 'Enfermería UTI' : finalRole === 'admin' ? 'Jefatura UTI' : 'Por asignar'),
    isBootstrapAdmin: isBootAdmin,
    allowedSections: allowedSections,
    canAccessClinicalHistory: isBootAdmin ? true : (canOverrideBool ? toBool_(sheetUser.canAccessClinicalHistory) : (roleDefaults.canAccessClinicalHistory || allowedSections.indexOf('clinico') !== -1)),
    canEditMedicalOrders: isBootAdmin ? true : (canOverrideBool ? toBool_(sheetUser.canEditMedicalOrders) : roleDefaults.canEditMedicalOrders),
    canEditNursingFlowsheet: isBootAdmin ? true : (canOverrideBool ? toBool_(sheetUser.canEditNursingFlowsheet) : roleDefaults.canEditNursingFlowsheet),
    canBroadcastUrgentAlerts: isBootAdmin ? true : (canOverrideBool ? toBool_(sheetUser.canBroadcastUrgentAlerts) : roleDefaults.canBroadcastUrgentAlerts),
    canManageCalendarShifts: isBootAdmin ? true : (canOverrideBool ? toBool_(sheetUser.canManageCalendarShifts) : roleDefaults.canManageCalendarShifts),
    authSource: authSource,
    matchedGroups: matchedEntries,
    spreadsheetUrl: getSpreadsheetUrlSafe_(),
    diagReason: diagReason,
  };

  if (!sheetUser) {
    try {
      appendRowLocked_(TABS.STAFF, [
        profile.email,
        profile.displayName,
        profile.roleKey,
        profile.specialty,
        '',
        profile.canAccessClinicalHistory,
        profile.canEditMedicalOrders,
        profile.canEditNursingFlowsheet,
        profile.canBroadcastUrgentAlerts,
        profile.canManageCalendarShifts,
        profile.authSource,
        new Date().toISOString(),
      ]);
    } catch (e) {}
  } else {
    const patchExisting = {};
    if (isEmailPrefixPlaceholder_(rawSheetName, activeEmail) && resolvedTrueName && !isEmailPrefixPlaceholder_(resolvedTrueName, activeEmail)) {
      patchExisting.displayName = resolvedTrueName;
    }
    if (!isBootAdmin && profile.role !== 'pending' && String(sheetUser.role || 'pending') === 'pending') {
      patchExisting.role = profile.roleKey;
      patchExisting.canAccessClinicalHistory = profile.canAccessClinicalHistory;
      patchExisting.canEditMedicalOrders = profile.canEditMedicalOrders;
      patchExisting.canEditNursingFlowsheet = profile.canEditNursingFlowsheet;
      patchExisting.canBroadcastUrgentAlerts = profile.canBroadcastUrgentAlerts;
      patchExisting.canManageCalendarShifts = profile.canManageCalendarShifts;
      patchExisting.authSource = profile.authSource;
    }
    if (Object.keys(patchExisting).length > 0) {
      patchExisting.updatedAt = new Date().toISOString();
      try {
        updateRowByKey_(TABS.STAFF, 'email', sheetUser.email, patchExisting);
      } catch (e) {}
    }
  }

  // Solo cachear perfiles autorizados; nunca cachear "pending" para que los cambios de permiso surtan efecto de inmediato
  if (profile.isBootstrapAdmin || (profile.role !== 'pending' && profile.allowedSections.length > 0)) {
    try {
      userCache.put(userCacheKey, JSON.stringify(profile), 120);
    } catch (e) {}
  }

  return profile;
}

function getRoleDefaults_(role) {
  if (role === 'admin' || role === 'doctor') {
    return {
      canAccessClinicalHistory: true,
      canEditMedicalOrders: true,
      canEditNursingFlowsheet: true,
      canBroadcastUrgentAlerts: true,
      canManageCalendarShifts: true,
    };
  }
  if (role === 'nurse') {
    return {
      canAccessClinicalHistory: true,
      canEditMedicalOrders: false,
      canEditNursingFlowsheet: true,
      canBroadcastUrgentAlerts: true,
      canManageCalendarShifts: false,
    };
  }
  if (role === 'viewer') {
    return {
      canAccessClinicalHistory: false,
      canEditMedicalOrders: false,
      canEditNursingFlowsheet: false,
      canBroadcastUrgentAlerts: false,
      canManageCalendarShifts: false,
    };
  }
  return {
    canAccessClinicalHistory: false,
    canEditMedicalOrders: false,
    canEditNursingFlowsheet: false,
    canBroadcastUrgentAlerts: false,
    canManageCalendarShifts: false,
  };
}

function userCanAccessSection_(user, sectionKey) {
  if (!user) return false;
  if (user.isBootstrapAdmin === true || (user.email && user.email.toLowerCase() === CONFIG.BOOTSTRAP_ADMIN_EMAIL.toLowerCase())) {
    return true;
  }
  if (user.role === 'pending') return false;
  if (!sectionKey) return Array.isArray(user.allowedSections) && user.allowedSections.length > 0;
  return Array.isArray(user.allowedSections) && user.allowedSections.indexOf(sectionKey) !== -1;
}

function assertAccessSessionNotClosed_(user) {
  try {
    const cleanEmail = String((user && user.email) || '').trim().toLowerCase();
    if (!cleanEmail) return;
    const closedFlag = CacheService.getScriptCache().get('hce_acc_closed_' + fastHash_(cleanEmail));
    if (closedFlag) {
      throw new Error('SESSION_EXPIRED: Tu sesión se cerró por inactividad o cierre manual. Inicia una nueva conexión para continuar.');
    }
  } catch (e) {
    if (e && String(e.message || '').indexOf('SESSION_EXPIRED:') === 0) throw e;
  }
}

function requireClinicalUser_(requiredSection) {
  const user = resolveCurrentUser_();
  if (!user.isBootstrapAdmin) {
    if (user.role === 'pending' || !Array.isArray(user.allowedSections) || user.allowedSections.length === 0) {
      throw new Error('Acceso restringido: tu cuenta (' + (user.email || 'desconocida') + ') no pertenece a los Google Groups/correos autorizados ni ha sido aprobada por Jefatura UTI.');
    }
    if (requiredSection && !userCanAccessSection_(user, requiredSection)) {
      throw new Error('Tu rubro de acceso (' + (user.roleLabel || user.role) + ') no tiene permiso para acceder a esta sección.');
    }
  }
  assertAccessSessionNotClosed_(user);
  return user;
}

function requireAdminUser_() {
  const user = resolveCurrentUser_();
  if (!user.isBootstrapAdmin && user.role !== 'admin' && !userCanAccessSection_(user, 'admin')) {
    throw new Error('Operación exclusiva de Jefatura / Administrador UTI.');
  }
  assertAccessSessionNotClosed_(user);
  return user;
}

// ============================================================================
// SONDEO EN VIVO CADA 3 SEGUNDOS (CACHEADO PARA COSTO $0 Y ALTA VELOCIDAD)
// ============================================================================

function getInitialBundle(skipRemoteCal, isDoGetFastBoot) {
  traceLog_('getInitialBundle.start', { skipRemoteCal: Boolean(skipRemoteCal), fast: Boolean(isDoGetFastBoot) });
  try {
    const user = resolveCurrentUser_();
    const isBootAdmin = Boolean(user && user.isBootstrapAdmin);
    traceLog_('getInitialBundle.userResolved', {
      email: user && user.email,
      role: user && user.role,
      isBootAdmin: isBootAdmin,
      allowedCount: user && Array.isArray(user.allowedSections) ? user.allowedSections.length : -1,
    });
    if (!isBootAdmin && (user.role === 'pending' || !Array.isArray(user.allowedSections) || user.allowedSections.length === 0)) {
      traceLog_('getInitialBundle.pendingGate');
      return { user: user, snapshot: null };
    }
    if (!isDoGetFastBoot && isMatrixAccountSession_()) {
      try {
        const sc = CacheService.getScriptCache();
        if (!sc.get('hce_matrix_warm_v2')) {
          sc.put('hce_matrix_warm_v2', '1', 600);
          syncMatrixGroupMembers_();
          syncMatrixContactsDirectory_(false);
          if (!readChunkedConfigJson_('MATRIX_CALENDARS_JSON')) {
            fetchCalendarBundleFast_('dia', '', null, true, true, true);
          }
        }
      } catch (warmErr) {}
    }
    try { trackUserAccessSession_(user); } catch (accErr) {}
    const snap = getLiveSnapshotInternal_(user);
    traceLog_('getInitialBundle.snapshotReady', {
      beds: snap && snap.beds ? snap.beds.length : 0,
      patients: snap && snap.patients ? snap.patients.length : 0,
    });
    const canGuardias = isBootAdmin || userCanAccessSection_(user, 'guardias');
    const isAdmin = isBootAdmin || user.role === 'admin' || userCanAccessSection_(user, 'admin');
    let calBundle = { shiftsData: null, availableCalendars: [] };
    if (!skipRemoteCal && (canGuardias || isAdmin)) {
      try {
        traceLog_('getInitialBundle.calendarStart');
        calBundle = fetchCalendarBundleFast_(
          'dia',
          '',
          snap.calendarRoles || getCalendarRolesConfig_(),
          isAdmin,
          false,
          true
        ) || calBundle;
        traceLog_('getInitialBundle.calendarDone', {
          calCount: calBundle.availableCalendars ? calBundle.availableCalendars.length : 0,
          hasShifts: Boolean(calBundle.shiftsData),
        });
      } catch (calErr) {
        traceLog_('getInitialBundle.calendarError', { message: calErr && calErr.message ? calErr.message : String(calErr) });
        calBundle = { shiftsData: null, availableCalendars: [] };
      }
    }
    try {
      syncMobilePortalCache_(calBundle && calBundle.shiftsData ? calBundle.shiftsData : null);
    } catch (mobSyncErr) {}
    return {
      user: user,
      snapshot: snap,
      todayShiftsData: canGuardias ? calBundle.shiftsData : null,
      availableCalendars: calBundle.availableCalendars || [],
    };
  } catch (err) {
    traceLog_('getInitialBundle.fatalError', { message: err && err.message ? err.message : String(err), stack: err && err.stack ? String(err.stack).slice(0, 400) : '' });
    throw err;
  }
}

function getLiveSnapshot() {
  const user = resolveCurrentUser_();
  if (!user.isBootstrapAdmin && (user.role === 'pending' || !Array.isArray(user.allowedSections) || user.allowedSections.length === 0)) {
    throw new Error('Acceso restringido: tu cuenta (' + (user.email || 'desconocida') + ') no pertenece a los Google Groups/correos autorizados ni ha sido aprobada por Jefatura UTI.');
  }
  let hbState = null;
  try { hbState = trackUserAccessHeartbeat_(user); } catch (hbErr) {}
  if (hbState && hbState.sessionExpired) {
    return {
      sessionExpired: true,
      sessionExpiredReason: hbState.reason || 'inactivity_timeout',
      serverTime: new Date().toISOString(),
    };
  }
  return getLiveSnapshotInternal_(user);
}

function inferPatientAgeGroup_(ageVal, explicitGroup) {
  const clean = String(explicitGroup || '').trim();
  if (clean === 'Neonato' || clean === 'Pediátrico' || clean === 'Adulto') return clean;
  if (ageVal === '' || ageVal === null || ageVal === undefined || String(ageVal).trim() === '') return '';
  const num = Number(ageVal);
  if (isNaN(num)) return '';
  if (num === 0) return 'Neonato';
  if (num > 0 && num < 18) return 'Pediátrico';
  return 'Adulto';
}

function normalizeBirthDateYmd_(raw) {
  if (raw instanceof Date && !isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
  return m[1] + '-' + m[2] + '-' + m[3];
}

function calcAgeFromBirthDateAtRef_(birthDateYmd, referenceIso) {
  const bStr = normalizeBirthDateYmd_(birthDateYmd);
  if (!bStr) return null;
  const bp = bStr.split('-');
  const bY = Number(bp[0]), bM = Number(bp[1]) - 1, bD = Number(bp[2]);
  let refDt = new Date();
  if (referenceIso) {
    const parsedRef = new Date(referenceIso);
    if (!isNaN(parsedRef.getTime())) refDt = parsedRef;
  }
  const rY = refDt.getUTCFullYear(), rM = refDt.getUTCMonth(), rD = refDt.getUTCDate();
  const bUtc = Date.UTC(bY, bM, bD);
  const rUtc = Date.UTC(rY, rM, rD);
  if (bUtc > rUtc) return null;

  let years = rY - bY;
  let months = rM - bM;
  let days = rD - bD;
  if (days < 0) {
    months -= 1;
    const prevMonthDays = new Date(Date.UTC(rY, rM, 0)).getUTCDate();
    days += prevMonthDays;
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  const totalDays = Math.max(0, Math.floor((rUtc - bUtc) / 86400000));
  return {
    years: Math.max(0, years),
    months: Math.max(0, Math.min(11, months)),
    days: Math.max(0, Math.min(31, days)),
    totalDays: totalDays,
  };
}

function classifyPatientAgeServer_(patientLike, ageConfigInput) {
  const cfg = normalizeAgeConfig_(ageConfigInput || getAgeConfig_());
  const p = patientLike || {};
  const admittedAtIso = p.admittedAt ? String(p.admittedAt) : new Date().toISOString();
  const birthDate = normalizeBirthDateYmd_(p.birthDate);
  const calcBd = birthDate ? calcAgeFromBirthDateAtRef_(birthDate, admittedAtIso) : null;

  const hasAgeYears = p.age !== '' && p.age != null && String(p.age).trim() !== '' && !isNaN(Number(p.age));
  let rawAge = hasAgeYears ? Math.max(0, Math.floor(Number(p.age))) : 0;
  let hasMonths = p.ageMonths !== '' && p.ageMonths != null && String(p.ageMonths).trim() !== '' && !isNaN(Number(p.ageMonths));
  let rawAgeMonths = hasMonths ? Math.max(0, Math.min(11, Math.round(Number(p.ageMonths)))) : 0;
  let hasDays = p.ageDays !== '' && p.ageDays != null && String(p.ageDays).trim() !== '' && !isNaN(Number(p.ageDays));
  let rawAgeDaysInput = hasDays ? Math.max(0, Math.round(Number(p.ageDays))) : 0;
  let totalChronDays = 0;

  if (!calcBd && !hasAgeYears && !hasMonths && !hasDays) {
    return {
      hasAge: false,
      birthDate: '',
      age: '',
      ageMonths: '',
      ageDays: '',
      totalAgeDays: '',
      isPreterm: '',
      gestationalWeeks: '',
      correctedAgeDays: '',
      isPediatric: false,
      autoAgeGroup: '',
      isBoundaryAge: false,
      boundaryReason: 'Sin edad registrada (clasificación etaria omitida).',
      allowedManualGroups: [],
      ageGroupManual: false,
      ageGroup: '',
    };
  }

  if (calcBd) {
    rawAge = calcBd.years;
    rawAgeMonths = calcBd.months;
    rawAgeDaysInput = calcBd.days;
    totalChronDays = calcBd.totalDays;
    hasMonths = true;
    hasDays = true;
  } else {
    // Soporte para registros legados donde ageDays guardaba días totales de vida (ej. 35 o 16436)
    if (rawAge === 0 && rawAgeMonths === 0 && hasDays && rawAgeDaysInput > 30) {
      totalChronDays = rawAgeDaysInput;
      rawAgeMonths = Math.min(11, Math.floor(rawAgeDaysInput / 30));
      rawAgeDaysInput = rawAgeDaysInput % 30;
    } else if (rawAge < 2) {
      totalChronDays = Math.round(rawAge * 365.25 + rawAgeMonths * 30.4375 + (hasDays ? rawAgeDaysInput : 0));
      if (hasDays && rawAgeDaysInput > 30) {
        totalChronDays = rawAgeDaysInput;
        rawAgeMonths = Math.min(11, Math.floor((rawAgeDaysInput - rawAge * 365) / 30));
        rawAgeDaysInput = Math.max(0, Math.round((rawAgeDaysInput - rawAge * 365) % 30));
      }
    } else {
      totalChronDays = Math.round((rawAge * 12 + rawAgeMonths) * 30.4375);
    }
  }

  const pedMaxTotalMonths = cfg.pediatricMaxYears * 12 + cfg.pediatricMaxMonths;
  const adultMinTotalMonths = pedMaxTotalMonths + 1;
  const patTotalMonths = rawAge * 12 + rawAgeMonths;

  const provisionalPediatric = rawAge < 1 || patTotalMonths < adultMinTotalMonths;
  const hasGestationalInput = p.gestationalWeeks !== '' && p.gestationalWeeks != null && !isNaN(Number(p.gestationalWeeks));
  const isPreterm = provisionalPediatric && toBool_(p.isPreterm);
  const rawGw = provisionalPediatric && (hasGestationalInput || isPreterm)
    ? Math.max(20, Math.min(42, Number(hasGestationalInput ? p.gestationalWeeks : 34)))
    : '';
  const pretermActive = Boolean(provisionalPediatric && isPreterm && rawGw !== '' && Number(rawGw) < cfg.pretermWeeksThreshold);
  const correctedDays = pretermActive ? Math.round(totalChronDays - (40 - Number(rawGw)) * 7) : totalChronDays;

  const formatYm = function (y, m) {
    return y + 'a' + (m > 0 ? ' ' + m + 'm' : '');
  };

  let autoAgeGroup = 'Adulto';
  let isBoundaryAge = false;
  let boundaryReason = '';
  let allowedManualGroups = [];

  if (rawAge >= 1 || patTotalMonths > 11) {
    const boundaryMinMonths = Math.max(12, adultMinTotalMonths - 12);
    autoAgeGroup = patTotalMonths >= adultMinTotalMonths ? 'Adulto' : 'Pediátrico';
    if (patTotalMonths >= boundaryMinMonths && patTotalMonths <= adultMinTotalMonths) {
      isBoundaryAge = true;
      allowedManualGroups = ['Pediátrico', 'Adulto'];
      boundaryReason = 'Edad (' + formatYm(rawAge, rawAgeMonths) + ') en límite Pediátrico (' + formatYm(cfg.pediatricMaxYears, cfg.pediatricMaxMonths) + ') / Adulto (' + formatYm(cfg.adultMinYears, cfg.adultMinMonths) + ').';
    } else if (patTotalMonths < adultMinTotalMonths) {
      boundaryReason = formatYm(rawAge, rawAgeMonths) + ' <= ' + formatYm(cfg.pediatricMaxYears, cfg.pediatricMaxMonths) + ' (Pediátrico automático).';
    } else {
      boundaryReason = formatYm(rawAge, rawAgeMonths) + ' >= ' + formatYm(cfg.adultMinYears, cfg.adultMinMonths) + ' (Adulto automático).';
    }
  } else {
    const evalDays = pretermActive ? correctedDays : totalChronDays;
    const limitDays = pretermActive ? cfg.neonatalCorrectedMaxDays : cfg.neonatalChronologicalMaxDays;
    autoAgeGroup = evalDays <= limitDays ? 'Neonato' : 'Pediátrico';
    if (Math.abs(evalDays - limitDays) <= 7) {
      isBoundaryAge = true;
      allowedManualGroups = ['Neonato', 'Pediátrico'];
      boundaryReason = (pretermActive ? 'Edad corregida ' + correctedDays + 'd' : 'Edad cronológica ' + totalChronDays + 'd') +
        ' en límite neonatal (' + limitDays + 'd ± 7d).';
    } else {
      boundaryReason = (pretermActive
        ? 'Prematuro ' + rawGw + ' sem: edad corregida ' + correctedDays + 'd vs límite ' + limitDays + 'd'
        : 'Edad cronológica ' + totalChronDays + 'd vs límite ' + limitDays + 'd') + ' (' + autoAgeGroup + ' automático).';
    }
  }

  const explicitGroup = String(p.ageGroup || '').trim();
  const wantsManual = isBoundaryAge && (toBool_(p.ageGroupManual) || (explicitGroup && allowedManualGroups.indexOf(explicitGroup) !== -1 && explicitGroup !== autoAgeGroup));
  const finalGroup = (isBoundaryAge && allowedManualGroups.indexOf(explicitGroup) !== -1 && (toBool_(p.ageGroupManual) || explicitGroup !== autoAgeGroup))
    ? explicitGroup
    : autoAgeGroup;

  // Reglas estrictas de almacenamiento según edad al ingreso:
  // - < 2 años: años, meses y días (0..30)
  // - 2 a < 12 años (incluye 2 a < 9): años y meses (ageDays vacío)
  // - >= 12 años y adultos: años y meses si hay birthDate; si no, solo años (ageMonths y ageDays vacíos)
  // - Edad gestacional (isPreterm / gestationalWeeks): SOLO pacientes pediátricos (Neonato / Pediátrico)
  const isPediatric = finalGroup === 'Neonato' || finalGroup === 'Pediátrico';
  const storedMonths = rawAge < 2
    ? rawAgeMonths
    : (rawAge < 12 ? rawAgeMonths : (birthDate ? rawAgeMonths : ''));
  const storedDays = rawAge < 2 ? rawAgeDaysInput : '';
  const storedIsPreterm = isPediatric ? Boolean(isPreterm) : '';
  const storedGw = isPediatric ? (rawGw !== '' ? Number(rawGw) : (isPreterm ? 34 : '')) : '';

  return {
    hasAge: true,
    birthDate: birthDate,
    age: rawAge,
    ageMonths: storedMonths,
    ageDays: storedDays,
    totalAgeDays: totalChronDays,
    isPreterm: storedIsPreterm,
    gestationalWeeks: storedGw,
    correctedAgeDays: isPediatric ? correctedDays : '',
    isPediatric: isPediatric,
    autoAgeGroup: autoAgeGroup,
    isBoundaryAge: isBoundaryAge,
    boundaryReason: boundaryReason,
    allowedManualGroups: allowedManualGroups,
    ageGroupManual: Boolean(wantsManual && finalGroup !== autoAgeGroup),
    ageGroup: finalGroup,
  };
}

function parseTreatingDoctorsList_(rawJson, fallbackName) {
  if (Array.isArray(rawJson)) return rawJson;
  if (rawJson) {
    try {
      const parsed = JSON.parse(String(rawJson));
      if (Array.isArray(parsed)) return parsed;
    } catch (e) {}
  }
  const fb = String(fallbackName || '').trim();
  return fb ? [{ name: fb, role: 'Médico Tratante', specialty: '', phone: '', email: '' }] : [];
}

function reconcilePatientsWithBeds_(rawPatients, bedsList, fallbackUnit) {
  const patients = Array.isArray(rawPatients) ? rawPatients : [];
  const beds = Array.isArray(bedsList) ? bedsList : [];
  if (!beds.length) return patients;

  const unit = String(fallbackUnit || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'UTI';
  const bedKeyExists = {};
  const occupiedBedByKey = {};

  beds.forEach(function (b) {
    const bKey = canonicalBedKeyMobile_(b.code || b.bedNumber || '', unit);
    if (!bKey) return;
    bedKeyExists[bKey] = true;
    if (String(b.status || '').trim().toLowerCase() === 'occupied' && !occupiedBedByKey[bKey]) {
      occupiedBedByKey[bKey] = b;
    }
  });

  // Elegir un único paciente activo canónico por cada cama ocupada
  const canonicalIdByBedKey = {};
  Object.keys(occupiedBedByKey).forEach(function (bKey) {
    const bed = occupiedBedByKey[bKey];
    const bedPatId = String(bed.patientId || '').trim();
    const candidates = patients.filter(function (p) {
      const st = String(p.status || '').trim().toLowerCase();
      const pKey = canonicalBedKeyMobile_(p.bedId || '', unit);
      return (st === 'active' || st === 'activo') && pKey === bKey;
    });
    if (bedPatId) {
      const exact = patients.find(function (p) { return String(p.id || '') === bedPatId; });
      if (exact) {
        canonicalIdByBedKey[bKey] = String(exact.id);
        return;
      }
    }
    if (candidates.length > 0) {
      candidates.sort(function (a, b) {
        return new Date(b.admittedAt || 0).getTime() - new Date(a.admittedAt || 0).getTime();
      });
      canonicalIdByBedKey[bKey] = String(candidates[0].id || '');
    }
  });

  const seenCanonicalIds = {};
  return patients.map(function (p) {
    const st = String(p.status || '').trim().toLowerCase();
    const isAct = st === 'active' || st === 'activo' || (!st && !p.dischargedAt);
    if (!isAct) return p;

    const bKey = canonicalBedKeyMobile_(p.bedId || '', unit);
    if (!bKey) return p;

    // Si la cama existe en Icu_Beds y NO está ocupada, o si otro paciente es el titular canónico de esa cama,
    // evitar que filas huérfanas o duplicadas aparezcan como activas en chats o estadísticas.
    if (bedKeyExists[bKey]) {
      const occBed = occupiedBedByKey[bKey];
      const canonicalId = canonicalIdByBedKey[bKey] || '';
      const pid = String(p.id || '');
      if (!occBed || (canonicalId && pid !== canonicalId) || (seenCanonicalIds[bKey])) {
        return Object.assign({}, p, {
          status: 'discharged',
          dischargeDestination: p.dischargeDestination || 'Sincronizado con Icu_Beds',
        });
      }
      seenCanonicalIds[bKey] = true;
    }
    return Object.assign({}, p, { status: 'active' });
  });
}

function getPresenceMap_() {
  const sc = CacheService.getScriptCache();
  try {
    const cached = sc.get('hce_presence_map_v1');
    if (cached) {
      const parsed = JSON.parse(cached);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {}
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('HCE_PRESENCE_MAP_JSON');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        try { sc.put('hce_presence_map_v1', raw, 1800); } catch (ce) {}
        return parsed;
      }
    }
  } catch (e) {}
  return {};
}

function touchUserPresence_(email, explicitStatus) {
  const cleanEmail = extractCleanEmail_(email);
  if (!cleanEmail) return {};
  const map = getPresenceMap_();
  const prev = map[cleanEmail] && typeof map[cleanEmail] === 'object' ? map[cleanEmail] : {};
  const nowIso = new Date().toISOString();
  const validExplicit = explicitStatus === 'online' || explicitStatus === 'typing' || explicitStatus === 'busy' || explicitStatus === 'dnd' || explicitStatus === 'offline';
  let nextStatus = validExplicit ? explicitStatus : (prev.status === 'busy' || prev.status === 'dnd' ? prev.status : 'online');
  map[cleanEmail] = {
    email: cleanEmail,
    status: nextStatus,
    lastSeenAt: nowIso,
  };
  // Podar entradas con >48h para mantener el mapa compacto
  const cutoff = Date.now() - 48 * 3600 * 1000;
  Object.keys(map).forEach(function (k) {
    const ts = map[k] && map[k].lastSeenAt ? new Date(map[k].lastSeenAt).getTime() : 0;
    if (ts && ts < cutoff) delete map[k];
  });
  const jsonStr = JSON.stringify(map);
  try { CacheService.getScriptCache().put('hce_presence_map_v1', jsonStr, 1800); } catch (e) {}
  // Guardar en Properties como máximo cada 30s para no saturar cuotas
  try {
    const lastPersist = Number(CacheService.getScriptCache().get('hce_presence_persist_ts') || 0);
    if (validExplicit || !lastPersist || (Date.now() - lastPersist) > 30000) {
      PropertiesService.getScriptProperties().setProperty('HCE_PRESENCE_MAP_JSON', jsonStr.slice(0, 8000));
      CacheService.getScriptCache().put('hce_presence_persist_ts', String(Date.now()), 120);
    }
  } catch (e) {}
  return map;
}

function resolveOnlineStateFromPresence_(email, presenceMap) {
  const cleanEmail = extractCleanEmail_(email);
  const entry = cleanEmail && presenceMap ? presenceMap[cleanEmail] : null;
  if (!entry || !entry.lastSeenAt || entry.status === 'offline') {
    return {
      onlineStatus: 'offline',
      lastSeenAt: entry && entry.lastSeenAt ? String(entry.lastSeenAt) : '',
    };
  }
  const ageMs = Date.now() - new Date(entry.lastSeenAt).getTime();
  if (entry.status === 'typing' && ageMs <= 12000) {
    return { onlineStatus: 'typing', lastSeenAt: String(entry.lastSeenAt) };
  }
  if ((entry.status === 'busy' || entry.status === 'dnd') && ageMs <= 900000) {
    return { onlineStatus: entry.status, lastSeenAt: String(entry.lastSeenAt) };
  }
  if (ageMs <= 90000) {
    return { onlineStatus: 'online', lastSeenAt: String(entry.lastSeenAt) };
  }
  return { onlineStatus: 'offline', lastSeenAt: String(entry.lastSeenAt) };
}

function buildStaffRosterForChat_(presenceMap, dutyList) {
  const staffRows = (function () { try { return readTabObjects_(TABS.STAFF) || []; } catch (e) { return []; } })();
  const extRows = (function () { try { return readTabObjects_(TABS.INTERNAL_PHONES) || []; } catch (e) { return []; } })();
  const contactsMap = buildContactsEmailLookupMap_();
  const dutyByEmail = {};
  (dutyList || []).forEach(function (d) {
    if (d && d.email) dutyByEmail[String(d.email).toLowerCase()] = d;
  });

  const out = [];
  const seenEmails = {};
  staffRows.forEach(function (u, idx) {
    if (!isAuthorizedStaffRecord_(u)) return;
    const em = extractCleanEmail_(u.email);
    if (!em || seenEmails[em]) return;
    seenEmails[em] = true;
    const realName = resolveTrueDisplayName_(em, u.displayName, contactsMap);
    const duty = dutyByEmail[em] || null;
    const normName = realName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const ext = extRows.find(function (ex) {
      const cn = String(ex.contactName || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return cn && normName && (cn.indexOf(normName) !== -1 || normName.indexOf(cn) !== -1);
    });
    const st = resolveOnlineStateFromPresence_(em, presenceMap, Boolean(duty && duty.isOnDutyToday));
    out.push({
      id: 'staff_' + idx,
      name: realName,
      email: em,
      role: String((duty && duty.role) || u.specialty || u.role || 'Personal Clínico'),
      phone: String((duty && duty.phone) || u.phone || (ext && ext.phone) || (ext && ext.extension) || ''),
      isOnDutyToday: Boolean(duty && duty.isOnDutyToday),
      timeRange: duty ? duty.timeRange : 'Disponible',
      onlineStatus: st.onlineStatus,
      lastSeenAt: st.lastSeenAt,
    });
  });

  (dutyList || []).forEach(function (d) {
    const em = extractCleanEmail_(d.email || '');
    if (em && seenEmails[em]) return;
    if (em) seenEmails[em] = true;
    const st = resolveOnlineStateFromPresence_(em, presenceMap, Boolean(d.isOnDutyToday));
    out.push({
      id: d.id,
      name: d.name,
      email: em,
      role: d.role,
      phone: d.phone || '',
      isOnDutyToday: Boolean(d.isOnDutyToday),
      timeRange: d.timeRange || 'Guardia hoy',
      onlineStatus: st.onlineStatus,
      lastSeenAt: st.lastSeenAt,
    });
  });

  return out;
}

function normalizeMessageRecordForClient_(m) {
  const rawBody = String(m.body || '');
  const msgTypeRaw = String(m.messageType || '').trim().toLowerCase();
  const audioRaw = String(m.audioUrl || '').trim();
  const durRaw = Number(m.durationSec || 0) || 0;
  return {
    id: String(m.id || ''),
    channelId: String(m.channelId || 'general'),
    patientName: String(m.patientName || ''),
    senderEmail: String(m.senderEmail || '').trim().toLowerCase(),
    senderName: String(m.senderName || 'Equipo Clínico'),
    senderRole: String(m.senderRole || 'staff'),
    body: rawBody,
    priority: String(m.priority || 'normal') === 'urgent' ? 'urgent' : 'normal',
    createdAt: String(m.createdAt || new Date().toISOString()),
    messageType: (msgTypeRaw === 'voice' || audioRaw) ? 'voice' : 'text',
    audioUrl: audioRaw,
    durationSec: durRaw,
  };
}

function getLiveSnapshotInternal_(user) {
  const cache = CacheService.getScriptCache();
  let cachedJson = null;
  try {
    cachedJson = cache.get('hce_uti_snapshot_v5');
  } catch (e) {}
  let baseData = null;

  if (cachedJson) {
    try {
      baseData = JSON.parse(cachedJson);
    } catch (e) {
      baseData = null;
    }
  }

  if (!baseData) {
    const ageCfg = getAgeConfig_();
    const brandingCfg = getBrandingConfig_();
    const unitCodeForBeds = inferUnitCodeFromAreaName_(brandingCfg && brandingCfg.areaName);
    const bedsList = readTabObjects_(TABS.BEDS);
    const rawPatientsAll = readTabObjects_(TABS.PATIENTS).map(function (p) {
      const cls = classifyPatientAgeServer_(p, ageCfg);
      const norm = normalizePatientNormativeFields_(p, cls.isPediatric);
      const historyNumber = String(p.historyNumber || p.documentId || p.id || '').trim();
      const treatingDoctors = parseTreatingDoctorsList_(p.treatingDoctorsJson, p.attendingDoctor);
      return Object.assign({}, p, norm, {
        historyNumber: historyNumber,
        birthDate: cls.birthDate,
        age: cls.age,
        ageMonths: cls.ageMonths,
        ageDays: cls.ageDays,
        totalAgeDays: cls.totalAgeDays,
        isPreterm: cls.isPreterm,
        gestationalWeeks: cls.gestationalWeeks,
        correctedAgeDays: cls.correctedAgeDays,
        isPediatric: cls.isPediatric,
        autoAgeGroup: cls.autoAgeGroup,
        isBoundaryAge: cls.isBoundaryAge,
        boundaryReason: cls.boundaryReason,
        allowedManualGroups: cls.allowedManualGroups,
        ageGroupManual: cls.ageGroupManual,
        ageGroup: cls.ageGroup,
        treatingDoctors: treatingDoctors,
      });
    });
    const rawPatients = reconcilePatientsWithBeds_(rawPatientsAll, bedsList, unitCodeForBeds);
    let normDocsList = [];
    try {
      normDocsList = readTabObjects_(TABS.NORMATIVA_DOCS).filter(function (d) {
        return String(d.status || 'active') !== 'deleted';
      });
    } catch (e) {}
    baseData = {
      beds: bedsList,
      patients: rawPatients,
      messages: readTabObjects_(TABS.MESSAGES).slice(-120).map(normalizeMessageRecordForClient_),
      alerts: readTabObjects_(TABS.ALERTS).slice(-30).reverse(),
      telemetryBase: readTabObjects_(TABS.TELEMETRY),
      internalDirectory: readTabObjects_(TABS.INTERNAL_PHONES),
      financialAll: readTabObjects_(TABS.FINANCIAL),
      branding: brandingCfg,
      globalCenterBranding: getGlobalCenterBranding_(),
      areaLayout: getAreaLayout_(bedsList),
      areaSketch: getAreaSketch_(bedsList),
      ageConfig: ageCfg,
      accessSessionConfig: getAccessSessionConfig_(),
      telemetryConfig: getTelemetryConfig_(),
      normativaConfig: getNormativaConfig_(),
      normativaDocs: normDocsList,
    };
    try {
      const ser = JSON.stringify(baseData);
      if (ser.length < 95000) {
        cache.put('hce_uti_snapshot_v5', ser, CONFIG.CACHE_TTL_SEC);
      }
    } catch (e) {}
  }

  let presenceMap = {};
  try {
    presenceMap = touchUserPresence_(user && user.email, null);
  } catch (e) {}

  // Telemetría de muestra eliminada: solo se muestra telemetría real desde el Visor/REST Mindray.
  const telemetry = {};

  const calRoles = getCalendarRolesConfig_();
  const calCfgMap = {};
  calRoles.forEach(function (r) { calCfgMap[r.key] = r.calendarId || ''; });

  const isAdmin = Boolean(user.isBootstrapAdmin || user.role === 'admin' || userCanAccessSection_(user, 'admin'));
  const canClinico = isAdmin || userCanAccessSection_(user, 'clinico');
  const userEmailLower = String(user.email || '').trim().toLowerCase();
  const userNameLower = String(user.displayName || '').trim().toLowerCase();
  const financialRecords = isAdmin
    ? (baseData.financialAll || [])
    : (baseData.financialAll || []).filter(function (f) {
        const em = String(f.doctorEmail || '').trim().toLowerCase();
        const nm = String(f.doctorName || '').trim().toLowerCase();
        return (userEmailLower && em === userEmailLower) || (userNameLower && nm && nm === userNameLower);
      });

  const rawTelCfg = baseData.telemetryConfig || getTelemetryConfig_();
  const exposedTelemetryConfig = canClinico
    ? {
        telemetryUrl: rawTelCfg.telemetryUrl || DEFAULT_TELEMETRY_VIEWER_URL,
        defaultRotSec: clampTelemetryRotSec_(rawTelCfg.defaultRotSec, DEFAULT_TELEMETRY_ROT_SEC),
        telemetryScriptId: isAdmin ? (rawTelCfg.telemetryScriptId || '') : '',
        telemetrySheetId: isAdmin ? (rawTelCfg.telemetrySheetId || '') : '',
        authorizedEmails: isAdmin ? collectClinicoAuthorizedEmails_() : [],
      }
    : {
        telemetryUrl: '',
        defaultRotSec: DEFAULT_TELEMETRY_ROT_SEC,
        telemetryScriptId: '',
        telemetrySheetId: '',
        authorizedEmails: [],
      };

  const matrixContactsMeta = readChunkedConfigJson_('MATRIX_CONTACTS_DIRECTORY_JSON');
  const matrixCalendarsMeta = readChunkedConfigJson_('MATRIX_CALENDARS_JSON');
  const matrixGroupsMeta = readChunkedConfigJson_('MATRIX_GROUP_MEMBERS_JSON');
  const payload = {
    branding: baseData.branding || getBrandingConfig_(),
    globalCenterBranding: baseData.globalCenterBranding || getGlobalCenterBranding_(),
    areaLayout: baseData.areaLayout || getAreaLayout_(baseData.beds),
    areaSketch: baseData.areaSketch || getAreaSketch_(baseData.beds),
    ageConfig: baseData.ageConfig || getAgeConfig_(),
    accessSessionConfig: baseData.accessSessionConfig || getAccessSessionConfig_(),
    telemetryConfig: exposedTelemetryConfig,
    matrixOriginInfo: {
      sourceAccount: getMatrixOriginEmail_(),
      isMatrixSession: isMatrixAccountSession_(),
      contactsCount: matrixContactsMeta && Array.isArray(matrixContactsMeta.contacts) ? matrixContactsMeta.contacts.length : 0,
      contactsSyncedAt: (matrixContactsMeta && matrixContactsMeta.syncedAt) || '',
      calendarsCount: matrixCalendarsMeta && Array.isArray(matrixCalendarsMeta.calendars) ? matrixCalendarsMeta.calendars.length : 0,
      calendarsSyncedAt: (matrixCalendarsMeta && matrixCalendarsMeta.syncedAt) || '',
      groupsSyncedAt: (matrixGroupsMeta && matrixGroupsMeta.syncedAt) || '',
    },
    beds: baseData.beds,
    patients: baseData.patients,
    messages: baseData.messages,
    alerts: baseData.alerts,
    telemetry: telemetry,
    internalDirectory: baseData.internalDirectory || [],
    staffContacts: [],
    presenceMap: presenceMap,
    financialRecords: financialRecords,
    normativaConfig: (isAdmin || userCanAccessSection_(user, 'normativa')) ? (baseData.normativaConfig || getNormativaConfig_()) : getDefaultNormativaConfig_(),
    normativaDocs: (isAdmin || userCanAccessSection_(user, 'normativa')) ? (baseData.normativaDocs || []) : [],
    calendarRoles: calRoles,
    calendarConfig: calCfgMap,
    portalExecUrl: getPortalExecUrlSafe_(),
    currentUser: user,
    serverTime: new Date().toISOString(),
  };
  const todayDutyList = buildTodayDutyStaffList_(null, presenceMap);
  const isOnDutyToday = isUserOnDutyToday_(user, todayDutyList);
  payload.staffContacts = buildStaffRosterForChat_(presenceMap, todayDutyList);
  payload.editAccess = evaluateEditAccess_(user, todayDutyList);
  payload.isOnDutyToday = isOnDutyToday;
  payload.canManagePatients = Boolean(isAdmin || isOnDutyToday);

  if (isAdmin) {
    let adminCachedJson = null;
    try {
      adminCachedJson = cache.get('hce_uti_admin_v4');
    } catch (e) {}
    let adminData = null;
    if (adminCachedJson) {
      try { adminData = JSON.parse(adminCachedJson); } catch (e) { adminData = null; }
    }
    if (!adminData) {
      adminData = {
        staffList: readTabObjects_(TABS.STAFF),
        groupConfig: getGroupConfig_(),
        accessGroups: getAccessGroupsConfig_(),
        calendarConfig: calCfgMap,
        calendarRoles: calRoles,
        auditLogs: readTabObjects_(TABS.AUDIT).slice(-150).reverse(),
        accessLogs: readTabObjects_(TABS.ACCESS_LOG).slice(-150).reverse(),
        postgresConfig: getPostgresConfigForClient_(),
        utiRestConfig: getUtiRestConfigForClient_(),
        editAccessConfig: getEditAccessConfigForClient_(),
      };
      try {
        const admStr = JSON.stringify(adminData);
        if (admStr.length < 95000) cache.put('hce_uti_admin_v4', admStr, CONFIG.CACHE_TTL_SEC);
      } catch (e) {}
    }
    payload.staffList = adminData.staffList;
    payload.groupConfig = adminData.groupConfig;
    payload.accessGroups = adminData.accessGroups;
    payload.calendarConfig = adminData.calendarConfig;
    payload.calendarRoles = adminData.calendarRoles;
    payload.auditLogs = adminData.auditLogs;
    payload.accessLogs = adminData.accessLogs || [];
    payload.postgresConfig = adminData.postgresConfig || getPostgresConfigForClient_();
    payload.utiRestConfig = adminData.utiRestConfig || getUtiRestConfigForClient_();
    payload.editAccessConfig = adminData.editAccessConfig || getEditAccessConfigForClient_();
    payload.mobileVerifyConfig = getMobileVerifyConfigSafe_();
    payload.databaseInfo = getDatabaseInfoSafe_();
  }

  return payload;
}

function invalidateCache_() {
  resetConfigMemoryCache_();
  try {
    CacheService.getScriptCache().removeAll([
      'hce_uti_snapshot_v1', 'hce_uti_admin_v1',
      'hce_uti_snapshot_v3', 'hce_uti_admin_v3',
      'hce_uti_snapshot_v4', 'hce_uti_snapshot_v5', 'hce_uti_admin_v4',
      'hce_pg_cfg_v1', 'hce_acc_cfg_v1', 'hce_uti_rest_cfg_v1',
      ENCRYPTED_CONFIG_CACHE_KEY_,
    ]);
  } catch (e) {}
}

// ============================================================================
// MÓDULO 1: PACIENTES Y OCUPACIÓN
// ============================================================================

function admitPatient(form) {
  const user = requireClinicalUser_('ocupacion');
  assertCanManagePatients_(user);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const bedCode = String((form && form.bedCode) || '').trim().slice(0, 16);
    const fullName = String((form && form.fullName) || '').trim().slice(0, 120);
    const docId = String((form && form.documentId) || '').trim().slice(0, 32);
    if (!bedCode || !fullName) {
      throw new Error('Cama y nombre completo del paciente son obligatorios.');
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    // Protección contra envíos duplicados (doble clic o reintento en < 30s)
    const existingPatients = readTabObjects_(TABS.PATIENTS);
    const isDuplicateRecent = existingPatients.some(function (ep) {
      if (String(ep.status || '') !== 'active') return false;
      if (String(ep.bedId || '').trim().toUpperCase() !== bedCode.toUpperCase()) return false;
      if (String(ep.fullName || '').trim().toLowerCase() !== fullName.toLowerCase()) return false;
      if (docId && String(ep.documentId || '').trim().toLowerCase() !== docId.toLowerCase()) return false;
      const epMs = Date.parse(String(ep.admittedAt || ''));
      return !isNaN(epMs) && Math.abs(nowMs - epMs) <= 30000;
    });
    if (isDuplicateRecent) {
      return getLiveSnapshotInternal_(user);
    }

    const patId = 'pat_' + nowMs;
    const ageCfg = getAgeConfig_();
    const cls = classifyPatientAgeServer_({
      birthDate: form.birthDate || '',
      age: form.age,
      ageMonths: form.ageMonths,
      ageDays: form.ageDays,
      isPreterm: form.isPreterm,
      gestationalWeeks: form.gestationalWeeks,
      ageGroup: form.ageGroup,
      ageGroupManual: toBool_(form.ageGroupManual),
      admittedAt: now,
    }, ageCfg);

    const histNum = String(form.historyNumber || docId || patId).trim().slice(0, 40);
    const docName = String(form.attendingDoctor || user.displayName).trim().slice(0, 100);
    const docMeta = form.attendingDoctorMeta && typeof form.attendingDoctorMeta === 'object' ? form.attendingDoctorMeta : null;
    const treatingArr = docName ? [{
      id: docMeta && docMeta.id ? String(docMeta.id).slice(0, 64) : '',
      name: docName,
      role: (docMeta && docMeta.role ? String(docMeta.role) : 'Médico Tratante').slice(0, 120),
      specialty: (docMeta && docMeta.specialty ? String(docMeta.specialty) : '').slice(0, 100),
      phone: (docMeta && docMeta.phone ? String(docMeta.phone) : '').slice(0, 40),
      email: (docMeta && docMeta.email ? String(docMeta.email) : '').slice(0, 120),
    }] : [];

    const norm = normalizePatientNormativeFields_({
      careLevel: form.careLevel,
      sapsIIScore: form.sapsIIScore,
      prismIIIScore: form.prismIIIScore,
      ventilated: Boolean(form.ventilated),
      vasoactives: Boolean(form.vasoactives),
      isolation: Boolean(form.isolation),
      isolationType: form.isolationType,
      originUnit: form.originUnit,
      informedConsent: form.informedConsent,
      authorizedCompanion: form.authorizedCompanion,
      companionPhone: form.companionPhone,
      dischargeDestination: '',
      dischargedAt: '',
      referralEntity: '',
    }, cls.isPediatric);

    const patObj = {
      id: patId,
      bedId: bedCode,
      fullName: fullName,
      documentId: docId,
      historyNumber: histNum,
      birthDate: cls.birthDate,
      age: cls.age,
      ageMonths: cls.ageMonths,
      ageDays: cls.ageDays,
      isPreterm: cls.isPreterm,
      gestationalWeeks: cls.gestationalWeeks,
      ageGroup: cls.ageGroup,
      ageGroupManual: cls.ageGroupManual,
      sex: form.sex === 'F' ? 'F' : (form.sex === 'M' ? 'M' : 'M'),
      bloodType: String(form.bloodType || 'O+').slice(0, 8),
      admissionDiagnosis: String(form.diagnosis || '').trim().slice(0, 300),
      diagnosisCategory: String(form.diagnosisCategory || '').trim().slice(0, 80) || inferDiagnosisCategory_(form.diagnosis || ''),
      severity: form.severity || 'Vigilancia',
      careLevel: norm.careLevel,
      apacheScore: cls.isPediatric ? '' : (form.apacheScore !== '' && form.apacheScore != null ? Number(form.apacheScore) || 0 : 12),
      sofaScore: cls.isPediatric ? '' : (form.sofaScore !== '' && form.sofaScore != null ? Number(form.sofaScore) || 0 : 3),
      sapsIIScore: norm.sapsIIScore,
      prismIIIScore: norm.prismIIIScore,
      ventilated: Boolean(form.ventilated),
      vasoactives: norm.vasoactives,
      isolation: Boolean(form.isolation),
      isolationType: norm.isolationType,
      originUnit: norm.originUnit,
      allergies: String(form.allergies || 'Ninguna conocida').slice(0, 200),
      informedConsent: norm.informedConsent,
      authorizedCompanion: norm.authorizedCompanion,
      companionPhone: norm.companionPhone,
      attendingDoctor: docName,
      treatingDoctorsJson: JSON.stringify(treatingArr),
      status: 'active',
      admittedAt: now,
      dischargeDestination: '',
      dischargedAt: '',
      referralEntity: '',
      dischargeOutcome: '',
      deathCause: '',
      weightKg: form.weightKg !== undefined && form.weightKg !== '' && !isNaN(Number(form.weightKg)) ? Number(form.weightKg) : '',
      heightCm: form.heightCm !== undefined && form.heightCm !== '' && !isNaN(Number(form.heightCm)) ? Number(form.heightCm) : '',
      broselowZone: String(form.broselowZone || '').trim().slice(0, 48),
    };

    // Cerrar cualquier registro activo previo en la misma cama para evitar pacientes duplicados en Patients
    existingPatients.forEach(function (ep) {
      const epStatus = String(ep.status || '').trim().toLowerCase();
      if (epStatus !== 'active' && epStatus !== 'activo') return;
      if (canonicalBedKeyMobile_(ep.bedId, '') === canonicalBedKeyMobile_(bedCode, '') && ep.id) {
        updateRowByKey_(TABS.PATIENTS, 'id', String(ep.id), {
          status: 'discharged',
          dischargedAt: now,
          dischargeDestination: 'Reemplazado por nuevo ingreso',
        });
      }
    });

    appendObjectByHeaders_(TABS.PATIENTS, patObj, PATIENTS_HEADERS_);

    updateRowByKey_(TABS.BEDS, 'code', bedCode, {
      status: 'occupied',
      patientId: patId,
      patientName: fullName,
      severity: form.severity || 'Vigilancia',
      ventilated: Boolean(form.ventilated),
      isolation: Boolean(form.isolation),
      attendingDoctor: docName,
      assignedNurse: String(form.assignedNurse || 'Por asignar').slice(0, 100),
      updatedAt: now,
    });

    logAudit_(user.email, 'ADMISSION_PATIENT', bedCode + ' · ' + fullName, 'Ingreso (' + cls.ageGroup + ' / ' + norm.careLevel + ' / ' + (form.severity || 'Vigilancia') + ')');
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

function dischargePatient(bedCode, patientId, outcome, destination, referralEntity, deathCause) {
  const user = requireClinicalUser_('ocupacion');
  assertCanManagePatients_(user);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const now = new Date().toISOString();
    const validDestinations = ['Hospitalización', 'Hogar', 'Otra Institución', 'Morgue'];
    const rawDest = String(destination || '').trim();
    const cleanDest = validDestinations.indexOf(rawDest) !== -1
      ? rawDest
      : (outcome === 'transferred' ? 'Otra Institución' : 'Hospitalización');
    const cleanRef = cleanDest === 'Otra Institución' ? String(referralEntity || '').trim().slice(0, 180) : '';
    const isTransfer = outcome === 'transferred' || cleanDest === 'Otra Institución';

    let dischargeOutcome = 'Vivo';
    let cleanDeathCause = '';
    if (cleanDest === 'Morgue') {
      cleanDeathCause = String(deathCause || '').trim().slice(0, 220);
      let hoursStay = 48;
      try {
        const patRows = readTabObjects_(TABS.PATIENTS);
        const foundPat = patRows.find(function (r) { return String(r.id) === String(patientId); });
        if (foundPat && foundPat.admittedAt) {
          hoursStay = computeStayHours_(foundPat.admittedAt, now);
        }
      } catch (e) {}
      dischargeOutcome = hoursStay > 24 ? 'Fallecido >24h (Atribuible)' : 'Fallecido ≤24h';
    }

    updateRowByKey_(TABS.PATIENTS, 'id', patientId, {
      status: isTransfer ? 'transferred' : 'discharged',
      dischargeDestination: cleanDest,
      dischargedAt: now,
      referralEntity: cleanRef,
      dischargeOutcome: dischargeOutcome,
      deathCause: cleanDeathCause,
    });
    // Limpiar también cualquier fila activa residual duplicada en la misma cama
    try {
      const targetBedKey = canonicalBedKeyMobile_(bedCode, '');
      const patRowsCleanup = readTabObjects_(TABS.PATIENTS);
      patRowsCleanup.forEach(function (rp) {
        const rpSt = String(rp.status || '').trim().toLowerCase();
        if ((rpSt === 'active' || rpSt === 'activo') && rp.id && String(rp.id) !== String(patientId)) {
          if (targetBedKey && canonicalBedKeyMobile_(rp.bedId, '') === targetBedKey) {
            updateRowByKey_(TABS.PATIENTS, 'id', String(rp.id), {
              status: isTransfer ? 'transferred' : 'discharged',
              dischargeDestination: cleanDest,
              dischargedAt: now,
            });
          }
        }
      });
    } catch (e) {}
    updateRowByKey_(TABS.BEDS, 'code', bedCode, {
      status: 'cleaning',
      patientId: '',
      patientName: '',
      severity: 'Disponible',
      ventilated: false,
      attendingDoctor: '',
      updatedAt: now,
    });
    logAudit_(user.email, isTransfer ? 'TRANSFER_ICU' : 'DISCHARGE_ICU', bedCode, 'Egreso a: ' + cleanDest + (cleanRef ? (' (' + cleanRef + ')') : '') + ' · ' + dischargeOutcome);
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

function markBedReady(bedCode) {
  const user = requireClinicalUser_('ocupacion');
  assertCanManagePatients_(user);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    updateRowByKey_(TABS.BEDS, 'code', bedCode, {
      status: 'available',
      severity: 'Disponible',
      updatedAt: new Date().toISOString(),
    });
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// MÓDULO 3: ROLES DE GUARDIA (GOOGLE CALENDAR POR RUBRO CONFIGURABLE · DÍA / SEMANA)
// ============================================================================

function parseYmdInTz_(dateStr, tz) {
  const todayYmd = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : todayYmd;
  const parts = clean.split('-');
  return {
    ymd: clean,
    todayYmd: todayYmd,
    year: Number(parts[0]),
    month: Number(parts[1]) - 1,
    day: Number(parts[2]),
  };
}

function extractStaffName_(title, description) {
  const rawTitle = String(title || '').trim();
  if (!rawTitle) return '';
  const parts = rawTitle.split(/[·|\-\/–:]+/).map(function (p) { return p.trim(); }).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    if (/^(dr\.?|dra\.?|lcdo\.?|lcda\.?|enf\.?|res\.?)\s+/i.test(parts[i])) {
      return parts[i];
    }
  }
  if (parts.length > 1) {
    return parts[parts.length - 1];
  }
  const cleanDesc = String(description || '').trim();
  const match = cleanDesc.match(/(?:Dr\.?|Dra\.?|Lcdo\.?|Lcda\.?)\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)?/);
  if (match) return match[0];
  return rawTitle;
}

function normalizeCalendarApiEvent_(item, roleKey, roleLabel, calName) {
  const title = String(item.summary || 'Guardia UTI').trim();
  const desc = String(item.description || '').trim();
  const isAllDay = Boolean(item.start && item.start.date && !item.start.dateTime);
  let startIso = '';
  let endIso = '';
  let startDate = '';
  let endDate = '';
  if (isAllDay) {
    startDate = String(item.start.date).slice(0, 10);
    endDate = String((item.end && item.end.date) || item.start.date).slice(0, 10);
    const sp = startDate.split('-');
    const ep = endDate.split('-');
    startIso = new Date(Number(sp[0]), Number(sp[1]) - 1, Number(sp[2]), 0, 0, 0).toISOString();
    endIso = new Date(Number(ep[0]), Number(ep[1]) - 1, Number(ep[2]), 0, 0, 0).toISOString();
  } else {
    startIso = (item.start && item.start.dateTime) || new Date().toISOString();
    endIso = (item.end && item.end.dateTime) || startIso;
  }
  return {
    id: String(item.id || '') + '_' + roleKey,
    title: title,
    staffName: extractStaffName_(title, desc),
    description: desc,
    location: String(item.location || 'UTI - Hospital de Clínicas del Este'),
    start: startIso,
    end: endIso,
    startDate: startDate,
    endDate: endDate,
    allDay: isAllDay,
    roleCategory: roleKey,
    roleLabel: roleLabel,
    calendarName: calName,
  };
}

function getCalVersion_() {
  const sc = CacheService.getScriptCache();
  let ver = sc.get('hce_cal_ver');
  if (!ver) {
    ver = PropertiesService.getScriptProperties().getProperty('HCE_CAL_VER') || '1';
    try { sc.put('hce_cal_ver', ver, 600); } catch (e) {}
  }
  return ver;
}

function bumpCalVersion_() {
  const ver = String(Date.now());
  try { PropertiesService.getScriptProperties().setProperty('HCE_CAL_VER', ver); } catch (e) {}
  try { CacheService.getScriptCache().put('hce_cal_ver', ver, 600); } catch (e) {}
  try { CacheService.getUserCache().put('hce_cal_ver', ver, 21600); } catch (e) {}
}

function filterEventsInRange_(events, startMs, endMs, rangeStartYmd, rangeEndYmd) {
  return (events || []).filter(function (ev) {
    if (ev.allDay && ev.startDate && rangeStartYmd && rangeEndYmd) {
      const sd = String(ev.startDate).slice(0, 10);
      const ed = String(ev.endDate || ev.startDate).slice(0, 10);
      if (ed > sd) {
        return sd <= rangeEndYmd && ed > rangeStartYmd;
      }
      return sd >= rangeStartYmd && sd <= rangeEndYmd;
    }
    const s = new Date(ev.start).getTime();
    const e = new Date(ev.end).getTime();
    if (ev.allDay) {
      return s < endMs && e > startMs;
    }
    if (s === e) return s >= startMs && s <= endMs;
    return s <= endMs && e > startMs;
  });
}

function executeCalendarBatchV3_(token, includeList, uniqueCalIds, winStartIso, winEndIso) {
  const boundary = 'hce_uti_batch_' + Date.now();
  const parts = [];
  const listPartId = 'cal_list';

  if (includeList) {
    parts.push(
      '--' + boundary + '\r\n' +
      'Content-Type: application/http\r\n' +
      'Content-ID: <' + listPartId + '>\r\n\r\n' +
      'GET /calendar/v3/users/me/calendarList?maxResults=250&fields=' +
      encodeURIComponent('items(id,summary,description,accessRole,primary,timeZone)') + ' HTTP/1.1\r\n\r\n'
    );
  }

  const tMin = encodeURIComponent(winStartIso);
  const tMax = encodeURIComponent(winEndIso);
  const fields = encodeURIComponent('summary,accessRole,nextPageToken,items(id,summary,description,location,start,end)');

  uniqueCalIds.forEach(function (cid, idx) {
    parts.push(
      '--' + boundary + '\r\n' +
      'Content-Type: application/http\r\n' +
      'Content-ID: <ev_' + idx + '>\r\n\r\n' +
      'GET /calendar/v3/calendars/' + encodeURIComponent(cid) +
      '/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + tMin + '&timeMax=' + tMax + '&fields=' + fields + ' HTTP/1.1\r\n\r\n'
    );
  });

  if (parts.length === 0) return null;
  const payload = parts.join('') + '--' + boundary + '--\r\n';

  const resp = UrlFetchApp.fetch('https://www.googleapis.com/batch/calendar/v3', {
    method: 'post',
    headers: { Authorization: 'Bearer ' + token },
    contentType: 'multipart/mixed; boundary=' + boundary,
    payload: payload,
    muteHttpExceptions: true,
  });

  if (resp.getResponseCode() < 200 || resp.getResponseCode() >= 300) {
    return null;
  }

  const allHeaders = resp.getAllHeaders();
  let ctHeader = '';
  Object.keys(allHeaders).forEach(function (k) {
    if (String(k).toLowerCase() === 'content-type') ctHeader = String(allHeaders[k]);
  });
  const bMatch = ctHeader.match(/boundary=([^;\s"]+)/i);
  if (!bMatch) return null;

  const respBoundary = bMatch[1];
  const rawParts = resp.getContentText().split('--' + respBoundary);
  let parsedList = null;
  const eventsByCalId = {};
  const errorsByCalId = {};
  let anySubOk = false;

  rawParts.forEach(function (chunk) {
    if (!chunk || chunk.trim() === '--' || chunk.indexOf('{') === -1) return;
    const idMatch = chunk.match(/Content-ID:\s*<([^>]+)>/i);
    const cidTag = idMatch ? idMatch[1].replace(/^response-/i, '') : '';
    const httpMatch = chunk.match(/HTTP\/1\.[01]\s+(\d{3})/);
    const subCode = httpMatch ? Number(httpMatch[1]) : 0;

    const firstBrace = chunk.indexOf('{');
    const lastBrace = chunk.lastIndexOf('}');
    let json = null;
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try { json = JSON.parse(chunk.slice(firstBrace, lastBrace + 1)); } catch (e) {}
    }

    if (subCode < 200 || subCode >= 300) {
      if (cidTag.indexOf('ev_') === 0) {
        const idxErr = Number(cidTag.slice(3));
        const calIdErr = uniqueCalIds[idxErr];
        if (calIdErr) {
          errorsByCalId[calIdErr] = {
            code: subCode,
            message: (json && json.error && json.error.message) ? json.error.message : ('HTTP ' + subCode),
          };
        }
      }
      return;
    }

    if (!json) return;
    anySubOk = true;
    if (cidTag === listPartId) {
      parsedList = json;
    } else if (cidTag.indexOf('ev_') === 0) {
      const idx = Number(cidTag.slice(3));
      const calId = uniqueCalIds[idx];
      if (calId) eventsByCalId[calId] = json;
    }
  });

  if (!anySubOk) return null;
  return { listJson: parsedList, eventsByCalId: eventsByCalId, errorsByCalId: errorsByCalId };
}

/**
 * Retira en UNA SOLA consulta Batch (POST /batch/calendar/v3) o paralelo (UrlFetchApp.fetchAll)
 * tanto la lista de calendarios como una ventana de 35 días de eventos para todas las especialidades,
 * con recuperación individual por calendario si alguno falla dentro del lote, paginación y diagnóstico.
 */
function fetchCalendarBundleFast_(mode, dateStr, calRolesInput, includeCalendarList, forceRefresh, skipLegacyFallback) {
  const tz = Session.getScriptTimeZone() || 'America/Caracas';
  const cleanMode = mode === 'semana' ? 'semana' : 'dia';
  const parsed = parseYmdInTz_(dateStr, tz);
  let calRoles = null;
  if (Array.isArray(calRolesInput)) {
    calRoles = normalizeCalendarRolesArray_(calRolesInput);
  } else if (calRolesInput && typeof calRolesInput === 'object') {
    calRoles = getCalendarRolesConfig_().map(function (r) {
      return {
        key: r.key,
        label: r.label,
        calendarId: calRolesInput[r.key] != null ? String(calRolesInput[r.key]).trim() : r.calendarId,
        shiftGroup: r.shiftGroup || (r.key === 'otras' ? 'otros' : 'interno'),
        assignedEntries: r.assignedEntries || '',
      };
    });
  } else {
    calRoles = getCalendarRolesConfig_();
  }

  const calCfgMap = {};
  calRoles.forEach(function (r) { calCfgMap[r.key] = r.calendarId || ''; });

  let start = new Date(parsed.year, parsed.month, parsed.day, 0, 0, 0, 0);
  let end = new Date(parsed.year, parsed.month, parsed.day, 23, 59, 59, 999);
  if (cleanMode === 'semana') {
    const dow = start.getDay();
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    start = new Date(parsed.year, parsed.month, parsed.day + diffToMon, 0, 0, 0, 0);
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  }

  // Ventana extendida de 35 días (-14 a +21) para navegar Día/Semana al instante en el navegador
  const winStart = new Date(parsed.year, parsed.month, parsed.day - 14, 0, 0, 0, 0);
  const winEnd = new Date(parsed.year, parsed.month, parsed.day + 21, 23, 59, 59, 999);

  const rangeStart = Utilities.formatDate(start, tz, 'yyyy-MM-dd');
  const rangeEnd = Utilities.formatDate(end, tz, 'yyyy-MM-dd');
  const windowStartYmd = Utilities.formatDate(winStart, tz, 'yyyy-MM-dd');
  const windowEndYmd = Utilities.formatDate(winEnd, tz, 'yyyy-MM-dd');

  const cfgSig = calRoles.map(function (r) {
    return r.key + ':' + r.label + ':' + (r.shiftGroup || 'interno') + ':' + resolveMatrixCalendarId_(r.calendarId || '');
  }).join('|');
  const cfgHash = fastHash_(cfgSig || 'empty');
  const isMatrix = isMatrixAccountSession_();
  const matrixEmail = getMatrixOriginEmail_();
  const scriptCache = CacheService.getScriptCache();
  const calVer = getCalVersion_();
  const listCacheKey = 'hce_cal_list_v3_' + calVer;
  const winCacheKey = 'hce_win_v3_' + calVer + '_' + windowStartYmd + '_' + windowEndYmd + '_' + cfgHash;

  let availableCalendars = null;
  let cachedWindow = null;

  if (!forceRefresh) {
    if (includeCalendarList) {
      const lj = scriptCache.get(listCacheKey);
      if (lj) {
        try { availableCalendars = JSON.parse(lj); } catch (e) { availableCalendars = null; }
      }
      if (!availableCalendars) {
        const savedListObj = readChunkedConfigJson_('MATRIX_CALENDARS_JSON');
        if (savedListObj && Array.isArray(savedListObj.calendars)) {
          availableCalendars = savedListObj.calendars;
        }
      }
    }
    const wj = scriptCache.get(winCacheKey);
    if (wj) {
      try { cachedWindow = JSON.parse(wj); } catch (e) { cachedWindow = null; }
    }
  }

  // Las cuentas no-matriz NUNCA consultan users/me/calendarList ni sus calendarios personales:
  // leen exclusivamente el catálogo de la cuenta matriz guardado en MATRIX_CALENDARS_JSON.
  if (includeCalendarList && !isMatrix && !availableCalendars) {
    const savedListObj = readChunkedConfigJson_('MATRIX_CALENDARS_JSON');
    availableCalendars = (savedListObj && Array.isArray(savedListObj.calendars)) ? savedListObj.calendars : [];
  }

  const needList = Boolean(includeCalendarList && isMatrix && (!availableCalendars || forceRefresh));
  const needShifts = !cachedWindow;

  if (!needList && !needShifts) {
    return {
      availableCalendars: availableCalendars || [],
      shiftsData: {
        mode: cleanMode,
        anchorDate: parsed.ymd,
        todayYmd: parsed.todayYmd,
        rangeStart: rangeStart,
        rangeEnd: rangeEnd,
        windowStart: cachedWindow.windowStart,
        windowEnd: cachedWindow.windowEnd,
        calendarConfig: calCfgMap,
        calendarRoles: calRoles,
        calendarStatuses: cachedWindow.calendarStatuses || [],
        apiMode: 'cache',
        matrixOriginEmail: matrixEmail,
        windowShifts: cachedWindow.windowShifts,
        shifts: filterEventsInRange_(cachedWindow.windowShifts, start.getTime(), end.getTime(), rangeStart, rangeEnd),
      },
    };
  }

  const targets = [];
  calRoles.forEach(function (meta) {
    const rawCid = String(meta.calendarId || '').trim();
    if (rawCid) {
      targets.push({ key: meta.key, label: meta.label, id: resolveMatrixCalendarId_(rawCid) });
    }
  });
  const usingPrimaryFallback = targets.length === 0;
  if (usingPrimaryFallback) {
    const firstRole = calRoles[0] || { key: 'intensivistas', label: 'Guardia Principal' };
    targets.push({ key: firstRole.key, label: firstRole.label, id: matrixEmail });
  }

  const groupedTargets = {};
  const uniqueCalIds = [];
  targets.forEach(function (t) {
    if (!groupedTargets[t.id]) {
      groupedTargets[t.id] = [];
      uniqueCalIds.push(t.id);
    }
    groupedTargets[t.id].push(t);
  });

  function mapCalendarList(items) {
    return (items || []).map(function (c) {
      return {
        id: c.id,
        name: c.summary || c.id,
        description: c.description || '',
        accessRole: c.accessRole || '',
        isOwnedByMe: c.accessRole === 'owner',
        primary: Boolean(c.primary),
        timeZone: c.timeZone || 'America/Caracas',
        sourceAccount: matrixEmail,
      };
    });
  }

  let fetchedCalendars = availableCalendars;
  const eventsByCalId = {};
  const errorsByCalId = {};
  let apiMode = 'cache';
  const tMin = encodeURIComponent(winStart.toISOString());
  const tMax = encodeURIComponent(winEnd.toISOString());
  const evFields = encodeURIComponent('summary,accessRole,nextPageToken,items(id,summary,description,location,start,end)');

  // 1) Ruta Batch única: 1 sola petición HTTP a /batch/calendar/v3
  try {
    const token = ScriptApp.getOAuthToken();
    const batchRes = executeCalendarBatchV3_(
      token,
      needList,
      needShifts ? uniqueCalIds : [],
      winStart.toISOString(),
      winEnd.toISOString()
    );
    if (batchRes) {
      apiMode = 'batch_v3';
      if (needList && batchRes.listJson) {
        fetchedCalendars = mapCalendarList(batchRes.listJson.items);
      }
      if (needShifts) {
        Object.keys(batchRes.eventsByCalId || {}).forEach(function (cid) {
          eventsByCalId[cid] = batchRes.eventsByCalId[cid];
        });
        Object.keys(batchRes.errorsByCalId || {}).forEach(function (cid) {
          errorsByCalId[cid] = batchRes.errorsByCalId[cid];
        });
      }
    }
  } catch (e) {}

  // Paginar si algún calendario devuelto en batch tiene nextPageToken
  if (needShifts) {
    try {
      const token = ScriptApp.getOAuthToken();
      const headers = { Authorization: 'Bearer ' + token };
      Object.keys(eventsByCalId).forEach(function (cid) {
        let json = eventsByCalId[cid];
        let pageGuard = 0;
        while (json && json.nextPageToken && pageGuard < 5) {
          pageGuard += 1;
          const nextResp = UrlFetchApp.fetch(
            'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(cid) +
            '/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + tMin + '&timeMax=' + tMax +
            '&pageToken=' + encodeURIComponent(json.nextPageToken) + '&fields=' + evFields,
            { method: 'get', headers: headers, muteHttpExceptions: true }
          );
          if (nextResp.getResponseCode() < 200 || nextResp.getResponseCode() >= 300) break;
          const nextJson = JSON.parse(nextResp.getContentText() || '{}');
          json.items = (json.items || []).concat(nextJson.items || []);
          json.nextPageToken = nextJson.nextPageToken || null;
        }
      });
    } catch (e) {}
  }

  // Determinar qué calendarios faltaron o fallaron en batch
  let missingList = needList && !fetchedCalendars;
  let missingCalIds = needShifts
    ? uniqueCalIds.filter(function (cid) { return !eventsByCalId[cid]; })
    : [];

  // 2) Ruta paralela UrlFetchApp.fetchAll para lista o calendarios faltantes
  if (missingList || missingCalIds.length > 0) {
    try {
      const token = ScriptApp.getOAuthToken();
      const headers = { Authorization: 'Bearer ' + token };
      const reqs = [];
      const metaReqs = [];

      if (missingList) {
        reqs.push({
          url: 'https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250&fields=' +
            encodeURIComponent('items(id,summary,description,accessRole,primary,timeZone)'),
          method: 'get',
          headers: headers,
          muteHttpExceptions: true,
        });
        metaReqs.push({ type: 'list' });
      }

      missingCalIds.forEach(function (cid) {
        reqs.push({
          url: 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(cid) +
            '/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + tMin + '&timeMax=' + tMax + '&fields=' + evFields,
          method: 'get',
          headers: headers,
          muteHttpExceptions: true,
        });
        metaReqs.push({ type: 'events', calId: cid });
      });

      if (reqs.length > 0) {
        const responses = UrlFetchApp.fetchAll(reqs);
        let anyOk = false;
        for (let i = 0; i < responses.length; i++) {
          const code = responses[i].getResponseCode();
          const txt = responses[i].getContentText() || '{}';
          let json = null;
          try { json = JSON.parse(txt); } catch (pe) { json = {}; }
          if (code >= 200 && code < 300) {
            anyOk = true;
            if (metaReqs[i].type === 'list') {
              fetchedCalendars = mapCalendarList(json.items);
            } else if (metaReqs[i].type === 'events') {
              const cidOk = metaReqs[i].calId;
              let pageGuard = 0;
              while (json.nextPageToken && pageGuard < 5) {
                pageGuard += 1;
                const nextResp = UrlFetchApp.fetch(
                  'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(cidOk) +
                  '/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + tMin + '&timeMax=' + tMax +
                  '&pageToken=' + encodeURIComponent(json.nextPageToken) + '&fields=' + evFields,
                  { method: 'get', headers: headers, muteHttpExceptions: true }
                );
                if (nextResp.getResponseCode() < 200 || nextResp.getResponseCode() >= 300) break;
                const nextJson = JSON.parse(nextResp.getContentText() || '{}');
                json.items = (json.items || []).concat(nextJson.items || []);
                json.nextPageToken = nextJson.nextPageToken || null;
              }
              eventsByCalId[cidOk] = json;
              delete errorsByCalId[cidOk];
            }
          } else if (metaReqs[i].type === 'events') {
            errorsByCalId[metaReqs[i].calId] = {
              code: code,
              message: (json && json.error && json.error.message) ? json.error.message : ('HTTP ' + code),
            };
          }
        }
        if (anyOk && apiMode === 'cache') apiMode = 'fetchAll_v3';
      }
    } catch (e) {}
  }

  // 3) Calendar Advanced Service v3 solo para lista o calendarios aún faltantes
  missingList = needList && !fetchedCalendars;
  missingCalIds = needShifts
    ? uniqueCalIds.filter(function (cid) { return !eventsByCalId[cid]; })
    : [];

  if (missingList && typeof Calendar !== 'undefined' && Calendar.CalendarList) {
    try {
      const listResp = Calendar.CalendarList.list({
        maxResults: 250,
        fields: 'items(id,summary,description,accessRole,primary,timeZone)',
      });
      if (apiMode === 'cache') apiMode = 'calendar_adv_v3';
      fetchedCalendars = mapCalendarList(listResp.items);
    } catch (e) {}
  }

  if (missingCalIds.length > 0 && typeof Calendar !== 'undefined' && Calendar.Events) {
    missingCalIds.forEach(function (cid) {
      try {
        const collected = [];
        let summaryName = '';
        let pageTok = '';
        let guard = 0;
        do {
          const opts = {
            timeMin: winStart.toISOString(),
            timeMax: winEnd.toISOString(),
            singleEvents: true,
            orderBy: 'startTime',
            maxResults: 250,
            fields: 'summary,nextPageToken,items(id,summary,description,location,start,end)',
          };
          if (pageTok) opts.pageToken = pageTok;
          const evResp = Calendar.Events.list(cid, opts);
          if (!summaryName && evResp.summary) summaryName = evResp.summary;
          if (evResp.items && evResp.items.length) {
            Array.prototype.push.apply(collected, evResp.items);
          }
          pageTok = evResp.nextPageToken || '';
          guard += 1;
        } while (pageTok && guard < 5);

        eventsByCalId[cid] = { summary: summaryName, items: collected };
        delete errorsByCalId[cid];
        if (apiMode === 'cache') apiMode = 'calendar_adv_v3';
      } catch (err) {
        if (!errorsByCalId[cid]) {
          errorsByCalId[cid] = { code: 0, message: err && err.message ? err.message : String(err) };
        }
      }
    });
  }

  // 4) Si skipLegacyFallback está activo (arranque inicial) y no obtuvimos nada aún, intentar respaldo matriz
  missingCalIds = needShifts
    ? uniqueCalIds.filter(function (cid) { return !eventsByCalId[cid]; })
    : [];
  if (skipLegacyFallback && needShifts && Object.keys(eventsByCalId).length === 0) {
    const quickMatrixSnap = readChunkedConfigJson_('MATRIX_CALENDAR_SHIFTS_JSON');
    if (quickMatrixSnap && Array.isArray(quickMatrixSnap.windowShifts)) {
      const snapShifts = filterEventsInRange_(quickMatrixSnap.windowShifts, winStart.getTime(), winEnd.getTime(), windowStartYmd, windowEndYmd);
      return {
        availableCalendars: fetchedCalendars || [],
        shiftsData: {
          mode: cleanMode,
          anchorDate: parsed.ymd,
          todayYmd: parsed.todayYmd,
          rangeStart: rangeStart,
          rangeEnd: rangeEnd,
          windowStart: windowStartYmd,
          windowEnd: windowEndYmd,
          calendarConfig: calCfgMap,
          calendarRoles: calRoles,
          calendarStatuses: quickMatrixSnap.calendarStatuses || [],
          apiMode: 'matrix_snapshot',
          matrixOriginEmail: matrixEmail,
          windowShifts: snapShifts,
          shifts: filterEventsInRange_(snapShifts, start.getTime(), end.getTime(), rangeStart, rangeEnd),
        },
      };
    }
    return {
      availableCalendars: fetchedCalendars || [],
      shiftsData: null,
    };
  }

  // 5) Respaldo CalendarApp clásico SOLO para lista de la cuenta matriz o calendarios explícitos compartidos
  if (needList && isMatrix && !fetchedCalendars) {
    apiMode = 'calendar_app';
    fetchedCalendars = CalendarApp.getAllCalendars().map(function (c) {
      return {
        id: c.getId(),
        name: c.getName(),
        description: c.getDescription() || '',
        accessRole: c.isOwnedByMe() ? 'owner' : 'reader',
        isOwnedByMe: c.isOwnedByMe(),
        timeZone: c.getTimeZone() || 'America/Caracas',
        sourceAccount: matrixEmail,
      };
    });
  }

  const legacyExtraEvents = [];
  let legacyNarrowUsed = false;
  if (needShifts && !skipLegacyFallback && missingCalIds.length > 0) {
    if (Object.keys(eventsByCalId).length === 0) {
      apiMode = 'calendar_app';
      legacyNarrowUsed = true;
    }
    missingCalIds.forEach(function (cid) {
      try {
        const cal = (cid === 'primary' && isMatrix)
          ? CalendarApp.getDefaultCalendar()
          : CalendarApp.getCalendarById(cid);
        if (!cal) return;
        const calName = cal.getName() || 'Calendario';
        const rawEvents = cal.getEvents(winStart, winEnd);
        const roles = groupedTargets[cid] || [];
        rawEvents.forEach(function (ev) {
          const title = ev.getTitle() || 'Guardia UTI';
          const desc = ev.getDescription() || '';
          const loc = ev.getLocation() || 'UTI - Hospital de Clínicas del Este';
          const allDay = ev.isAllDayEvent();
          const stDateObj = ev.getStartTime();
          const enDateObj = ev.getEndTime();
          const stIso = stDateObj.toISOString();
          const enIso = enDateObj.toISOString();
          const sdYmd = allDay ? Utilities.formatDate(stDateObj, tz, 'yyyy-MM-dd') : '';
          const edYmd = allDay ? Utilities.formatDate(enDateObj, tz, 'yyyy-MM-dd') : '';
          const staff = extractStaffName_(title, desc);
          roles.forEach(function (t) {
            legacyExtraEvents.push({
              id: ev.getId() + '_' + t.key,
              title: title,
              staffName: staff,
              description: desc,
              location: loc,
              start: stIso,
              end: enIso,
              startDate: sdYmd,
              endDate: edYmd,
              allDay: allDay,
              roleCategory: t.key,
              roleLabel: t.label,
              calendarName: calName,
            });
          });
        });
        eventsByCalId[cid] = { summary: calName, items: [], _handledByLegacy: true };
        delete errorsByCalId[cid];
      } catch (e) {
        if (!errorsByCalId[cid]) {
          errorsByCalId[cid] = { code: 0, message: e && e.message ? e.message : String(e) };
        }
      }
    });
  }

  let fetchedWindowShifts = [];
  if (needShifts) {
    uniqueCalIds.forEach(function (cid) {
      const json = eventsByCalId[cid];
      if (!json || json._handledByLegacy) return;
      const roles = groupedTargets[cid] || [];
      roles.forEach(function (t) {
        const calName = json.summary || t.label;
        (json.items || []).forEach(function (item) {
          fetchedWindowShifts.push(normalizeCalendarApiEvent_(item, t.key, t.label, calName));
        });
      });
    });
    if (legacyExtraEvents.length > 0) {
      Array.prototype.push.apply(fetchedWindowShifts, legacyExtraEvents);
    }
  }

  if (fetchedCalendars && needList && isMatrix) {
    fetchedCalendars.sort(function (a, b) {
      if (a.primary && !b.primary) return -1;
      if (!a.primary && b.primary) return 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    try {
      saveChunkedConfigJson_('MATRIX_CALENDARS_JSON', {
        sourceAccount: matrixEmail,
        syncedAt: new Date().toISOString(),
        calendars: fetchedCalendars,
      });
    } catch (e) {}
    try { scriptCache.put(listCacheKey, JSON.stringify(fetchedCalendars), 600); } catch (e) {}
  }

  let shiftsDataOut = null;
  if (needShifts) {
    let usedMatrixSnapshotFallback = false;
    const savedMatrixShifts = (!isMatrix && Object.keys(errorsByCalId).length > 0)
      ? readChunkedConfigJson_('MATRIX_CALENDAR_SHIFTS_JSON')
      : null;

    if (savedMatrixShifts && Array.isArray(savedMatrixShifts.windowShifts)) {
      const recoveredRoleKeys = {};
      calRoles.forEach(function (r) {
        const cid = r.calendarId ? resolveMatrixCalendarId_(r.calendarId) : (usingPrimaryFallback ? matrixEmail : '');
        if (!cid) return;
        if (errorsByCalId[cid]) {
          recoveredRoleKeys[r.key] = cid;
        }
      });
      if (Object.keys(recoveredRoleKeys).length > 0) {
        usedMatrixSnapshotFallback = true;
        const winStartMs = winStart.getTime();
        const winEndMs = winEnd.getTime();
        savedMatrixShifts.windowShifts.forEach(function (ev) {
          if (recoveredRoleKeys[ev.roleCategory]) {
            const evStart = new Date(ev.start).getTime();
            const evEnd = new Date(ev.end).getTime();
            if (evEnd >= winStartMs && evStart <= winEndMs) {
              fetchedWindowShifts.push(ev);
            }
          }
        });
        Object.keys(recoveredRoleKeys).forEach(function (rk) {
          delete errorsByCalId[recoveredRoleKeys[rk]];
          eventsByCalId[recoveredRoleKeys[rk]] = { summary: 'Calendario Matriz (' + matrixEmail + ')', items: [], _fromSnapshot: true };
        });
        if (apiMode === 'cache' || apiMode === 'calendar_app') apiMode = 'matrix_snapshot';
      }
    }

    fetchedWindowShifts.sort(function (a, b) {
      return a.start < b.start ? -1 : a.start > b.start ? 1 : 0;
    });

    const filteredToday = filterEventsInRange_(fetchedWindowShifts, start.getTime(), end.getTime(), rangeStart, rangeEnd);
    const calendarStatuses = calRoles.map(function (r) {
      const cid = r.calendarId ? resolveMatrixCalendarId_(r.calendarId) : '';
      const evsInWindow = fetchedWindowShifts.filter(function (ev) { return ev.roleCategory === r.key; });
      const evsInRange = filteredToday.filter(function (ev) { return ev.roleCategory === r.key; });
      if (!cid && !usingPrimaryFallback) {
        return {
          key: r.key,
          label: r.label,
          shiftGroup: r.shiftGroup || 'interno',
          calendarId: '',
          status: 'unassigned',
          windowCount: 0,
          rangeCount: 0,
          httpCode: 0,
          error: 'Sin Google Calendar asignado en Configuración',
        };
      }
      const effCid = cid || matrixEmail;
      const errObj = errorsByCalId[effCid];
      const calMeta = eventsByCalId[effCid];
      if (errObj) {
        return {
          key: r.key,
          label: r.label,
          shiftGroup: r.shiftGroup || 'interno',
          calendarId: cid || matrixEmail,
          status: 'error',
          windowCount: 0,
          rangeCount: 0,
          httpCode: errObj.code || 0,
          error: errObj.message || 'Sin acceso al calendario matriz (requiere permiso lector o sincronización de cuenta matriz)',
        };
      }
      if (calMeta && calMeta.accessRole === 'freeBusyReader') {
        return {
          key: r.key,
          label: r.label,
          shiftGroup: r.shiftGroup || 'interno',
          calendarId: cid || matrixEmail,
          status: 'freebusy',
          windowCount: evsInWindow.length,
          rangeCount: evsInRange.length,
          httpCode: 200,
          error: 'Calendario compartido solo como Libre/Ocupado (sin detalles)',
        };
      }
      return {
        key: r.key,
        label: r.label,
        shiftGroup: r.shiftGroup || 'interno',
        calendarId: cid || matrixEmail,
        calendarSummary: (calMeta && calMeta.summary) ? calMeta.summary : r.label,
        status: evsInRange.length > 0 ? 'ok' : 'empty',
        windowCount: evsInWindow.length,
        rangeCount: evsInRange.length,
        httpCode: 200,
        error: '',
      };
    });

    const hasAnyCalError = Object.keys(errorsByCalId).length > 0;
    const effWinStart = windowStartYmd;
    const effWinEnd = windowEndYmd;
    if (isMatrix && !legacyNarrowUsed && !hasAnyCalError) {
      try {
        saveChunkedConfigJson_('MATRIX_CALENDAR_SHIFTS_JSON', {
          sourceAccount: matrixEmail,
          syncedAt: new Date().toISOString(),
          windowStart: effWinStart,
          windowEnd: effWinEnd,
          windowShifts: fetchedWindowShifts,
          calendarStatuses: calendarStatuses,
        });
      } catch (e) {}
    }
    if (!legacyNarrowUsed && !hasAnyCalError) {
      try {
        scriptCache.put(winCacheKey, JSON.stringify({
          windowStart: effWinStart,
          windowEnd: effWinEnd,
          windowShifts: fetchedWindowShifts,
          calendarStatuses: calendarStatuses,
        }), 120);
      } catch (e) {}
    }

    shiftsDataOut = {
      mode: cleanMode,
      anchorDate: parsed.ymd,
      todayYmd: parsed.todayYmd,
      rangeStart: rangeStart,
      rangeEnd: rangeEnd,
      windowStart: effWinStart,
      windowEnd: effWinEnd,
      calendarConfig: calCfgMap,
      calendarRoles: calRoles,
      calendarStatuses: calendarStatuses,
      apiMode: apiMode,
      matrixOriginEmail: matrixEmail,
      usedMatrixSnapshotFallback: usedMatrixSnapshotFallback,
      windowShifts: fetchedWindowShifts,
      shifts: filteredToday,
    };
  }

  try {
    syncMobilePortalCache_(shiftsDataOut);
  } catch (mobCalErr) {}

  return {
    availableCalendars: fetchedCalendars || [],
    shiftsData: shiftsDataOut,
  };
}

function getCalendarShifts(mode, dateStr, forceRefresh) {
  requireClinicalUser_('guardias');
  return fetchCalendarBundleFast_(mode, dateStr, null, false, Boolean(forceRefresh), false).shiftsData;
}

function getCalendarWorkspaceBundle(mode, dateStr, forceRefresh) {
  const user = requireClinicalUser_('guardias');
  return fetchCalendarBundleFast_(mode, dateStr, null, user.role === 'admin' || userCanAccessSection_(user, 'admin'), Boolean(forceRefresh), false);
}

function createCalendarShift(payload) {
  const user = requireClinicalUser_('guardias');
  if (!user.canManageCalendarShifts && user.role !== 'admin') {
    throw new Error('No tienes permiso para programar guardias en Google Calendar.');
  }
  const calRoles = getCalendarRolesConfig_();
  const roleKey = String(payload.roleCategory || (calRoles[0] && calRoles[0].key) || 'intensivistas');
  const matchedRole = calRoles.find(function (r) { return r.key === roleKey; });
  const rawChosenId = matchedRole ? matchedRole.calendarId : '';
  const anyRoleHasCal = calRoles.some(function (r) { return Boolean(r.calendarId); });

  const branding = getBrandingConfig_();
  const locText = String((branding.areaName || 'Área Clínica') + ' · ' + (branding.centerName || 'Centro Clínico')).slice(0, 140);
  const titleStr = String(payload.title || 'Guardia ' + (branding.areaName || '')).slice(0, 140);
  const descStr = String(payload.description || '').slice(0, 400);
  const startDt = new Date(payload.startIso);
  const endDt = new Date(payload.endIso);

  if (matchedRole && !rawChosenId && anyRoleHasCal) {
    throw new Error('El rubro "' + matchedRole.label + '" no tiene un Google Calendar asignado en Configuración. Asígnalo antes de programar la guardia.');
  }

  const chosenId = rawChosenId ? resolveMatrixCalendarId_(rawChosenId) : getMatrixOriginEmail_();
  let cal = chosenId ? CalendarApp.getCalendarById(chosenId) : null;
  if (!cal && isMatrixAccountSession_() && !anyRoleHasCal) {
    cal = CalendarApp.getDefaultCalendar();
  }

  let createdTitle = titleStr;
  if (cal) {
    const ev = cal.createEvent(titleStr, startDt, endDt, {
      description: descStr,
      location: locText,
    });
    createdTitle = ev.getTitle();
  } else if (chosenId) {
    let createdRest = false;
    try {
      if (typeof Calendar !== 'undefined' && Calendar.Events) {
        Calendar.Events.insert({
          summary: titleStr,
          description: descStr,
          location: locText,
          start: { dateTime: startDt.toISOString() },
          end: { dateTime: endDt.toISOString() },
        }, chosenId);
        createdRest = true;
      }
    } catch (advErr) {}

    if (!createdRest) {
      try {
        const resp = UrlFetchApp.fetch(
          'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(chosenId) + '/events',
          {
            method: 'post',
            contentType: 'application/json',
            headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
            payload: JSON.stringify({
              summary: titleStr,
              description: descStr,
              location: locText,
              start: { dateTime: startDt.toISOString() },
              end: { dateTime: endDt.toISOString() },
            }),
            muteHttpExceptions: true,
          }
        );
        if (resp.getResponseCode() >= 200 && resp.getResponseCode() < 300) {
          createdRest = true;
        }
      } catch (httpErr) {}
    }

    if (!createdRest) {
      throw new Error('No tienes permiso de escritura en el Google Calendar de "' + (matchedRole ? matchedRole.label : roleKey) + '". Solicita permiso "Hacer cambios en eventos" al propietario del calendario.');
    }
  } else {
    throw new Error('No se encontró un calendario válido para programar la guardia.');
  }

  logAudit_(user.email, 'CALENDAR_SHIFT_CREATE', createdTitle, payload.startIso);
  bumpCalVersion_();
  return getCalendarShifts(payload.mode || 'dia', payload.anchorDate || '', true);
}

// ============================================================================
// MÓDULO 4: DIRECTORIO MÉDICO Y DIRECTORIO INTERNO
// ============================================================================

function syncMatrixContactsDirectory_(forceRefresh) {
  const matrixEmail = getMatrixOriginEmail_();
  const scriptCache = CacheService.getScriptCache();
  const cacheKey = 'hce_matrix_contacts_v2';

  if (forceRefresh) {
    try { scriptCache.remove(cacheKey); } catch (e) {}
  } else {
    const cached = scriptCache.get(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {}
    }
  }

  const savedMatrix = readChunkedConfigJson_('MATRIX_CONTACTS_DIRECTORY_JSON');

  // Seguridad estricta: si la sesión NO es la cuenta matriz, NUNCA consultar people/me del visitante.
  // Se retorna únicamente el directorio persistido de la cuenta matriz (en modo solo lectura).
  if (!isMatrixAccountSession_()) {
    if (savedMatrix && Array.isArray(savedMatrix.contacts)) {
      const outNonMatrix = {
        contacts: savedMatrix.contacts,
        labels: savedMatrix.labels || [],
        sourceAccount: savedMatrix.sourceAccount || matrixEmail,
        syncedAt: savedMatrix.syncedAt || '',
        isMatrixOrigin: true,
        readOnly: true,
        needsMatrixSync: false,
      };
      try {
        const s = JSON.stringify(outNonMatrix);
        if (s.length < 95000) scriptCache.put(cacheKey, s, 600);
      } catch (e) {}
      return outNonMatrix;
    }
    return {
      contacts: [],
      labels: [],
      sourceAccount: matrixEmail,
      syncedAt: '',
      isMatrixOrigin: true,
      readOnly: true,
      needsMatrixSync: true,
    };
  }

  if (!forceRefresh && savedMatrix && Array.isArray(savedMatrix.contacts)) {
    const cachedOut = {
      contacts: savedMatrix.contacts,
      labels: savedMatrix.labels || [],
      sourceAccount: savedMatrix.sourceAccount || matrixEmail,
      syncedAt: savedMatrix.syncedAt || '',
      isMatrixOrigin: true,
      readOnly: true,
      needsMatrixSync: false,
    };
    try {
      const s = JSON.stringify(cachedOut);
      if (s.length < 95000) scriptCache.put(cacheKey, s, 600);
    } catch (e) {}
    return cachedOut;
  }

  const contacts = [];
  const labelSet = {};
  let apiSucceeded = false;
  try {
    if (typeof People !== 'undefined' && People.People && People.People.Connections) {
      const groupNameByRes = {};
      try {
        if (People.ContactGroups && People.ContactGroups.list) {
          const grpResp = People.ContactGroups.list({ pageSize: 200 });
          (grpResp.contactGroups || []).forEach(function (g) {
            if (g.groupType === 'USER_CONTACT_GROUP' || g.resourceName === 'contactGroups/starred') {
              const gLabel = g.resourceName === 'contactGroups/starred'
                ? 'Destacados'
                : String(g.formattedName || g.name || '').trim();
              if (gLabel) {
                groupNameByRes[g.resourceName] = gLabel;
                labelSet[gLabel] = true;
              }
            }
          });
        }
      } catch (ge) {}

      let pageToken = '';
      let pageGuard = 0;
      let globalIdx = 0;
      do {
        const listOpts = {
          personFields: 'names,emailAddresses,phoneNumbers,organizations,memberships',
          pageSize: 500,
        };
        if (pageToken) listOpts.pageToken = pageToken;
        const resp = People.People.Connections.list('people/me', listOpts);
        apiSucceeded = true;
        (resp.connections || []).forEach(function (p) {
          const name = (p.names && p.names[0] && p.names[0].displayName) || '';
          const phone = (p.phoneNumbers && p.phoneNumbers[0] && p.phoneNumbers[0].value) || '';
          const email = (p.emailAddresses && p.emailAddresses[0] && p.emailAddresses[0].value) || '';
          const org = (p.organizations && p.organizations[0] && p.organizations[0].title) || 'Contacto Matriz';
          const cLabels = [];
          (p.memberships || []).forEach(function (m) {
            const resName = m.contactGroupMembership && m.contactGroupMembership.contactGroupResourceName;
            if (resName && groupNameByRes[resName]) {
              const lbl = groupNameByRes[resName];
              if (cLabels.indexOf(lbl) === -1) cLabels.push(lbl);
            }
          });
          if (cLabels.length === 0) {
            cLabels.push('Google Contacts');
            labelSet['Google Contacts'] = true;
          }
          if (name || phone || email) {
            contacts.push({
              id: 'gm_' + globalIdx,
              name: name || email || 'Contacto',
              role: org,
              specialty: cLabels[0] || 'Google Contacts',
              labels: cLabels,
              phone: phone,
              email: email,
              source: 'Google Contacts (' + matrixEmail + ')',
            });
            globalIdx += 1;
          }
        });
        pageToken = resp.nextPageToken || '';
        pageGuard += 1;
      } while (pageToken && pageGuard < 3);
    }
  } catch (e) {
    traceLog_('syncMatrixContactsDirectory_.warn', { message: e && e.message ? e.message : String(e) });
  }

  if (!apiSucceeded && savedMatrix && Array.isArray(savedMatrix.contacts)) {
    return Object.assign({}, savedMatrix, {
      sourceAccount: matrixEmail,
      isMatrixOrigin: true,
      readOnly: true,
      needsMatrixSync: false,
    });
  }

  const matrixList = contacts.map(function (c) {
    return Object.assign({}, c, { originType: 'matrix', originAccount: matrixEmail });
  });

  const out = {
    contacts: matrixList,
    labels: Object.keys(labelSet).sort(),
    sourceAccount: matrixEmail,
    syncedAt: apiSucceeded ? new Date().toISOString() : (savedMatrix && savedMatrix.syncedAt ? savedMatrix.syncedAt : ''),
    isMatrixOrigin: true,
    readOnly: true,
    needsMatrixSync: !apiSucceeded && matrixList.length === 0,
  };

  if (apiSucceeded) {
    try { saveChunkedConfigJson_('MATRIX_CONTACTS_DIRECTORY_JSON', out); } catch (e) {}
  }
  try {
    const s = JSON.stringify(out);
    if (s.length < 95000) scriptCache.put(cacheKey, s, 600);
  } catch (e) {}
  return out;
}

function fetchPersonalContactsDirectory_(user, forceRefresh) {
  const userEmail = String((user && user.email) || getActiveEmailLower_() || '').trim().toLowerCase();
  const userCache = CacheService.getUserCache();
  const cacheKey = 'hce_personal_contacts_v1_' + fastHash_(userEmail || 'me');

  if (forceRefresh) {
    try { userCache.remove(cacheKey); } catch (e) {}
  } else {
    const cached = userCache.get(cacheKey);
    if (cached) {
      try { return JSON.parse(cached); } catch (e) {}
    }
  }

  const contacts = [];
  const labelSet = {};
  try {
    if (typeof People !== 'undefined' && People.People && People.People.Connections) {
      const groupNameByRes = {};
      try {
        if (People.ContactGroups && People.ContactGroups.list) {
          const grpResp = People.ContactGroups.list({ pageSize: 200 });
          (grpResp.contactGroups || []).forEach(function (g) {
            if (g.groupType === 'USER_CONTACT_GROUP' || g.resourceName === 'contactGroups/starred') {
              const gLabel = g.resourceName === 'contactGroups/starred'
                ? 'Destacados'
                : String(g.formattedName || g.name || '').trim();
              if (gLabel) {
                groupNameByRes[g.resourceName] = gLabel;
                labelSet[gLabel] = true;
              }
            }
          });
        }
      } catch (ge) {}

      let pageToken = '';
      let pageGuard = 0;
      let globalIdx = 0;
      do {
        const listOpts = {
          personFields: 'names,emailAddresses,phoneNumbers,organizations,memberships',
          pageSize: 500,
        };
        if (pageToken) listOpts.pageToken = pageToken;
        const resp = People.People.Connections.list('people/me', listOpts);
        (resp.connections || []).forEach(function (p) {
          const name = (p.names && p.names[0] && p.names[0].displayName) || '';
          const phone = (p.phoneNumbers && p.phoneNumbers[0] && p.phoneNumbers[0].value) || '';
          const email = (p.emailAddresses && p.emailAddresses[0] && p.emailAddresses[0].value) || '';
          const org = (p.organizations && p.organizations[0] && p.organizations[0].title) || 'Contacto Personal';
          const cLabels = [];
          (p.memberships || []).forEach(function (m) {
            const resName = m.contactGroupMembership && m.contactGroupMembership.contactGroupResourceName;
            if (resName && groupNameByRes[resName]) {
              const lbl = groupNameByRes[resName];
              if (cLabels.indexOf(lbl) === -1) cLabels.push(lbl);
            }
          });
          if (cLabels.length === 0) {
            cLabels.push('Google Contacts Personal');
            labelSet['Google Contacts Personal'] = true;
          }
          if (name || phone || email) {
            contacts.push({
              id: 'gp_' + globalIdx,
              name: name || email || 'Contacto',
              role: org,
              specialty: cLabels[0] || 'Personal',
              labels: cLabels,
              phone: phone,
              email: email,
              source: 'Personal (' + (userEmail || 'Cuenta activa') + ')',
              originType: 'personal',
              originAccount: userEmail,
            });
            globalIdx += 1;
          }
        });
        pageToken = resp.nextPageToken || '';
        pageGuard += 1;
      } while (pageToken && pageGuard < 3);
    }
  } catch (e) {
    traceLog_('fetchPersonalContactsDirectory_.warn', { message: e && e.message ? e.message : String(e) });
  }

  const out = {
    contacts: contacts,
    labels: Object.keys(labelSet).sort(),
    personalAccount: userEmail,
    syncedAt: new Date().toISOString(),
  };
  try {
    const s = JSON.stringify(out);
    if (s.length < 95000) userCache.put(cacheKey, s, 300);
  } catch (e) {}
  return out;
}

function getDirectoryContacts(forceRefresh, scopeInput) {
  const user = resolveCurrentUser_();
  if (!user.isBootstrapAdmin && !userCanAccessSection_(user, 'directorio') && !userCanAccessSection_(user, 'clinico') && !userCanAccessSection_(user, 'guardias')) {
    throw new Error('Sin permiso para consultar el Directorio Médico.');
  }
  const cleanScope = (scopeInput === 'personal' || scopeInput === 'both') ? scopeInput : 'matrix';
  const matrixEmail = getMatrixOriginEmail_();
  const isMatrixSess = isMatrixAccountSession_();

  if (cleanScope === 'matrix') {
    const mRes = syncMatrixContactsDirectory_(Boolean(forceRefresh));
    const tagged = (mRes.contacts || []).map(function (c) {
      return Object.assign({}, c, { originType: 'matrix', originAccount: matrixEmail });
    });
    return Object.assign({}, mRes, {
      contacts: tagged,
      scope: 'matrix',
      personalAccount: user.email,
      isMatrixSession: isMatrixSess,
    });
  }

  if (cleanScope === 'personal') {
    const pRes = fetchPersonalContactsDirectory_(user, Boolean(forceRefresh));
    return {
      contacts: pRes.contacts || [],
      labels: pRes.labels || [],
      scope: 'personal',
      sourceAccount: matrixEmail,
      personalAccount: user.email,
      syncedAt: pRes.syncedAt || '',
      isMatrixOrigin: false,
      isMatrixSession: isMatrixSess,
      readOnly: true,
      needsMatrixSync: false,
    };
  }

  const mBoth = syncMatrixContactsDirectory_(Boolean(forceRefresh));
  const pBoth = isMatrixSess
    ? { contacts: [], labels: [], personalAccount: user.email, syncedAt: mBoth.syncedAt || '' }
    : fetchPersonalContactsDirectory_(user, Boolean(forceRefresh));

  const seenMap = {};
  const merged = [];
  (mBoth.contacts || []).forEach(function (c) {
    const tagged = Object.assign({}, c, { originType: 'matrix', originAccount: matrixEmail });
    const sig = String((c.name || '') + '|' + (c.email || '') + '|' + (c.phone || '')).toLowerCase();
    seenMap[sig] = true;
    merged.push(tagged);
  });
  (pBoth.contacts || []).forEach(function (c) {
    const tagged = Object.assign({}, c, { originType: 'personal', originAccount: user.email });
    const sig = String((c.name || '') + '|' + (c.email || '') + '|' + (c.phone || '')).toLowerCase();
    if (!seenMap[sig]) {
      merged.push(tagged);
    }
  });

  const labelUnion = {};
  (mBoth.labels || []).forEach(function (l) { if (l) labelUnion[l] = true; });
  (pBoth.labels || []).forEach(function (l) { if (l) labelUnion[l] = true; });

  return {
    contacts: merged,
    labels: Object.keys(labelUnion).sort(),
    scope: 'both',
    sourceAccount: matrixEmail,
    personalAccount: user.email,
    syncedAt: pBoth.syncedAt || mBoth.syncedAt || '',
    isMatrixOrigin: true,
    isMatrixSession: isMatrixSess,
    readOnly: true,
    needsMatrixSync: Boolean(mBoth.needsMatrixSync),
  };
}

// ============================================================================
// MÓDULO 5: HISTORIA MÉDICA Y REGISTROS HORARIOS (SECCIÓN RESTRINGIDA)
// ============================================================================

function getPatientClinicalData(patientId) {
  const user = requireClinicalUser_('clinico');
  if (!user.canAccessClinicalHistory && user.role === 'pending') {
    throw new Error('Acceso clínico restringido.');
  }
  const flows = readTabObjects_(TABS.FLOWSHEETS).filter(function (f) {
    return f.patientId === patientId;
  }).reverse();
  const records = readTabObjects_(TABS.RECORDS).filter(function (r) {
    return r.patientId === patientId;
  }).reverse();
  return { flowsheets: flows, records: records };
}

function saveFlowsheet(patientId, form) {
  const user = requireClinicalUser_('clinico');
  if (!user.canEditNursingFlowsheet && user.role !== 'admin') {
    throw new Error('Sin permisos para registrar controles horarios.');
  }
  const sbp = Number(form.sbp) || 110;
  const dbp = Number(form.dbp) || 70;
  const map = Math.round((sbp + 2 * dbp) / 3);

  appendRowLocked_(TABS.FLOWSHEETS, [
    'flow_' + Date.now(),
    patientId,
    Number(form.hr) || 84,
    sbp,
    dbp,
    map,
    Number(form.spo2) || 96,
    Number(form.rr) || 18,
    Number(form.temp) || 37.0,
    Number(form.fio2) || 40,
    Number(form.peep) || 6,
    Number(form.urineOutputMl) || 50,
    Number(form.fluidBalanceMl) || 0,
    Number(form.lactate) || 1.4,
    Number(form.ph) || 7.38,
    String(form.vasopressors || 'Ninguno').slice(0, 160),
    String(form.nursingNote || 'Control registrado sin incidencias.').slice(0, 500),
    user.displayName,
    new Date().toISOString(),
  ]);
  return getPatientClinicalData(patientId);
}

function saveMedicalRecord(patientId, form) {
  const user = requireClinicalUser_('clinico');
  const canDoctor = user.role === 'admin' || user.role === 'doctor' || user.canEditMedicalOrders;
  const entryType = canDoctor ? (form.entryType || 'evolucion_soap') : 'nota_enfermeria';

  appendRowLocked_(TABS.RECORDS, [
    'rec_' + Date.now(),
    patientId,
    entryType,
    String(form.title || '').trim().slice(0, 150),
    String(form.subjective || 'No refiere.').slice(0, 1000),
    String(form.objective || 'Sin hallazgos adicionales.').slice(0, 1500),
    String(form.assessment || 'En seguimiento clínico UTI.').slice(0, 1000),
    String(form.plan || 'Continuar plan terapéutico UTI.').slice(0, 1500),
    user.displayName,
    user.role,
    new Date().toISOString(),
  ]);
  logAudit_(user.email, 'CLINICAL_RECORD_' + entryType.toUpperCase(), patientId, form.title);
  return getPatientClinicalData(patientId);
}

function assignPatientTreatingDoctors(patientId, doctorsList, ageGroup, historyNumber, ageDetails) {
  const user = requireClinicalUser_('clinico');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cleanPatId = String(patientId || '').trim();
    const patients = readTabObjects_(TABS.PATIENTS);
    const pat = patients.find(function (p) { return p.id === cleanPatId; });
    if (!pat) throw new Error('Paciente no encontrado.');

    const cleanDocs = (Array.isArray(doctorsList) ? doctorsList : []).map(function (d) {
      return {
        id: String(d.id || '').slice(0, 64),
        name: String(d.name || '').trim().slice(0, 100),
        role: String(d.role || '').trim().slice(0, 120),
        specialty: String(d.specialty || '').trim().slice(0, 100),
        phone: String(d.phone || '').trim().slice(0, 40),
        email: String(d.email || '').trim().slice(0, 120),
      };
    }).filter(function (d) { return Boolean(d.name); });

    const det = ageDetails && typeof ageDetails === 'object' ? ageDetails : {};
    const ageCfg = getAgeConfig_();
    const clsInput = {
      birthDate: det.birthDate !== undefined ? det.birthDate : pat.birthDate,
      age: det.age !== undefined && det.age !== '' ? det.age : pat.age,
      ageMonths: det.ageMonths !== undefined ? det.ageMonths : pat.ageMonths,
      ageDays: det.ageDays !== undefined ? det.ageDays : pat.ageDays,
      isPreterm: det.isPreterm !== undefined ? det.isPreterm : pat.isPreterm,
      gestationalWeeks: det.gestationalWeeks !== undefined ? det.gestationalWeeks : pat.gestationalWeeks,
      ageGroup: ageGroup || pat.ageGroup,
      ageGroupManual: det.ageGroupManual !== undefined ? det.ageGroupManual : (Boolean(ageGroup) && pat.ageGroup !== ageGroup),
      admittedAt: pat.admittedAt,
    };
    const cls = classifyPatientAgeServer_(clsInput, ageCfg);
    const norm = normalizePatientNormativeFields_({
      careLevel: det.careLevel !== undefined ? det.careLevel : pat.careLevel,
      sapsIIScore: det.sapsIIScore !== undefined ? det.sapsIIScore : pat.sapsIIScore,
      prismIIIScore: det.prismIIIScore !== undefined ? det.prismIIIScore : pat.prismIIIScore,
      ventilated: det.ventilated !== undefined ? det.ventilated : pat.ventilated,
      vasoactives: det.vasoactives !== undefined ? det.vasoactives : pat.vasoactives,
      isolation: det.isolation !== undefined ? det.isolation : pat.isolation,
      isolationType: det.isolationType !== undefined ? det.isolationType : pat.isolationType,
      originUnit: det.originUnit !== undefined ? det.originUnit : pat.originUnit,
      informedConsent: det.informedConsent !== undefined ? det.informedConsent : pat.informedConsent,
      authorizedCompanion: det.authorizedCompanion !== undefined ? det.authorizedCompanion : pat.authorizedCompanion,
      companionPhone: det.companionPhone !== undefined ? det.companionPhone : pat.companionPhone,
    }, cls.isPediatric);

    const summaryStr = cleanDocs.map(function (d) { return d.name; }).join(', ') || 'Por asignar';
    const patch = {
      attendingDoctor: summaryStr.slice(0, 160),
      treatingDoctorsJson: JSON.stringify(cleanDocs),
      birthDate: cls.birthDate,
      age: cls.age,
      ageMonths: cls.ageMonths,
      ageDays: cls.ageDays,
      isPreterm: cls.isPreterm,
      gestationalWeeks: cls.gestationalWeeks,
      ageGroup: cls.ageGroup,
      ageGroupManual: cls.ageGroupManual,
      careLevel: norm.careLevel,
      sapsIIScore: norm.sapsIIScore,
      prismIIIScore: norm.prismIIIScore,
      vasoactives: norm.vasoactives,
      isolationType: norm.isolationType,
      originUnit: norm.originUnit,
      informedConsent: norm.informedConsent,
      authorizedCompanion: norm.authorizedCompanion,
      companionPhone: norm.companionPhone,
    };
    if (det.ventilated !== undefined) patch.ventilated = toBool_(det.ventilated);
    if (det.isolation !== undefined) patch.isolation = toBool_(det.isolation);
    if (historyNumber != null && String(historyNumber).trim()) {
      patch.historyNumber = String(historyNumber).trim().slice(0, 40);
    }

    updateRowByKey_(TABS.PATIENTS, 'id', cleanPatId, patch);
    if (pat.bedId) {
      updateRowByKey_(TABS.BEDS, 'code', pat.bedId, {
        attendingDoctor: summaryStr.slice(0, 160),
        updatedAt: new Date().toISOString(),
      });
    }
    logAudit_(user.email, 'ASSIGN_TREATING_DOCTORS', pat.bedId + ' · ' + pat.fullName, summaryStr + ' | ' + cls.ageGroup);
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// MÓDULO 5B: DIRECTORIO INTERNO Y ESTADO FINANCIERO
// ============================================================================

function saveInternalExtension(form) {
  const user = requireClinicalUser_('directorio_interno');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cleanId = String((form && form.id) || '').trim();
    const area = String((form && form.area) || '').trim().slice(0, 120);
    const extension = String((form && form.extension) || '').trim().slice(0, 40);
    if (!area || !extension) throw new Error('Área y extensión son obligatorias.');
    const patch = {
      area: area,
      extension: extension,
      phone: String((form && form.phone) || '').trim().slice(0, 40),
      contactName: String((form && form.contactName) || '').trim().slice(0, 100),
      location: String((form && form.location) || '').trim().slice(0, 140),
      notes: String((form && form.notes) || '').trim().slice(0, 300),
      updatedAt: new Date().toISOString(),
    };
    if (cleanId && updateRowByKey_(TABS.INTERNAL_PHONES, 'id', cleanId, patch)) {
      logAudit_(user.email, 'INTERNAL_PHONE_UPDATE', area + ' (' + extension + ')', patch.contactName);
    } else {
      const newId = cleanId || ('int_' + Date.now());
      appendRowLocked_(TABS.INTERNAL_PHONES, [
        newId, patch.area, patch.extension, patch.phone, patch.contactName, patch.location, patch.notes, patch.updatedAt,
      ]);
      logAudit_(user.email, 'INTERNAL_PHONE_ADD', area + ' (' + extension + ')', patch.contactName);
    }
    invalidateCache_();
    try { syncMobilePortalCache_(null); } catch (e) {}
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

function deleteInternalExtension(id) {
  const user = requireClinicalUser_('directorio_interno');
  if (user.role !== 'admin' && !user.isBootstrapAdmin && !user.canManageCalendarShifts) {
    throw new Error('Solo Jefatura o personal autorizado puede eliminar extensiones.');
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    deleteRowByKey_(TABS.INTERNAL_PHONES, 'id', id);
    logAudit_(user.email, 'INTERNAL_PHONE_DELETE', id, 'Extensión eliminada');
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

function saveFinancialRecord(form) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const gross = Number(form.grossAmount) || 0;
    const retPct = form.retentionPct != null && form.retentionPct !== '' ? Number(form.retentionPct) : 10;
    const retAmt = Number(((gross * retPct) / 100).toFixed(2));
    const netAmt = Number((gross - retAmt).toFixed(2));
    const status = String(form.status || 'Pendiente').trim();
    const recId = String(form.id || ('fin_' + Date.now()));
    const row = [
      recId,
      String(form.doctorEmail || '').trim().toLowerCase().slice(0, 120),
      String(form.doctorName || '').trim().slice(0, 120),
      String(form.period || Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Caracas', 'yyyy-MM')).slice(0, 20),
      String(form.concept || '').trim().slice(0, 200),
      String(form.patientRef || '').trim().slice(0, 140),
      String(form.bedCode || '').trim().slice(0, 24),
      gross,
      retPct,
      retAmt,
      netAmt,
      String(form.currency || 'USD').trim().slice(0, 10),
      status,
      status === 'Pagado' ? String(form.paymentDate || Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Caracas', 'yyyy-MM-dd')) : '',
      String(form.notes || '').trim().slice(0, 300),
      new Date().toISOString(),
    ];
    appendRowLocked_(TABS.FINANCIAL, row);
    logAudit_(admin.email, 'FINANCIAL_RECORD_ADD', row[2] + ' · ' + netAmt + ' ' + row[11], row[4]);
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function updateFinancialStatus(id, newStatus) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cleanStatus = ['Pagado', 'En Proceso', 'Pendiente'].indexOf(newStatus) !== -1 ? newStatus : 'Pendiente';
    const payDate = cleanStatus === 'Pagado'
      ? Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'America/Caracas', 'yyyy-MM-dd')
      : '';
    updateRowByKey_(TABS.FINANCIAL, 'id', id, {
      status: cleanStatus,
      paymentDate: payDate,
    });
    logAudit_(admin.email, 'FINANCIAL_STATUS_UPDATE', id, cleanStatus);
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// MÓDULO 6: CHAT CLÍNICO Y PUSH DE ALERTAS URGENTES
// ============================================================================

function appendMessageRowSafe_(msgObj) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getOrRepairSheet_(TABS.MESSAGES);
    const neededHeaders = ['id', 'channelId', 'patientName', 'senderEmail', 'senderName', 'senderRole', 'body', 'priority', 'createdAt', 'messageType', 'audioUrl', 'durationSec'];
    let headers = sheet.getLastRow() >= 1
      ? sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0].map(function (h) { return String(h || '').trim(); })
      : [];
    if (!headers.length || !headers[0]) {
      headers = neededHeaders.slice();
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    } else {
      const missing = neededHeaders.filter(function (nh) { return headers.indexOf(nh) === -1; });
      if (missing.length > 0) {
        const startCol = headers.length + 1;
        sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
        headers = headers.concat(missing);
      }
    }
    const row = headers.map(function (h) {
      return msgObj[h] !== undefined && msgObj[h] !== null ? msgObj[h] : '';
    });
    sheet.appendRow(row);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function saveVoiceAudioChunked_(rawAudioUrl) {
  const clean = String(rawAudioUrl || '').trim();
  if (!clean) return '';
  if (clean.length <= 45000) return clean;
  const maxTotal = 3200000;
  const limited = clean.slice(0, maxTotal);
  const chunkSize = 44000;
  const chunkId = 'vc_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName('Voice_Chunks');
  if (!sheet) {
    sheet = ss.insertSheet('Voice_Chunks');
    sheet.appendRow(['chunkId', 'seq', 'data', 'createdAt']);
  }
  const nowIso = new Date().toISOString();
  const rows = [];
  for (let i = 0, seq = 0; i < limited.length; i += chunkSize, seq++) {
    rows.push([chunkId, seq, limited.slice(i, i + chunkSize), nowIso]);
  }
  if (rows.length > 0) {
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 4).setValues(rows);
  }
  return 'voice_chunk:' + chunkId;
}

function getVoiceAudioData(chunkRef) {
  const ref = String(chunkRef || '').trim();
  if (!ref) return { ok: false, audioUrl: '' };
  if (ref.indexOf('voice_chunk:') !== 0) {
    return { ok: true, audioUrl: ref };
  }
  const chunkId = ref.slice('voice_chunk:'.length).trim();
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName('Voice_Chunks');
  if (!sheet || sheet.getLastRow() < 2) return { ok: false, audioUrl: '' };
  const vals = sheet.getDataRange().getValues();
  const parts = [];
  for (let r = 1; r < vals.length; r++) {
    if (String(vals[r][0] || '').trim() === chunkId) {
      parts.push({ seq: Number(vals[r][1] || 0), data: String(vals[r][2] || '') });
    }
  }
  parts.sort(function (a, b) { return a.seq - b.seq; });
  const joined = parts.map(function (p) { return p.data; }).join('');
  return { ok: Boolean(joined), audioUrl: joined };
}

function sendCaseMessage(channelId, patientName, body, priority, messageType, audioUrl, durationSec) {
  const user = requireClinicalUser_('chat');
  const isVoice = String(messageType || '').toLowerCase() === 'voice' && Boolean(audioUrl);
  const cleanAudio = isVoice ? saveVoiceAudioChunked_(audioUrl) : '';
  const cleanDur = isVoice ? Math.max(1, Math.min(300, Math.round(Number(durationSec) || 1))) : 0;
  const cleanBody = String(body || '').trim().slice(0, 2000) || (isVoice ? ('Nota de voz (' + cleanDur + ' s)') : '');
  if (!cleanBody && !cleanAudio) {
    throw new Error('Escribe un mensaje o graba una nota de voz antes de enviar.');
  }
  appendMessageRowSafe_({
    id: 'msg_' + Date.now(),
    channelId: String(channelId || 'general').slice(0, 80),
    patientName: String(patientName || 'Canal General UTI').slice(0, 120),
    senderEmail: extractCleanEmail_(user.email),
    senderName: user.displayName,
    senderRole: user.role,
    body: cleanBody,
    priority: priority === 'urgent' ? 'urgent' : 'normal',
    createdAt: new Date().toISOString(),
    messageType: isVoice ? 'voice' : 'text',
    audioUrl: cleanAudio,
    durationSec: isVoice ? cleanDur : '',
  });
  try { touchUserPresence_(user.email, 'online'); } catch (e) {}
  invalidateCache_();
  return getLiveSnapshotInternal_(user);
}

function setUserPresenceStatus(status) {
  const user = requireClinicalUser_('chat');
  const raw = String(status || 'online').toLowerCase();
  const cleanStatus = (raw === 'online' || raw === 'typing' || raw === 'busy' || raw === 'dnd' || raw === 'offline') ? raw : 'online';
  const presenceMap = touchUserPresence_(user.email, cleanStatus);
  return { ok: true, status: cleanStatus, presenceMap: presenceMap };
}

function broadcastUrgentAlert(alertType, bedCode, patientName, message) {
  const user = requireClinicalUser_('chat');
  if (!user.canBroadcastUrgentAlerts && user.role !== 'admin') {
    throw new Error('Sin permiso para emitir alertas urgentes.');
  }
  appendRowLocked_(TABS.ALERTS, [
    'alert_' + Date.now(),
    String(alertType || 'Alerta Clínica UTI').slice(0, 80),
    String(bedCode || 'UTI-01').slice(0, 24),
    String(patientName || '').slice(0, 120),
    String(message || '').trim().slice(0, 500),
    'critical',
    'active',
    user.displayName,
    '',
    new Date().toISOString(),
  ]);
  logAudit_(user.email, 'URGENT_ALERT_PUSH', bedCode + ' · ' + alertType, message);
  invalidateCache_();
  return getLiveSnapshotInternal_(user);
}

function acknowledgeAlert(alertId) {
  const user = requireClinicalUser_('chat');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    updateRowByKey_(TABS.ALERTS, 'id', alertId, {
      status: 'acknowledged',
      acknowledgedByName: user.displayName,
    });
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// MÓDULO 7: ADMINISTRACIÓN RBAC Y GOOGLE GROUPS
// ============================================================================

function updateStaffPermissions(targetEmail, updates) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cleanEmail = String(targetEmail || '').trim().toLowerCase();
    const patch = {
      updatedAt: new Date().toISOString(),
    };
    if (updates.role) {
      const accessGroups = getAccessGroupsConfig_();
      const matched = accessGroups.find(function (g) { return g.key === updates.role || g.baseRole === updates.role; });
      const baseRole = updates.role === 'pending' ? 'pending' : (matched ? matched.baseRole : updates.role);
      patch.role = updates.role;
      const defs = getRoleDefaults_(baseRole);
      const hasClinicoSec = matched
        ? (normalizeSectionList_(matched.allowedSections, []).indexOf('clinico') !== -1)
        : Boolean(defs.canAccessClinicalHistory);
      patch.canAccessClinicalHistory = hasClinicoSec;
      patch.canEditMedicalOrders = defs.canEditMedicalOrders;
      patch.canEditNursingFlowsheet = defs.canEditNursingFlowsheet;
      patch.canBroadcastUrgentAlerts = defs.canBroadcastUrgentAlerts;
      patch.canManageCalendarShifts = defs.canManageCalendarShifts;
      patch.authSource = 'Aprobado manualmente por Jefatura';
    }
    [
      'canAccessClinicalHistory',
      'canEditMedicalOrders',
      'canEditNursingFlowsheet',
      'canBroadcastUrgentAlerts',
      'canManageCalendarShifts',
    ].forEach(function (k) {
      if (typeof updates[k] === 'boolean') patch[k] = updates[k];
    });
    if (updates && Object.prototype.hasOwnProperty.call(updates, 'customAllowedSections')) {
      if (updates.customAllowedSections === null || updates.customAllowedSections === '') {
        patch.customAllowedSections = '';
      } else if (Array.isArray(updates.customAllowedSections)) {
        const cleanSecs = normalizeSectionList_(updates.customAllowedSections, []);
        patch.customAllowedSections = cleanSecs.length ? JSON.stringify(cleanSecs) : '__NONE__';
        patch.canAccessClinicalHistory = cleanSecs.indexOf('clinico') !== -1;
        patch.authSource = 'Aprobado manualmente por Jefatura';
      }
      const staffSheet = getOrRepairSheet_(TABS.STAFF);
      if (staffSheet && staffSheet.getLastRow() >= 1) {
        const sCols = staffSheet.getLastColumn();
        const sHeaders = sCols > 0 ? staffSheet.getRange(1, 1, 1, sCols).getValues()[0] : [];
        if (sHeaders.indexOf('customAllowedSections') === -1) {
          staffSheet.getRange(1, sCols + 1).setValue('customAllowedSections');
        }
      }
    }
    if (updates && Object.prototype.hasOwnProperty.call(updates, 'phone')) {
      const rawPhone = String(updates.phone || '').trim();
      const normPhone = rawPhone ? normalizePhoneE164_(rawPhone) : '';
      if (rawPhone && !normPhone) {
        throw new Error('Número móvil inválido. Usa formato internacional (ejemplo: +58 414 789 4410, entre 8 y 15 dígitos).');
      }
      patch.phone = normPhone;
      const staffSheetPh = getOrRepairSheet_(TABS.STAFF);
      if (staffSheetPh && staffSheetPh.getLastRow() >= 1) {
        const pCols = staffSheetPh.getLastColumn();
        const pHeaders = pCols > 0 ? staffSheetPh.getRange(1, 1, 1, pCols).getValues()[0] : [];
        if (pHeaders.indexOf('phone') === -1) {
          staffSheetPh.getRange(1, pCols + 1).setValue('phone');
        }
      }
      logAudit_(admin.email, 'RBAC_PHONE_UPDATE', cleanEmail, normPhone ? maskPhoneForDisplay_(normPhone) : 'Eliminado');
    }

    updateRowByKey_(TABS.STAFF, 'email', cleanEmail, patch);
    try {
      CacheService.getScriptCache().remove('hce_user_v3_' + fastHash_(cleanEmail));
    } catch (e) {}
    syncSpreadsheetDrivePermissions_(getSpreadsheet_());
    const calSyncRes = syncGuardiasCalendarPermissions_();
    const telSyncRes = syncTelemetryAccessPermissions_();
    logAudit_(admin.email, 'RBAC_UPDATE', cleanEmail, JSON.stringify(patch) + ' | Cal ACL +' + calSyncRes.added.length + ' | Tel +' + telSyncRes.added.length + '/-' + telSyncRes.revoked.length);
    bumpRbacVersion_();
    bumpCalVersion_();
    invalidateCache_();
    const snap = getLiveSnapshotInternal_(admin);
    snap.calendarSyncSummary = calSyncRes;
    snap.telemetrySyncSummary = telSyncRes;
    return snap;
  } finally {
    lock.releaseLock();
  }
}

function getOrRepairSheet_(tabName) {
  let ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(tabName);
  if (!sheet || sheet.getLastRow() === 0) {
    ensureDatabaseReady_(true);
    ss = getSpreadsheet_();
    sheet = ss.getSheetByName(tabName);
  }
  if (!sheet) {
    throw new Error('No se encontró la pestaña "' + tabName + '" en la hoja Google Sheets activa.');
  }
  return sheet;
}

// ============================================================================
// ALMACÉN DE CONFIGURACIÓN EN JSON ENCRIPTADO (HCE-SHA256-CTR-HMAC256)
// ============================================================================

function toSignedBytes_(arr) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i] & 0xff;
    out.push(v > 127 ? v - 256 : v);
  }
  return out;
}

function toUnsignedBytes_(arr) {
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    out.push(arr[i] & 0xff);
  }
  return out;
}

function utf8ToUnsignedBytes_(str) {
  const signed = Utilities.newBlob(String(str || ''), 'text/plain; charset=UTF-8').getBytes();
  return toUnsignedBytes_(signed);
}

function unsignedBytesToUtf8_(u8) {
  return Utilities.newBlob(toSignedBytes_(u8), 'text/plain; charset=UTF-8').getDataAsString('UTF-8');
}

function getOrCreateConfigMasterKeyBytes_() {
  const props = PropertiesService.getScriptProperties();
  let keyB64 = String(props.getProperty(ENCRYPTED_CONFIG_KEY_PROP_) || '').trim();
  if (!keyB64) {
    const entropy = [
      Utilities.getUuid(),
      Utilities.getUuid(),
      String(Date.now()),
      String(Math.random()),
      Utilities.getUuid(),
    ].join('|');
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, utf8ToUnsignedBytes_(entropy).map(function (b) { return b > 127 ? b - 256 : b; }));
    keyB64 = Utilities.base64Encode(digest);
    props.setProperty(ENCRYPTED_CONFIG_KEY_PROP_, keyB64);
  }
  return Utilities.base64Decode(keyB64);
}

function deriveConfigSubKeys_(masterKeySigned) {
  const encKey = toUnsignedBytes_(Utilities.computeHmacSha256Signature(toSignedBytes_(utf8ToUnsignedBytes_('hce-cfg-enc-v1')), masterKeySigned));
  const macKey = Utilities.computeHmacSha256Signature(toSignedBytes_(utf8ToUnsignedBytes_('hce-cfg-mac-v1')), masterKeySigned);
  return { encKey: encKey, macKey: macKey };
}

function ctrXorBytes_(dataU8, encKeyU8, ivU8) {
  const out = new Array(dataU8.length);
  let blockIdx = 0;
  let offset = 0;
  while (offset < dataU8.length) {
    const blockInput = encKeyU8.concat(ivU8, [
      (blockIdx >>> 24) & 0xff,
      (blockIdx >>> 16) & 0xff,
      (blockIdx >>> 8) & 0xff,
      blockIdx & 0xff,
    ]);
    const ks = toUnsignedBytes_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, toSignedBytes_(blockInput)));
    const take = Math.min(ks.length, dataU8.length - offset);
    for (let i = 0; i < take; i++) {
      out[offset + i] = dataU8[offset + i] ^ ks[i];
    }
    offset += take;
    blockIdx++;
  }
  return out;
}

function constantTimeBytesEqual_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= (a[i] ^ b[i]);
  }
  return diff === 0;
}

function encryptConfigMapToEnvelope_(cfgMap) {
  const cleanMap = cfgMap && typeof cfgMap === 'object' ? cfgMap : {};
  const plaintext = JSON.stringify(cleanMap);
  const plainU8 = utf8ToUnsignedBytes_(plaintext);
  const ivSeed = [Utilities.getUuid(), String(Date.now()), String(Math.random()), Utilities.getUuid()].join(':');
  const ivFull = toUnsignedBytes_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, toSignedBytes_(utf8ToUnsignedBytes_(ivSeed))));
  const ivU8 = ivFull.slice(0, 16);

  const sub = deriveConfigSubKeys_(getOrCreateConfigMasterKeyBytes_());
  const ctU8 = ctrXorBytes_(plainU8, sub.encKey, ivU8);
  const ivB64 = Utilities.base64Encode(toSignedBytes_(ivU8));
  const ctB64 = Utilities.base64Encode(toSignedBytes_(ctU8));
  const macSigned = Utilities.computeHmacSha256Signature(toSignedBytes_(utf8ToUnsignedBytes_('v1|' + ivB64 + '|' + ctB64)), sub.macKey);
  const macB64 = Utilities.base64Encode(macSigned);

  return {
    v: 1,
    alg: 'HCE-SHA256-CTR-HMAC256',
    iv: ivB64,
    ct: ctB64,
    mac: macB64,
    keyCount: Object.keys(cleanMap).length,
    updatedAt: new Date().toISOString(),
  };
}

function decryptConfigEnvelopeToMap_(envelope) {
  if (!envelope || typeof envelope !== 'object' || !envelope.iv || !envelope.ct || !envelope.mac) {
    throw new Error('Sobre JSON encriptado inválido.');
  }
  const sub = deriveConfigSubKeys_(getOrCreateConfigMasterKeyBytes_());
  const expectedMac = toUnsignedBytes_(Utilities.computeHmacSha256Signature(
    toSignedBytes_(utf8ToUnsignedBytes_('v1|' + envelope.iv + '|' + envelope.ct)),
    sub.macKey
  ));
  const actualMac = toUnsignedBytes_(Utilities.base64Decode(String(envelope.mac)));
  if (!constantTimeBytesEqual_(expectedMac, actualMac)) {
    throw new Error('Falló la verificación de integridad HMAC del JSON encriptado de configuración.');
  }
  const ivU8 = toUnsignedBytes_(Utilities.base64Decode(String(envelope.iv)));
  const ctU8 = toUnsignedBytes_(Utilities.base64Decode(String(envelope.ct)));
  const plainU8 = ctrXorBytes_(ctU8, sub.encKey, ivU8);
  const parsed = JSON.parse(unsignedBytesToUtf8_(plainU8));
  return (parsed && typeof parsed === 'object') ? parsed : {};
}

function getDefaultConfigMap_() {
  return {
    GROUP_ADMIN: CONFIG.DEFAULT_GROUPS.admin,
    GROUP_DOCTOR: CONFIG.DEFAULT_GROUPS.doctor,
    GROUP_NURSE: CONFIG.DEFAULT_GROUPS.nurse,
    CAL_RESIDENTES: '',
    CAL_INTENSIVISTAS: '',
    CAL_ENFERMERIA: '',
    CAL_OTRAS: '',
    GLOBAL_CENTER_BRANDING_JSON: JSON.stringify(getDefaultGlobalCenterBranding_()),
    SITE_BRANDING_JSON: JSON.stringify(getDefaultBranding_()),
    AREA_LAYOUT_JSON: JSON.stringify(getDefaultAreaLayout_()),
    AREA_SKETCH_JSON: JSON.stringify(getDefaultAreaSketch_([])),
    AGE_CONFIG_JSON: JSON.stringify(getDefaultAgeConfig_()),
    ACCESS_SESSION_CONFIG_JSON: JSON.stringify(getDefaultAccessSessionConfig_()),
    NORMATIVA_CONFIG_JSON: JSON.stringify(getDefaultNormativaConfig_()),
  };
}

function saveEncryptedEnvelopeToProps_(envJson) {
  const props = PropertiesService.getScriptProperties();
  const prevCount = Number(props.getProperty(ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_) || 0);
  if (envJson.length > 340000) {
    return { ok: false, skippedTooLarge: true, error: 'Tamaño supera 340 KB para ScriptProperties.' };
  }
  const chunkSize = 7200;
  const batch = {};
  let chunkCount = 0;
  for (let p = 0; p < envJson.length; p += chunkSize) {
    batch[ENCRYPTED_CONFIG_CHUNK_PREFIX_ + chunkCount] = envJson.slice(p, p + chunkSize);
    chunkCount++;
  }
  batch[ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_] = String(chunkCount);
  try {
    props.setProperties(batch, false);
    for (let k = chunkCount; k < prevCount; k++) {
      try { props.deleteProperty(ENCRYPTED_CONFIG_CHUNK_PREFIX_ + k); } catch (delErr) {}
    }
    return { ok: true, chunks: chunkCount };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

function loadEncryptedEnvelopeFromProps_() {
  const props = PropertiesService.getScriptProperties();
  const count = Number(props.getProperty(ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_) || 0);
  if (!count || count < 1) return null;
  let joined = '';
  for (let i = 0; i < count; i++) {
    const part = props.getProperty(ENCRYPTED_CONFIG_CHUNK_PREFIX_ + i);
    if (part == null) return null;
    joined += part;
  }
  return joined ? JSON.parse(joined) : null;
}

function shareEncryptedFileWithAdmins_(driveFile) {
  if (!driveFile) return;
  try {
    const admins = [getMatrixOriginEmail_()];
    try {
      const staff = readTabObjects_(TABS.STAFF) || [];
      staff.forEach(function (u) {
        if (String(u.role || '').trim().toLowerCase() === 'admin' && toBool_(u.active)) {
          const em = extractCleanEmail_(u.email);
          if (em && admins.indexOf(em) === -1) admins.push(em);
        }
      });
    } catch (e) {}
    admins.forEach(function (em) {
      if (!em || em.indexOf('@') === -1) return;
      try { driveFile.addEditor(em); } catch (e) {}
    });
  } catch (e) {}
}

function saveEncryptedEnvelopeToDrive_(envJson) {
  try {
    const props = PropertiesService.getScriptProperties();
    const existingId = String(props.getProperty(ENCRYPTED_CONFIG_FILE_ID_PROP_) || '').trim();
    if (existingId) {
      try {
        const f = DriveApp.getFileById(existingId);
        if (f && !f.isTrashed()) {
          f.setContent(envJson);
          shareEncryptedFileWithAdmins_(f);
          return { ok: true, fileId: existingId, fileUrl: f.getUrl() };
        }
      } catch (e) {
        traceLog_('saveEncryptedEnvelopeToDrive_.existingUpdateWarn', { id: existingId, message: String(e && e.message ? e.message : e) });
      }
    }
    const created = DriveApp.createFile(ENCRYPTED_CONFIG_FILE_NAME_, envJson, 'application/json');
    const createdId = created.getId();
    props.setProperty(ENCRYPTED_CONFIG_FILE_ID_PROP_, createdId);
    shareEncryptedFileWithAdmins_(created);
    return { ok: true, fileId: createdId, fileUrl: created.getUrl() };
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    traceLog_('saveEncryptedEnvelopeToDrive_.error', { message: msg });
    return { ok: false, fileId: '', fileUrl: '', error: msg };
  }
}

function loadEncryptedEnvelopeFromDrive_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const fileId = String(props.getProperty(ENCRYPTED_CONFIG_FILE_ID_PROP_) || '').trim();
    if (!fileId) return null;
    const f = DriveApp.getFileById(fileId);
    if (!f || f.isTrashed()) return null;
    const txt = f.getBlob().getDataAsString('UTF-8');
    return txt ? JSON.parse(txt) : null;
  } catch (e) {
    return null;
  }
}

function hasAnyStoredEncryptedConfigMarker_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const count = Number(props.getProperty(ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_) || 0);
    const fileId = String(props.getProperty(ENCRYPTED_CONFIG_FILE_ID_PROP_) || '').trim();
    return count > 0 || Boolean(fileId);
  } catch (e) {
    return false;
  }
}

function readEncryptedConfigEnvelope_() {
  const sc = CacheService.getScriptCache();
  try {
    const cached = sc.get(ENCRYPTED_CONFIG_CACHE_KEY_);
    if (cached) {
      const parsed = JSON.parse(cached);
      decryptConfigEnvelopeToMap_(parsed);
      return parsed;
    }
  } catch (e) {
    try { sc.remove(ENCRYPTED_CONFIG_CACHE_KEY_); } catch (re) {}
  }

  let env = null;
  try {
    const propEnv = loadEncryptedEnvelopeFromProps_();
    if (propEnv) {
      decryptConfigEnvelopeToMap_(propEnv);
      env = propEnv;
    }
  } catch (e) {
    traceLog_('readEncryptedConfigEnvelope_.propsDecryptErr', { message: String(e && e.message ? e.message : e) });
    env = null;
  }

  if (!env) {
    try {
      const driveEnv = loadEncryptedEnvelopeFromDrive_();
      if (driveEnv) {
        decryptConfigEnvelopeToMap_(driveEnv);
        env = driveEnv;
        // Auto-reparar copia en ScriptProperties si Drive es válida
        try {
          const driveJson = JSON.stringify(driveEnv);
          if (driveJson.length <= 340000) saveEncryptedEnvelopeToProps_(driveJson);
        } catch (he) {}
      }
    } catch (e) {
      traceLog_('readEncryptedConfigEnvelope_.driveDecryptErr', { message: String(e && e.message ? e.message : e) });
      env = null;
    }
  }

  if (env) {
    try {
      const jsonStr = JSON.stringify(env);
      if (jsonStr.length < 95000) sc.put(ENCRYPTED_CONFIG_CACHE_KEY_, jsonStr, 60);
    } catch (e) {}
  }
  return env;
}

function writeEncryptedConfigMap_(cfgMap) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const env = encryptConfigMapToEnvelope_(cfgMap);
    // Verificar integridad de descifrado antes de persistir
    decryptConfigEnvelopeToMap_(env);
    const envJson = JSON.stringify(env);
    const propRes = saveEncryptedEnvelopeToProps_(envJson);
    const driveRes = saveEncryptedEnvelopeToDrive_(envJson);

    if ((!propRes || !propRes.ok) && (!driveRes || !driveRes.ok)) {
      throw new Error(
        'No se pudo registrar la configuración encriptada (' +
        [propRes && propRes.error, driveRes && driveRes.error].filter(Boolean).join(' | ') +
        ').'
      );
    }

    if (propRes && propRes.skippedTooLarge && (!driveRes || !driveRes.ok)) {
      throw new Error('La configuración excede 340 KB y falló el respaldo en Drive: ' + ((driveRes && driveRes.error) || 'sin permiso'));
    }

    // Si Props quedó con chunks viejos obsoletos porque superó 340KB pero Drive sí guardó bien, limpiar Props para no leer datos desactualizados
    if (propRes && propRes.skippedTooLarge && driveRes && driveRes.ok) {
      try {
        const props = PropertiesService.getScriptProperties();
        const prevCount = Number(props.getProperty(ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_) || 0);
        for (let i = 0; i < prevCount; i++) {
          props.deleteProperty(ENCRYPTED_CONFIG_CHUNK_PREFIX_ + i);
        }
        props.setProperty(ENCRYPTED_CONFIG_CHUNK_COUNT_PROP_, '0');
      } catch (e) {}
    }

    resetConfigMemoryCache_();
    _cachedConfigMap_ = Object.assign({}, cfgMap);
    try {
      const sc = CacheService.getScriptCache();
      if (envJson.length < 95000) {
        sc.put(ENCRYPTED_CONFIG_CACHE_KEY_, envJson, 300);
      } else {
        sc.remove(ENCRYPTED_CONFIG_CACHE_KEY_);
      }
      const encFileId = String(PropertiesService.getScriptProperties().getProperty(ENCRYPTED_CONFIG_FILE_ID_PROP_) || '').trim();
      if (encFileId) {
        sc.remove('hce_enc_meta_url_v1_' + encFileId);
      }
    } catch (e) {}
    return env;
  } finally {
    lock.releaseLock();
  }
}

function readConfigMap_(throwOnDecryptFailure) {
  if (_cachedConfigMap_ !== null) {
    return _cachedConfigMap_;
  }
  try {
    const env = readEncryptedConfigEnvelope_();
    if (env) {
      _cachedConfigMap_ = decryptConfigEnvelopeToMap_(env);
      return _cachedConfigMap_;
    }
    if (throwOnDecryptFailure && hasAnyStoredEncryptedConfigMarker_()) {
      throw new Error('Existe configuración encriptada previa pero no pudo leerse o descifrarse (verifica permisos Drive o ScriptProperties).');
    }
  } catch (e) {
    traceLog_('readConfigMap_.decryptError', { message: String(e && e.message || e) });
    if (throwOnDecryptFailure) {
      throw e;
    }
  }
  _cachedConfigMap_ = getDefaultConfigMap_();
  return _cachedConfigMap_;
}

function readConfigEntries_() {
  const map = readConfigMap_(false);
  return Object.keys(map).map(function (k) {
    return { key: k, value: map[k] };
  });
}

function getEncryptedConfigMetaSafe_() {
  const props = PropertiesService.getScriptProperties();
  const env = readEncryptedConfigEnvelope_();
  const fileId = String(props.getProperty(ENCRYPTED_CONFIG_FILE_ID_PROP_) || '').trim();
  let fileUrl = '';
  if (fileId) {
    try {
      const sc = CacheService.getScriptCache();
      const cachedUrl = sc.get('hce_enc_meta_url_v1_' + fileId);
      if (cachedUrl !== null) {
        fileUrl = cachedUrl;
      } else {
        const f = DriveApp.getFileById(fileId);
        if (f && !f.isTrashed()) fileUrl = f.getUrl();
        sc.put('hce_enc_meta_url_v1_' + fileId, fileUrl, 600);
      }
    } catch (e) {}
  }
  return {
    fileName: ENCRYPTED_CONFIG_FILE_NAME_,
    fileId: fileId,
    fileUrl: fileUrl,
    alg: (env && env.alg) || 'HCE-SHA256-CTR-HMAC256',
    keyCount: env ? Number(env.keyCount || 0) : 0,
    updatedAt: (env && env.updatedAt) || '',
  };
}

function upsertConfigKeys_(updatesObj, deleteKeysArr) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    resetConfigMemoryCache_();
    const map = Object.assign({}, readConfigMap_(true));
    const updKeys = updatesObj && typeof updatesObj === 'object' ? Object.keys(updatesObj) : [];
    const delKeys = Array.isArray(deleteKeysArr) ? deleteKeysArr : [];
    if (!updKeys.length && !delKeys.length) return null;

    updKeys.forEach(function (k) {
      const cleanKey = String(k || '').trim();
      if (!cleanKey) return;
      const v = updatesObj[k];
      map[cleanKey] = v == null ? '' : String(v);
    });
    delKeys.forEach(function (k) {
      const cleanKey = String(k || '').trim();
      if (cleanKey && Object.prototype.hasOwnProperty.call(map, cleanKey)) {
        delete map[cleanKey];
      }
    });

    const env = writeEncryptedConfigMap_(map);
    const touchedPostgresOnly = updKeys.length === 1 && updKeys[0] === 'POSTGRES_BACKUP_STATUS_JSON' && delKeys.length === 0;
    if (!touchedPostgresOnly) {
      try {
        notifyPostgresSheetChange_('upsert', 'hce_config_encrypted', {
          key: 'HCE_CONFIG_ENCRYPTED',
          updatedKey: updKeys.join(','),
          keyCount: env.keyCount,
          alg: env.alg,
        });
      } catch (e) {}
    }
    return env;
  } finally {
    lock.releaseLock();
  }
}

function upsertConfigKey_(key, value) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return;
  const obj = {};
  obj[cleanKey] = value;
  return upsertConfigKeys_(obj, []);
}

function deleteConfigKey_(key) {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return;
  return upsertConfigKeys_({}, [cleanKey]);
}

function migrateLegacyConfigSheetToEncryptedJson_(ssLocked) {
  const legacySheet = ssLocked.getSheetByName(LEGACY_CONFIG_TAB_NAME_);
  const existingEnv = readEncryptedConfigEnvelope_();
  let currentMap = {};
  if (existingEnv) {
    try {
      currentMap = decryptConfigEnvelopeToMap_(existingEnv);
    } catch (e) {
      currentMap = {};
    }
  }

  let importedCount = 0;
  let hadLegacySheet = Boolean(legacySheet);
  if (legacySheet && legacySheet.getLastRow() >= 1) {
    const vals = legacySheet.getDataRange().getValues();
    for (let r = 1; r < vals.length; r++) {
      const k = String(vals[r][0] || '').trim();
      const v = vals[r][1];
      if (!k) continue;
      if (!Object.prototype.hasOwnProperty.call(currentMap, k) || currentMap[k] === '') {
        currentMap[k] = v == null ? '' : String(v);
        importedCount++;
      }
    }
  }

  const defaults = getDefaultConfigMap_();
  let dirty = !existingEnv || importedCount > 0;
  Object.keys(defaults).forEach(function (dk) {
    if (!Object.prototype.hasOwnProperty.call(currentMap, dk)) {
      currentMap[dk] = defaults[dk];
      dirty = true;
    }
  });

  if (dirty) {
    const savedEnv = writeEncryptedConfigMap_(currentMap);
    // Verificar integridad de descifrado antes de eliminar la hoja Config
    const verifiedMap = decryptConfigEnvelopeToMap_(savedEnv);
    if (Object.keys(verifiedMap).length !== Object.keys(currentMap).length) {
      throw new Error('Verificación fallida del JSON encriptado; no se eliminó la hoja Config.');
    }
  }

  if (hadLegacySheet && ssLocked.getSheets().length > 1) {
    ssLocked.deleteSheet(legacySheet);
    try {
      logAudit_('system', 'CONFIG_ENCRYPTED_MIGRATION', ENCRYPTED_CONFIG_FILE_NAME_,
        'Hoja Config retirada y migrada a JSON encriptado (' + Object.keys(currentMap).length + ' claves, ' + importedCount + ' importadas)');
    } catch (e) {}
  }
}

function exportEncryptedConfigJson() {
  const admin = requireAdminUser_();
  let env = readEncryptedConfigEnvelope_();
  if (!env) {
    env = writeEncryptedConfigMap_(getDefaultConfigMap_());
  }
  const meta = getEncryptedConfigMetaSafe_();
  logAudit_(admin.email, 'CONFIG_ENCRYPTED_EXPORT', ENCRYPTED_CONFIG_FILE_NAME_, 'Descarga de sobre JSON encriptado (' + (env.keyCount || 0) + ' claves)');
  return {
    ok: true,
    fileName: ENCRYPTED_CONFIG_FILE_NAME_,
    alg: env.alg,
    keyCount: env.keyCount,
    updatedAt: env.updatedAt,
    driveFileUrl: meta.fileUrl,
    jsonText: JSON.stringify(env, null, 2),
  };
}

function looksLikeIsoDateStr_(val) {
  if (val instanceof Date) return !isNaN(val.getTime());
  return /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}|$)/.test(String(val || '').trim());
}

function parseRawPatientRowToRepairedObj_(headers, rawRow, ageCfg) {
  const rowObj = {};
  for (let c = 0; c < headers.length; c++) {
    rowObj[String(headers[c] || '').trim()] = rawRow[c];
  }

  const colCount = rawRow.length;
  const raw5 = String(rawRow[5] == null ? '' : rawRow[5]).trim();
  const raw7 = String(rawRow[7] == null ? '' : rawRow[7]).trim();
  const raw12 = String(rawRow[12] == null ? '' : rawRow[12]).trim().toUpperCase();
  const raw13 = String(rawRow[13] == null ? '' : rawRow[13]).trim();
  const raw24 = rawRow[24];

  // Detectar filas desplazadas por el antiguo esquema de 17 columnas + 8 columnas agregadas al final
  const isShiftedLegacy = Boolean(
    colCount >= 24 &&
    (raw12 === 'M' || raw12 === 'F') &&
    (/^\d{1,3}$/.test(raw5) || /^\d{4,6}$/.test(raw7) || looksLikeIsoDateStr_(raw24))
  );

  let base;
  if (isShiftedLegacy) {
    const rawStatusCol15 = String(rawRow[15] || '').trim();
    const rawStatusCol23 = String(rawRow[23] || '').trim();
    const wasOverwrittenByDischarge = (rawStatusCol15 === 'discharged' || rawStatusCol15 === 'transferred');
    base = {
      id: String(rawRow[0] || '').trim(),
      bedId: String(rawRow[1] || '').trim(),
      fullName: String(rawRow[2] || '').trim(),
      documentId: String(rawRow[3] || '').trim(),
      historyNumber: String(rawRow[4] || '').trim(),
      birthDate: '',
      age: rawRow[5],
      ageMonths: rawRow[6],
      ageDays: rawRow[7],
      isPreterm: rawRow[8],
      gestationalWeeks: rawRow[9],
      ageGroup: rawRow[10],
      ageGroupManual: rawRow[11],
      sex: raw12 === 'F' ? 'F' : 'M',
      bloodType: raw13 || 'O+',
      admissionDiagnosis: String(rawRow[14] || '').trim(),
      severity: wasOverwrittenByDischarge ? 'Vigilancia' : (rawStatusCol15 || 'Vigilancia'),
      apacheScore: rawRow[16] !== '' && rawRow[16] != null ? Number(rawRow[16]) || 12 : 12,
      sofaScore: rawRow[17] !== '' && rawRow[17] != null ? Number(rawRow[17]) || 3 : 3,
      ventilated: toBool_(rawRow[18]),
      isolation: toBool_(rawRow[19]),
      allergies: String(rawRow[20] || 'Ninguna conocida').trim(),
      attendingDoctor: String(rawRow[21] || '').trim(),
      treatingDoctorsJson: rawRow[22] ? String(rawRow[22]) : '[]',
      status: wasOverwrittenByDischarge ? rawStatusCol15 : (rawStatusCol23 || 'active'),
      admittedAt: raw24 instanceof Date ? raw24.toISOString() : String(raw24 || new Date().toISOString()).trim(),
    };
  } else {
    base = {
      id: String(rowObj.id || '').trim(),
      bedId: String(rowObj.bedId || '').trim(),
      fullName: String(rowObj.fullName || '').trim(),
      documentId: String(rowObj.documentId || '').trim(),
      historyNumber: String(rowObj.historyNumber || rowObj.documentId || rowObj.id || '').trim(),
      birthDate: normalizeBirthDateYmd_(rowObj.birthDate),
      age: rowObj.age,
      ageMonths: rowObj.ageMonths,
      ageDays: rowObj.ageDays,
      isPreterm: rowObj.isPreterm,
      gestationalWeeks: rowObj.gestationalWeeks,
      ageGroup: String(rowObj.ageGroup || '').trim(),
      ageGroupManual: rowObj.ageGroupManual,
      sex: String(rowObj.sex || 'M').trim().toUpperCase() === 'F' ? 'F' : 'M',
      bloodType: String(rowObj.bloodType || 'O+').trim().slice(0, 8),
      admissionDiagnosis: String(rowObj.admissionDiagnosis || '').trim(),
      severity: String(rowObj.severity || 'Vigilancia').trim(),
      apacheScore: rowObj.apacheScore !== '' && rowObj.apacheScore != null ? Number(rowObj.apacheScore) || 0 : 0,
      sofaScore: rowObj.sofaScore !== '' && rowObj.sofaScore != null ? Number(rowObj.sofaScore) || 0 : 0,
      ventilated: toBool_(rowObj.ventilated),
      isolation: toBool_(rowObj.isolation),
      allergies: String(rowObj.allergies || 'Ninguna conocida').trim(),
      attendingDoctor: String(rowObj.attendingDoctor || '').trim(),
      treatingDoctorsJson: rowObj.treatingDoctorsJson ? String(rowObj.treatingDoctorsJson) : JSON.stringify(parseTreatingDoctorsList_('', rowObj.attendingDoctor)),
      status: String(rowObj.status || 'active').trim() || 'active',
      admittedAt: rowObj.admittedAt instanceof Date ? rowObj.admittedAt.toISOString() : String(rowObj.admittedAt || '').trim(),
    };
  }

  if (!base.id && !base.fullName) return null;
  if (!base.historyNumber) base.historyNumber = base.documentId || base.id;

  const cls = classifyPatientAgeServer_(base, ageCfg);
  const normSrc = isShiftedLegacy ? {} : rowObj;
  const norm = normalizePatientNormativeFields_(Object.assign({}, normSrc, {
    ventilated: base.ventilated,
    isolation: base.isolation,
  }), cls.isPediatric);
  base.birthDate = cls.birthDate;
  base.age = cls.age;
  base.ageMonths = cls.ageMonths;
  base.ageDays = cls.ageDays;
  base.isPreterm = cls.isPreterm;
  base.gestationalWeeks = cls.gestationalWeeks;
  base.ageGroup = cls.ageGroup;
  base.ageGroupManual = cls.ageGroupManual;
  base.careLevel = norm.careLevel;
  base.sapsIIScore = norm.sapsIIScore;
  base.prismIIIScore = norm.prismIIIScore;
  base.vasoactives = norm.vasoactives;
  base.isolationType = norm.isolationType;
  base.originUnit = norm.originUnit;
  base.informedConsent = norm.informedConsent;
  base.authorizedCompanion = norm.authorizedCompanion;
  base.companionPhone = norm.companionPhone;
  base.dischargeDestination = String(normSrc.dischargeDestination || '').trim();
  base.dischargedAt = normSrc.dischargedAt instanceof Date ? normSrc.dischargedAt.toISOString() : String(normSrc.dischargedAt || '').trim();
  base.referralEntity = String(normSrc.referralEntity || '').trim();

  return { obj: base, wasShifted: isShiftedLegacy };
}

function repairPatientsSheet_(ssLocked) {
  const patSheet = ssLocked.getSheetByName(TABS.PATIENTS);
  if (!patSheet || patSheet.getLastRow() < 1) return { repaired: false, shiftedFixed: 0, totalRows: 0 };

  const lastRow = patSheet.getLastRow();
  const lastCol = Math.max(1, patSheet.getLastColumn());
  const values = patSheet.getRange(1, 1, lastRow, lastCol).getValues();
  const currentHeaders = values[0].map(function (h) { return String(h || '').trim(); });
  const headersMatch = currentHeaders.length === PATIENTS_HEADERS_.length &&
    PATIENTS_HEADERS_.every(function (h, idx) { return currentHeaders[idx] === h; });

  const ageCfg = getAgeConfig_();
  let needsRewrite = !headersMatch;
  let shiftedFixed = 0;
  const repairedRows = [];

  for (let r = 1; r < values.length; r++) {
    const parsed = parseRawPatientRowToRepairedObj_(currentHeaders, values[r], ageCfg);
    if (!parsed) {
      needsRewrite = true;
      continue;
    }
    if (parsed.wasShifted) {
      shiftedFixed++;
      needsRewrite = true;
    }
    if (!parsed.obj.diagnosisCategory && parsed.obj.admissionDiagnosis) {
      parsed.obj.diagnosisCategory = inferDiagnosisCategory_(parsed.obj.admissionDiagnosis);
      needsRewrite = true;
    }
    if (!parsed.obj.dischargeOutcome && parsed.obj.status && parsed.obj.status !== 'active') {
      if (String(parsed.obj.dischargeDestination) === 'Morgue') {
        const hrs = computeStayHours_(parsed.obj.admittedAt, parsed.obj.dischargedAt);
        parsed.obj.dischargeOutcome = hrs > 24 ? 'Fallecido >24h (Atribuible)' : 'Fallecido ≤24h';
      } else {
        parsed.obj.dischargeOutcome = 'Vivo';
      }
      needsRewrite = true;
    }
    const rowArr = PATIENTS_HEADERS_.map(function (h) {
      const val = parsed.obj[h];
      return val === undefined || val === null ? '' : val;
    });
    if (!needsRewrite && values[r].length >= PATIENTS_HEADERS_.length) {
      for (let c = 0; c < PATIENTS_HEADERS_.length; c++) {
        const prevStr = values[r][c] instanceof Date ? values[r][c].toISOString() : String(values[r][c] == null ? '' : values[r][c]);
        const nextStr = String(rowArr[c] == null ? '' : rowArr[c]);
        if (prevStr !== nextStr) {
          needsRewrite = true;
          break;
        }
      }
    }
    repairedRows.push(rowArr);
  }

  if (!needsRewrite) {
    return { repaired: false, shiftedFixed: 0, totalRows: repairedRows.length };
  }

  patSheet.clearContents();
  patSheet.getRange(1, 1, 1, PATIENTS_HEADERS_.length).setValues([PATIENTS_HEADERS_]);
  if (repairedRows.length > 0) {
    // Formatear columnas de texto antes de escribir para evitar conversiones automáticas de Sheets
    [2, 4, 5, 6].forEach(function (colIdx1) {
      try { patSheet.getRange(2, colIdx1, repairedRows.length, 1).setNumberFormat('@'); } catch (e) {}
    });
    patSheet.getRange(2, 1, repairedRows.length, PATIENTS_HEADERS_.length).setValues(repairedRows);
  }
  try { patSheet.setFrozenRows(1); } catch (e) {}
  SpreadsheetApp.flush();
  invalidateCache_();
  try {
    logAudit_('system', 'PATIENTS_SCHEMA_REPAIR', TABS.PATIENTS,
      'Reorganizadas ' + repairedRows.length + ' filas (' + shiftedFixed + ' desplazadas corregidas) al esquema canónico de ' + PATIENTS_HEADERS_.length + ' columnas.');
  } catch (e) {}
  return { repaired: true, shiftedFixed: shiftedFixed, totalRows: repairedRows.length };
}

// ============================================================================
// MÓDULO NORMATIVA, ARCHIVOS Y CONVERSIÓN IA A HTML
// ============================================================================

function getDefaultNormativaAiPrompt_() {
  return [
    'Eres un editor médico-normativo especializado en Unidades de Terapia Intensiva (adultos y pediátricos).',
    'Analiza el documento clínico o reglamento adjunto y conviértelo en un fragmento HTML semántico, limpio, buscable y listo para anexar a la Normativa UTI del Hospital de Clínicas del Este.',
    'Reglas obligatorias:',
    '1. Preserva íntegra la información clínica, numeración, umbrales de scores (SAPS II, PRISM III, APACHE II, SOFA), horarios, accesos físicos, responsabilidades por rol y referencias normativas.',
    '2. Elimina párrafos accidentalmente duplicados y corrige errores tipográficos evidentes sin alterar el sentido médico o legal.',
    '3. Usa únicamente etiquetas HTML seguras: h3, h4, p, ul, ol, li, table, thead, tbody, tr, th, td, blockquote, strong, em, code, div, span, br, hr. Nunca incluyas script, style, iframe, formularios ni atributos de eventos.',
    '4. Si el texto establece reglas diferenciadas para pacientes pediátricos y adultos, sepáralas claramente en una tabla comparativa o subsecciones.',
    '5. Responde estrictamente en JSON con: title, category, audience (General|Adulto|Pediátrico|Enfermería|Médicos), summary, keywords y htmlFragment.',
  ].join('\n');
}

function getDefaultNormativaConfig_() {
  return {
    versionLabel: 'Versión 5 · 2025',
    driveFolderId: '',
    driveFolderName: 'Normativa_UTI_HCE',
    driveFolderUrl: '',
    sourcePdfUrl: '',
    htmlFileId: '',
    htmlFileUrl: '',
    aiEndpointUrl: '',
    aiModel: 'gemini-helium',
    aiPrompt: getDefaultNormativaAiPrompt_(),
  };
}

function getNormativaConfig_() {
  const def = getDefaultNormativaConfig_();
  const map = readConfigMap_();
  if (map.NORMATIVA_CONFIG_JSON) {
    try {
      const p = JSON.parse(String(map.NORMATIVA_CONFIG_JSON));
      if (p && typeof p === 'object') {
        const rawModel = String(p.aiModel || '').trim();
        const safeModel = ['gemini-helium', 'gemini-4-hydrogen'].indexOf(rawModel) !== -1 ? rawModel : 'gemini-helium';
        return {
          versionLabel: String(p.versionLabel || def.versionLabel).trim().slice(0, 80),
          driveFolderId: extractDriveFileId_(p.driveFolderId || p.driveFolderUrl || ''),
          driveFolderName: String(p.driveFolderName || def.driveFolderName).trim().slice(0, 120),
          driveFolderUrl: sanitizeHttpUrl_(p.driveFolderUrl, ''),
          sourcePdfUrl: sanitizeHttpUrl_(p.sourcePdfUrl, ''),
          htmlFileId: extractDriveFileId_(p.htmlFileId || p.htmlFileUrl || ''),
          htmlFileUrl: sanitizeHttpUrl_(p.htmlFileUrl, ''),
          aiEndpointUrl: sanitizeHttpUrl_(p.aiEndpointUrl, ''),
          aiModel: safeModel,
          aiPrompt: String(p.aiPrompt || def.aiPrompt).trim().slice(0, 6000) || def.aiPrompt,
        };
      }
    } catch (e) {}
  }
  return def;
}

function sanitizeNormativaHtmlServer_(rawHtml) {
  let s = String(rawHtml || '');
  s = s.replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)\b[^>]*\/?>/gi, '');
  s = s.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/(href|src)\s*=\s*("|\')?\s*(javascript|vbscript|data):[^"'\s>]*\2?/gi, '');
  const allowedTags = {
    h3:1, h4:1, h5:1, p:1, ul:1, ol:1, li:1,
    table:1, thead:1, tbody:1, tfoot:1, tr:1, th:1, td:1,
    blockquote:1, strong:1, b:1, em:1, i:1, u:1, br:1, hr:1,
    div:1, span:1, code:1, pre:1,
  };
  s = s.replace(/<\/?([a-zA-Z0-9]+)(\s[^>]*)?>/g, function (full, tag, attrs) {
    const low = String(tag || '').toLowerCase();
    if (!allowedTags[low]) return '';
    if (full.charAt(1) === '/') return '</' + low + '>';
    const cleanAttrs = [];
    if (attrs) {
      const clsMatch = attrs.match(/\bclass\s*=\s*("([^"]*)"|'([^']*)')/i);
      if (clsMatch) {
        const clsVal = String(clsMatch[2] || clsMatch[3] || '').replace(/[^a-zA-Z0-9_\-\s]/g, '').slice(0, 80);
        if (clsVal) cleanAttrs.push('class="' + clsVal + '"');
      }
      const csMatch = attrs.match(/\bcolspan\s*=\s*"?(\d{1,2})"?/i);
      if (csMatch) cleanAttrs.push('colspan="' + csMatch[1] + '"');
      const rsMatch = attrs.match(/\browspan\s*=\s*"?(\d{1,2})"?/i);
      if (rsMatch) cleanAttrs.push('rowspan="' + rsMatch[1] + '"');
    }
    return '<' + low + (cleanAttrs.length ? (' ' + cleanAttrs.join(' ')) : '') + (low === 'br' || low === 'hr' ? ' />' : '>');
  });
  return s.trim();
}

function normalizePatientNormativeFields_(raw, isPediatric) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const ped = Boolean(isPediatric);
  const ventilated = toBool_(p.ventilated);
  const vasoactives = toBool_(p.vasoactives);
  const isolation = toBool_(p.isolation);

  let sapsIIScore = '';
  let prismIIIScore = '';
  if (ped) {
    if (p.prismIIIScore !== '' && p.prismIIIScore != null && !isNaN(Number(p.prismIIIScore))) {
      prismIIIScore = Math.max(0, Math.min(100, Math.round(Number(p.prismIIIScore))));
    }
  } else {
    if (p.sapsIIScore !== '' && p.sapsIIScore != null && !isNaN(Number(p.sapsIIScore))) {
      sapsIIScore = Math.max(0, Math.min(200, Math.round(Number(p.sapsIIScore))));
    }
  }

  const validCareLevels = ['Cuidados Intensivos', 'Cuidados Intermedios', 'Cuidados Coronarios'];
  const rawCare = String(p.careLevel || '').trim();
  let careLevel = '';
  if (validCareLevels.indexOf(rawCare) !== -1) {
    careLevel = rawCare;
  } else if (ventilated || vasoactives || (!ped && sapsIIScore !== '' && sapsIIScore >= 10) || (ped && prismIIIScore !== '' && prismIIIScore >= 20)) {
    careLevel = 'Cuidados Intensivos';
  } else {
    careLevel = 'Cuidados Intermedios';
  }

  const validIso = ['Infectocontagioso', 'Inverso', 'Contacto', 'Gotas', 'Aéreo'];
  const rawIsoType = String(p.isolationType || '').trim();
  const isolationType = isolation ? (validIso.indexOf(rawIsoType) !== -1 ? rawIsoType : 'Infectocontagioso') : '';

  const validOrigins = ['Quirófano', 'Trauma Shock', 'Emergencia', 'Hospitalización', 'Referencia Externa'];
  const rawOrigin = String(p.originUnit || '').trim();
  const originUnit = validOrigins.indexOf(rawOrigin) !== -1 ? rawOrigin : (rawOrigin ? rawOrigin.slice(0, 60) : '');

  return {
    careLevel: careLevel,
    sapsIIScore: sapsIIScore,
    prismIIIScore: prismIIIScore,
    vasoactives: vasoactives,
    isolationType: isolationType,
    originUnit: originUnit,
    informedConsent: p.informedConsent === '' || p.informedConsent == null ? '' : toBool_(p.informedConsent),
    authorizedCompanion: String(p.authorizedCompanion || '').trim().slice(0, 120),
    companionPhone: String(p.companionPhone || '').trim().slice(0, 40),
  };
}

function updateNormativaConfig(payload) {
  const admin = requireAdminUser_();
  const p = payload && typeof payload === 'object' ? payload : {};
  const cur = getNormativaConfig_();
  const rawModel = String(p.aiModel || cur.aiModel || 'gemini-helium').trim();
  const next = {
    versionLabel: String(p.versionLabel != null ? p.versionLabel : cur.versionLabel).trim().slice(0, 80) || 'Versión 5 · 2025',
    driveFolderId: extractDriveFileId_(p.driveFolderId || p.driveFolderUrl || ''),
    driveFolderName: String(p.driveFolderName != null ? p.driveFolderName : cur.driveFolderName).trim().slice(0, 120) || 'Normativa_UTI_HCE',
    driveFolderUrl: sanitizeHttpUrl_(p.driveFolderUrl, ''),
    sourcePdfUrl: sanitizeHttpUrl_(p.sourcePdfUrl, ''),
    htmlFileId: extractDriveFileId_(p.htmlFileId || p.htmlFileUrl || ''),
    htmlFileUrl: sanitizeHttpUrl_(p.htmlFileUrl, ''),
    aiEndpointUrl: sanitizeHttpUrl_(p.aiEndpointUrl, ''),
    aiModel: ['gemini-helium', 'gemini-4-hydrogen'].indexOf(rawModel) !== -1 ? rawModel : 'gemini-helium',
    aiPrompt: String(p.aiPrompt != null ? p.aiPrompt : cur.aiPrompt).trim().slice(0, 6000) || getDefaultNormativaAiPrompt_(),
  };
  upsertConfigKey_('NORMATIVA_CONFIG_JSON', JSON.stringify(next));
  logAudit_(admin.email, 'NORMATIVA_CONFIG', next.versionLabel, 'Actualizada ubicación de archivos y prompt IA de Normativa');
  invalidateCache_();
  return getLiveSnapshotInternal_(admin);
}

function saveNormativaAnnex(payload) {
  const user = requireAdminUser_();
  const p = payload && typeof payload === 'object' ? payload : {};
  const title = String(p.title || '').trim().slice(0, 160);
  if (!title) throw new Error('El título del anexo normativo es obligatorio.');
  const cleanHtml = sanitizeNormativaHtmlServer_(p.htmlContent || p.htmlFragment || '');
  if (!cleanHtml) throw new Error('El contenido HTML del anexo está vacío o no contiene etiquetas permitidas.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const id = 'nrm_' + Date.now();
    const now = new Date().toISOString();
    appendObjectByHeaders_(TABS.NORMATIVA_DOCS, {
      id: id,
      title: title,
      category: String(p.category || 'Anexo Operativo').trim().slice(0, 60),
      audience: String(p.audience || 'General').trim().slice(0, 40),
      summary: String(p.summary || '').trim().slice(0, 400),
      keywords: String(p.keywords || '').trim().slice(0, 240),
      sourceFileName: String(p.sourceFileName || '').trim().slice(0, 120),
      htmlContent: cleanHtml.slice(0, 45000),
      createdByEmail: user.email,
      createdByName: user.displayName || user.email,
      createdAt: now,
      status: 'active',
    }, ['id', 'title', 'category', 'audience', 'summary', 'keywords', 'sourceFileName', 'htmlContent', 'createdByEmail', 'createdByName', 'createdAt', 'status']);
    logAudit_(user.email, 'NORMATIVA_ANNEX_ADD', title, 'Categoría: ' + String(p.category || 'Anexo Operativo') + ' · Público: ' + String(p.audience || 'General'));
    invalidateCache_();
    return getLiveSnapshotInternal_(user);
  } finally {
    lock.releaseLock();
  }
}

function deleteNormativaAnnex(annexId) {
  const admin = requireAdminUser_();
  const cleanId = String(annexId || '').trim();
  if (!cleanId) throw new Error('ID de anexo inválido.');
  updateRowByKey_(TABS.NORMATIVA_DOCS, 'id', cleanId, { status: 'deleted' });
  logAudit_(admin.email, 'NORMATIVA_ANNEX_DELETE', cleanId, 'Anexo marcado como retirado');
  invalidateCache_();
  return getLiveSnapshotInternal_(admin);
}

function convertNormativaDocumentWithAi(payload) {
  requireAdminUser_();
  const cfg = getNormativaConfig_();
  if (!cfg.aiEndpointUrl) {
    throw new Error('Configura primero la URL HTTPS del servicio IA en Configuración > Normativa y Reglamentos (o ejecuta la conversión desde la vista previa alojada).');
  }
  const bodyObj = {
    sourceText: String((payload && payload.sourceText) || '').slice(0, 180000),
    fileName: String((payload && payload.fileName) || '').slice(0, 120),
    mimeType: String((payload && payload.mimeType) || '').slice(0, 80),
    base64Data: String((payload && payload.base64Data) || ''),
    customPrompt: String((payload && payload.customPrompt) || cfg.aiPrompt).slice(0, 6000),
    model: cfg.aiModel || 'gemini-helium',
  };
  const resp = UrlFetchApp.fetch(cfg.aiEndpointUrl, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    payload: JSON.stringify(bodyObj),
  });
  const code = resp.getResponseCode();
  const text = resp.getContentText() || '';
  if (code < 200 || code >= 300) {
    throw new Error('Error del servicio IA (HTTP ' + code + '): ' + text.slice(0, 240));
  }
  const parsed = JSON.parse(text);
  return {
    title: String(parsed.title || 'Anexo Normativo').slice(0, 160),
    category: String(parsed.category || 'Anexo Operativo').slice(0, 60),
    audience: String(parsed.audience || 'General').slice(0, 40),
    summary: String(parsed.summary || '').slice(0, 400),
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords.join(', ') : String(parsed.keywords || '').slice(0, 240),
    htmlFragment: sanitizeNormativaHtmlServer_(parsed.htmlFragment || parsed.htmlContent || ''),
  };
}

function syncSpreadsheetDrivePermissions_(ssInput) {
  const result = { added: [], alreadyHad: [], skipped: [], errors: [] };
  try {
    const ss = ssInput || getSpreadsheet_();
    const existingSet = {};
    let ownerEmail = '';
    let driveFile = null;

    try {
      const owner = ss.getOwner ? ss.getOwner() : null;
      ownerEmail = owner ? String(owner.getEmail() || '').trim().toLowerCase() : '';
      if (ownerEmail) existingSet[normalizeEmailCanonical_(ownerEmail)] = true;
    } catch (e) {}

    try {
      if (ss.getEditors) {
        ss.getEditors().forEach(function (ed) {
          const em = extractCleanEmail_(ed.getEmail());
          if (em) existingSet[normalizeEmailCanonical_(em)] = true;
        });
      }
    } catch (e) {}

    try {
      driveFile = DriveApp.getFileById(ss.getId());
      if (!ownerEmail) {
        const fOwner = driveFile.getOwner();
        ownerEmail = fOwner ? String(fOwner.getEmail() || '').trim().toLowerCase() : '';
        if (ownerEmail) existingSet[normalizeEmailCanonical_(ownerEmail)] = true;
      }
      driveFile.getEditors().forEach(function (ed) {
        const em = extractCleanEmail_(ed.getEmail());
        if (em) existingSet[normalizeEmailCanonical_(em)] = true;
      });
    } catch (e) {}

    const targetEmails = {};
    const groupMembersMap = getMatrixGroupMembersMap_();
    (getAccessGroupsConfig_() || []).forEach(function (grp) {
      parseEntryEmails_(grp.entries).forEach(function (em) {
        targetEmails[em] = true;
        const members = (groupMembersMap.byGroup || {})[normalizeEmailCanonical_(em)] || [];
        members.forEach(function (m) {
          const cm = extractCleanEmail_(m);
          if (cm) targetEmails[cm] = true;
        });
      });
    });
    (readTabObjects_(TABS.STAFF) || []).forEach(function (u) {
      const em = extractCleanEmail_(u.email);
      const role = String(u.role || 'pending').trim().toLowerCase();
      if (em && role !== 'pending') {
        targetEmails[em] = true;
      }
    });

    Object.keys(targetEmails).forEach(function (em) {
      const canon = normalizeEmailCanonical_(em);
      if (existingSet[canon]) {
        result.alreadyHad.push(em);
        return;
      }
      let addedOk = false;
      let lastErr = '';
      if (typeof ss.addEditor === 'function') {
        try {
          ss.addEditor(em);
          addedOk = true;
        } catch (err1) {
          lastErr = err1 && err1.message ? err1.message : String(err1);
        }
      }
      if (!addedOk && driveFile) {
        try {
          driveFile.addEditor(em);
          addedOk = true;
        } catch (err2) {
          lastErr = err2 && err2.message ? err2.message : String(err2);
        }
      }
      if (addedOk) {
        result.added.push(em);
        existingSet[canon] = true;
      } else {
        result.skipped.push(em);
        if (lastErr) result.errors.push(em + ': ' + lastErr);
      }
    });

    // Asegurar permiso de solo lectura (viewer) en carpeta de recursos Drive si está configurada
    try {
      const branding = getBrandingConfig_();
      if (branding && branding.driveFolderId) {
        const token = ScriptApp.getOAuthToken();
        const folderRes = syncDriveFileViewerPermissions_(
          branding.driveFolderId,
          'Carpeta Recursos HCE',
          Object.keys(targetEmails),
          [],
          token
        );
        Array.prototype.push.apply(result.added, folderRes.added);
        Array.prototype.push.apply(result.alreadyHad, folderRes.alreadyHad);
      }
    } catch (folderErr) {}
  } catch (e) {
    const errMsg = e && e.message ? e.message : String(e);
    result.errors.push(errMsg);
    traceLog_('syncSpreadsheetDrivePermissions_.warn', { message: errMsg });
  }
  return result;
}

function collectAllAuthorizedEmails_() {
  const emailByCanon = {};
  const addEmail = function (raw) {
    const em = extractCleanEmail_(raw);
    if (!em) return;
    const canon = normalizeEmailCanonical_(em);
    if (!emailByCanon[canon]) emailByCanon[canon] = em;
  };
  const groupMembersMap = getMatrixGroupMembersMap_();
  const addEntryOrGroupMembers = function (raw) {
    addEmail(raw);
    const clean = extractCleanEmail_(raw);
    if (!clean) return;
    const members = (groupMembersMap.byGroup || {})[normalizeEmailCanonical_(clean)] || [];
    members.forEach(addEmail);
  };

  addEmail(CONFIG.BOOTSTRAP_ADMIN_EMAIL);

  const accessGroups = getAccessGroupsConfig_() || [];
  accessGroups.forEach(function (grp) {
    const secs = Array.isArray(grp.allowedSections) ? grp.allowedSections : [];
    if (secs.length > 0) {
      parseEntryEmails_(grp.entries).forEach(addEntryOrGroupMembers);
    }
  });

  (readTabObjects_(TABS.STAFF) || []).forEach(function (u) {
    const em = extractCleanEmail_(u.email);
    if (!em) return;
    const roleVal = String(u.role || 'pending').trim().toLowerCase();
    if (!roleVal || roleVal === 'pending') return;
    addEmail(em);
  });

  return Object.keys(emailByCanon).map(function (c) { return emailByCanon[c]; });
}

function collectGuardiasAuthorizedEmails_() {
  const emailByCanon = {};
  const addEmail = function (raw) {
    const em = extractCleanEmail_(raw);
    if (!em) return;
    const canon = normalizeEmailCanonical_(em);
    if (!emailByCanon[canon]) emailByCanon[canon] = em;
  };
  const groupMembersMap = getMatrixGroupMembersMap_();
  const addEntryOrGroupMembers = function (raw) {
    addEmail(raw);
    const clean = extractCleanEmail_(raw);
    if (!clean) return;
    const members = (groupMembersMap.byGroup || {})[normalizeEmailCanonical_(clean)] || [];
    members.forEach(addEmail);
  };

  addEmail(CONFIG.BOOTSTRAP_ADMIN_EMAIL);

  const accessGroups = getAccessGroupsConfig_() || [];
  accessGroups.forEach(function (grp) {
    const secs = Array.isArray(grp.allowedSections) ? grp.allowedSections : [];
    if (secs.indexOf('guardias') !== -1) {
      parseEntryEmails_(grp.entries).forEach(addEntryOrGroupMembers);
    }
  });

  (readTabObjects_(TABS.STAFF) || []).forEach(function (u) {
    const em = extractCleanEmail_(u.email);
    if (!em) return;
    const roleVal = String(u.role || 'pending').trim();
    if (!roleVal || roleVal === 'pending') return;
    const assignedRubro = accessGroups.find(function (g) {
      return g.key === roleVal || g.baseRole === roleVal;
    });
    let hasGuardias = false;
    if (assignedRubro) {
      hasGuardias = (assignedRubro.allowedSections || []).indexOf('guardias') !== -1;
    } else if (['admin', 'doctor', 'nurse', 'viewer'].indexOf(roleVal) !== -1) {
      hasGuardias = true;
    }
    if (hasGuardias) addEmail(em);
  });

  return Object.keys(emailByCanon).map(function (c) { return emailByCanon[c]; });
}

function fetchCalendarAclList_(calId, token) {
  if (typeof Calendar !== 'undefined' && Calendar.Acl && typeof Calendar.Acl.list === 'function') {
    try {
      const resp = Calendar.Acl.list(calId, { maxResults: 250 });
      return { ok: true, items: (resp && resp.items) ? resp.items : [] };
    } catch (e) {
      // Continuar a UrlFetchApp para obtener código HTTP exacto si aplica
    }
  }
  try {
    const r = UrlFetchApp.fetch(
      'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calId) + '/acl?maxResults=250',
      { method: 'get', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true }
    );
    const code = r.getResponseCode();
    let json = {};
    try { json = JSON.parse(r.getContentText() || '{}'); } catch (pe) {}
    if (code >= 200 && code < 300) {
      return { ok: true, items: json.items || [] };
    }
    return {
      ok: false,
      code: code,
      message: (json && json.error && json.error.message) ? json.error.message : ('HTTP ' + code),
    };
  } catch (err) {
    return { ok: false, code: 0, message: err && err.message ? err.message : String(err) };
  }
}

function upsertCalendarAclReader_(calId, targetEmail, existingRule, token) {
  if (existingRule) {
    const curRole = String(existingRule.role || '');
    if (curRole === 'owner' || curRole === 'writer' || curRole === 'reader') {
      return { status: 'alreadyHad' };
    }
    if (curRole === 'freeBusyReader' && existingRule.id) {
      let patched = false;
      if (typeof Calendar !== 'undefined' && Calendar.Acl && typeof Calendar.Acl.patch === 'function') {
        try {
          Calendar.Acl.patch({ role: 'reader' }, calId, existingRule.id, { sendNotifications: false });
          patched = true;
        } catch (e) {}
      }
      if (!patched) {
        try {
          const pr = UrlFetchApp.fetch(
            'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calId) +
            '/acl/' + encodeURIComponent(existingRule.id) + '?sendNotifications=false',
            {
              method: 'patch',
              contentType: 'application/json',
              headers: { Authorization: 'Bearer ' + token },
              payload: JSON.stringify({ role: 'reader' }),
              muteHttpExceptions: true,
            }
          );
          if (pr.getResponseCode() >= 200 && pr.getResponseCode() < 300) patched = true;
        } catch (e2) {}
      }
      if (patched) return { status: 'upgraded' };
    }
  }

  const tryScopeTypes = targetEmail.indexOf('@googlegroups.com') !== -1 ? ['group', 'user'] : ['user', 'group'];
  let lastErr = '';
  let lastCode = 0;

  for (let i = 0; i < tryScopeTypes.length; i++) {
    const scopeType = tryScopeTypes[i];
    const body = { role: 'reader', scope: { type: scopeType, value: targetEmail } };

    if (typeof Calendar !== 'undefined' && Calendar.Acl && typeof Calendar.Acl.insert === 'function') {
      try {
        Calendar.Acl.insert(body, calId, { sendNotifications: false });
        return { status: 'added' };
      } catch (advErr) {
        lastErr = advErr && advErr.message ? advErr.message : String(advErr);
        if (/already exists|409/i.test(lastErr)) return { status: 'alreadyHad' };
        if (i === 0 && /group|invalid|notFound|400/i.test(lastErr)) continue;
      }
    }

    try {
      const ir = UrlFetchApp.fetch(
        'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calId) + '/acl?sendNotifications=false',
        {
          method: 'post',
          contentType: 'application/json',
          headers: { Authorization: 'Bearer ' + token },
          payload: JSON.stringify(body),
          muteHttpExceptions: true,
        }
      );
      lastCode = ir.getResponseCode();
      let ij = {};
      try { ij = JSON.parse(ir.getContentText() || '{}'); } catch (pe) {}
      if (lastCode >= 200 && lastCode < 300) {
        return { status: 'added' };
      }
      if (lastCode === 409) {
        return { status: 'alreadyHad' };
      }
      lastErr = (ij && ij.error && ij.error.message) ? ij.error.message : ('HTTP ' + lastCode);
      if (i === 0 && lastCode === 400) continue;
      break;
    } catch (httpErr) {
      lastErr = httpErr && httpErr.message ? httpErr.message : String(httpErr);
    }
  }

  return { status: 'error', code: lastCode, message: lastErr || 'Error otorgando permiso de calendario' };
}

function syncGuardiasCalendarPermissions_(calRolesInput) {
  const result = {
    calendarsChecked: 0,
    usersTargeted: 0,
    added: [],
    upgraded: [],
    alreadyHad: [],
    skipped: [],
    errors: [],
    message: '',
  };
  try {
    const calRoles = Array.isArray(calRolesInput) ? calRolesInput : getCalendarRolesConfig_();
    // Administrar permiso lector para TODOS los usuarios autorizados del portal sobre los calendarios de la cuenta matriz
    const targetEmails = collectAllAuthorizedEmails_();
    result.usersTargeted = targetEmails.length;

    const calMap = {};
    (calRoles || []).forEach(function (r) {
      const rawCid = String(r && r.calendarId || '').trim();
      if (!rawCid) return;
      const cid = resolveMatrixCalendarId_(rawCid);
      if (!calMap[cid]) {
        calMap[cid] = { calendarId: cid, labels: [] };
      }
      if (r.label && calMap[cid].labels.indexOf(r.label) === -1) {
        calMap[cid].labels.push(r.label);
      }
    });

    if (Object.keys(calMap).length === 0) {
      const matrixCalId = getMatrixOriginEmail_();
      calMap[matrixCalId] = { calendarId: matrixCalId, labels: ['Calendario Matriz Principal'] };
    }

    const uniqueCids = Object.keys(calMap);
    result.calendarsChecked = uniqueCids.length;
    if (uniqueCids.length === 0 || targetEmails.length === 0) {
      result.message = 'No hay usuarios autorizados para sincronizar permisos de calendario.';
      return result;
    }

    const token = ScriptApp.getOAuthToken();
    uniqueCids.forEach(function (cid) {
      const calLabel = calMap[cid].labels.join(', ') || cid;
      const aclResp = fetchCalendarAclList_(cid, token);
      if (!aclResp.ok) {
        result.skipped.push(calLabel);
        result.errors.push(calLabel + ': No se pudieron administrar permisos (' + (aclResp.message || 'solo lectura/sin propiedad') + ')');
        return;
      }

      const ruleByCanon = {};
      (aclResp.items || []).forEach(function (rule) {
        const val = rule && rule.scope && rule.scope.value ? extractCleanEmail_(rule.scope.value) : '';
        if (val) ruleByCanon[normalizeEmailCanonical_(val)] = rule;
      });

      targetEmails.forEach(function (em) {
        const canon = normalizeEmailCanonical_(em);
        if (normalizeEmailCanonical_(cid) === canon) {
          result.alreadyHad.push(em + ' (' + calLabel + ')');
          return;
        }
        const existingRule = ruleByCanon[canon] || null;
        const upRes = upsertCalendarAclReader_(cid, em, existingRule, token);
        if (upRes.status === 'added') {
          result.added.push(em + ' -> ' + calLabel);
        } else if (upRes.status === 'upgraded') {
          result.upgraded.push(em + ' -> ' + calLabel);
        } else if (upRes.status === 'alreadyHad') {
          result.alreadyHad.push(em + ' (' + calLabel + ')');
        } else {
          result.skipped.push(em + ' -> ' + calLabel);
          result.errors.push(em + ' (' + calLabel + '): ' + upRes.message);
        }
      });
    });

    const parts = [];
    if (result.added.length > 0) parts.push('Permiso lector agregado en ' + result.added.length + ' acceso(s)');
    if (result.upgraded.length > 0) parts.push('Actualizado de Libre/Ocupado a Lector con detalles en ' + result.upgraded.length + ' acceso(s)');
    if (result.added.length === 0 && result.upgraded.length === 0 && result.errors.length === 0) {
      parts.push('Todos los usuarios autorizados (' + result.usersTargeted + ') ya tienen permiso de lector en los ' + result.calendarsChecked + ' calendario(s) matriz');
    }
    if (result.errors.length > 0) {
      parts.push('Avisos: ' + result.errors.join(' | '));
    }
    result.message = parts.join(' · ') + '.';
  } catch (e) {
    const errMsg = e && e.message ? e.message : String(e);
    result.errors.push(errMsg);
    result.message = 'Sincronización de calendarios con avisos: ' + errMsg;
    traceLog_('syncGuardiasCalendarPermissions_.warn', { message: errMsg });
  }
  return result;
}

function syncGuardiasCalendarPermissions() {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const res = syncGuardiasCalendarPermissions_();
    logAudit_(admin.email, 'CALENDAR_ACL_SYNC', 'Roles de Guardia (Matriz)', res.message);
    bumpCalVersion_();
    invalidateCache_();
    return {
      calendarSyncSummary: res,
      message: res.message,
      snapshot: getLiveSnapshotInternal_(admin),
    };
  } finally {
    lock.releaseLock();
  }
}

function syncMatrixOriginResources() {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const isMatrix = isMatrixAccountSession_();
    const matrixEmail = getMatrixOriginEmail_();
    const groupsRes = syncMatrixGroupMembers_();
    const contactsRes = syncMatrixContactsDirectory_(isMatrix);
    let calBundle = { availableCalendars: [], shiftsData: null };
    if (isMatrix) {
      calBundle = fetchCalendarBundleFast_('dia', '', null, true, true, false) || calBundle;
    }
    const driveRes = syncSpreadsheetDrivePermissions_(getSpreadsheet_());
    const calAclRes = syncGuardiasCalendarPermissions_();
    const telAclRes = syncTelemetryAccessPermissions_();

    const calCount = isMatrix
      ? (calBundle.availableCalendars || []).length
      : ((readChunkedConfigJson_('MATRIX_CALENDARS_JSON') || {}).calendars || []).length;

    const msg = isMatrix
      ? ('Cuenta matriz (' + matrixEmail + ') sincronizada: ' +
          (contactsRes.contacts || []).length + ' contactos · ' +
          calCount + ' calendarios · ' +
          Object.keys(groupsRes.byGroup || {}).length + ' grupos Google · ' +
          'Permisos lector en ' + (calAclRes.calendarsChecked || 0) + ' calendario(s) y Sheet compartidos.')
      : ('Permisos sincronizados usando el respaldo vigente de la cuenta matriz (' + matrixEmail + '). Inicia sesión como ' + matrixEmail + ' y vuelve a sincronizar para actualizar contactos, grupos y lista de calendarios directamente desde Google.');

    logAudit_(admin.email, 'MATRIX_ORIGIN_SYNC', matrixEmail, msg);
    bumpRbacVersion_();
    bumpCalVersion_();
    invalidateCache_();

    const snap = getLiveSnapshotInternal_(admin);
    snap.calendarSyncSummary = calAclRes;
    snap.telemetrySyncSummary = telAclRes;
    return {
      isMatrixSession: isMatrix,
      sourceAccount: matrixEmail,
      contactsCount: (contactsRes.contacts || []).length,
      calendarsCount: calCount,
      groupsCount: Object.keys(groupsRes.byGroup || {}).length,
      driveSyncSummary: driveRes,
      calendarSyncSummary: calAclRes,
      telemetrySyncSummary: telAclRes,
      message: msg,
      snapshot: snap,
    };
  } finally {
    lock.releaseLock();
  }
}

function collectClinicoAuthorizedEmails_() {
  const emailByCanon = {};
  const addEmail = function (raw) {
    const em = extractCleanEmail_(raw);
    if (!em) return;
    const canon = normalizeEmailCanonical_(em);
    if (!emailByCanon[canon]) emailByCanon[canon] = em;
  };
  const groupMembersMap = getMatrixGroupMembersMap_();
  const addEntryOrGroupMembers = function (raw) {
    addEmail(raw);
    const clean = extractCleanEmail_(raw);
    if (!clean) return;
    const members = (groupMembersMap.byGroup || {})[normalizeEmailCanonical_(clean)] || [];
    members.forEach(addEmail);
  };

  addEmail(CONFIG.BOOTSTRAP_ADMIN_EMAIL);

  const accessGroups = getAccessGroupsConfig_() || [];
  accessGroups.forEach(function (grp) {
    const secs = Array.isArray(grp.allowedSections) ? grp.allowedSections : [];
    if (secs.indexOf('clinico') !== -1) {
      parseEntryEmails_(grp.entries).forEach(addEntryOrGroupMembers);
    }
  });

  (readTabObjects_(TABS.STAFF) || []).forEach(function (u) {
    const em = extractCleanEmail_(u.email);
    if (!em) return;
    const roleVal = String(u.role || 'pending').trim();
    if (!roleVal || roleVal === 'pending') return;
    const assignedRubro = accessGroups.find(function (g) {
      return g.key === roleVal || g.baseRole === roleVal;
    });
    let hasClinico = false;
    if (assignedRubro) {
      hasClinico = (assignedRubro.allowedSections || []).indexOf('clinico') !== -1;
    } else if (['admin', 'doctor', 'nurse', 'viewer'].indexOf(roleVal) !== -1) {
      hasClinico = true;
    }
    if (hasClinico) addEmail(em);
  });

  return Object.keys(emailByCanon).map(function (c) { return emailByCanon[c]; });
}

function syncDriveFileViewerPermissions_(fileId, label, targetEmails, revokeEmails, token) {
  const res = { added: [], revoked: [], alreadyHad: [], skipped: [], errors: [] };
  const cleanId = extractDriveFileId_(fileId);
  if (!cleanId) return res;

  const targetCanonMap = {};
  (targetEmails || []).forEach(function (em) {
    const clean = extractCleanEmail_(em);
    if (clean) targetCanonMap[normalizeEmailCanonical_(clean)] = clean;
  });
  const revokeCanonSet = {};
  (revokeEmails || []).forEach(function (em) {
    const clean = extractCleanEmail_(em);
    if (clean) {
      const canon = normalizeEmailCanonical_(clean);
      if (!targetCanonMap[canon]) revokeCanonSet[canon] = clean;
    }
  });

  const existingByCanon = {};
  let listOk = false;

  try {
    const lr = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(cleanId) +
      '/permissions?fields=' + encodeURIComponent('permissions(id,emailAddress,type,role)') +
      '&supportsAllDrives=true&pageSize=100',
      { method: 'get', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true }
    );
    const lCode = lr.getResponseCode();
    let lJson = {};
    try { lJson = JSON.parse(lr.getContentText() || '{}'); } catch (pe) {}
    if (lCode >= 200 && lCode < 300) {
      listOk = true;
      (lJson.permissions || []).forEach(function (p) {
        const em = extractCleanEmail_(p && p.emailAddress);
        if (em) existingByCanon[normalizeEmailCanonical_(em)] = p;
      });
    } else {
      const errMsg = (lJson && lJson.error && lJson.error.message) ? lJson.error.message : ('HTTP ' + lCode);
      res.errors.push(label + ': No se pudieron listar permisos (' + errMsg + ')');
    }
  } catch (eList) {
    res.errors.push(label + ': Error consultando Drive (' + (eList && eList.message ? eList.message : String(eList)) + ')');
  }

  let driveFile = null;
  if (!listOk) {
    try {
      driveFile = DriveApp.getFileById(cleanId);
      const owner = driveFile.getOwner();
      if (owner && owner.getEmail()) {
        existingByCanon[normalizeEmailCanonical_(owner.getEmail())] = { role: 'owner' };
      }
      driveFile.getEditors().forEach(function (ed) {
        const em = extractCleanEmail_(ed.getEmail());
        if (em) existingByCanon[normalizeEmailCanonical_(em)] = { role: 'writer' };
      });
      driveFile.getViewers().forEach(function (vw) {
        const em = extractCleanEmail_(vw.getEmail());
        if (em) existingByCanon[normalizeEmailCanonical_(em)] = { role: 'reader' };
      });
    } catch (eDrive) {}
  }

  Object.keys(targetCanonMap).forEach(function (canon) {
    const em = targetCanonMap[canon];
    if (existingByCanon[canon]) {
      res.alreadyHad.push(em + ' (' + label + ')');
      return;
    }
    const permTypes = em.indexOf('@googlegroups.com') !== -1 ? ['group', 'user'] : ['user', 'group'];
    let addedOk = false;
    let lastErr = '';
    for (let i = 0; i < permTypes.length; i++) {
      try {
        const pr = UrlFetchApp.fetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(cleanId) +
          '/permissions?sendNotificationEmail=false&supportsAllDrives=true',
          {
            method: 'post',
            contentType: 'application/json',
            headers: { Authorization: 'Bearer ' + token },
            payload: JSON.stringify({ role: 'reader', type: permTypes[i], emailAddress: em }),
            muteHttpExceptions: true,
          }
        );
        const pCode = pr.getResponseCode();
        let pJson = {};
        try { pJson = JSON.parse(pr.getContentText() || '{}'); } catch (pe2) {}
        if (pCode >= 200 && pCode < 300) {
          addedOk = true;
          break;
        }
        lastErr = (pJson && pJson.error && pJson.error.message) ? pJson.error.message : ('HTTP ' + pCode);
        if (i === 0 && pCode === 400) continue;
        break;
      } catch (ePost) {
        lastErr = ePost && ePost.message ? ePost.message : String(ePost);
      }
    }
    if (!addedOk) {
      try {
        if (!driveFile) driveFile = DriveApp.getFileById(cleanId);
        driveFile.addViewer(em);
        addedOk = true;
      } catch (eViewer) {
        if (!lastErr) lastErr = eViewer && eViewer.message ? eViewer.message : String(eViewer);
      }
    }
    if (addedOk) {
      res.added.push(em + ' -> ' + label);
    } else {
      res.skipped.push(em + ' -> ' + label);
      if (lastErr) res.errors.push(em + ' (' + label + '): ' + lastErr);
    }
  });

  if (listOk) {
    Object.keys(revokeCanonSet).forEach(function (canon) {
      const existing = existingByCanon[canon];
      if (!existing || !existing.id) return;
      const roleStr = String(existing.role || '');
      if (roleStr !== 'reader' && roleStr !== 'commenter') return;
      try {
        const dr = UrlFetchApp.fetch(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(cleanId) +
          '/permissions/' + encodeURIComponent(existing.id) + '?supportsAllDrives=true',
          { method: 'delete', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true }
        );
        if (dr.getResponseCode() >= 200 && dr.getResponseCode() < 300) {
          res.revoked.push(revokeCanonSet[canon] + ' (' + label + ')');
        }
      } catch (eDel) {}
    });
  }

  return res;
}

function syncTelemetryAccessPermissions_(telemetryCfgInput) {
  const cfg = telemetryCfgInput ? normalizeTelemetryConfig_(telemetryCfgInput) : getTelemetryConfig_();
  const authorizedEmails = collectClinicoAuthorizedEmails_();
  const result = {
    usersAuthorized: authorizedEmails.length,
    authorizedEmails: authorizedEmails,
    scriptConfigured: Boolean(cfg.telemetryScriptId),
    sheetConfigured: Boolean(cfg.telemetrySheetId),
    targetsChecked: 0,
    added: [],
    revoked: [],
    alreadyHad: [],
    skipped: [],
    errors: [],
    message: '',
  };

  try {
    upsertConfigKey_('TELEMETRY_AUTHORIZED_USERS', JSON.stringify(authorizedEmails));
  } catch (cfgErr) {
    result.errors.push('TELEMETRY_AUTHORIZED_USERS: ' + (cfgErr && cfgErr.message ? cfgErr.message : String(cfgErr)));
  }

  try {
    const authCanon = {};
    authorizedEmails.forEach(function (em) { authCanon[normalizeEmailCanonical_(em)] = true; });
    const bootCanon = normalizeEmailCanonical_(CONFIG.BOOTSTRAP_ADMIN_EMAIL);
    const revokeCandidates = [];
    (readTabObjects_(TABS.STAFF) || []).forEach(function (u) {
      const em = extractCleanEmail_(u.email);
      if (!em) return;
      const canon = normalizeEmailCanonical_(em);
      if (canon !== bootCanon && !authCanon[canon]) revokeCandidates.push(em);
    });

    const targets = [];
    if (cfg.telemetryScriptId) {
      targets.push({ id: cfg.telemetryScriptId, label: 'Script Visor Telemetría' });
    }
    const mainSsId = (function () { try { return getSpreadsheet_().getId(); } catch (e) { return ''; } })();
    if (cfg.telemetrySheetId && cfg.telemetrySheetId !== mainSsId) {
      targets.push({ id: cfg.telemetrySheetId, label: 'Hoja Visor Telemetría' });
    }

    result.targetsChecked = targets.length;
    if (targets.length > 0) {
      const token = ScriptApp.getOAuthToken();
      targets.forEach(function (t) {
        const fRes = syncDriveFileViewerPermissions_(t.id, t.label, authorizedEmails, revokeCandidates, token);
        Array.prototype.push.apply(result.added, fRes.added);
        Array.prototype.push.apply(result.revoked, fRes.revoked);
        Array.prototype.push.apply(result.alreadyHad, fRes.alreadyHad);
        Array.prototype.push.apply(result.skipped, fRes.skipped);
        Array.prototype.push.apply(result.errors, fRes.errors);
      });
    }

    const parts = [
      'Lista TELEMETRY_AUTHORIZED_USERS actualizada para ' + authorizedEmails.length + ' cuenta(s) con Acceso Clínico y Telemetría',
    ];
    if (targets.length === 0) {
      parts.push('Opcional: configura el ID del proyecto Apps Script del visor para compartir también su proyecto en Drive');
    } else {
      if (result.added.length > 0) parts.push('Acceso Drive otorgado en ' + result.added.length + ' destino(s)');
      if (result.revoked.length > 0) parts.push('Revocado en ' + result.revoked.length + ' cuenta(s) sin permiso');
      if (result.added.length === 0 && result.revoked.length === 0 && result.errors.length === 0) {
        parts.push('Permisos Drive sincronizados en ' + targets.length + ' recurso(s) del visor');
      }
    }
    if (result.errors.length > 0) {
      parts.push('Avisos: ' + result.errors.join(' | '));
    }
    result.message = parts.join(' · ') + '.';
  } catch (e) {
    const errMsg = e && e.message ? e.message : String(e);
    result.errors.push(errMsg);
    result.message = 'Sincronización de telemetría con avisos: ' + errMsg;
    traceLog_('syncTelemetryAccessPermissions_.warn', { message: errMsg });
  }
  return result;
}

function syncTelemetryAccessPermissions() {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const res = syncTelemetryAccessPermissions_();
    logAudit_(admin.email, 'TELEMETRY_ACL_SYNC', 'Visor Web Telemetría', res.message);
    invalidateCache_();
    return {
      telemetrySyncSummary: res,
      message: res.message,
      snapshot: getLiveSnapshotInternal_(admin),
    };
  } finally {
    lock.releaseLock();
  }
}

function getTelemetryViewerUrl(modeInput, bedCodeInput, rotSecInput) {
  const user = requireClinicalUser_('clinico');
  const cfg = getTelemetryConfig_();
  const rotToUse = rotSecInput !== undefined && rotSecInput !== null && rotSecInput !== ''
    ? rotSecInput
    : cfg.defaultRotSec;
  const builtUrl = buildTelemetryViewerUrl_(cfg.telemetryUrl, modeInput, bedCodeInput, rotToUse);
  return {
    url: builtUrl,
    mode: String(modeInput || (bedCodeInput ? 'visor_por_cama' : 'central')).trim().toLowerCase(),
    bed: String(bedCodeInput || '').trim(),
    authorized: true,
    userEmail: user.email,
  };
}

function addAuthorizedStaffUser(emailInput, displayNameInput, roleKeyInput, specialtyInput, phoneInput) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const cleanEmail = extractCleanEmail_(emailInput);
    if (!cleanEmail) {
      throw new Error('Ingresa un correo electrónico válido.');
    }
    const rawPhone = String(phoneInput || '').trim();
    const normPhone = rawPhone ? normalizePhoneE164_(rawPhone) : '';
    if (rawPhone && !normPhone) {
      throw new Error('Número móvil inválido. Usa formato internacional (ejemplo: +58 414 789 4410, entre 8 y 15 dígitos).');
    }
    const accessGroups = getAccessGroupsConfig_();
    const roleKey = String(roleKeyInput || '').trim() || (accessGroups[1] ? accessGroups[1].key : 'doctor');
    const matched = accessGroups.find(function (g) { return g.key === roleKey || g.baseRole === roleKey; });
    const baseRole = roleKey === 'pending' ? 'pending' : (matched ? matched.baseRole : roleKey);
    const defs = getRoleDefaults_(baseRole);
    const hasClinicoSec = matched
      ? (normalizeSectionList_(matched.allowedSections, []).indexOf('clinico') !== -1)
      : Boolean(defs.canAccessClinicalHistory);
    const displayName = String(displayNameInput || '').trim().slice(0, 120) || cleanEmail.split('@')[0];
    const specialty = String(specialtyInput || '').trim().slice(0, 100) || (baseRole === 'nurse' ? 'Enfermería UTI' : 'Medicina Crítica');
    const now = new Date().toISOString();

    const staffRows = readTabObjects_(TABS.STAFF);
    const existing = staffRows.find(function (u) { return emailsEquivalent_(u.email, cleanEmail); });
    const patch = {
      displayName: displayName,
      role: roleKey,
      specialty: specialty,
      phone: normPhone || (existing && existing.phone ? normalizePhoneE164_(existing.phone) : ''),
      canAccessClinicalHistory: hasClinicoSec,
      canEditMedicalOrders: defs.canEditMedicalOrders,
      canEditNursingFlowsheet: defs.canEditNursingFlowsheet,
      canBroadcastUrgentAlerts: defs.canBroadcastUrgentAlerts,
      canManageCalendarShifts: defs.canManageCalendarShifts,
      authSource: 'Aprobado manualmente por Jefatura',
      updatedAt: now,
    };

    if (existing) {
      updateRowByKey_(TABS.STAFF, 'email', existing.email, patch);
    } else {
      appendRowLocked_(TABS.STAFF, [
        cleanEmail,
        displayName,
        roleKey,
        specialty,
        patch.phone,
        patch.canAccessClinicalHistory,
        patch.canEditMedicalOrders,
        patch.canEditNursingFlowsheet,
        patch.canBroadcastUrgentAlerts,
        patch.canManageCalendarShifts,
        patch.authSource,
        now,
        '',
      ]);
    }

    const syncRes = syncSpreadsheetDrivePermissions_(getSpreadsheet_());
    const calSyncRes = syncGuardiasCalendarPermissions_();
    const telSyncRes = syncTelemetryAccessPermissions_();
    logAudit_(admin.email, 'RBAC_PREAUTHORIZE', cleanEmail, (matched ? matched.name : roleKey) + ' | Drive +' + syncRes.added.length + ' | Cal +' + calSyncRes.added.length + ' | Tel +' + telSyncRes.added.length);
    bumpRbacVersion_();
    bumpCalVersion_();
    invalidateCache_();
    const snap = getLiveSnapshotInternal_(admin);
    snap.calendarSyncSummary = calSyncRes;
    snap.telemetrySyncSummary = telSyncRes;
    snap.driveSyncSummary = {
      added: syncRes.added,
      alreadyHad: syncRes.alreadyHad,
      skipped: syncRes.skipped,
      errors: syncRes.errors,
      message: (syncRes.skipped.length > 0
        ? ('Usuario ' + cleanEmail + ' agregado en RBAC, pero Drive no pudo compartir con: ' + syncRes.skipped.join(', ') + '.')
        : ('Usuario ' + cleanEmail + ' pre-autorizado y con acceso al Google Sheet listo.')) +
        (calSyncRes.added.length || calSyncRes.upgraded.length ? (' ' + calSyncRes.message) : '') +
        (hasClinicoSec ? ' Acceso a Telemetría habilitado.' : ''),
    };
    return snap;
  } finally {
    lock.releaseLock();
  }
}

function extractSpreadsheetIdInput_(rawInput) {
  const txt = String(rawInput || '').trim();
  if (!txt) return '';
  const urlMatch = txt.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch && urlMatch[1]) return urlMatch[1];
  return txt.replace(/[^a-zA-Z0-9-_]/g, '');
}

function recoverDatabaseSpreadsheet(manualIdOrUrl) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const props = PropertiesService.getScriptProperties();
    const manualId = extractSpreadsheetIdInput_(manualIdOrUrl);
    let targetSs = null;

    if (manualId) {
      targetSs = SpreadsheetApp.openById(manualId);
    } else {
      const best = recoverBestDatabaseSpreadsheetForOwner_(null);
      if (!best || !best.ss) {
        throw new Error('No se encontró ninguna hoja "HCE_UTI_Base_Datos" accesible en Google Drive.');
      }
      targetSs = best.ss;
    }

    const targetId = targetSs.getId();
    props.setProperty('HCE_OWNER_SPREADSHEET_ID', targetId);
    props.setProperty('HCE_UTI_SPREADSHEET_ID', targetId);
    props.setProperty('HCE_RECOVERY_CHECKED_V2', 'done');
    recordBackupSpreadsheetId_(targetId);
    resetSpreadsheetCache_();
    invalidateCache_();
    try {
      CacheService.getScriptCache().remove('hce_schema_ok_v1_' + targetId);
    } catch (e) {}

    ensureDatabaseReady_(true);
    syncSpreadsheetDrivePermissions_(targetSs);
    logAudit_(admin.email, 'DB_RECOVERY', targetSs.getName() + ' (' + targetId + ')', manualId ? 'Reconexión manual por ID/URL' : 'Recuperación automática en Google Drive');
    invalidateCache_();

    const dbInfo = getDatabaseInfoSafe_();
    const snap = getLiveSnapshotInternal_(admin);
    return {
      recoveredId: targetId,
      spreadsheetName: dbInfo.spreadsheetName,
      spreadsheetUrl: dbInfo.spreadsheetUrl,
      message: 'Conectado a "' + dbInfo.spreadsheetName + '" (' + dbInfo.configRows + ' claves de configuración, ' + dbInfo.auditRows + ' eventos en bitácora).',
      databaseInfo: dbInfo,
      snapshot: snap,
    };
  } finally {
    lock.releaseLock();
  }
}

function syncDatabasePermissions() {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ss = getSpreadsheet_();
    syncMatrixGroupMembers_();
    const res = syncSpreadsheetDrivePermissions_(ss);
    const calRes = syncGuardiasCalendarPermissions_();
    const telRes = syncTelemetryAccessPermissions_();
    logAudit_(admin.email, 'DB_PERMISSIONS_SYNC', ss.getName(), 'Sheet +' + res.added.length + ' | Cal +' + calRes.added.length + ' | Tel +' + telRes.added.length);
    bumpCalVersion_();
    invalidateCache_();
    let msg = res.added.length > 0
      ? ('Permisos sincronizados en Google Drive para ' + res.added.length + ' cuenta(s): ' + res.added.join(', '))
      : ('Todas las cuentas individuales válidas (' + res.alreadyHad.length + ') ya tienen acceso al Google Sheet.');
    if (res.skipped.length > 0) {
      msg += ' Omitidos por Drive (' + res.skipped.join(', ') + ').';
    }
    if (calRes && calRes.message) {
      msg += ' | Calendarios: ' + calRes.message;
    }
    if (telRes && telRes.message) {
      msg += ' | Telemetría: ' + telRes.message;
    }
    return {
      added: res.added,
      alreadyHad: res.alreadyHad,
      skipped: res.skipped,
      errors: res.errors,
      calendarSyncSummary: calRes,
      telemetrySyncSummary: telRes,
      message: msg,
      databaseInfo: getDatabaseInfoSafe_(),
      snapshot: getLiveSnapshotInternal_(admin),
    };
  } finally {
    lock.releaseLock();
  }
}

function updateGroupConfig(adminGroupOrList, doctorGroup, nurseGroup) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    let normalizedList;
    if (Array.isArray(adminGroupOrList)) {
      normalizedList = normalizeAccessGroupsArray_(adminGroupOrList);
    } else {
      const current = getAccessGroupsConfig_();
      normalizedList = current.map(function (g) {
        if (g.key === 'admin') return Object.assign({}, g, { entries: parseEntryEmails_(adminGroupOrList).join(', ') });
        if (g.key === 'doctor') return Object.assign({}, g, { entries: parseEntryEmails_(doctorGroup).join(', ') });
        if (g.key === 'nurse') return Object.assign({}, g, { entries: parseEntryEmails_(nurseGroup).join(', ') });
        return g;
      });
    }
    const findLegacy = function (k) {
      const f = normalizedList.find(function (g) { return g.key === k || g.baseRole === k; });
      return f ? f.entries : '';
    };
    upsertConfigKeys_({
      ACCESS_GROUPS_JSON: JSON.stringify(normalizedList),
      GROUP_ADMIN: findLegacy('admin'),
      GROUP_DOCTOR: findLegacy('doctor'),
      GROUP_NURSE: findLegacy('nurse'),
    });

    // Sincronizar cualquier fila previa en Staff_Users que estuviera "pending" o cuyo rubro ahora coincida
    try {
      const staffRows = readTabObjects_(TABS.STAFF);
      staffRows.forEach(function (u) {
        const uEmail = extractCleanEmail_(u.email);
        if (!uEmail) return;
        const matchedRubro = normalizedList.find(function (g) {
          return parseEntryEmails_(g.entries).some(function (addr) { return emailsEquivalent_(addr, uEmail); });
        });
        if (matchedRubro && (String(u.role || 'pending') === 'pending' || u.authSource !== 'Aprobado manualmente por Jefatura')) {
          const defs = getRoleDefaults_(matchedRubro.baseRole);
          updateRowByKey_(TABS.STAFF, 'email', u.email, {
            role: matchedRubro.key,
            canAccessClinicalHistory: (matchedRubro.allowedSections || []).indexOf('clinico') !== -1,
            canEditMedicalOrders: defs.canEditMedicalOrders,
            canEditNursingFlowsheet: defs.canEditNursingFlowsheet,
            canBroadcastUrgentAlerts: defs.canBroadcastUrgentAlerts,
            canManageCalendarShifts: defs.canManageCalendarShifts,
            authSource: 'Autorizado (' + uEmail + ')',
            updatedAt: new Date().toISOString(),
          });
        }
      });
    } catch (syncStaffErr) {}

    try { syncMatrixGroupMembers_(normalizedList); } catch (grpSyncErr) {}
    const syncRes = syncSpreadsheetDrivePermissions_(getSpreadsheet_());
    const calSyncRes = syncGuardiasCalendarPermissions_();
    const telSyncRes = syncTelemetryAccessPermissions_();
    logAudit_(admin.email, 'GOOGLE_GROUPS_CONFIG', 'Autorizaciones RBAC', normalizedList.map(function (g) { return g.name + ' (' + g.allowedSections.length + ' sec)'; }).join(' | ') + ' | Cal +' + calSyncRes.added.length + ' | Tel ' + telSyncRes.usersAuthorized + ' auth');
    bumpRbacVersion_();
    bumpCalVersion_();
    invalidateCache_();
    const snap = getLiveSnapshotInternal_(admin);
    snap.calendarSyncSummary = calSyncRes;
    snap.telemetrySyncSummary = telSyncRes;
    snap.driveSyncSummary = {
      added: syncRes.added,
      alreadyHad: syncRes.alreadyHad,
      skipped: syncRes.skipped,
      errors: syncRes.errors,
      message: (syncRes.skipped.length > 0
        ? ('Autorizaciones guardadas. Permisos Drive compartidos con ' + (syncRes.added.length + syncRes.alreadyHad.length) + ' cuenta(s); omitidos: ' + syncRes.skipped.join(', '))
        : ('Autorizaciones guardadas y Google Sheet compartido con ' + (syncRes.added.length + syncRes.alreadyHad.length) + ' cuenta(s) autorizada(s).')) +
        (calSyncRes && calSyncRes.calendarsChecked > 0 ? (' | Calendarios Guardias: ' + calSyncRes.message) : '') +
        (' | Telemetría: ' + telSyncRes.usersAuthorized + ' cuenta(s) autorizada(s).'),
    };
    return snap;
  } finally {
    lock.releaseLock();
  }
}

function getAvailableCalendars(forceRefresh) {
  requireAdminUser_();
  return fetchCalendarBundleFast_('dia', '', null, true, Boolean(forceRefresh) && isMatrixAccountSession_(), false).availableCalendars;
}

function updateCalendarConfig(calCfgOrList) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    let normalizedRoles = [];
    if (Array.isArray(calCfgOrList)) {
      normalizedRoles = normalizeCalendarRolesArray_(calCfgOrList);
    } else {
      const payload = calCfgOrList || {};
      const existing = getCalendarRolesConfig_();
      normalizedRoles = existing.map(function (r) {
        return {
          key: r.key,
          label: r.label,
          calendarId: payload[r.key] != null ? String(payload[r.key]).trim() : r.calendarId,
          shiftGroup: r.shiftGroup || (r.key === 'otras' ? 'otros' : 'interno'),
          assignedEntries: r.assignedEntries || '',
        };
      });
    }
    const legacyVal = function (k) {
      const m = normalizedRoles.find(function (r) { return r.key === k; });
      return m ? m.calendarId : '';
    };
    upsertConfigKeys_({
      CALENDAR_ROLES_JSON: JSON.stringify(normalizedRoles),
      CAL_RESIDENTES: legacyVal('residentes'),
      CAL_INTENSIVISTAS: legacyVal('intensivistas'),
      CAL_ENFERMERIA: legacyVal('enfermeria'),
      CAL_OTRAS: legacyVal('otras'),
    });
    const calSyncRes = syncGuardiasCalendarPermissions_(normalizedRoles);
    logAudit_(
      admin.email,
      'CALENDAR_ROLES_CONFIG',
      'Calendarios y Áreas de Guardia',
      JSON.stringify(normalizedRoles) + ' | ACL: ' + calSyncRes.message
    );
    bumpCalVersion_();
    invalidateCache_();
    const snap = getLiveSnapshotInternal_(admin);
    snap.calendarSyncSummary = calSyncRes;
    return snap;
  } finally {
    lock.releaseLock();
  }
}

function updateBrandingConfig(brandingPayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const current = getBrandingConfig_();
    const mergedRaw = Object.assign({}, current, brandingPayload || {}, {
      colors: Object.assign({}, current.colors || {}, (brandingPayload && brandingPayload.colors) || {}),
    });
    const clean = normalizeBranding_(mergedRaw);
    const brandUpdates = { SITE_BRANDING_JSON: JSON.stringify(clean) };
    if (clean.useGlobalBranding) {
      const globalClean = normalizeGlobalCenterBranding_(clean);
      brandUpdates.GLOBAL_CENTER_BRANDING_JSON = JSON.stringify(globalClean);
      try {
        PropertiesService.getScriptProperties().setProperty('HCE_GLOBAL_CENTER_BRANDING_JSON', JSON.stringify(globalClean));
      } catch (e) {}
    }
    upsertConfigKeys_(brandUpdates);
    logAudit_(admin.email, 'BRANDING_CONFIG', clean.centerName + ' · ' + clean.areaName, clean.useGlobalBranding ? 'Definición global compartida y unidad actualizadas' : 'Identidad local de unidad actualizada');
    invalidateCache_();
    try { syncMobilePortalCache_(null); } catch (e) {}
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function updateAreaLayoutConfig(layoutPayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const payload = layoutPayload && typeof layoutPayload === 'object' ? layoutPayload : {};
    const existingBeds = readTabObjects_(TABS.BEDS);
    const cleanLayout = normalizeAreaLayout_(payload, null);
    const incomingBeds = Array.isArray(payload.beds) ? payload.beds : null;

    if (incomingBeds) {
      const now = new Date().toISOString();
      const existingById = {};
      existingBeds.forEach(function (b) { existingById[String(b.id || b.code)] = b; });

      const seenCodes = {};
      const finalBedRows = [];
      const keptIds = {};
      const validWingNames = {};
      cleanLayout.wings.forEach(function (w) { validWingNames[w.name] = true; });
      const fallbackWing = cleanLayout.wings[0] ? cleanLayout.wings[0].name : 'General';

      incomingBeds.forEach(function (ib, idx) {
        const rawCode = String((ib && (ib.code || ib.bedNumber)) || '').trim().slice(0, 24);
        if (!rawCode) return;
        const codeKey = rawCode.toLowerCase();
        if (seenCodes[codeKey]) {
          throw new Error('Identificador de cama duplicado: ' + rawCode);
        }
        seenCodes[codeKey] = true;
        const bedId = String((ib && ib.id) || rawCode).trim().slice(0, 32);
        const prev = existingById[bedId] || existingBeds.find(function (eb) { return String(eb.code || '').toLowerCase() === codeKey; }) || null;
        if (prev) keptIds[String(prev.id)] = true;

        const wingName = String((ib && ib.area) || (prev && prev.area) || fallbackWing).trim().slice(0, 80) || fallbackWing;
        if (!validWingNames[wingName]) {
          validWingNames[wingName] = true;
          cleanLayout.wings.push({ id: 'wing_' + sanitizeSlugKey_(wingName, 'ala', cleanLayout.wings.length), name: wingName, floorNote: '' });
        }
        const bedNumberVal = (ib && ib.bedNumber !== '' && ib.bedNumber != null) ? String(ib.bedNumber).trim().slice(0, 20) : String(idx + 1);
        finalBedRows.push([
          prev ? String(prev.id) : bedId,
          bedNumberVal,
          rawCode,
          wingName,
          prev ? String(prev.status || 'available') : 'available',
          prev ? String(prev.patientId || '') : '',
          prev ? String(prev.patientName || '') : '',
          prev ? String(prev.severity || 'Disponible') : 'Disponible',
          prev ? toBool_(prev.ventilated) : false,
          ib && ib.isolation !== undefined ? toBool_(ib.isolation) : (prev ? toBool_(prev.isolation) : false),
          prev ? String(prev.attendingDoctor || '') : '',
          String((ib && ib.assignedNurse != null ? ib.assignedNurse : (prev && prev.assignedNurse)) || 'Por asignar').slice(0, 100),
          now,
        ]);
      });

      existingBeds.forEach(function (eb) {
        if (!keptIds[String(eb.id)] && String(eb.status) === 'occupied') {
          throw new Error('No se puede eliminar la cama ocupada ' + (eb.code || eb.id) + '. Egresa al paciente primero.');
        }
      });

      const bedSheet = getOrRepairSheet_(TABS.BEDS);
      const headers = ['id', 'bedNumber', 'code', 'area', 'status', 'patientId', 'patientName', 'severity', 'ventilated', 'isolation', 'attendingDoctor', 'assignedNurse', 'updatedAt'];
      bedSheet.clearContents();
      bedSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      if (finalBedRows.length > 0) {
        bedSheet.getRange(2, 1, finalBedRows.length, headers.length).setValues(finalBedRows);
      }
      SpreadsheetApp.flush();
    }

    upsertConfigKey_('AREA_LAYOUT_JSON', JSON.stringify(cleanLayout));
    logAudit_(
      admin.email,
      'AREA_LAYOUT_CONFIG',
      cleanLayout.floorLocation + ' (' + cleanLayout.wings.length + ' alas)',
      incomingBeds ? (incomingBeds.length + ' camas/cubículos definidos') : 'Estructura de área actualizada'
    );
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function updateAgeConfig(agePayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const clean = normalizeAgeConfig_(agePayload);
    upsertConfigKey_('AGE_CONFIG_JSON', JSON.stringify(clean));
    logAudit_(
      admin.email,
      'AGE_CONFIG',
      'Edades y Grupos Etarios',
      'Neonato <= ' + clean.neonatalChronologicalMaxDays + 'd (corr <= ' + clean.neonatalCorrectedMaxDays + 'd, EG<' + clean.pretermWeeksThreshold + 's) | Ped <= ' + clean.pediatricMaxYears + 'a ' + clean.pediatricMaxMonths + 'm | Adulto >= ' + clean.adultMinYears + 'a ' + clean.adultMinMonths + 'm'
    );
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function updateTelemetryConfig(telemetryPayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const clean = normalizeTelemetryConfig_(telemetryPayload);
    upsertConfigKey_('TELEMETRY_CONFIG_JSON', JSON.stringify(clean));
    const telSyncRes = syncTelemetryAccessPermissions_(clean);
    logAudit_(
      admin.email,
      'TELEMETRY_CONFIG',
      'Acceso a Página de Telemetría',
      clean.telemetryUrl + ' | rot=' + clean.defaultRotSec + 's | Auth=' + telSyncRes.usersAuthorized
    );
    invalidateCache_();
    const snap = getLiveSnapshotInternal_(admin);
    snap.telemetrySyncSummary = telSyncRes;
    return snap;
  } finally {
    lock.releaseLock();
  }
}

function updateAccessSessionConfig(sessionPayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const rawObj = (sessionPayload && typeof sessionPayload === 'object')
      ? sessionPayload
      : { inactivityTimeoutSec: sessionPayload };
    const clean = normalizeAccessSessionConfig_(Object.assign({}, rawObj, {
      v: 2,
      configuredByAdmin: true,
    }));
    upsertConfigKey_('ACCESS_SESSION_CONFIG_JSON', JSON.stringify(clean));
    try {
      CacheService.getScriptCache().put('hce_acc_cfg_v1', JSON.stringify(clean), 30);
    } catch (e) {}
    logAudit_(
      admin.email,
      'ACCESS_SESSION_CONFIG',
      'Inactividad de Sesión',
      'Período de inactividad y cierre configurado en ' + clean.inactivityTimeoutSec + ' segundos (' + formatDurationHuman_(clean.inactivityTimeoutSec) + ')'
    );
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function getOrCreateBrandingDriveFolder_(folderIdInput, folderNameInput) {
  const cleanId = String(folderIdInput || '').trim();
  if (cleanId) {
    try {
      const existing = DriveApp.getFolderById(cleanId);
      if (existing) return existing;
    } catch (e) {}
  }
  const desiredName = String(folderNameInput || 'Portal_Clinico_Imagenes').trim() || 'Portal_Clinico_Imagenes';
  const it = DriveApp.getFoldersByName(desiredName);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(desiredName);
}

function listDriveFolderImagesInternal_(folder) {
  const files = [];
  const it = folder.getFiles();
  while (it.hasNext() && files.length < 40) {
    const f = it.next();
    const mt = String(f.getMimeType() || '');
    if (mt.indexOf('image/') === 0) {
      files.push({
        id: f.getId(),
        name: f.getName(),
        mimeType: mt,
        url: 'https://drive.google.com/thumbnail?id=' + f.getId() + '&sz=w1600',
      });
    }
  }
  return files;
}

function ensureBrandingDriveFolder(customFolderId, customFolderName) {
  const admin = requireAdminUser_();
  const current = getBrandingConfig_();
  const folder = getOrCreateBrandingDriveFolder_(customFolderId || current.driveFolderId, customFolderName || current.driveFolderName);
  const updated = normalizeBranding_(Object.assign({}, current, {
    driveFolderId: folder.getId(),
    driveFolderName: folder.getName(),
    driveFolderUrl: folder.getUrl(),
  }));
  upsertConfigKey_('SITE_BRANDING_JSON', JSON.stringify(updated));
  invalidateCache_();
  return {
    folderId: folder.getId(),
    folderName: folder.getName(),
    folderUrl: folder.getUrl(),
    files: listDriveFolderImagesInternal_(folder),
    branding: updated,
    snapshot: getLiveSnapshotInternal_(admin),
  };
}

function uploadBrandingMedia(kind, slotIndex, fileName, mimeType, base64Data, customFolderId) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const current = getBrandingConfig_();
    const folder = getOrCreateBrandingDriveFolder_(customFolderId || current.driveFolderId, current.driveFolderName);
    const bytes = Utilities.base64Decode(String(base64Data || ''));
    if (!bytes || !bytes.length) {
      throw new Error('No se recibieron datos de imagen.');
    }
    if (bytes.length > 15 * 1024 * 1024) {
      throw new Error('La imagen supera el límite máximo permitido de 15 MB.');
    }
    const allowedMimes = {
      'image/webp': '.webp',
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/gif': '.gif',
      'image/bmp': '.bmp',
      'image/x-ms-bmp': '.bmp',
      'image/svg+xml': '.svg',
      'image/avif': '.avif',
      'image/tiff': '.tiff',
      'image/x-icon': '.ico',
      'image/vnd.microsoft.icon': '.ico',
      'image/heic': '.heic',
      'image/heif': '.heif',
    };
    const rawMime = String(mimeType || '').toLowerCase().trim();
    const rawName = String(fileName || 'imagen_portal.webp').replace(/[^\w.\-\s()áéíóúÁÉÍÓÚñÑ]/g, '_').trim();
    const extMatch = rawName.toLowerCase().match(/\.(webp|png|jpe?g|gif|bmp|svg|avif|tiff?|ico|heic|heif)$/);
    const safeMime = allowedMimes[rawMime] ? (rawMime === 'image/jpg' ? 'image/jpeg' : rawMime) : (
      extMatch ? (
        extMatch[1] === 'jpg' || extMatch[1] === 'jpeg' ? 'image/jpeg' :
        extMatch[1] === 'svg' ? 'image/svg+xml' :
        extMatch[1] === 'tif' || extMatch[1] === 'tiff' ? 'image/tiff' :
        extMatch[1] === 'ico' ? 'image/x-icon' :
        'image/' + extMatch[1]
      ) : ''
    );
    if (!safeMime) {
      throw new Error('Formato de imagen no admitido. Usa PNG, JPG, WebP, GIF, BMP, SVG, AVIF, TIFF, ICO o HEIC.');
    }
    const dotIdx = rawName.lastIndexOf('.');
    const basePart = (dotIdx > 0 ? rawName.slice(0, dotIdx) : rawName).replace(/\s+/g, '_').slice(0, 100) || 'imagen_portal';
    const targetExt = allowedMimes[safeMime] || '.webp';
    const safeName = basePart + (safeMime === 'image/webp' ? '.webp' : targetExt);
    const blob = Utilities.newBlob(bytes, safeMime, safeName);
    const file = folder.createFile(blob);
    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (shareErr) {}

    const imgUrl = 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1600';
    const nextSlides = (current.carouselImages || []).slice();
    let nextLogo = current.logoUrl;
    if (kind === 'logo') {
      nextLogo = imgUrl;
    } else if (kind === 'carousel') {
      const idx = Number(slotIndex);
      if (!isNaN(idx) && idx >= 0 && idx < nextSlides.length) {
        nextSlides[idx] = imgUrl;
      } else {
        nextSlides.push(imgUrl);
      }
    }

    const updated = normalizeBranding_(Object.assign({}, current, {
      logoUrl: nextLogo,
      carouselImages: nextSlides,
      driveFolderId: folder.getId(),
      driveFolderName: folder.getName(),
      driveFolderUrl: folder.getUrl(),
    }));
    const mediaUpdates = { SITE_BRANDING_JSON: JSON.stringify(updated) };
    if (kind === 'logo' && updated.useGlobalBranding) {
      const globalClean = normalizeGlobalCenterBranding_(updated);
      mediaUpdates.GLOBAL_CENTER_BRANDING_JSON = JSON.stringify(globalClean);
      try {
        PropertiesService.getScriptProperties().setProperty('HCE_GLOBAL_CENTER_BRANDING_JSON', JSON.stringify(globalClean));
      } catch (e) {}
    }
    upsertConfigKeys_(mediaUpdates);
    logAudit_(admin.email, 'DRIVE_MEDIA_UPLOAD', kind + ' · ' + safeName + ' (' + safeMime + ', ' + Math.round(bytes.length / 1024) + ' KB)', imgUrl);
    invalidateCache_();
    if (kind === 'logo') {
      try { syncMobilePortalCache_(null); } catch (e) {}
    }

    return {
      fileId: file.getId(),
      fileName: file.getName(),
      fileUrl: imgUrl,
      folderId: folder.getId(),
      folderName: folder.getName(),
      folderUrl: folder.getUrl(),
      files: listDriveFolderImagesInternal_(folder),
      branding: updated,
      snapshot: getLiveSnapshotInternal_(admin),
    };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// UTILIDADES DE LECTURA / ESCRITURA EN GOOGLE SHEETS
// ============================================================================

function readTabObjects_(tabName) {
  const sheet = getSpreadsheet_().getSheetByName(tabName);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0];
  const out = [];
  for (let r = 1; r < values.length; r++) {
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      const val = values[r][c];
      obj[headers[c]] = val instanceof Date ? val.toISOString() : val;
    }
    out.push(obj);
  }
  return out;
}

function appendRowLocked_(tabName, rowArray) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getOrRepairSheet_(tabName);
    sheet.appendRow(rowArray);
    SpreadsheetApp.flush();
    if (tabName !== TABS.AUDIT && tabName !== TABS.ACCESS_LOG) {
      try { notifyPostgresSheetChange_('append', tabName, { row: rowArray }); } catch (e) {}
    }
  } finally {
    lock.releaseLock();
  }
}

function appendObjectByHeaders_(tabName, obj, fallbackHeaders) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getOrRepairSheet_(tabName);
    const lastCol = Math.max(1, sheet.getLastColumn());
    let headers = sheet.getLastRow() >= 1
      ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); })
      : [];
    if (!headers.length && Array.isArray(fallbackHeaders) && fallbackHeaders.length) {
      headers = fallbackHeaders.slice();
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    const rowArr = headers.map(function (h) {
      const v = obj[h];
      return v === undefined || v === null ? '' : v;
    });
    const nextRow = sheet.getLastRow() + 1;
    // Proteger campos de fecha/identificadores como texto plano
    ['bedId', 'documentId', 'historyNumber', 'birthDate'].forEach(function (colName) {
      const ci = headers.indexOf(colName);
      if (ci !== -1) {
        try { sheet.getRange(nextRow, ci + 1).setNumberFormat('@'); } catch (e) {}
      }
    });
    sheet.getRange(nextRow, 1, 1, rowArr.length).setValues([rowArr]);
    SpreadsheetApp.flush();
    if (tabName !== TABS.AUDIT && tabName !== TABS.ACCESS_LOG) {
      try { notifyPostgresSheetChange_('append', tabName, obj); } catch (e) {}
    }
  } finally {
    lock.releaseLock();
  }
}

function updateRowByKey_(tabName, keyCol, keyVal, patch) {
  const sheet = getOrRepairSheet_(tabName);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const range = sheet.getDataRange();
  const values = range.getValues();
  const headers = values[0];
  const keyIdx = headers.indexOf(keyCol);
  if (keyIdx === -1) return false;

  let matchedAny = false;
  for (let r = 1; r < values.length; r++) {
    if (String(values[r][keyIdx]).trim().toLowerCase() === String(keyVal).trim().toLowerCase()) {
      Object.keys(patch).forEach(function (field) {
        const colIdx = headers.indexOf(field);
        if (colIdx !== -1) {
          sheet.getRange(r + 1, colIdx + 1).setValue(patch[field]);
        }
      });
      matchedAny = true;
    }
  }
  if (matchedAny) {
    SpreadsheetApp.flush();
    try { notifyPostgresSheetChange_('upsert', tabName, { keyCol: keyCol, keyVal: keyVal, patch: patch }); } catch (e) {}
  }
  return matchedAny;
}

function deleteRowByKey_(tabName, keyCol, keyVal) {
  const sheet = getSpreadsheet_().getSheetByName(tabName);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const keyIdx = headers.indexOf(keyCol);
  if (keyIdx === -1) return false;
  let deleted = false;
  for (let r = values.length - 1; r >= 1; r--) {
    if (String(values[r][keyIdx]).trim().toLowerCase() === String(keyVal).trim().toLowerCase()) {
      sheet.deleteRow(r + 1);
      deleted = true;
    }
  }
  if (deleted) {
    SpreadsheetApp.flush();
    try { notifyPostgresSheetChange_('delete', tabName, { keyCol: keyCol, keyVal: keyVal }); } catch (e) {}
  }
  return deleted;
}

const MIN_ACCESS_SESSION_TIMEOUT_SEC = 15;
const MAX_ACCESS_SESSION_TIMEOUT_SEC = 900;
const DEFAULT_ACCESS_SESSION_TIMEOUT_SEC = 900;

function getDefaultAccessSessionConfig_() {
  return {
    inactivityTimeoutSec: DEFAULT_ACCESS_SESSION_TIMEOUT_SEC,
    v: 2,
    configuredByAdmin: false,
  };
}

function normalizeAccessSessionConfig_(raw) {
  const def = getDefaultAccessSessionConfig_();
  const src = raw && typeof raw === 'object' ? raw : {};
  const isLegacyUnedited = Number(src.v || 0) < 2 && src.configuredByAdmin !== true;
  if (isLegacyUnedited) {
    return {
      inactivityTimeoutSec: def.inactivityTimeoutSec,
      v: 2,
      configuredByAdmin: false,
    };
  }
  const n = Number(src.inactivityTimeoutSec);
  const timeoutSec = (!isNaN(n) && isFinite(n))
    ? Math.max(MIN_ACCESS_SESSION_TIMEOUT_SEC, Math.min(MAX_ACCESS_SESSION_TIMEOUT_SEC, Math.round(n)))
    : def.inactivityTimeoutSec;
  return {
    inactivityTimeoutSec: timeoutSec,
    v: 2,
    configuredByAdmin: Boolean(src.configuredByAdmin),
  };
}

function getAccessSessionConfig_() {
  const cache = CacheService.getScriptCache();
  const cKey = 'hce_acc_cfg_v1';
  try {
    const cached = cache.get(cKey);
    if (cached) return normalizeAccessSessionConfig_(JSON.parse(cached));
  } catch (e) {}
  let cfg = getDefaultAccessSessionConfig_();
  try {
    const map = readConfigMap_();
    if (map.ACCESS_SESSION_CONFIG_JSON) {
      cfg = normalizeAccessSessionConfig_(JSON.parse(String(map.ACCESS_SESSION_CONFIG_JSON)));
    }
  } catch (e) {}
  try { cache.put(cKey, JSON.stringify(cfg), 30); } catch (e) {}
  return cfg;
}

function formatDurationHuman_(secInput) {
  const totalSec = Math.max(0, Math.round(Number(secInput || 0)));
  if (totalSec < 60) return totalSec + ' s';
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (mins < 60) return remSec > 0 ? (mins + ' min ' + remSec + ' s') : (mins + ' min');
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? (hrs + ' h ' + remMin + ' min') : (hrs + ' h');
}

function parseAccessCellMs_(val) {
  if (val instanceof Date) {
    const t = val.getTime();
    return isNaN(t) ? NaN : t;
  }
  if (typeof val === 'number' && !isNaN(val)) {
    if (val > 25569 && val < 100000) {
      return Math.round((val - 25569) * 86400 * 1000);
    }
    return val;
  }
  const s = String(val || '').trim();
  if (!s) return NaN;
  const t = new Date(s).getTime();
  return isNaN(t) ? NaN : t;
}

function formatAccessCellIso_(val, fallbackIso) {
  if (val instanceof Date && !isNaN(val.getTime())) return val.toISOString();
  const s = String(val || '').trim();
  if (!s) return fallbackIso;
  const d = new Date(s);
  return !isNaN(d.getTime()) ? d.toISOString() : fallbackIso;
}

function findOrCreateAccessSessionRow_(userEmail, displayName, userRole, nowDt, timeoutSecOverride, allowCreateIfMissing) {
  const cleanEmail = String(userEmail || '').trim().toLowerCase();
  if (!cleanEmail) return null;
  const shouldCreate = allowCreateIfMissing !== false;
  const tz = Session.getScriptTimeZone() || 'America/Caracas';
  const todayYmd = Utilities.formatDate(nowDt, tz, 'yyyy-MM-dd');
  const nowMs = nowDt.getTime();
  const nowIso = nowDt.toISOString();
  const timeoutSec = Math.max(MIN_ACCESS_SESSION_TIMEOUT_SEC, Math.min(MAX_ACCESS_SESSION_TIMEOUT_SEC, Math.round(Number(timeoutSecOverride || getAccessSessionConfig_().inactivityTimeoutSec || DEFAULT_ACCESS_SESSION_TIMEOUT_SEC))));
  const timeoutMs = timeoutSec * 1000;
  const sheet = getOrRepairSheet_(TABS.ACCESS_LOG);
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(12, sheet.getLastColumn());
  const readCols = Math.min(13, lastCol);
  let sawAnyPrevious = false;

  if (lastRow >= 2 && readCols >= 12) {
    const startRow = Math.max(2, lastRow - 120);
    const numRows = lastRow - startRow + 1;
    const values = sheet.getRange(startRow, 1, numRows, readCols).getValues();
    for (let i = values.length - 1; i >= 0; i--) {
      const r = values[i];
      const rEmail = String(r[1] || '').trim().toLowerCase();
      if (rEmail === cleanEmail) {
        sawAnyPrevious = true;
        const rStatus = String((readCols >= 13 ? r[12] : '') || 'active').trim().toLowerCase();
        const lastSeenMs = parseAccessCellMs_(r[5] || r[4]);
        if (rStatus !== 'closed' && !isNaN(lastSeenMs) && (nowMs - lastSeenMs) <= timeoutMs) {
          const connIso = formatAccessCellIso_(r[4], nowIso);
          const connMs = parseAccessCellMs_(connIso);
          return {
            sheet: sheet,
            rowNum: startRow + i,
            id: String(r[0] || ''),
            connectedAtIso: connIso,
            connectedAtMs: !isNaN(connMs) ? connMs : nowMs,
            lastSeenMs: lastSeenMs,
            changesCount: Number(r[8] || 0),
            changeTypes: String(r[9] || ''),
            changesSummary: String(r[10] || ''),
            sessionStatus: 'active',
            isNew: false,
          };
        }
        if (rStatus !== 'closed' && !isNaN(lastSeenMs) && (nowMs - lastSeenMs) > timeoutMs) {
          try {
            const expRowNum = startRow + i;
            const prevSum = String(r[10] || '');
            const expTag = 'Sesión expirada por inactividad';
            const nextSum = prevSum.indexOf('Sesión expirada') !== -1 || prevSum.indexOf('Sesión cerrada') !== -1
              ? prevSum
              : (prevSum && prevSum !== 'Conexión inicial al portal' ? (prevSum + ' · ' + expTag) : (prevSum + ' · ' + expTag)).slice(0, 320);
            sheet.getRange(expRowNum, 11).setValue(nextSum);
            if (sheet.getLastColumn() >= 13) {
              sheet.getRange(expRowNum, 13).setValue('closed');
            }
          } catch (expErr) {}
        }
        break;
      }
    }
  }

  if (!shouldCreate && sawAnyPrevious) {
    return { sessionExpired: true, reason: 'inactivity_timeout' };
  }

  const newId = 'acc_' + nowMs + '_' + Math.floor(Math.random() * 1000);
  sheet.appendRow([
    newId,
    cleanEmail,
    String(displayName || cleanEmail.split('@')[0]).slice(0, 120),
    String(userRole || 'staff').slice(0, 40),
    nowIso,
    nowIso,
    0,
    '0 s',
    0,
    '',
    'Conexión inicial al portal',
    todayYmd,
    'active',
  ]);
  const createdRowNum = sheet.getLastRow();
  try {
    sheet.getRange(createdRowNum, 12).setNumberFormat('@').setValue(todayYmd);
  } catch (fmtErr) {}
  return {
    sheet: sheet,
    rowNum: createdRowNum,
    id: newId,
    connectedAtIso: nowIso,
    connectedAtMs: nowMs,
    lastSeenMs: nowMs,
    changesCount: 0,
    changeTypes: '',
    changesSummary: 'Conexión inicial al portal',
    sessionStatus: 'active',
    isNew: true,
  };
}

function invalidateAdminLogsCache_() {
  try {
    CacheService.getScriptCache().remove('hce_uti_admin_v4');
  } catch (e) {}
}

function touchUserAccessSession_(user, isInitialConnect) {
  if (!user || !user.email) return { sessionExpired: false };
  const cleanEmail = String(user.email).trim().toLowerCase();
  if (!cleanEmail) return { sessionExpired: false };

  const cfg = getAccessSessionConfig_();
  const timeoutSec = cfg.inactivityTimeoutSec;
  const timeoutMs = timeoutSec * 1000;
  const syncIntervalMs = Math.max(5, Math.min(12, Math.floor(timeoutSec / 5))) * 1000;
  const cachePutIntervalMs = 3000;
  const cacheTtl = Math.max(timeoutSec + 60, 120);

  const sc = CacheService.getScriptCache();
  const hash = fastHash_(cleanEmail);
  const sessKey = 'hce_acc_sess_' + hash;
  const closedKey = 'hce_acc_closed_' + hash;
  const nowDt = new Date();
  const nowMs = nowDt.getTime();
  const nowIso = nowDt.toISOString();

  if (isInitialConnect) {
    try { sc.remove(closedKey); } catch (e) {}
  } else {
    try {
      if (sc.get(closedKey)) {
        return { sessionExpired: true, reason: 'closed' };
      }
    } catch (e) {}
  }

  let cached = null;
  try {
    const raw = sc.get(sessKey);
    if (raw) cached = JSON.parse(raw);
  } catch (e) { cached = null; }

  const cacheAlive = Boolean(
    cached &&
    cached.id &&
    cached.rowNum >= 2 &&
    cached.sessionStatus !== 'closed' &&
    typeof cached.lastSeenMs === 'number' &&
    (nowMs - cached.lastSeenMs) <= timeoutMs
  );

  if (cacheAlive && !isInitialConnect && (nowMs - Number(cached.lastSheetSyncMs || 0)) < syncIntervalMs) {
    if ((nowMs - Number(cached.lastCachePutMs || 0)) >= cachePutIntervalMs) {
      cached.lastSeenMs = nowMs;
      cached.lastCachePutMs = nowMs;
      try { sc.put(sessKey, JSON.stringify(cached), cacheTtl); } catch (e) {}
    }
    return { sessionExpired: false, sessionId: cached.id };
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(isInitialConnect ? 3000 : 1500)) return { sessionExpired: false };
  try {
    if (!isInitialConnect) {
      try {
        if (sc.get(closedKey)) {
          return { sessionExpired: true, reason: 'closed' };
        }
      } catch (e) {}
    }

    let latestCached = cached;
    try {
      const rawInside = sc.get(sessKey);
      if (rawInside) latestCached = JSON.parse(rawInside);
    } catch (e) {}

    const insideAlive = Boolean(
      latestCached &&
      latestCached.id &&
      latestCached.rowNum >= 2 &&
      latestCached.sessionStatus !== 'closed' &&
      typeof latestCached.lastSeenMs === 'number' &&
      (nowMs - latestCached.lastSeenMs) <= timeoutMs
    );

    if (insideAlive) {
      if (!isInitialConnect && (nowMs - Number(latestCached.lastSheetSyncMs || 0)) < syncIntervalMs) {
        if ((nowMs - Number(latestCached.lastCachePutMs || 0)) >= cachePutIntervalMs) {
          latestCached.lastSeenMs = nowMs;
          latestCached.lastCachePutMs = nowMs;
          try { sc.put(sessKey, JSON.stringify(latestCached), cacheTtl); } catch (e) {}
        }
        return { sessionExpired: false, sessionId: latestCached.id };
      }
      const sheet = getOrRepairSheet_(TABS.ACCESS_LOG);
      if (latestCached.rowNum <= sheet.getLastRow()) {
        const colsToRead = Math.min(13, Math.max(12, sheet.getLastColumn()));
        const rowVals = sheet.getRange(latestCached.rowNum, 1, 1, colsToRead).getValues()[0];
        const rowStatus = String((colsToRead >= 13 ? rowVals[12] : '') || 'active').trim().toLowerCase();
        if (rowStatus !== 'closed' && String(rowVals[0] || '') === String(latestCached.id) && String(rowVals[1] || '').trim().toLowerCase() === cleanEmail) {
          const connMs = parseAccessCellMs_(rowVals[4]) || Number(latestCached.connectedAtMs || nowMs);
          const durSec = Math.max(0, Math.round((nowMs - connMs) / 1000));
          const durLabel = formatDurationHuman_(durSec);
          sheet.getRange(latestCached.rowNum, 6, 1, 3).setValues([[nowIso, durSec, durLabel]]);
          latestCached.lastSeenMs = nowMs;
          latestCached.lastSheetSyncMs = nowMs;
          latestCached.lastCachePutMs = nowMs;
          try { sc.put(sessKey, JSON.stringify(latestCached), cacheTtl); } catch (e) {}
          invalidateAdminLogsCache_();
          return { sessionExpired: false, sessionId: latestCached.id };
        }
      }
    }

    const sess = findOrCreateAccessSessionRow_(
      cleanEmail,
      user.displayName,
      user.roleLabel || user.role,
      nowDt,
      timeoutSec,
      isInitialConnect
    );
    if (!sess) return { sessionExpired: false };
    if (sess.sessionExpired) {
      try {
        sc.remove(sessKey);
        sc.put(closedKey, String(nowMs), 3600);
      } catch (e) {}
      invalidateAdminLogsCache_();
      return { sessionExpired: true, reason: sess.reason || 'inactivity_timeout' };
    }

    if (!sess.isNew) {
      const durSec = Math.max(0, Math.round((nowMs - sess.connectedAtMs) / 1000));
      const durLabel = formatDurationHuman_(durSec);
      sess.sheet.getRange(sess.rowNum, 6, 1, 3).setValues([[nowIso, durSec, durLabel]]);
    } else {
      try {
        notifyPostgresSheetChange_('append', TABS.ACCESS_LOG, {
          id: sess.id,
          userEmail: cleanEmail,
          displayName: user.displayName || '',
          userRole: user.roleLabel || user.role || '',
          connectedAt: sess.connectedAtIso,
        });
      } catch (pgErr) {}
    }

    invalidateAdminLogsCache_();
    try {
      sc.put(sessKey, JSON.stringify({
        id: sess.id,
        rowNum: sess.rowNum,
        connectedAtIso: sess.connectedAtIso,
        connectedAtMs: sess.connectedAtMs,
        lastSeenMs: nowMs,
        lastSheetSyncMs: nowMs,
        lastCachePutMs: nowMs,
        sessionStatus: 'active',
      }), cacheTtl);
    } catch (e) {}
    return { sessionExpired: false, sessionId: sess.id };
  } finally {
    lock.releaseLock();
  }
}

function closeUserAccessSession(reasonInput) {
  const user = resolveCurrentUser_();
  if (!user || !user.email) return { ok: false };
  const cleanEmail = String(user.email).trim().toLowerCase();
  if (!cleanEmail) return { ok: false };

  const reason = String(reasonInput || 'inactivity_timeout').trim().toLowerCase();
  const reasonTag = reason === 'manual' ? 'Sesión cerrada manualmente' : 'Sesión cerrada por inactividad';
  const sc = CacheService.getScriptCache();
  const hash = fastHash_(cleanEmail);
  const sessKey = 'hce_acc_sess_' + hash;
  const closedKey = 'hce_acc_closed_' + hash;

  try { sc.remove(sessKey); } catch (e) {}
  try { sc.put(closedKey, String(Date.now()), 3600); } catch (e) {}

  const lock = LockService.getScriptLock();
  if (lock.tryLock(3000)) {
    try {
      const sheet = getOrRepairSheet_(TABS.ACCESS_LOG);
      const lastRow = sheet.getLastRow();
      const readCols = Math.min(13, Math.max(12, sheet.getLastColumn()));
      if (lastRow >= 2 && readCols >= 12) {
        const startRow = Math.max(2, lastRow - 120);
        const numRows = lastRow - startRow + 1;
        const values = sheet.getRange(startRow, 1, numRows, readCols).getValues();
        const nowDt = new Date();
        const nowMs = nowDt.getTime();
        const nowIso = nowDt.toISOString();
        for (let i = values.length - 1; i >= 0; i--) {
          const r = values[i];
          if (String(r[1] || '').trim().toLowerCase() === cleanEmail) {
            const rStatus = String((readCols >= 13 ? r[12] : '') || 'active').trim().toLowerCase();
            if (rStatus !== 'closed') {
              const rowNum = startRow + i;
              const connMs = parseAccessCellMs_(r[4]) || nowMs;
              const durSec = Math.max(0, Math.round((nowMs - connMs) / 1000));
              const durLabel = formatDurationHuman_(durSec);
              const prevSum = String(r[10] || '');
              const nextSum = prevSum.indexOf('Sesión cerrada') !== -1
                ? prevSum
                : (prevSum ? (prevSum + ' · ' + reasonTag) : reasonTag).slice(0, 320);
              sheet.getRange(rowNum, 6, 1, 3).setValues([[nowIso, durSec, durLabel]]);
              sheet.getRange(rowNum, 11).setValue(nextSum);
              if (sheet.getLastColumn() >= 13) {
                sheet.getRange(rowNum, 13).setValue('closed');
              }
            }
            break;
          }
        }
      }
      invalidateAdminLogsCache_();
    } finally {
      lock.releaseLock();
    }
  }
  return { ok: true, closed: true, reason: reason };
}

// ============================================================================
// VERIFICACIÓN MÓVIL SIMPLE ("SÍ, SOY YO") PARA REINICIAR SESIÓN DE ESCRITORIO
// ============================================================================
const VERIFY_CHALLENGE_PREFIX_ = 'hce_vfy_';
const VERIFY_CHALLENGE_TTL_SEC_ = 300;

function generateVerifyCode6_() {
  const digits = String(Math.floor(100000 + Math.random() * 900000));
  return digits.slice(0, 3) + '-' + digits.slice(3);
}

function escapeHtmlBasic_(val) {
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizePhoneE164_(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const hasPlus = s.charAt(0) === '+';
  const digits = s.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  return (hasPlus ? '+' : '+') + digits;
}

function maskPhoneForDisplay_(phone) {
  const norm = normalizePhoneE164_(phone);
  if (!norm) return '';
  const digits = norm.replace(/\D/g, '');
  const tail = digits.slice(-4);
  const head = digits.length > 10 ? ('+' + digits.slice(0, digits.length - 10) + ' ') : '';
  return head + '••• ••• ' + tail;
}

function maskEmailForDisplay_(email) {
  const s = String(email || '').trim().toLowerCase();
  const at = s.indexOf('@');
  if (at <= 0) return s;
  const userPart = s.slice(0, at);
  const domainPart = s.slice(at);
  const show = userPart.length <= 3 ? userPart.slice(0, 1) : userPart.slice(0, 3);
  return show + '***' + domainPart;
}

function safeStringsEqual_(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function isSafeHttpsWebhookUrl_(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https:\/\//i.test(s)) return false;
  const hostMatch = s.match(/^https:\/\/([^\/:?#]+)/i);
  if (!hostMatch) return false;
  const host = String(hostMatch[1] || '').toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '169.254.169.254') return false;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(host)) return false;
  return true;
}

function buildGoogleReauthUrl_(email, continueUrl) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const target = /^https?:\/\//i.test(String(continueUrl || '')) ? String(continueUrl) : '';
  let url = 'https://accounts.google.com/ServiceLogin?passive=false';
  if (cleanEmail) {
    url += '&Email=' + encodeURIComponent(cleanEmail);
  }
  if (target) {
    url += '&continue=' + encodeURIComponent(target);
  }
  return url;
}

function getPortalExecUrlSafe_() {
  try {
    const sc = CacheService.getScriptCache();
    const cached = sc.get('hce_portal_exec_url_v1');
    if (cached !== null) return cached;
    const url = String(ScriptApp.getService().getUrl() || '').trim();
    if (url) sc.put('hce_portal_exec_url_v1', url, 600);
    return url;
  } catch (e) {
    return '';
  }
}

function isSafeGoogleChatWebhookUrl_(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https:\/\/chat\.googleapis\.com\/v1\/spaces\//i.test(s)) return false;
  return isSafeHttpsWebhookUrl_(s);
}

function maskWebhookUrl_(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const m = s.match(/^(https:\/\/[^\/]+\/v1\/spaces\/[^\/?]+)/i);
  if (m) return m[1] + '/messages?key=•••';
  return 'https://••• (configurado)';
}

function getMobileVerifyConfigSafe_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const chatUrl = String(props.getProperty('GOOGLE_CHAT_VERIFY_WEBHOOK_URL') || '').trim();
    const gmailRaw = props.getProperty('VERIFY_GMAIL_ENABLED');
    const chatRaw = props.getProperty('VERIFY_GOOGLE_CHAT_ENABLED');
    const launcherUrl = String(props.getProperty('LAUNCHER_APP_URL') || '').trim();
    const bridgeUrl = String(props.getProperty('MOBILE_BRIDGE_URL') || '').trim();
    const hasChat = Boolean(chatUrl && isSafeHttpsWebhookUrl_(chatUrl));
    return {
      enableGmailVerify: gmailRaw === null ? true : String(gmailRaw) !== 'false',
      enableGoogleChatVerify: chatRaw === null ? hasChat : String(chatRaw) !== 'false',
      hasGoogleChatWebhook: hasChat,
      googleChatWebhookMasked: hasChat ? maskWebhookUrl_(chatUrl) : '',
      launcherAppUrl: isSafeHttpsWebhookUrl_(launcherUrl) ? launcherUrl : '',
      mobileBridgeUrl: isSafeHttpsWebhookUrl_(bridgeUrl) ? bridgeUrl : '',
      smsConfigured: Boolean(String(props.getProperty('SMS_VERIFY_WEBHOOK_URL') || '').trim()),
    };
  } catch (e) {
    return {
      enableGmailVerify: true,
      enableGoogleChatVerify: false,
      hasGoogleChatWebhook: false,
      googleChatWebhookMasked: '',
      launcherAppUrl: '',
      mobileBridgeUrl: '',
      smsConfigured: false,
    };
  }
}

function updateMobileVerifyConfig(cfg) {
  const admin = requireAdminUser_();
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const props = PropertiesService.getScriptProperties();
  const enableGmail = c.enableGmailVerify !== false;
  const enableChat = Boolean(c.enableGoogleChatVerify);
  const newChatUrl = String(c.googleChatWebhookUrl || '').trim();

  if (newChatUrl) {
    if (!isSafeGoogleChatWebhookUrl_(newChatUrl)) {
      if (/^https?:\/\/chat\.google\.com\//i.test(newChatUrl)) {
        throw new Error('Pegaste el enlace del navegador de un chat, no un Webhook entrante. Abre un Espacio de Google Chat (requiere Google Workspace) → Administrar webhooks → Agregar webhook, y copia la URL que empieza por https://chat.googleapis.com/v1/spaces/... (si usas @gmail.com personal, usa Gmail o la App Móvil).');
      }
      throw new Error('URL de webhook inválida. Debe iniciar con https://chat.googleapis.com/v1/spaces/...');
    }
    props.setProperty('GOOGLE_CHAT_VERIFY_WEBHOOK_URL', newChatUrl);
  } else if (c.clearGoogleChatWebhook) {
    props.deleteProperty('GOOGLE_CHAT_VERIFY_WEBHOOK_URL');
  }

  if (Object.prototype.hasOwnProperty.call(c, 'launcherAppUrl')) {
    const newLauncherUrl = String(c.launcherAppUrl || '').trim();
    if (!newLauncherUrl) {
      props.deleteProperty('LAUNCHER_APP_URL');
    } else {
      if (!isSafeHttpsWebhookUrl_(newLauncherUrl)) {
        throw new Error('La URL de la App Móvil debe ser un enlace HTTPS válido (ej. https://tuusuario.github.io/hce-movil/).');
      }
      props.setProperty('LAUNCHER_APP_URL', newLauncherUrl);
    }
  }

  if (Object.prototype.hasOwnProperty.call(c, 'mobileBridgeUrl')) {
    const newBridgeUrl = String(c.mobileBridgeUrl || '').trim();
    if (!newBridgeUrl) {
      props.deleteProperty('MOBILE_BRIDGE_URL');
    } else {
      if (!isSafeHttpsWebhookUrl_(newBridgeUrl)) {
        throw new Error('La URL Puente App Móvil debe ser un enlace HTTPS válido (/exec de AppMovilPuente.gs).');
      }
      props.setProperty('MOBILE_BRIDGE_URL', newBridgeUrl);
    }
  }

  props.setProperty('VERIFY_GMAIL_ENABLED', enableGmail ? 'true' : 'false');
  props.setProperty('VERIFY_GOOGLE_CHAT_ENABLED', enableChat ? 'true' : 'false');

  const summary = 'Gmail=' + (enableGmail ? 'ON' : 'OFF') + ' · Google Chat=' + (enableChat ? 'ON' : 'OFF') + (newChatUrl ? ' · Webhook actualizado' : '');
  logAudit_(admin.email, 'MOBILE_VERIFY_CONFIG', 'Verificación Móvil Google', summary);
  invalidateCache_();
  return getLiveSnapshotInternal_(admin);
}

function testGoogleVerifyChannels() {
  const admin = requireAdminUser_();
  const cfg = getMobileVerifyConfigSafe_();
  const props = PropertiesService.getScriptProperties();
  const baseUrl = getPortalExecUrlSafe_();
  let gmailOk = false;
  let chatOk = false;
  const details = [];

  if (cfg.enableGmailVerify) {
    try {
      const quota = typeof MailApp.getRemainingDailyQuota === 'function' ? MailApp.getRemainingDailyQuota() : 1;
      if (quota <= 0) {
        throw new Error('Se agotó la cuota diaria de envío de correos de Google para esta cuenta.');
      }
      MailApp.sendEmail({
        to: admin.email,
        name: 'Portal UTI HCE',
        subject: 'Prueba de verificación móvil · Portal UTI HCE',
        body: 'Esta es una prueba de notificación vía Gmail (API de Google) para verificar alertas móviles en el Portal UTI HCE.' + (baseUrl ? ('\nPortal: ' + baseUrl) : ''),
      });
      gmailOk = true;
      details.push('Gmail enviado a ' + maskEmailForDisplay_(admin.email));
    } catch (e) {
      const errTxt = String((e && e.message) || e);
      if (/send_mail|permission|permiso|not have permission/i.test(errTxt)) {
        details.push('Falta permiso para enviar correos: copia el appsscript.json actualizado (incluye script.send_mail) en script.google.com, guarda y publica una Nueva versión de la aplicación web para volver a autorizar.');
      } else {
        details.push('Error Gmail: ' + errTxt);
      }
    }
  } else {
    details.push('Gmail desactivado');
  }

  const chatUrl = String(props.getProperty('GOOGLE_CHAT_VERIFY_WEBHOOK_URL') || '').trim();
  if (cfg.enableGoogleChatVerify && chatUrl && isSafeHttpsWebhookUrl_(chatUrl)) {
    try {
      const res = UrlFetchApp.fetch(chatUrl, {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          text: 'Prueba de verificación móvil · Portal UTI HCE\nCuenta: ' + admin.email + '\nLas alertas de reapertura de sesión llegarán a este espacio de Google Chat.',
        }),
        muteHttpExceptions: true,
      });
      chatOk = res.getResponseCode() >= 200 && res.getResponseCode() < 300;
      details.push(chatOk ? 'Google Chat enviado' : ('Error Google Chat HTTP ' + res.getResponseCode()));
    } catch (e) {
      details.push('Error Google Chat: ' + String((e && e.message) || e));
    }
  } else if (cfg.enableGoogleChatVerify) {
    details.push('Google Chat activo pero sin URL de webhook guardada');
  }

  return {
    ok: gmailOk || chatOk,
    gmailOk: gmailOk,
    chatOk: chatOk,
    message: details.join(' · '),
  };
}

function createSessionVerifyChallenge(deviceInfo) {
  const user = resolveCurrentUser_();
  const email = (user && user.email) ? String(user.email).trim().toLowerCase() : String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!email) throw new Error('No se pudo identificar tu cuenta Google para enviar la verificación móvil.');

  // Obtener el móvil directamente de la hoja Staff_Users (RBAC) en el servidor
  let registeredPhone = normalizePhoneE164_((user && user.phone) || '');
  try {
    const staffRows = readTabObjects_(TABS.STAFF) || [];
    const matchRow = staffRows.find(function (u) { return emailsEquivalent_(u.email, email); });
    if (matchRow && matchRow.phone) {
      registeredPhone = normalizePhoneE164_(matchRow.phone);
    }
  } catch (e) {}

  const challengeId = 'vfy_' + Date.now() + '_' + Math.floor(Math.random() * 9000 + 1000);
  const code = generateVerifyCode6_();
  const nowMs = Date.now();
  const expiresAtMs = nowMs + VERIFY_CHALLENGE_TTL_SEC_ * 1000;
  const rec = {
    challengeId: challengeId,
    email: email,
    phoneMasked: maskPhoneForDisplay_(registeredPhone),
    displayName: (user && user.displayName) || email.split('@')[0],
    code: code,
    deviceInfo: String(deviceInfo || 'Computadora de escritorio').slice(0, 120),
    status: 'pending',
    attempts: 0,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
  };

  try {
    CacheService.getScriptCache().put(VERIFY_CHALLENGE_PREFIX_ + challengeId, JSON.stringify(rec), VERIFY_CHALLENGE_TTL_SEC_);
  } catch (e) {}

  const baseUrl = getPortalExecUrlSafe_();
  // Enlaces directos (sin visor intermedio) enviados SOLO al correo/móvil autorizado; NUNCA al ordenador
  const verifyUrl = baseUrl
    ? (baseUrl + '?verify_session=' + encodeURIComponent(challengeId) + '&code=' + encodeURIComponent(code))
    : '';
  const approveDirectUrl = verifyUrl ? (verifyUrl + '&decision=approve&direct=1') : '';
  const denyDirectUrl = verifyUrl ? (verifyUrl + '&decision=deny&direct=1') : '';
  const googleReauthUrl = buildGoogleReauthUrl_(email, baseUrl);
  const verifyCfg = getMobileVerifyConfigSafe_();

  let mailSent = false;
  let mailError = '';
  let smsSent = false;
  let smsConfigured = false;
  let chatSent = false;
  let chatConfigured = verifyCfg.hasGoogleChatWebhook;
  const props = PropertiesService.getScriptProperties();

  // Registrar el ID de desafío activo en índice corto + pestaña compartida Verify_Challenges (para AppMovilPuente.gs)
  try {
    addPendingVerifyIndex_(challengeId, email, rec.deviceInfo, 'Red hospitalaria / externa', rec.createdAt, rec.expiresAt);
  } catch (e) {}
  try {
    writeVerifyChallengeToSheet_(rec, 'Red hospitalaria / externa');
  } catch (e) {}

  // 1) Canal nativo Google API (Gmail / MailApp) con botones de acción directa (sin visor web intermedio)
  if (verifyCfg.enableGmailVerify) {
    try {
      if (typeof MailApp !== 'undefined' && MailApp.sendEmail && approveDirectUrl && denyDirectUrl) {
        MailApp.sendEmail({
          to: email,
          name: 'Portal UTI HCE',
          subject: 'Verificación de acceso · Código ' + code + ' · Portal UTI HCE',
          body:
            '¿Intentas reiniciar tu sesión en escritorio (' + rec.deviceInfo + ')?\n\n' +
            'Código de verificación: ' + code + '\n\n' +
            'AUTORIZAR DIRECTO (Sí, soy yo):\n' + approveDirectUrl + '\n\n' +
            'BLOQUEAR DIRECTO (No fui yo):\n' + denyDirectUrl + '\n\n' +
            'Expira en 5 minutos.',
          htmlBody:
            '<div style="font-family:sans-serif;max-width:460px;margin:0 auto;padding:20px;border:1px solid #E2E8F0;border-radius:10px;">' +
              '<h2 style="color:#0B2D52;margin:0 0 8px;">¿Eres tú quien reinicia la sesión?</h2>' +
              '<p style="color:#334155;font-size:14px;">Equipo: <strong>' + escapeHtmlBasic_(rec.deviceInfo) + '</strong></p>' +
              (registeredPhone ? ('<p style="color:#334155;font-size:12px;">Móvil RBAC: <strong>' + escapeHtmlBasic_(maskPhoneForDisplay_(registeredPhone)) + '</strong></p>') : '') +
              '<p style="font-size:26px;font-weight:800;letter-spacing:3px;color:#0D9488;margin:14px 0;">' + escapeHtmlBasic_(code) + '</p>' +
              '<div style="margin:14px 0;">' +
                '<a href="' + escapeHtmlBasic_(approveDirectUrl) + '" style="display:inline-block;background:#0D9488;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;margin-right:8px;margin-bottom:8px;">Sí, soy yo — Autorizar</a>' +
                '<a href="' + escapeHtmlBasic_(denyDirectUrl) + '" style="display:inline-block;background:#FEF2F2;color:#B91C1C;border:1px solid #FECACA;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;margin-bottom:8px;">No fui yo — Bloquear</a>' +
              '</div>' +
              '<p style="font-size:11px;color:#64748B;margin-top:12px;">Acción directa sin paso intermedio. Este mensaje expira en 5 minutos.</p>' +
            '</div>',
        });
        mailSent = true;
      } else if (!verifyUrl) {
        mailError = 'Publica la aplicación web de Apps Script para habilitar el enlace de verificación.';
      }
    } catch (mailErr) {
      const rawMailErr = String((mailErr && mailErr.message) || mailErr);
      mailError = /send_mail|permission|permiso|not have permission/i.test(rawMailErr)
        ? 'Falta autorizar el permiso de envío de correo (script.send_mail) en la implementación de Apps Script.'
        : rawMailErr;
      traceLog_('verifyChallenge.mailWarn', { message: rawMailErr });
    }
  }

  // 2) Canal opcional SMS / API de mensajería al móvil registrado en RBAC (Propiedades del Script)
  try {
    const smsUrl = String(props.getProperty('SMS_VERIFY_WEBHOOK_URL') || '').trim();
    const smsToken = String(props.getProperty('SMS_VERIFY_WEBHOOK_TOKEN') || '').trim();
    if (smsUrl && isSafeHttpsWebhookUrl_(smsUrl)) {
      smsConfigured = true;
      if (registeredPhone && verifyUrl) {
        const headers = { 'Content-Type': 'application/json' };
        if (smsToken) headers['Authorization'] = 'Bearer ' + smsToken;
        const smsRes = UrlFetchApp.fetch(smsUrl, {
          method: 'post',
          contentType: 'application/json',
          headers: headers,
          payload: JSON.stringify({
            channel: 'sms',
            phone: registeredPhone,
            email: email,
            code: code,
            verifyUrl: verifyUrl,
            deviceInfo: rec.deviceInfo,
            message: 'Portal UTI HCE: Código ' + code + '. Autorizar en móvil: ' + verifyUrl,
            expiresAt: rec.expiresAt,
          }),
          muteHttpExceptions: true,
        });
        const httpCode = smsRes.getResponseCode();
        smsSent = httpCode >= 200 && httpCode < 300;
      }
    }
  } catch (smsErr) {
    traceLog_('verifyChallenge.smsWarn', { message: String((smsErr && smsErr.message) || smsErr) });
  }

  // 3) Canal Google Chat webhook (Google Workspace API)
  try {
    const chatUrl = String(props.getProperty('GOOGLE_CHAT_VERIFY_WEBHOOK_URL') || '').trim();
    if (verifyCfg.enableGoogleChatVerify && chatUrl && isSafeHttpsWebhookUrl_(chatUrl)) {
      chatConfigured = true;
      if (verifyUrl) {
        const chatRes = UrlFetchApp.fetch(chatUrl, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify({
            text: 'Verificación de acceso Portal UTI HCE\nUsuario: ' + email + (registeredPhone ? (' (' + maskPhoneForDisplay_(registeredPhone) + ')') : '') + '\nEquipo: ' + rec.deviceInfo + '\nCódigo: *' + code + '*\nAutorizar en móvil: ' + verifyUrl,
          }),
          muteHttpExceptions: true,
        });
        const chatCode = chatRes.getResponseCode();
        chatSent = chatCode >= 200 && chatCode < 300;
      }
    }
  } catch (chatErr) {
    traceLog_('verifyChallenge.chatWarn', { message: String((chatErr && chatErr.message) || chatErr) });
  }

  const notes = [];
  if (mailSent) {
    notes.push('Notificación enviada vía Gmail (API Google) a ' + maskEmailForDisplay_(email) + '.');
  } else if (mailError) {
    notes.push('No se pudo enviar correo Gmail: ' + mailError);
  }
  if (chatSent) {
    notes.push('Aviso enviado a Google Chat.');
  } else if (verifyCfg.enableGoogleChatVerify && !chatConfigured) {
    notes.push('Google Chat activo pero sin webhook configurado en Configuración.');
  }
  if (smsSent) {
    notes.push('Mensaje SMS enviado al móvil registrado (' + maskPhoneForDisplay_(registeredPhone) + ').');
  } else if (!mailSent && !chatSent && !registeredPhone) {
    notes.push('Sin móvil registrado en RBAC. Usa "Colocar contraseña de Google para reabrir" si no recibes aviso.');
  }

  // IMPORTANTE: No se retorna verifyUrl al ordenador para impedir auto-aprobación local
  return {
    ok: true,
    challengeId: challengeId,
    code: code,
    expiresAt: rec.expiresAt,
    mailSent: mailSent,
    smsSent: smsSent,
    smsConfigured: smsConfigured,
    chatSent: chatSent,
    chatConfigured: chatConfigured,
    hasRegisteredPhone: Boolean(registeredPhone),
    maskedPhone: maskPhoneForDisplay_(registeredPhone),
    maskedEmail: maskEmailForDisplay_(email),
    deliveryNote: notes.join(' '),
    googleReauthUrl: googleReauthUrl,
    status: 'pending',
  };
}

function ensureVerifyChallengesSheet_() {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(TABS.VERIFY_CHALLENGES);
  const headers = ['challengeId', 'email', 'code', 'deviceInfo', 'networkLabel', 'status', 'attempts', 'createdAt', 'expiresAt', 'respondedAt'];
  if (!sheet) {
    sheet = ss.insertSheet(TABS.VERIFY_CHALLENGES);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
  }
  return sheet;
}

function writeVerifyChallengeToSheet_(rec, networkLabel) {
  const sheet = ensureVerifyChallengesSheet_();
  // Limpiar registros viejos si hay muchos para mantener la hoja ligera
  try {
    if (sheet.getLastRow() > 60) {
      const vals = sheet.getDataRange().getValues();
      const hdrs = vals[0];
      const expCol = hdrs.indexOf('expiresAt');
      const now = Date.now();
      for (let r = vals.length - 1; r >= 1; r--) {
        const expMs = new Date(vals[r][expCol] || 0).getTime();
        if (!expMs || expMs + 3600000 < now) {
          sheet.deleteRow(r + 1);
        }
      }
    }
  } catch (e) {}
  sheet.appendRow([
    rec.challengeId,
    rec.email,
    '',
    rec.deviceInfo,
    networkLabel || 'Red hospitalaria / externa',
    rec.status || 'pending',
    Number(rec.attempts || 0),
    rec.createdAt,
    rec.expiresAt,
    rec.respondedAt || '',
  ]);
  try {
    const codeCell = sheet.getRange(sheet.getLastRow(), 3);
    codeCell.setNumberFormat('@');
    codeCell.setValue(String(rec.code || ''));
  } catch (e) {}
  SpreadsheetApp.flush();
}

function readVerifyChallengeFromSheet_(challengeId) {
  const sheet = getSpreadsheet_().getSheetByName(TABS.VERIFY_CHALLENGES);
  if (!sheet || sheet.getLastRow() < 2) return null;
  const vals = sheet.getDataRange().getValues();
  const hdrs = vals[0].map(function (h) { return String(h || '').trim(); });
  const idCol = hdrs.indexOf('challengeId');
  if (idCol === -1) return null;
  for (let r = vals.length - 1; r >= 1; r--) {
    if (String(vals[r][idCol] || '').trim() !== challengeId) continue;
    const obj = {};
    for (let c = 0; c < hdrs.length; c++) {
      const v = vals[r][c];
      obj[hdrs[c]] = v instanceof Date ? v.toISOString() : v;
    }
    return obj;
  }
  return null;
}

function syncVerifyChallengeStatusToSheet_(challengeId, patch) {
  try {
    updateRowByKey_(TABS.VERIFY_CHALLENGES, 'challengeId', challengeId, patch);
  } catch (e) {}
}

function checkSessionVerifyChallenge(challengeId) {
  const cleanId = String(challengeId || '').trim();
  if (!cleanId) return { status: 'expired' };

  let rec = null;
  const sheetRec = readVerifyChallengeFromSheet_(cleanId);
  const raw = CacheService.getScriptCache().get(VERIFY_CHALLENGE_PREFIX_ + cleanId);
  let cacheRec = null;
  if (raw) {
    try { cacheRec = JSON.parse(raw); } catch (e) { cacheRec = null; }
  }
  // Priorizar estado actualizado desde la hoja compartida (AppMovilPuente.gs puede aprobar o denegar allí)
  if (sheetRec && sheetRec.status && sheetRec.status !== 'pending') {
    rec = sheetRec;
  } else {
    rec = cacheRec || sheetRec;
  }
  if (!rec) return { status: 'expired' };
  try {
    if (new Date(rec.expiresAt).getTime() < Date.now()) {
      return { status: 'expired' };
    }
    const activeEmail = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    if (activeEmail && rec.email && !emailsEquivalent_(activeEmail, rec.email)) {
      return { status: 'denied', error: 'La cuenta activa no coincide con la solicitud.' };
    }
    return {
      status: rec.status || 'pending',
      challengeId: rec.challengeId,
      expiresAt: rec.expiresAt,
      respondedAt: rec.respondedAt || '',
    };
  } catch (e) {
    return { status: 'expired' };
  }
}

function normalizeVerifyCodeDigits_(val) {
  const raw = String(val || '').replace(/[\s-]/g, '').toUpperCase();
  const digits = raw.replace(/\D/g, '');
  if (digits.length > 0 && digits.length <= 6 && raw === digits) {
    return ('000000' + digits).slice(-6);
  }
  return digits || raw;
}

function respondSessionVerifyChallenge(challengeId, code, decision) {
  const cleanId = String(challengeId || '').trim();
  const cleanCode = normalizeVerifyCodeDigits_(code);
  const cleanDecision = String(decision || '').trim().toLowerCase() === 'approve' ? 'approved' : 'denied';
  if (!cleanCode || cleanCode.length < 6) {
    throw new Error('Ingresa los 6 dígitos del código de verificación.');
  }
  const sc = CacheService.getScriptCache();
  const raw = sc.get(VERIFY_CHALLENGE_PREFIX_ + cleanId);
  const rec = raw ? JSON.parse(raw) : readVerifyChallengeFromSheet_(cleanId);
  if (!rec) throw new Error('La solicitud de verificación expiró o no existe.');
  if (new Date(rec.expiresAt).getTime() < Date.now()) {
    throw new Error('La solicitud de verificación expiró.');
  }
  if (rec.status && rec.status !== 'pending') {
    throw new Error('Esta solicitud de verificación ya fue respondida.');
  }
  const attempts = Number(rec.attempts || 0);
  if (attempts >= 5) {
    rec.status = 'expired';
    sc.put(VERIFY_CHALLENGE_PREFIX_ + cleanId, JSON.stringify(rec), 60);
    syncVerifyChallengeStatusToSheet_(cleanId, { status: 'expired', attempts: attempts });
    throw new Error('Se superó el límite de intentos para este código.');
  }
  if (!safeStringsEqual_(normalizeVerifyCodeDigits_(rec.code), cleanCode)) {
    rec.attempts = attempts + 1;
    sc.put(VERIFY_CHALLENGE_PREFIX_ + cleanId, JSON.stringify(rec), VERIFY_CHALLENGE_TTL_SEC_);
    syncVerifyChallengeStatusToSheet_(cleanId, { attempts: rec.attempts });
    throw new Error('El código de verificación no coincide.');
  }
  rec.status = cleanDecision;
  rec.respondedAt = new Date().toISOString();
  sc.put(VERIFY_CHALLENGE_PREFIX_ + cleanId, JSON.stringify(rec), 180);
  syncVerifyChallengeStatusToSheet_(cleanId, { status: rec.status, respondedAt: rec.respondedAt });
  if (cleanDecision === 'approved') {
    try {
      const hash = fastHash_(rec.email);
      sc.remove('hce_acc_closed_' + hash);
    } catch (e) {}
  }
  return { ok: true, status: rec.status, respondedAt: rec.respondedAt };
}

function buildMobileVerifyHtmlOutput_(challengeId, codeParam) {
  const safeId = escapeHtmlBasic_(challengeId);
  const safeCode = escapeHtmlBasic_(codeParam);
  const html =
    '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Verificar Sesión · Portal UTI</title>' +
    '<style>body{font-family:Inter,system-ui,sans-serif;background:#F1F5F9;margin:0;padding:24px;display:flex;align-items:center;justify-content:center;min-height:92vh;}' +
    '.box{background:#fff;border:1px solid #CBD5E1;border-radius:16px;padding:24px;max-width:380px;width:100%;text-align:center;box-shadow:0 12px 32px rgba(15,23,42,.08);}' +
    'h1{font-size:20px;color:#0B2D52;margin:0 0 8px;}p{font-size:13px;color:#475569;line-height:1.5;}' +
    '.code{font-family:monospace;font-size:28px;font-weight:800;letter-spacing:4px;color:#0D9488;background:#F0FDFA;border:1px solid #99F6E4;border-radius:10px;padding:12px;margin:16px 0;}' +
    '.btn{width:100%;padding:14px;border:none;border-radius:10px;font-size:15px;font-weight:700;cursor:pointer;margin-top:8px;}' +
    '.ok{background:#0D9488;color:#fff;}.no{background:#F1F5F9;color:#B91C1C;border:1px solid #FECACA;}</style></head><body>' +
    '<div class="box"><h1>Verificación de Acceso</h1><p>Confirma si eres tú quien está reiniciando la sesión en la computadora de escritorio.</p>' +
    '<div class="code">' + (safeCode || '---') + '</div>' +
    '<div id="msg" style="font-size:13px;font-weight:600;margin:10px 0;"></div>' +
    '<button class="btn ok" onclick="send(\'approve\')">Sí, soy yo</button>' +
    '<button class="btn no" onclick="send(\'deny\')">No fui yo</button>' +
    '</div><script>' +
    'var CID=' + JSON.stringify(String(challengeId || '')) + ',CODE=' + JSON.stringify(String(codeParam || '')) + ';' +
    'function send(dec){var m=document.getElementById("msg");m.textContent="Enviando respuesta...";' +
    'google.script.run.withSuccessHandler(function(r){m.style.color=r.status==="approved"?"#047857":"#B91C1C";' +
    'm.textContent=r.status==="approved"?"Sesión autorizada. Puedes volver a tu computadora.":"Acceso rechazado.";})' +
    '.withFailureHandler(function(e){m.style.color="#B91C1C";m.textContent=(e&&e.message)||String(e);})' +
    '.respondSessionVerifyChallenge(CID,CODE,dec);}' +
    '</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('Verificar Sesión · Portal UTI').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ============================================================================
// AUTORIZACIÓN DIRECTA (SIN VISOR INTERMEDIO), API JSON PARA APP MÓVIL
// GRATUITA Y ENVÍO DE ENLACE DE INSTALACIÓN SOLO A USUARIOS AUTORIZADOS
// ============================================================================
const VERIFY_PENDING_INDEX_KEY_ = 'hce_vfy_pending_idx_v1';

function buildJsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function buildDirectVerifyResultHtmlOutput_(challengeId, codeParam, decision) {
  let ok = false;
  let approved = decision === 'approve';
  let message = '';
  try {
    const res = respondSessionVerifyChallenge(challengeId, codeParam, approved ? 'approve' : 'deny');
    ok = Boolean(res && res.ok);
    approved = res.status === 'approved';
    message = approved
      ? 'Acceso autorizado correctamente. Ya puedes volver a tu computadora.'
      : 'Acceso bloqueado correctamente por seguridad.';
  } catch (err) {
    message = String((err && err.message) || err || 'Esta solicitud ya expiró o fue respondida.');
  }
  const color = ok ? (approved ? '#047857' : '#B91C1C') : '#B45309';
  const bg = ok ? (approved ? '#ECFDF5' : '#FEF2F2') : '#FFFBEB';
  const title = ok ? (approved ? 'Sesión autorizada' : 'Acceso bloqueado') : 'No se pudo procesar';
  const html =
    '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escapeHtmlBasic_(title) + ' · Portal UTI</title>' +
    '<style>body{font-family:system-ui,-apple-system,sans-serif;background:#F1F5F9;margin:0;padding:24px;display:flex;align-items:center;justify-content:center;min-height:90vh;}' +
    '.box{background:#fff;border:1px solid #CBD5E1;border-radius:16px;padding:28px 24px;max-width:380px;width:100%;text-align:center;}' +
    'h1{font-size:20px;color:' + color + ';margin:0 0 10px;}p{font-size:14px;color:#334155;background:' + bg + ';border-radius:10px;padding:12px;margin:0 0 10px;line-height:1.5;}' +
    'small{color:#64748B;font-size:12px;}</style></head><body>' +
    '<div class="box"><h1>' + escapeHtmlBasic_(title) + '</h1><p>' + escapeHtmlBasic_(message) + '</p>' +
    '<small>Puedes cerrar esta pestaña.</small></div></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle(title + ' · Portal UTI').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function addPendingVerifyIndex_(challengeId, email, deviceInfo, networkLabel, createdAt, expiresAt) {
  const sc = CacheService.getScriptCache();
  let list = [];
  try {
    const raw = sc.get(VERIFY_PENDING_INDEX_KEY_);
    if (raw) list = JSON.parse(raw) || [];
  } catch (e) { list = []; }
  const now = Date.now();
  list = list.filter(function (it) { return it && it.expiresAt && new Date(it.expiresAt).getTime() > now && it.challengeId !== challengeId; });
  list.unshift({
    challengeId: challengeId,
    userEmail: String(email || '').toLowerCase(),
    deviceInfo: String(deviceInfo || 'Computadora de escritorio').slice(0, 120),
    networkLabel: String(networkLabel || 'Red hospitalaria / externa'),
    createdAt: createdAt,
    expiresAt: expiresAt,
  });
  sc.put(VERIFY_PENDING_INDEX_KEY_, JSON.stringify(list.slice(0, 20)), 360);
}

function getVerifyPendingPublic_(emailFilterRaw) {
  const emailFilter = String(emailFilterRaw || '').trim().toLowerCase();
  const sc = CacheService.getScriptCache();
  let list = [];
  try {
    const raw = sc.get(VERIFY_PENDING_INDEX_KEY_);
    if (raw) list = JSON.parse(raw) || [];
  } catch (e) { list = []; }
  const now = Date.now();
  const pending = [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it || !it.challengeId) continue;
    if (emailFilter && !emailsEquivalent_(it.userEmail, emailFilter)) continue;
    const chRaw = sc.get(VERIFY_CHALLENGE_PREFIX_ + it.challengeId);
    if (!chRaw) continue;
    try {
      const ch = JSON.parse(chRaw);
      const expMs = new Date(ch.expiresAt).getTime();
      if (ch.status !== 'pending' || expMs <= now) continue;
      // NUNCA devolver el código secreto en la lista pendiente
      pending.push({
        challengeId: ch.challengeId,
        userEmail: ch.email,
        deviceInfo: ch.deviceInfo,
        networkLabel: it.networkLabel || 'Red hospitalaria / externa',
        status: 'pending',
        createdAt: ch.createdAt,
        expiresAt: ch.expiresAt,
        remainingSec: Math.max(0, Math.round((expMs - now) / 1000)),
      });
    } catch (e) {}
  }
  return { ok: true, pending: pending };
}

function isAuthorizedStaffRecord_(row) {
  if (!row || !row.email) return false;
  const r = String(row.role || '').trim().toLowerCase();
  return Boolean(r && r !== 'pending' && r !== 'unauthorized' && r !== 'none');
}

function sendLauncherInstallLink(recipientEmail, unitCodeRaw, badgeModeRaw) {
  const sender = resolveCurrentUser_();
  if (!sender || !sender.email || String(sender.role || '').toLowerCase() === 'pending') {
    throw new Error('Solo los usuarios autorizados pueden enviar el enlace de la aplicación móvil.');
  }
  const targetEmail = String(recipientEmail || '').trim().toLowerCase();
  if (!targetEmail || targetEmail.indexOf('@') === -1) {
    throw new Error('Correo de destino inválido.');
  }
  // Verificar estrictamente que el destinatario esté autorizado en Staff_Users (RBAC)
  const staffRows = readTabObjects_(TABS.STAFF) || [];
  const targetRow = staffRows.find(function (u) { return emailsEquivalent_(u.email, targetEmail); });
  const isBoot = emailsEquivalent_(targetEmail, 'hceumc@gmail.com');
  if (!isBoot && !isAuthorizedStaffRecord_(targetRow)) {
    throw new Error('Solo los usuarios autorizados en el portal pueden recibir el enlace de instalación móvil.');
  }

  const verifyCfg = getMobileVerifyConfigSafe_();
  const execUrl = getPortalExecUrlSafe_();
  const apiBridgeUrl = verifyCfg.mobileBridgeUrl || '';
  const baseLauncher = verifyCfg.launcherAppUrl || execUrl;
  if (!baseLauncher || !isSafeHttpsWebhookUrl_(baseLauncher)) {
    throw new Error('Configura primero la URL HTTPS de la App Móvil en Configuración → Verificación Móvil vía Google.');
  }

  const unitCode = String(unitCodeRaw || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
  const badgeMode = String(badgeModeRaw || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
  const sep = baseLauncher.indexOf('?') === -1 ? '?' : '&';
  let installUrl = baseLauncher + sep + 'launcher=1&unit=' + encodeURIComponent(unitCode) + '&mode=' + encodeURIComponent(badgeMode) + '&email=' + encodeURIComponent(targetEmail);
  if (verifyCfg.launcherAppUrl && apiBridgeUrl) {
    installUrl += '&api=' + encodeURIComponent(apiBridgeUrl);
  }

  const quota = typeof MailApp.getRemainingDailyQuota === 'function' ? MailApp.getRemainingDailyQuota() : 1;
  if (quota <= 0) {
    throw new Error('Se agotó la cuota diaria de envío de correos de Google para esta cuenta.');
  }

  const targetName = (targetRow && targetRow.displayName) ? String(targetRow.displayName) : targetEmail.split('@')[0];
  try {
    MailApp.sendEmail({
      to: targetEmail,
      name: 'Portal UTI HCE',
      subject: 'Instalar App Móvil HCE ' + unitCode + ' (Android y iPhone)',
      body:
        'Hola ' + targetName + ',\n\n' +
        'El equipo autorizado (' + sender.email + ') te envió tu acceso personal para instalar la aplicación móvil HCE ' + unitCode + ':\n\n' +
        installUrl + '\n\n' +
        'En Android (Chrome): abre el enlace y pulsa "Instalar".\n' +
        'En iPhone (Safari): abre el enlace → Compartir → Agregar a pantalla de inicio.\n\n' +
        (apiBridgeUrl ? '' : 'Nota para el administrador: recuerda desplegar AppMovilPuente.gs (Ejecutar como: Yo) y pegarlo en "URL Puente App Móvil" para conectar sin redirigir a Google.\n\n') +
        'Solo cuentas autorizadas en el portal pueden acceder y aprobar sesiones de escritorio.',
      htmlBody:
        '<div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:22px;border:1px solid #CBD5E1;border-radius:12px;">' +
          '<h2 style="color:#0B2D52;margin:0 0 8px;">App Móvil HCE ' + escapeHtmlBasic_(unitCode) + '</h2>' +
          '<p style="color:#334155;font-size:14px;line-height:1.5;">Hola <strong>' + escapeHtmlBasic_(targetName) + '</strong>, este es tu enlace personal para instalar el acceso directo en Android o iPhone (sin tiendas ni costos).</p>' +
          '<a href="' + escapeHtmlBasic_(installUrl) + '" style="display:inline-block;background:#0D9488;color:#fff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:700;margin:12px 0;">Abrir e instalar HCE ' + escapeHtmlBasic_(unitCode) + '</a>' +
          '<p style="color:#334155;font-size:12px;">Correo vinculado: <strong>' + escapeHtmlBasic_(targetEmail) + '</strong></p>' +
          '<p style="color:#475569;font-size:12px;line-height:1.5;margin-top:8px;"><strong>Android (Chrome):</strong> pulsa <em>Instalar</em>.<br/><strong>iPhone (Safari):</strong> pulsa <em>Compartir</em> → <em>Agregar a pantalla de inicio</em>.</p>' +
          '<p style="color:#64748B;font-size:11px;margin-top:14px;">Enviado por ' + escapeHtmlBasic_(sender.email) + ' solo a usuarios autorizados del portal.</p>' +
        '</div>',
    });
  } catch (mailErr) {
    const errTxt = String((mailErr && mailErr.message) || mailErr);
    if (/send_mail|permission|permiso|not have permission/i.test(errTxt)) {
      throw new Error('Falta autorizar el permiso script.send_mail: copia el appsscript.json actualizado, guarda y publica una Nueva versión.');
    }
    throw mailErr;
  }

  logAudit_(sender.email, 'SEND_LAUNCHER_LINK', targetEmail, 'Unidad=' + unitCode + ' · Modo=' + badgeMode);
  return {
    ok: true,
    recipientEmail: targetEmail,
    unitCode: unitCode,
    message: apiBridgeUrl
      ? ('Enlace de instalación enviado a ' + maskEmailForDisplay_(targetEmail) + '.')
      : ('Enlace enviado a ' + maskEmailForDisplay_(targetEmail) + '. Falta pegar la URL de AppMovilPuente.gs en Configuración.'),
  };
}

function isEmailPrefixPlaceholder_(nameVal, emailVal) {
  const n = String(nameVal || '').trim().toLowerCase();
  if (!n) return true;
  const em = extractCleanEmail_(emailVal);
  if (!em) return false;
  const prefix = em.split('@')[0];
  const noDots = prefix.replace(/\./g, '');
  const nNoDots = n.replace(/\./g, '');
  return n === em || n === prefix || nNoDots === noDots;
}

function buildContactsEmailLookupMap_() {
  const map = {};
  function putName(em, nm) {
    const cleanEm = extractCleanEmail_(em);
    const cleanNm = String(nm || '').trim();
    if (!cleanEm || !cleanNm || isEmailPrefixPlaceholder_(cleanNm, cleanEm)) return;
    map[cleanEm] = cleanNm;
    const canon = canonicalGmailKey_(cleanEm);
    if (canon) map[canon] = cleanNm;
  }

  try {
    const savedMatrix = readChunkedConfigJson_('MATRIX_CONTACTS_DIRECTORY_JSON');
    if (savedMatrix && Array.isArray(savedMatrix.contacts)) {
      savedMatrix.contacts.forEach(function (c) {
        putName(c && c.email, c && c.name);
      });
    }
  } catch (e) {}

  try {
    const syncRows = readTabObjects_(TABS.MOBILE_SYNC) || [];
    const cRow = syncRows.find(function (r) { return String(r.key || '') === 'contacts_lookup'; });
    if (cRow && cRow.valueJson) {
      const parsed = JSON.parse(String(cRow.valueJson));
      if (parsed && typeof parsed === 'object') {
        Object.keys(parsed).forEach(function (k) { putName(k, parsed[k]); });
      }
    }
  } catch (e) {}

  try {
    const staffRows = readTabObjects_(TABS.STAFF) || [];
    staffRows.forEach(function (u) {
      putName(u.email, u.displayName);
    });
  } catch (e) {}

  try {
    const patRows = readTabObjects_(TABS.PATIENTS) || [];
    patRows.forEach(function (p) {
      if (!p.treatingDoctorsJson) return;
      try {
        const arr = JSON.parse(String(p.treatingDoctorsJson));
        if (Array.isArray(arr)) {
          arr.forEach(function (d) { putName(d && d.email, d && d.name); });
        }
      } catch (e2) {}
    });
  } catch (e) {}

  return map;
}

function canonicalGmailKey_(email) {
  const clean = extractCleanEmail_(email);
  if (!clean) return '';
  const parts = clean.split('@');
  if (parts.length !== 2) return clean;
  let local = parts[0];
  let domain = parts[1];
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') {
    const plus = local.indexOf('+');
    if (plus !== -1) local = local.slice(0, plus);
    local = local.replace(/\./g, '');
  }
  return local + '@' + domain;
}

function resolveTrueDisplayName_(email, rawDisplayName, prebuiltLookup) {
  const cleanEmail = extractCleanEmail_(email);
  const rawName = String(rawDisplayName || '').trim();
  if (rawName && !isEmailPrefixPlaceholder_(rawName, cleanEmail)) {
    return rawName;
  }
  if (!cleanEmail) return rawName;

  const lookup = prebuiltLookup || buildContactsEmailLookupMap_();
  const canon = canonicalGmailKey_(cleanEmail);
  if (lookup[cleanEmail]) return lookup[cleanEmail];
  if (canon && lookup[canon]) return lookup[canon];

  try {
    if (typeof People !== 'undefined' && People.People) {
      const activeEm = getActiveEmailLower_();
      if (activeEm && emailsEquivalent_(activeEm, cleanEmail) && typeof People.People.get === 'function') {
        const me = People.People.get('people/me', { personFields: 'names' });
        const myName = (me && me.names && me.names[0] && me.names[0].displayName) || '';
        if (myName && !isEmailPrefixPlaceholder_(myName, cleanEmail)) return myName;
      }
      if (typeof People.People.searchContacts === 'function') {
        const res = People.People.searchContacts({ query: cleanEmail, readMask: 'names,emailAddresses', pageSize: 5 });
        const results = (res && res.results) || [];
        for (let i = 0; i < results.length; i++) {
          const person = results[i].person;
          const nm = (person && person.names && person.names[0] && person.names[0].displayName) || '';
          if (nm && !isEmailPrefixPlaceholder_(nm, cleanEmail)) return nm;
        }
      }
      if (People.OtherContacts && typeof People.OtherContacts.search === 'function') {
        const oRes = People.OtherContacts.search({ query: cleanEmail, readMask: 'names,emailAddresses', pageSize: 5 });
        const oList = (oRes && oRes.results) || [];
        for (let i = 0; i < oList.length; i++) {
          const person = oList[i].person;
          const nm = (person && person.names && person.names[0] && person.names[0].displayName) || '';
          if (nm && !isEmailPrefixPlaceholder_(nm, cleanEmail)) return nm;
        }
      }
    }
  } catch (pErr) {}

  return rawName || cleanEmail.split('@')[0];
}

function buildTodayDutyStaffList_(calShiftsData, presenceMapArg) {
  const tz = Session.getScriptTimeZone() || 'America/Caracas';
  const todayYmd = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const shiftsSrc = (calShiftsData && Array.isArray(calShiftsData.shifts)) ? calShiftsData.shifts : [];
  let workingShifts = shiftsSrc;

  if (!workingShifts.length) {
    try {
      const savedCal = readChunkedConfigJson_('MATRIX_CALENDAR_SHIFTS_JSON');
      if (savedCal && Array.isArray(savedCal.windowShifts)) {
        workingShifts = savedCal.windowShifts.filter(function (ev) {
          const sy = String(ev.startYmd || (ev.startIso ? Utilities.formatDate(new Date(ev.startIso), tz, 'yyyy-MM-dd') : ''));
          const ey = String(ev.endYmd || (ev.endIso ? Utilities.formatDate(new Date(ev.endIso), tz, 'yyyy-MM-dd') : sy));
          return sy <= todayYmd && todayYmd <= ey;
        });
      }
    } catch (e) {}
  }

  let calRoles = [];
  try { calRoles = getCalendarRolesConfig_(); } catch (e) {}
  const roleLabelByKey = {};
  const roleGroupByKey = {};
  calRoles.forEach(function (r) {
    roleLabelByKey[r.key] = r.label;
    roleGroupByKey[r.key] = r.shiftGroup || 'interno';
  });

  const staffRows = (function () { try { return readTabObjects_(TABS.STAFF) || []; } catch (e) { return []; } })();
  const extRows = (function () { try { return readTabObjects_(TABS.INTERNAL_PHONES) || []; } catch (e) { return []; } })();
  const contactsMap = buildContactsEmailLookupMap_();
  const matrixContactsRaw = (function () {
    try {
      const mc = readChunkedConfigJson_('MATRIX_CONTACTS_DIRECTORY_JSON');
      return (mc && Array.isArray(mc.contacts)) ? mc.contacts : [];
    } catch (e) { return []; }
  })();
  const presenceMap = presenceMapArg || getPresenceMap_();

  const findPhoneFallback_ = function (em, nm) {
    if (em) {
      const byEm = matrixContactsRaw.find(function (c) { return c && c.email && emailsEquivalent_(c.email, em) && c.phone; });
      if (byEm && byEm.phone) return String(byEm.phone);
    }
    if (nm) {
      const byNm = matrixContactsRaw.find(function (c) {
        if (!c || !c.name || !c.phone) return false;
        const cn = String(c.name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        return cn.indexOf(nm) !== -1 || nm.indexOf(cn) !== -1;
      });
      if (byNm && byNm.phone) return String(byNm.phone);
    }
    return '';
  };

  const out = [];
  const seenKeys = {};

  workingShifts.forEach(function (ev, idx) {
    const rKey = String(ev.roleKey || '');
    const grp = String(ev.shiftGroup || roleGroupByKey[rKey] || 'interno');
    if (grp === 'otros') return;
    const rawTitle = String(ev.title || ev.summary || '').trim();
    if (!rawTitle) return;
    const cleanName = rawTitle
      .replace(/^guardia\s*(de|en)?\s*/i, '')
      .replace(/^\([^)]+\)\s*/, '')
      .trim() || rawTitle;

    const descEmail = extractCleanEmail_(ev.description || ev.creator || '');
    const normTitle = cleanName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b(dr|dra|med|lic|lcda|lcdo)\.?\s+/g, '').trim();
    const matchedStaff = staffRows.find(function (u) {
      if (descEmail && emailsEquivalent_(u.email, descEmail)) return true;
      const dn = resolveTrueDisplayName_(u.email, u.displayName, contactsMap).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\b(dr|dra|med|lic|lcda|lcdo)\.?\s+/g, '').trim();
      return Boolean(dn && normTitle && (dn.indexOf(normTitle) !== -1 || normTitle.indexOf(dn) !== -1));
    });
    const matchedExt = extRows.find(function (ex) {
      const cn = String(ex.contactName || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
      return Boolean(cn && normTitle && (cn.indexOf(normTitle) !== -1 || normTitle.indexOf(cn) !== -1));
    });

    const staffEmail = (matchedStaff && extractCleanEmail_(matchedStaff.email)) || descEmail || '';
    const dedupeKey = staffEmail || cleanName.toLowerCase();
    if (seenKeys[dedupeKey]) return;
    seenKeys[dedupeKey] = true;

    let timeRange = 'Guardia hoy';
    try {
      if (ev.allDay) {
        timeRange = 'Guardia 24h';
      } else if (ev.startIso && ev.endIso) {
        const t1 = Utilities.formatDate(new Date(ev.startIso), tz, 'HH:mm');
        const t2 = Utilities.formatDate(new Date(ev.endIso), tz, 'HH:mm');
        timeRange = t1 + ' - ' + t2;
      }
    } catch (te) {}

    const resolvedPhone = String(
      (matchedStaff && matchedStaff.phone) ||
      (matchedExt && (matchedExt.phone || matchedExt.extension)) ||
      findPhoneFallback_(staffEmail, normTitle) ||
      ''
    );
    const st = resolveOnlineStateFromPresence_(staffEmail, presenceMap, true);

    out.push({
      id: 'duty_' + (staffEmail ? staffEmail.replace(/[^a-z0-9]/g, '_') : ('ev_' + idx)),
      name: (matchedStaff && !isEmailPrefixPlaceholder_(matchedStaff.displayName, staffEmail))
        ? String(matchedStaff.displayName)
        : cleanName,
      role: String(ev.roleLabel || roleLabelByKey[rKey] || (matchedStaff && matchedStaff.specialty) || 'Personal de Guardia'),
      shiftLabel: 'Guardia de hoy',
      timeRange: timeRange,
      email: staffEmail,
      phone: resolvedPhone,
      isOnDutyToday: true,
      onlineStatus: st.onlineStatus,
      lastSeenAt: st.lastSeenAt,
    });
  });

  // Fallback si hoy no hay eventos en Google Calendar: incluir personal interno activo autorizado
  if (out.length === 0) {
    staffRows.forEach(function (u, idx) {
      if (!isAuthorizedStaffRecord_(u)) return;
      const em = extractCleanEmail_(u.email);
      if (!em || seenKeys[em]) return;
      seenKeys[em] = true;
      const realNm = resolveTrueDisplayName_(em, u.displayName, contactsMap);
      const normNm = realNm.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const st = resolveOnlineStateFromPresence_(em, presenceMap, false);
      out.push({
        id: 'duty_staff_' + idx,
        name: realNm,
        role: String(u.specialty || u.role || 'Personal Clínico'),
        shiftLabel: 'Personal interno',
        timeRange: 'Disponible',
        email: em,
        phone: String(u.phone || findPhoneFallback_(em, normNm) || ''),
        isOnDutyToday: false,
        onlineStatus: st.onlineStatus,
        lastSeenAt: st.lastSeenAt,
      });
    });
  }

  return out;
}

function inferUnitCodeFromAreaName_(areaName) {
  const raw = String(areaName || '').toUpperCase();
  if (raw.indexOf('TERAPIA') !== -1 || raw.indexOf('UTI') !== -1 || raw.indexOf('UCI') !== -1) return 'UTI';
  if (raw.indexOf('EMERG') !== -1) return 'EME';
  if (raw.indexOf('HOSP') !== -1) return 'HOS';
  if (raw.indexOf('NEONAT') !== -1) return 'NEO';
  if (raw.indexOf('PEDIAT') !== -1) return 'PED';
  if (raw.indexOf('CORON') !== -1) return 'COR';
  const letters = raw.replace(/[^A-Z0-9]/g, '').slice(0, 4);
  return letters || 'UTI';
}

function syncMobilePortalCache_(calShiftsData) {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(TABS.MOBILE_SYNC);
  if (!sheet) {
    sheet = ss.insertSheet(TABS.MOBILE_SYNC);
    sheet.appendRow(['key', 'valueJson', 'updatedAt']);
  }

  const branding = getBrandingConfig_();
  let logoSafe = String(branding.logoUrl || '');
  if (logoSafe.length > 48000) logoSafe = '';
  const telCfgSync = getTelemetryConfig_();
  let utiRestBaseUrlSync = '';
  try {
    const restCfgSync = getUtiRestConfigInternal_();
    if (restCfgSync && restCfgSync.baseUrl) utiRestBaseUrlSync = String(restCfgSync.baseUrl).trim();
  } catch (e) {}
  const portalMeta = {
    unitCode: inferUnitCodeFromAreaName_(branding.areaName),
    unitName: String(branding.areaName || 'Unidad de Terapia Intensiva'),
    centerName: String(branding.centerName || 'Hospital de Clínicas del Este'),
    logoUrl: logoSafe,
    primaryColor: (branding.colors && branding.colors.primary) || '#0B2D52',
    accentColor: (branding.colors && branding.colors.accent) || '#0D9488',
    telemetryUrl: String((telCfgSync && telCfgSync.telemetryUrl) || DEFAULT_TELEMETRY_VIEWER_URL || ''),
    utiRestUrl: utiRestBaseUrlSync,
  };

  const contactsMap = buildContactsEmailLookupMap_();
  const dutyStaff = buildTodayDutyStaffList_(calShiftsData || null, getPresenceMap_());
  const nowIso = new Date().toISOString();

  const payloadByKey = {
    portal_meta: JSON.stringify(portalMeta),
    contacts_lookup: JSON.stringify(contactsMap).slice(0, 45000),
    today_shifts: JSON.stringify(dutyStaff).slice(0, 45000),
  };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(4000)) return;
  try {
    const vals = sheet.getLastRow() >= 1 ? sheet.getDataRange().getValues() : [['key', 'valueJson', 'updatedAt']];
    const rowByKey = {};
    for (let r = 1; r < vals.length; r++) {
      const k = String(vals[r][0] || '').trim();
      if (k) rowByKey[k] = r + 1;
    }
    Object.keys(payloadByKey).forEach(function (k) {
      if (rowByKey[k]) {
        sheet.getRange(rowByKey[k], 2, 1, 2).setValues([[payloadByKey[k], nowIso]]);
      } else {
        sheet.appendRow([k, payloadByKey[k], nowIso]);
      }
    });
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

function canonicalBedKeyMobile_(rawCode, fallbackUnit) {
  const raw = String(rawCode || '').trim().toUpperCase();
  if (!raw) return '';
  const unit = String(fallbackUnit || 'UTI').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'UTI';
  const m = raw.match(/^(?:([A-Z]{2,6})[-\s_]*)?0*(\d+)(?:\s|$|-|\()/);
  if (m) {
    const pfx = m[1] || '';
    const num = String(parseInt(m[2], 10));
    if (!pfx || pfx === 'CAMA' || pfx === 'BED' || pfx === 'CUB' || pfx === 'CUBICULO' || pfx === 'CUBÍCULO') {
      return unit + '#' + num;
    }
    return pfx + '#' + num;
  }
  const c = raw.match(/(?:CAMA|BED|CUBICULO|CUBÍCULO|UTI|HOS|EME|NEO|PED|COR)[-\s_#]*0*(\d+)/);
  if (c) return unit + '#' + String(parseInt(c[1], 10));
  return raw.replace(/[^A-Z0-9]/g, '');
}

function getLauncherSummaryPublic_(params) {
  const mode = String((params && params.mode) || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
  const rawIdentifier = String((params && params.email) || '').trim().toLowerCase();
  const clientDoctorName = String((params && params.doctorName) || '').trim().toLowerCase();

  let branding = null;
  try { branding = getBrandingConfig_(); } catch (e) {}
  const adminUnitCode = branding ? inferUnitCodeFromAreaName_(branding.areaName) : 'UTI';
  const unit = String((params && params.unit) || adminUnitCode || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || adminUnitCode;

  let staffRows = [];
  try { staffRows = readTabObjects_(TABS.STAFF) || []; } catch (e) {}
  let matchedStaff = null;
  if (rawIdentifier) {
    if (rawIdentifier.indexOf('@') !== -1) {
      matchedStaff = staffRows.find(function (u) { return emailsEquivalent_(u.email, rawIdentifier); }) || null;
    } else {
      const noDots = rawIdentifier.replace(/\./g, '');
      matchedStaff = staffRows.find(function (u) {
        const em = extractCleanEmail_(u.email);
        return em && em.split('@')[0].replace(/\./g, '') === noDots;
      }) || null;
    }
  }
  const resolvedEmail = (matchedStaff && extractCleanEmail_(matchedStaff.email)) || rawIdentifier;
  const isBoot = Boolean(resolvedEmail && emailsEquivalent_(resolvedEmail, CONFIG.BOOTSTRAP_ADMIN_EMAIL));
  const authorized = Boolean(rawIdentifier && (isBoot || isAuthorizedStaffRecord_(matchedStaff)));
  const contactsMap = buildContactsEmailLookupMap_();
  const rawDisplay = matchedStaff && matchedStaff.displayName ? String(matchedStaff.displayName) : '';
  const resolvedName = isBoot
    ? (isEmailPrefixPlaceholder_(rawDisplay, resolvedEmail) ? 'Jefatura Medicina Crítica HCE' : rawDisplay)
    : resolveTrueDisplayName_(resolvedEmail, rawDisplay, contactsMap);
  const resolvedRole = isBoot ? 'admin' : String((matchedStaff && matchedStaff.role) || (authorized ? 'doctor' : 'pending'));

  if (!rawIdentifier) {
    return {
      ok: false,
      authorized: false,
      code: 'MISSING_EMAIL',
      error: 'Vincula tu correo autorizado para consultar la unidad.',
    };
  }
  if (!authorized) {
    return {
      ok: false,
      authorized: false,
      code: 'UNAUTHORIZED',
      error: 'El usuario "' + rawIdentifier + '" no está autorizado en Staff_Users (RBAC) del portal.',
    };
  }

  // Fuente canónica de pacientes activos: Icu_Beds (igual que Index.html) con deduplicación estricta por cama e ID
  let allBeds = [];
  let rawPatients = [];
  let allMessages = [];
  let allAlerts = [];
  try { allBeds = readTabObjects_(TABS.BEDS) || []; } catch (e) {}
  try { rawPatients = readTabObjects_(TABS.PATIENTS) || []; } catch (e) {}
  try { allMessages = readTabObjects_(TABS.MESSAGES) || []; } catch (e) {}
  try { allAlerts = readTabObjects_(TABS.ALERTS) || []; } catch (e) {}

  const patById = {};
  const newestActiveByBed = {};
  rawPatients.forEach(function (p) {
    if (p && p.id) patById[String(p.id)] = p;
    const st = String(p.status || '').trim().toLowerCase();
    const isAct = st === 'active' || st === 'activo' || (!st && !p.dischargedAt);
    if (isAct && p.bedId) {
      const bKey = canonicalBedKeyMobile_(p.bedId, adminUnitCode);
      if (!bKey) return;
      const prev = newestActiveByBed[bKey];
      if (!prev || Date.parse(String(p.admittedAt || 0)) >= Date.parse(String(prev.admittedAt || 0))) {
        newestActiveByBed[bKey] = p;
      }
    }
  });

  const allPatients = [];
  const seenBedKeys = {};
  const seenPatIds = {};
  const occupiedBeds = allBeds.filter(function (b) {
    return String(b.status || '').trim().toLowerCase() === 'occupied';
  });
  if (occupiedBeds.length > 0 || allBeds.length > 0) {
    occupiedBeds.forEach(function (b) {
      const bCode = String(b.code || b.bedNumber || '').trim();
      const bKey = canonicalBedKeyMobile_(bCode || b.bedNumber, adminUnitCode);
      if (!bCode || !bKey || seenBedKeys[bKey]) return;
      const linkedPat = (b.patientId && patById[String(b.patientId)]) || newestActiveByBed[bKey] || null;
      const patIdVal = String((linkedPat && linkedPat.id) || b.patientId || ('bed_' + bKey));
      if (seenPatIds[patIdVal]) return;
      seenBedKeys[bKey] = true;
      seenPatIds[patIdVal] = true;
      allPatients.push({
        id: patIdVal,
        bedId: bCode,
        fullName: String((linkedPat && linkedPat.fullName) || b.patientName || 'Paciente'),
        severity: String(b.severity || (linkedPat && linkedPat.severity) || 'Estable'),
        ventilated: String(b.ventilated !== '' && b.ventilated != null ? b.ventilated : ((linkedPat && linkedPat.ventilated) || '')).toLowerCase() === 'true' || b.ventilated === true || (linkedPat && linkedPat.ventilated === true),
        attendingDoctor: String(b.attendingDoctor || (linkedPat && linkedPat.attendingDoctor) || ''),
        treatingDoctorsJson: String((linkedPat && linkedPat.treatingDoctorsJson) || ''),
      });
    });
  } else {
    Object.keys(newestActiveByBed).forEach(function (k) {
      const p = newestActiveByBed[k];
      if (!p) return;
      const patIdVal = String(p.id || ('bed_' + k));
      if (seenBedKeys[k] || seenPatIds[patIdVal]) return;
      seenBedKeys[k] = true;
      seenPatIds[patIdVal] = true;
      allPatients.push(p);
    });
  }

  const activePatientIds = {};
  allPatients.forEach(function (p) {
    if (p && p.id) activePatientIds[String(p.id)] = true;
  });

  const resolvedNameLow = isEmailPrefixPlaceholder_(resolvedName, resolvedEmail)
    ? ''
    : resolvedName.toLowerCase().replace(/\b(dr|dra|med|lic|lcda|lcdo)\.?\s+/g, '').trim();
  const safeClientName = isEmailPrefixPlaceholder_(clientDoctorName, resolvedEmail) ? '' : clientDoctorName;

  const doctorPatients = allPatients.filter(function (p) {
    const att = String(p.attendingDoctor || '').toLowerCase();
    const trJson = String(p.treatingDoctorsJson || '').toLowerCase();
    if (resolvedEmail && trJson.indexOf(resolvedEmail) !== -1) return true;
    if (resolvedNameLow && resolvedNameLow.length >= 3 && (att.indexOf(resolvedNameLow) !== -1 || trJson.indexOf(resolvedNameLow) !== -1)) return true;
    if (safeClientName && safeClientName.length >= 3 && (att.indexOf(safeClientName) !== -1 || trJson.indexOf(safeClientName) !== -1)) return true;
    return false;
  });

  const presenceMap = (function () {
    try {
      const reqSt = String((params && params.presenceStatus) || '').trim().toLowerCase();
      return touchUserPresence_(resolvedEmail, reqSt || null);
    } catch (e) { return getPresenceMap_(); }
  })();

  // Chats activos: Canal General + pacientes ingresados actuales + mensajes directos del usuario (egresados ocultos del móvil)
  const mySlug = resolvedEmail.replace(/[^a-z0-9]/g, '_');
  const dmChannelsParticipated = {};
  allMessages.forEach(function (m) {
    const ch = String(m.channelId || '').trim();
    if ((ch.indexOf('dm_') === 0 || ch.indexOf('dm2__') === 0) && m.senderEmail && emailsEquivalent_(m.senderEmail, resolvedEmail)) {
      dmChannelsParticipated[ch] = true;
    }
  });
  const filteredMsgs = allMessages.filter(function (m) {
    const ch = String(m.channelId || 'general').trim() || 'general';
    if (ch === 'general') return true;
    if (activePatientIds[ch]) return true;
    if (ch.indexOf('dm_') === 0 || ch.indexOf('dm2__') === 0) {
      if (dmChannelsParticipated[ch]) return true;
      const senderMatch = m.senderEmail && emailsEquivalent_(m.senderEmail, resolvedEmail);
      const targetMatch = ch === ('dm_' + mySlug) || ch.indexOf(mySlug) !== -1;
      return Boolean(senderMatch || targetMatch);
    }
    return false;
  });

  const myReadSetPortal = {};
  try {
    const syncRowsRead = readTabObjects_(TABS.MOBILE_SYNC) || [];
    const readRow = syncRowsRead.find(function (r) { return String(r.key || '') === 'read_messages_map'; });
    if (readRow && readRow.valueJson) {
      const readMap = JSON.parse(String(readRow.valueJson)) || {};
      const myKey = canonicalGmailKey_(resolvedEmail) || extractCleanEmail_(resolvedEmail);
      const list = readMap[myKey];
      if (Array.isArray(list)) {
        list.forEach(function (id) {
          const cid = String(id || '').trim();
          if (cid) myReadSetPortal[cid] = true;
        });
      }
    }
  } catch (e) {}

  const sortedMsgs = filteredMsgs.slice().sort(function (a, b) {
    return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
  }).slice(0, 120).map(function (m) {
    const normM = normalizeMessageRecordForClient_(m);
    const isOwn = Boolean(normM.senderEmail && emailsEquivalent_(normM.senderEmail, resolvedEmail));
    normM.unit = unit;
    normM.isRead = isOwn || Boolean(myReadSetPortal[normM.id]);
    return normM;
  });

  const sortedAlerts = allAlerts.slice().sort(function (a, b) {
    return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
  }).slice(0, 15).map(function (a) {
    return {
      id: String(a.id || ''),
      unit: unit,
      alertType: String(a.alertType || 'Alerta Clínica'),
      bedCode: String(a.bedCode || ''),
      message: String(a.message || ''),
      status: String(a.status || 'active') === 'acknowledged' ? 'acknowledged' : 'active',
      createdAt: String(a.createdAt || new Date().toISOString()),
    };
  });

  const forceDutyRefresh = String((params && params.refreshDuty) || '') === '1';
  const tzDuty = Session.getScriptTimeZone() || 'America/Caracas';
  const todayDutyYmd = Utilities.formatDate(new Date(), tzDuty, 'yyyy-MM-dd');
  let dutyStaff = [];
  if (!forceDutyRefresh) {
    try {
      const syncRows = readTabObjects_(TABS.MOBILE_SYNC) || [];
      const shiftRow = syncRows.find(function (r) { return String(r.key || '') === 'today_shifts'; });
      if (shiftRow && shiftRow.valueJson && shiftRow.updatedAt) {
        const sd = new Date(String(shiftRow.updatedAt));
        const isFreshToday = !isNaN(sd.getTime()) &&
          Utilities.formatDate(sd, tzDuty, 'yyyy-MM-dd') === todayDutyYmd &&
          (Date.now() - sd.getTime()) <= 5 * 60 * 1000;
        if (isFreshToday) {
          const parsedShifts = JSON.parse(String(shiftRow.valueJson));
          if (Array.isArray(parsedShifts)) {
            dutyStaff = parsedShifts.map(function (d) {
              const st = resolveOnlineStateFromPresence_(d.email || '', presenceMap, Boolean(d.isOnDutyToday));
              return Object.assign({}, d, { onlineStatus: st.onlineStatus, lastSeenAt: st.lastSeenAt });
            });
          }
        }
      }
    } catch (e) {}
  }
  if (!dutyStaff.length) {
    try { dutyStaff = buildTodayDutyStaffList_(null, presenceMap); } catch (e) {}
  }
  const dutyRefreshedAt = new Date().toISOString();
  const telCfgSummary = getTelemetryConfig_();
  const telViewerBaseUrl = String((telCfgSummary && telCfgSummary.telemetryUrl) || DEFAULT_TELEMETRY_VIEWER_URL || '').trim();

  const staffContacts = buildStaffRosterForChat_(presenceMap, dutyStaff);
  const pendingResp = getVerifyPendingPublic_(resolvedEmail);
  const chosenList = mode === 'doctor' ? doctorPatients : allPatients;

  return {
    ok: true,
    authorized: true,
    unit: adminUnitCode,
    unitName: (branding && branding.areaName) || 'Unidad de Terapia Intensiva',
    centerName: (branding && branding.centerName) || 'Hospital de Clínicas del Este',
    logoUrl: (branding && branding.logoUrl && String(branding.logoUrl).length < 48000) ? String(branding.logoUrl) : '',
    primaryColor: (branding && branding.colors && branding.colors.primary) || '#0B2D52',
    accentColor: (branding && branding.colors && branding.colors.accent) || '#0D9488',
    telemetryUrl: telViewerBaseUrl,
    dutyRefreshedAt: dutyRefreshedAt,
    mode: mode,
    email: resolvedEmail,
    resolvedEmail: resolvedEmail,
    resolvedName: resolvedName,
    resolvedRole: resolvedRole,
    totalPatients: allPatients.length,
    doctorPatients: doctorPatients.length,
    activeBadgeCount: mode === 'doctor' ? doctorPatients.length : allPatients.length,
    criticalCount: allPatients.filter(function (p) { return String(p.severity || '').toLowerCase().indexOf('cr') !== -1; }).length,
    ventilatedCount: allPatients.filter(function (p) { return String(p.ventilated || '').toLowerCase() === 'true' || p.ventilated === true; }).length,
    unreadMessages: sortedMsgs.filter(function (m) { return !m.isRead; }).length,
    activeAlertsCount: sortedAlerts.filter(function (a) { return a.status === 'active'; }).length,
    pendingApprovalsCount: pendingResp.pending.length,
    messages: sortedMsgs,
    alerts: sortedAlerts,
    pendingApprovals: pendingResp.pending,
    dutyStaff: dutyStaff,
    staffContacts: staffContacts,
    patientsPreview: chosenList.slice(0, 30).map(function (p) {
      const parts = String(p.fullName || 'P').trim().split(/\s+/);
      const initials = parts.slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('.') + '.';
      const linkedFull = patById[String(p.id || '')] || {};
      const trDocs = parseTreatingDoctorsList_(p.treatingDoctorsJson || linkedFull.treatingDoctorsJson, p.attendingDoctor || linkedFull.attendingDoctor);
      const primaryDoc = trDocs && trDocs.length ? trDocs[0] : null;
      const docMatch = staffContacts.find(function (sc) {
        return (primaryDoc && primaryDoc.email && emailsEquivalent_(sc.email, primaryDoc.email)) ||
          (p.attendingDoctor && sc.name && String(p.attendingDoctor).toLowerCase().indexOf(sc.name.toLowerCase()) !== -1);
      });
      const bedCodeVal = String(p.bedId || p.bedCode || 'Cama');
      return {
        id: String(p.id || ''),
        bedCode: bedCodeVal,
        fullName: String(p.fullName || 'Paciente'),
        initials: initials,
        severity: String(p.severity || 'Estable'),
        careLevel: String(p.careLevel || linkedFull.careLevel || ''),
        ventilated: String(p.ventilated || '').toLowerCase() === 'true' || p.ventilated === true,
        attendingDoctor: String(p.attendingDoctor || (primaryDoc && primaryDoc.name) || ''),
        doctorPhone: String((primaryDoc && primaryDoc.phone) || (docMatch && docMatch.phone) || ''),
        companionPhone: String(linkedFull.companionPhone || ''),
        telemetryBedUrl: buildTelemetryViewerUrl_(telViewerBaseUrl, 'visor_por_cama', bedCodeVal, telCfgSummary && telCfgSummary.defaultRotSec),
      };
    }),
    serverTime: new Date().toISOString(),
  };
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '').trim();
    if (action === 'verifyRespond') {
      const res = respondSessionVerifyChallenge(body.challengeId, body.code, body.decision);
      return buildJsonResponse_(res);
    }
    if (action === 'launcherAck') {
      const id = String(body.id || '').trim();
      const ids = Array.isArray(body.ids)
        ? body.ids.map(function (x) { return String(x || '').trim(); }).filter(Boolean)
        : (id ? [id] : []);
      const type = String(body.type || 'message');
      const rawEmail = String(body.email || '').trim().toLowerCase();
      if (type === 'alert' && id) {
        try {
          updateRowByKey_(TABS.ALERTS, 'id', id, { status: 'acknowledged', acknowledgedByName: rawEmail || 'Equipo Móvil' });
          invalidateCache_();
        } catch (e) {}
      } else if (type === 'message' && ids.length > 0 && rawEmail) {
        try {
          const myKey = canonicalGmailKey_(rawEmail) || extractCleanEmail_(rawEmail);
          if (myKey) {
            const ss = getSpreadsheet_();
            let syncSheet = ss.getSheetByName(TABS.MOBILE_SYNC);
            if (!syncSheet) {
              syncSheet = ss.insertSheet(TABS.MOBILE_SYNC);
              syncSheet.appendRow(['key', 'valueJson', 'updatedAt']);
            }
            const vals = syncSheet.getDataRange().getValues();
            let rowIdx = -1;
            let readMap = {};
            for (let r = 1; r < vals.length; r++) {
              if (String(vals[r][0] || '').trim() === 'read_messages_map') {
                rowIdx = r + 1;
                try { readMap = JSON.parse(String(vals[r][1] || '{}')) || {}; } catch (pe) { readMap = {}; }
                break;
              }
            }
            const existing = Array.isArray(readMap[myKey]) ? readMap[myKey].slice() : [];
            const seen = {};
            existing.forEach(function (eid) { seen[String(eid)] = true; });
            ids.forEach(function (mid) {
              if (!seen[mid]) {
                existing.push(mid);
                seen[mid] = true;
              }
            });
            readMap[myKey] = existing.length > 180 ? existing.slice(existing.length - 180) : existing;
            const jsonStr = JSON.stringify(readMap);
            const nowIso = new Date().toISOString();
            if (jsonStr.length <= 45000) {
              if (rowIdx > 0) {
                syncSheet.getRange(rowIdx, 2, 1, 2).setValues([[jsonStr, nowIso]]);
              } else {
                syncSheet.appendRow(['read_messages_map', jsonStr, nowIso]);
              }
              SpreadsheetApp.flush();
            }
          }
        } catch (e) {}
      }
      return buildJsonResponse_({ ok: true, id: id, ids: ids, status: 'acknowledged' });
    }
    if (action === 'presence') {
      const rawEmail = String(body.email || '').trim().toLowerCase();
      const st = String(body.status || 'online').trim().toLowerCase();
      const map = touchUserPresence_(rawEmail, st);
      return buildJsonResponse_({ ok: true, status: st, presenceMap: map });
    }
    if (action === 'sendMessage') {
      const isVoice = String(body.messageType || '').toLowerCase() === 'voice' && Boolean(body.audioUrl);
      const audioUrl = isVoice ? saveVoiceAudioChunked_(body.audioUrl) : '';
      const durationSec = isVoice ? Math.max(1, Math.min(300, Math.round(Number(body.durationSec) || 1))) : 0;
      const text = String(body.body || '').trim().slice(0, 2000) || (isVoice ? ('Nota de voz (' + durationSec + ' s)') : '');
      if (!text && !audioUrl) return buildJsonResponse_({ ok: false, error: 'Escribe un mensaje o graba una nota de voz antes de enviar.' });
      const channelId = String(body.channelId || 'general').trim().slice(0, 80) || 'general';
      const patientName = String(body.patientName || 'Canal General UTI').trim().slice(0, 120);
      const priority = String(body.priority || 'normal') === 'urgent' ? 'urgent' : 'normal';
      const rawEmail = String(body.email || '').trim().toLowerCase();
      const staffRows = readTabObjects_(TABS.STAFF) || [];
      const matched = staffRows.find(function (u) { return emailsEquivalent_(u.email, rawEmail); });
      if (!matched && !emailsEquivalent_(rawEmail, CONFIG.BOOTSTRAP_ADMIN_EMAIL)) {
        return buildJsonResponse_({ ok: false, error: 'Usuario no autorizado para enviar mensajes.' });
      }
      const senderName = resolveTrueDisplayName_(rawEmail, matched && matched.displayName);
      const msgId = 'msg_mob_' + Date.now();
      const msgObj = {
        id: msgId,
        channelId: channelId,
        patientName: patientName,
        senderEmail: rawEmail,
        senderName: senderName,
        senderRole: String((matched && matched.role) || 'doctor'),
        body: text,
        priority: priority,
        createdAt: new Date().toISOString(),
        messageType: isVoice ? 'voice' : 'text',
        audioUrl: audioUrl,
        durationSec: isVoice ? durationSec : '',
      };
      appendMessageRowSafe_(msgObj);
      try { touchUserPresence_(rawEmail, null); } catch (pe) {}
      invalidateCache_();
      return buildJsonResponse_({ ok: true, id: msgId, message: msgObj });
    }
    return buildJsonResponse_({ ok: false, error: 'Acción no soportada.' });
  } catch (err) {
    return buildJsonResponse_({ ok: false, error: String((err && err.message) || err) });
  }
}

// ============================================================================
// ESTADÍSTICAS MÉDICAS: CATEGORIZACIÓN, HOJA EXCEL/SHEETS CON GRÁFICOS 3D E IA
// ============================================================================
function inferDiagnosisCategory_(diagText) {
  const s = String(diagText || '').toLowerCase();
  if (/sepsis|s[eé]ptic|choque s|shock s|bacteriem|infecci|meningitis/.test(s)) return 'Sepsis / Shock';
  if (/postop|post-op|revasculariz|resecci|laparotom|craneotom|cirug|quir[uú]rg/.test(s)) return 'Postoperatorio';
  if (/neonat|prematur|\brn\b/.test(s)) return 'Neonatal / Pediátrico';
  if (/infarto|iam|coronari|cardio|edema agudo|arritm|bloqueo av|fibrilaci|marcapaso|insuficiencia card/.test(s)) return 'Cardiovascular';
  if (/neumon|sdra|asm[aá]t|asma|bronquiolit|broncoesp|insuficiencia resp|epoc|respirat|pulmon/.test(s)) return 'Respiratorio';
  if (/trauma|politraum|tce|craneo|acv|ictu|hemorragia cereb|epil[eé]pt|convuls|neurol/.test(s)) return 'Trauma / Neurológico';
  if (/cetoacidos|diab[eé]t|renal|ira|erc|di[aá]lis|metab[oó]l|electrol|hep[aá]t|tiroid/.test(s)) return 'Metabólico / Renal';
  return 'Otros';
}

function computeStayHours_(admittedAt, dischargedAt) {
  try {
    const a = admittedAt ? new Date(admittedAt).getTime() : 0;
    const b = dischargedAt ? new Date(dischargedAt).getTime() : Date.now();
    if (!a || isNaN(a) || isNaN(b) || b < a) return 0;
    return (b - a) / 3600000;
  } catch (e) {
    return 0;
  }
}

function syncStatisticsSheet(statsPayload) {
  const user = requireClinicalUser_('estadisticas');
  const p = statsPayload && typeof statsPayload === 'object' ? statsPayload : {};
  const lock = LockService.getScriptLock();
  lock.waitLock(12000);
  try {
    const ss = getSpreadsheet_();
    let sheet = ss.getSheetByName(TABS.STATS);
    if (!sheet) {
      sheet = ss.insertSheet(TABS.STATS);
    }
    // Limpiar contenido y gráficos previos para reconstruir con los filtros activos
    sheet.clearContents();
    try {
      const existingCharts = sheet.getCharts();
      for (let i = 0; i < existingCharts.length; i++) {
        sheet.removeChart(existingCharts[i]);
      }
    } catch (e) {}

    const rows = [];
    rows.push(['ESTADÍSTICAS MÉDICAS DE LA UNIDAD DE TERAPIA INTENSIVA (HCE)', '', '', '', '']);
    rows.push(['Período', String(p.periodLabel || 'Desde el inicio'), 'Tipo de Paciente', String(p.patientTypeLabel || 'Ambos'), 'Actualizado: ' + new Date().toISOString()]);
    rows.push(['', '', '', '', '']);
    rows.push(['INDICADOR PRINCIPAL', 'VALOR', 'UNIDAD / NOTA', '', '']);
    rows.push(['Pacientes ingresados en el período', Number(p.totalAdmissions || 0), 'casos', '', '']);
    rows.push(['Ocupación del período', Number(p.occupancyPct || 0), '% sobre ' + Number(p.totalBeds || 0) + ' camas', '', '']);
    rows.push(['Estadía promedio', Number(p.stayAvgDays || 0), 'días (mín ' + Number(p.stayMinDays || 0) + ' / máx ' + Number(p.stayMaxDays || 0) + ')', '', '']);
    rows.push(['Mortalidad general', Number(p.mortalityGeneralPct || 0), '% (' + Number(p.deathsTotal || 0) + ' fallecidos)', '', '']);
    rows.push(['Mortalidad atribuible (>24h)', Number(p.mortalityAttributablePct || 0), '% (' + Number(p.deathsOver24h || 0) + ' fallecidos >24h)', '', '']);
    rows.push(['SAPS II promedio (Adultos)', p.sapsAvg != null ? p.sapsAvg : '', p.sapsIsEstimated ? 'ESTIMADO por datos faltantes' : 'Exacto', '', '']);
    rows.push(['PRISM III promedio (Pediátricos)', p.prismAvg != null ? p.prismAvg : '', p.prismIsEstimated ? 'ESTIMADO por datos faltantes' : 'Exacto', '', '']);
    rows.push(['', '', '', '', '']);

    const chartSpecs = [];
    function writeBlock(title, col1, col2, items, chartRowOffset) {
      const startRow = rows.length + 1;
      rows.push([title, '', '', '', '']);
      rows.push([col1, col2, '%', 'Fallecidos', 'Mort. %']);
      const dataStart = rows.length + 1;
      const list = Array.isArray(items) && items.length ? items : [{ label: 'Sin datos', count: 0, pct: 0, deaths: 0, mortPct: 0 }];
      list.forEach(function (it) {
        rows.push([
          String(it.label || 'N/A'),
          Number(it.count || 0),
          Number(it.pct || 0),
          Number(it.deaths || 0),
          Number(it.mortPct || 0),
        ]);
      });
      const dataEnd = rows.length;
      rows.push(['', '', '', '', '']);
      if (list.length > 0 && list.some(function (x) { return Number(x.count || 0) > 0; })) {
        chartSpecs.push({ title: title, dataStart: dataStart, dataEnd: dataEnd, anchorRow: chartRowOffset });
      }
      return startRow;
    }

    writeBlock('Género', 'Sexo', 'Pacientes', p.bySex, 2);
    writeBlock('Bandas Etarias', 'Rango Etario', 'Pacientes', p.byAgeBand, 18);
    writeBlock('Procedencia', 'Unidad de Origen', 'Pacientes', p.byOrigin, 34);
    writeBlock('Complejidad SAPS II (Adultos)', 'Banda SAPS II', 'Casos', p.bySapsBand, 50);
    writeBlock('Complejidad PRISM III (Pediátricos)', 'Banda PRISM III', 'Casos', p.byPrismBand, 66);
    writeBlock('Destino de Egreso', 'Destino', 'Pacientes', p.byDestination, 82);
    writeBlock('Caracterización por Diagnóstico', 'Categoría Diagnóstica', 'Pacientes', p.byDiagnosisCategory, 98);

    sheet.getRange(1, 1, rows.length, 5).setValues(rows);
    try {
      sheet.getRange(1, 1, 1, 5).setFontWeight('bold').setBackground('#0B2D52').setFontColor('#FFFFFF');
      sheet.getRange(4, 1, 1, 5).setFontWeight('bold').setBackground('#E2E8F0');
      sheet.setFrozenRows(1);
    } catch (e) {}

    // Crear gráficos circulares 3D nativos de Google Sheets (compatibles con exportación .xlsx)
    chartSpecs.forEach(function (spec) {
      try {
        const labelRange = sheet.getRange(spec.dataStart, 1, spec.dataEnd - spec.dataStart + 1, 1);
        const valueRange = sheet.getRange(spec.dataStart, 2, spec.dataEnd - spec.dataStart + 1, 1);
        const chart = sheet.newChart()
          .asPieChart()
          .addRange(labelRange)
          .addRange(valueRange)
          .setOption('title', spec.title)
          .setOption('is3D', true)
          .setOption('legend', { position: 'right' })
          .setOption('width', 480)
          .setOption('height', 290)
          .setPosition(spec.anchorRow, 7, 0, 0)
          .build();
        sheet.insertChart(chart);
      } catch (chartErr) {
        traceLog_('syncStatisticsSheet.chartWarn', { title: spec.title, message: String(chartErr && chartErr.message || chartErr) });
      }
    });

    SpreadsheetApp.flush();
    const ssId = ss.getId();
    const sheetGid = sheet.getSheetId ? sheet.getSheetId() : '';
    const sheetUrl = ss.getUrl() + (sheetGid !== '' ? ('#gid=' + sheetGid) : '');
    const xlsxExportUrl = 'https://docs.google.com/spreadsheets/d/' + ssId + '/export?format=xlsx';
    logAudit_(user.email, 'STATS_SHEET_SYNC', TABS.STATS, 'Hoja Estadisticas actualizada con ' + chartSpecs.length + ' gráficos circulares 3D (' + String(p.periodLabel || '') + ')');
    return {
      ok: true,
      sheetUrl: sheetUrl,
      xlsxExportUrl: xlsxExportUrl,
      chartsCount: chartSpecs.length,
      rowsCount: rows.length,
      updatedAt: new Date().toISOString(),
    };
  } finally {
    lock.releaseLock();
  }
}

function analyzeStatisticsWithAi(statsPayload) {
  requireClinicalUser_('estadisticas');
  const cfg = getNormativaConfig_();
  let endpointUrl = String(cfg.aiEndpointUrl || '').trim();
  if (endpointUrl && endpointUrl.indexOf('/api/normativa/convert-document') !== -1) {
    endpointUrl = endpointUrl.replace('/api/normativa/convert-document', '/api/estadisticas/analyze');
  }
  if (!endpointUrl || !/^https:\/\//i.test(endpointUrl)) {
    throw new Error('Configura la URL HTTPS del servicio IA en Configuración > Normativa o ejecuta el análisis desde la vista previa alojada.');
  }
  const resp = UrlFetchApp.fetch(endpointUrl, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    payload: JSON.stringify({
      stats: statsPayload || {},
      model: cfg.aiModel || 'gemini-helium',
    }),
  });
  const code = resp.getResponseCode();
  const text = resp.getContentText() || '';
  if (code < 200 || code >= 300) {
    throw new Error('Error del servicio IA (HTTP ' + code + '): ' + text.slice(0, 240));
  }
  return JSON.parse(text);
}

function trackUserAccessSession_(user) {
  return touchUserAccessSession_(user, true);
}

function trackUserAccessHeartbeat_(user) {
  return touchUserAccessSession_(user, false);
}

function recordChangeInAccessSession_(actorEmail, action, target, details) {
  try {
    const cleanEmail = String(actorEmail || '').trim().toLowerCase();
    if (!cleanEmail) return;
    const cfg = getAccessSessionConfig_();
    const timeoutSec = cfg.inactivityTimeoutSec;
    const cacheTtl = Math.max(timeoutSec + 60, 120);
    const nowDt = new Date();
    const nowMs = nowDt.getTime();
    const nowIso = nowDt.toISOString();

    const sess = findOrCreateAccessSessionRow_(cleanEmail, cleanEmail.split('@')[0], 'staff', nowDt, timeoutSec, true);
    if (!sess || sess.sessionExpired) return;
    const durSec = Math.max(0, Math.round((nowMs - sess.connectedAtMs) / 1000));
    const durLabel = formatDurationHuman_(durSec);
    const nextCount = Number(sess.changesCount || 0) + 1;

    const cleanAction = String(action || 'CAMBIO').trim();
    const existingTypes = sess.changeTypes ? sess.changeTypes.split(',').map(function (t) { return t.trim(); }).filter(Boolean) : [];
    if (cleanAction && existingTypes.indexOf(cleanAction) === -1) {
      existingTypes.push(cleanAction);
    }
    const nextTypesStr = existingTypes.join(', ').slice(0, 220);

    const entrySnippet = cleanAction + (target ? (': ' + String(target).slice(0, 50)) : '');
    const prevParts = (sess.changesSummary && sess.changesSummary !== 'Conexión inicial al portal')
      ? sess.changesSummary.split(' · ').filter(Boolean)
      : [];
    prevParts.unshift(entrySnippet);
    const nextSummary = prevParts.slice(0, 4).join(' · ').slice(0, 320);

    sess.sheet.getRange(sess.rowNum, 6, 1, 6).setValues([[
      nowIso,
      durSec,
      durLabel,
      nextCount,
      nextTypesStr,
      nextSummary,
    ]]);
    invalidateAdminLogsCache_();
    try {
      const sc = CacheService.getScriptCache();
      sc.put('hce_acc_sess_' + fastHash_(cleanEmail), JSON.stringify({
        id: sess.id,
        rowNum: sess.rowNum,
        connectedAtIso: sess.connectedAtIso,
        connectedAtMs: sess.connectedAtMs,
        lastSeenMs: nowMs,
        lastSheetSyncMs: nowMs,
        lastCachePutMs: nowMs,
        sessionStatus: 'active',
      }), cacheTtl);
    } catch (e) {}
  } catch (e) {}
}

function logAudit_(actorEmail, action, target, details) {
  const nowIso = new Date().toISOString();
  const auditId = 'aud_' + Date.now();
  const cleanAction = String(action || '').slice(0, 80);
  const cleanTarget = String(target || '').slice(0, 160);
  const cleanDetails = String(details || '').slice(0, 400);
  const cleanActor = String(actorEmail || '');
  try {
    const sheet = getSpreadsheet_().getSheetByName(TABS.AUDIT);
    if (!sheet) return;
    sheet.appendRow([
      auditId,
      cleanAction,
      cleanTarget,
      cleanDetails,
      cleanActor,
      nowIso,
    ]);
  } catch (e) {
    // Registro no bloqueante
  }
  try {
    recordChangeInAccessSession_(cleanActor, cleanAction, cleanTarget, cleanDetails);
  } catch (e2) {}
  try {
    notifyPostgresSheetChange_('audit', TABS.AUDIT, {
      id: auditId,
      action: cleanAction,
      target: cleanTarget,
      details: cleanDetails,
      actorEmail: cleanActor,
      createdAt: nowIso,
    });
  } catch (e3) {}
}

// ============================================================================
// MÓDULO 8: RESPALDO EN TIEMPO REAL A POSTGRESQL
// ============================================================================

function getDefaultPostgresConfig_() {
  return {
    enabled: false,
    connectionMode: 'bridge_http',
    bridgeUrl: '',
    host: '',
    port: 5432,
    database: 'hce_uti_backup',
    schema: 'public',
    user: '',
    sslMode: 'require',
    realtimeOnMutation: true,
  };
}

function normalizePostgresConfigInput_(raw) {
  const def = getDefaultPostgresConfig_();
  const obj = raw && typeof raw === 'object' ? raw : {};
  const portNum = Number(obj.port);
  const sslRaw = String(obj.sslMode || def.sslMode).trim().toLowerCase();
  const validSsl = ['require', 'verify-full', 'prefer', 'disable'].indexOf(sslRaw) !== -1 ? sslRaw : 'require';
  return {
    enabled: toBool_(obj.enabled),
    connectionMode: 'bridge_http',
    bridgeUrl: String(obj.bridgeUrl || '').trim().slice(0, 400),
    host: String(obj.host || '').trim().slice(0, 200),
    port: (!isNaN(portNum) && portNum >= 1 && portNum <= 65535) ? Math.round(portNum) : 5432,
    database: String(obj.database || def.database).trim().slice(0, 120) || def.database,
    schema: String(obj.schema || def.schema).trim().replace(/[^a-zA-Z0-9_]/g, '') || 'public',
    user: String(obj.user || '').trim().slice(0, 120),
    sslMode: validSsl,
    realtimeOnMutation: obj.realtimeOnMutation !== undefined ? toBool_(obj.realtimeOnMutation) : true,
  };
}

function validatePostgresBridgeUrl_(urlInput) {
  const raw = String(urlInput || '').trim();
  if (!raw) return { ok: false, reason: 'Falta la URL HTTPS del puente receptor PostgreSQL.' };
  const m = raw.match(/^(https?):\/\/([^\/:?#]+)(?::(\d+))?(\/[^\s"'<>]*)?$/i);
  if (!m) {
    return { ok: false, reason: 'URL de puente PostgreSQL inválida. Usa formato https://servidor.dominio/api/postgres-backup.' };
  }
  const hostLow = String(m[2] || '').toLowerCase();
  if (
    hostLow === 'localhost' ||
    hostLow === '127.0.0.1' ||
    hostLow === '0.0.0.0' ||
    hostLow === '::1' ||
    hostLow === '169.254.169.254' ||
    hostLow === 'metadata.google.internal' ||
    hostLow.indexOf('169.254.') === 0
  ) {
    return { ok: false, reason: 'Por seguridad no se permiten direcciones locales o de metadatos cloud en la URL del puente.' };
  }
  return { ok: true, url: raw };
}

function getPostgresSchemaTargetKey_(cfg) {
  const c = cfg || {};
  return [
    String(c.bridgeUrl || '').trim(),
    String(c.host || '').trim(),
    String(c.port || 5432),
    String(c.database || 'hce_uti_backup').trim(),
    String(c.schema || 'public').trim(),
  ].join('|');
}

function buildPostgresBootstrapSql_(schemaInput) {
  const schemaName = String(schemaInput || 'public').trim().replace(/[^a-zA-Z0-9_]/g, '') || 'public';
  const qSchema = '"' + schemaName + '"';

  const domainTables = [
    {
      tabName: 'hce_config_encrypted',
      pgTable: 'hce_config',
      columns: [
        'key VARCHAR(120) PRIMARY KEY',
        'value TEXT',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.STAFF,
      pgTable: 'hce_staff_users',
      columns: [
        'email VARCHAR(160) PRIMARY KEY',
        'display_name VARCHAR(160)',
        'role VARCHAR(80)',
        'specialty VARCHAR(120)',
        'phone VARCHAR(60)',
        'can_access_clinical_history BOOLEAN DEFAULT FALSE',
        'can_edit_medical_orders BOOLEAN DEFAULT FALSE',
        'can_edit_nursing_flowsheet BOOLEAN DEFAULT FALSE',
        'can_broadcast_urgent_alerts BOOLEAN DEFAULT FALSE',
        'can_manage_calendar_shifts BOOLEAN DEFAULT FALSE',
        'auth_source VARCHAR(160)',
        'updated_at TIMESTAMPTZ',
        'custom_allowed_sections TEXT',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.BEDS,
      pgTable: 'hce_icu_beds',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'bed_number VARCHAR(32)',
        'code VARCHAR(32) UNIQUE NOT NULL',
        'area VARCHAR(80)',
        'status VARCHAR(40)',
        'patient_id VARCHAR(64)',
        'patient_name VARCHAR(160)',
        'severity VARCHAR(40)',
        'ventilated BOOLEAN DEFAULT FALSE',
        'isolation BOOLEAN DEFAULT FALSE',
        'attending_doctor VARCHAR(200)',
        'assigned_nurse VARCHAR(160)',
        'updated_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.PATIENTS,
      pgTable: 'hce_patients',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'bed_id VARCHAR(32)',
        'full_name VARCHAR(160) NOT NULL',
        'document_id VARCHAR(64)',
        'history_number VARCHAR(64)',
        'birth_date DATE',
        'age INTEGER DEFAULT 0',
        'age_months INTEGER',
        'age_days INTEGER',
        'is_preterm BOOLEAN',
        'gestational_weeks NUMERIC(4,1)',
        'age_group VARCHAR(40)',
        'age_group_manual BOOLEAN DEFAULT FALSE',
        'sex VARCHAR(12)',
        'blood_type VARCHAR(16)',
        'admission_diagnosis TEXT',
        'diagnosis_category VARCHAR(80)',
        'severity VARCHAR(40)',
        'care_level VARCHAR(48)',
        'apache_score INTEGER',
        'sofa_score INTEGER',
        'saps_ii_score INTEGER',
        'prism_iii_score INTEGER',
        'ventilated BOOLEAN DEFAULT FALSE',
        'vasoactives BOOLEAN DEFAULT FALSE',
        'isolation BOOLEAN DEFAULT FALSE',
        'isolation_type VARCHAR(48)',
        'origin_unit VARCHAR(64)',
        'allergies TEXT',
        'informed_consent BOOLEAN',
        'authorized_companion VARCHAR(160)',
        'companion_phone VARCHAR(48)',
        'attending_doctor VARCHAR(200)',
        'treating_doctors_json JSONB DEFAULT \'[]\'::jsonb',
        'status VARCHAR(40)',
        'admitted_at TIMESTAMPTZ',
        'discharge_destination VARCHAR(64)',
        'discharged_at TIMESTAMPTZ',
        'referral_entity VARCHAR(200)',
        'discharge_outcome VARCHAR(64)',
        'death_cause TEXT',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.FLOWSHEETS,
      pgTable: 'hce_flowsheets',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'patient_id VARCHAR(64) NOT NULL',
        'hr NUMERIC(6,2)',
        'sbp NUMERIC(6,2)',
        'dbp NUMERIC(6,2)',
        'map NUMERIC(6,2)',
        'spo2 NUMERIC(5,2)',
        'rr NUMERIC(5,2)',
        'temp NUMERIC(4,2)',
        'fio2 NUMERIC(5,2)',
        'peep NUMERIC(5,2)',
        'urine_output_ml NUMERIC(10,2)',
        'fluid_balance_ml NUMERIC(10,2)',
        'lactate NUMERIC(6,2)',
        'ph NUMERIC(4,2)',
        'vasopressors TEXT',
        'nursing_note TEXT',
        'recorded_by_name VARCHAR(160)',
        'created_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.RECORDS,
      pgTable: 'hce_medical_records',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'patient_id VARCHAR(64) NOT NULL',
        'entry_type VARCHAR(60)',
        'title VARCHAR(200)',
        'subjective TEXT',
        'objective TEXT',
        'assessment TEXT',
        'plan TEXT',
        'author_name VARCHAR(160)',
        'author_role VARCHAR(80)',
        'created_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.MESSAGES,
      pgTable: 'hce_case_messages',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'channel_id VARCHAR(80) NOT NULL',
        'patient_name VARCHAR(160)',
        'sender_email VARCHAR(160)',
        'sender_name VARCHAR(160)',
        'sender_role VARCHAR(80)',
        'body TEXT',
        'priority VARCHAR(32)',
        'created_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.ALERTS,
      pgTable: 'hce_urgent_alerts',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'alert_type VARCHAR(120)',
        'bed_code VARCHAR(32)',
        'patient_name VARCHAR(160)',
        'message TEXT',
        'severity VARCHAR(32)',
        'status VARCHAR(32)',
        'created_by_name VARCHAR(160)',
        'acknowledged_by_name VARCHAR(160)',
        'created_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.TELEMETRY,
      pgTable: 'hce_telemetry_state',
      columns: [
        'bed_code VARCHAR(32) PRIMARY KEY',
        'hr NUMERIC(6,2)',
        'sbp NUMERIC(6,2)',
        'dbp NUMERIC(6,2)',
        'map NUMERIC(6,2)',
        'spo2 NUMERIC(5,2)',
        'rr NUMERIC(5,2)',
        'temp NUMERIC(4,2)',
        'fio2 NUMERIC(5,2)',
        'peep NUMERIC(5,2)',
        'rhythm VARCHAR(80)',
        'updated_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.INTERNAL_PHONES,
      pgTable: 'hce_internal_directory',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'area VARCHAR(160)',
        'extension VARCHAR(40)',
        'phone VARCHAR(60)',
        'contact_name VARCHAR(160)',
        'location VARCHAR(160)',
        'notes TEXT',
        'updated_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.FINANCIAL,
      pgTable: 'hce_financial_statements',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'doctor_email VARCHAR(160)',
        'doctor_name VARCHAR(160)',
        'period VARCHAR(32)',
        'concept VARCHAR(240)',
        'patient_ref VARCHAR(200)',
        'bed_code VARCHAR(32)',
        'gross_amount NUMERIC(12,2)',
        'retention_pct NUMERIC(5,2)',
        'retention_amount NUMERIC(12,2)',
        'net_amount NUMERIC(12,2)',
        'currency VARCHAR(16)',
        'status VARCHAR(40)',
        'payment_date VARCHAR(32)',
        'notes TEXT',
        'created_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.AUDIT,
      pgTable: 'hce_audit_logs',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'action VARCHAR(80)',
        'target VARCHAR(240)',
        'details TEXT',
        'actor_email VARCHAR(160)',
        'created_at TIMESTAMPTZ',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.ACCESS_LOG,
      pgTable: 'hce_access_logs',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'user_email VARCHAR(160) NOT NULL',
        'display_name VARCHAR(160)',
        'user_role VARCHAR(80)',
        'connected_at TIMESTAMPTZ',
        'last_seen_at TIMESTAMPTZ',
        'duration_sec INTEGER DEFAULT 0',
        'duration_label VARCHAR(40)',
        'changes_count INTEGER DEFAULT 0',
        'change_types TEXT',
        'changes_summary TEXT',
        'date_ymd DATE',
        "session_status VARCHAR(24) DEFAULT 'active'",
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.NORMATIVA_DOCS,
      pgTable: 'hce_normativa_docs',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'title VARCHAR(200) NOT NULL',
        'category VARCHAR(80)',
        'audience VARCHAR(60)',
        'summary TEXT',
        'keywords TEXT',
        'source_file_name VARCHAR(160)',
        'html_content TEXT',
        'created_by_email VARCHAR(160)',
        'created_by_name VARCHAR(160)',
        'created_at TIMESTAMPTZ',
        "status VARCHAR(24) DEFAULT 'active'",
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
    {
      tabName: TABS.STATS,
      pgTable: 'hce_estadisticas_resumen',
      columns: [
        'id VARCHAR(64) PRIMARY KEY',
        'period_label VARCHAR(120)',
        'patient_type VARCHAR(32)',
        'total_admissions INTEGER DEFAULT 0',
        'occupancy_pct NUMERIC(5,2)',
        'stay_avg_days NUMERIC(6,2)',
        'mortality_general_pct NUMERIC(5,2)',
        'mortality_attributable_pct NUMERIC(5,2)',
        'saps_avg NUMERIC(6,2)',
        'prism_avg NUMERIC(6,2)',
        'summary_json JSONB',
        'synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
      ],
    },
  ];

  const statements = [];
  statements.push('CREATE SCHEMA IF NOT EXISTS ' + qSchema + ';');
  statements.push(
    'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_sheets_realtime_events (\n' +
    '  id BIGSERIAL PRIMARY KEY,\n' +
    '  event_id VARCHAR(80) UNIQUE NOT NULL,\n' +
    '  event_type VARCHAR(40) NOT NULL,\n' +
    '  spreadsheet_id VARCHAR(120) NOT NULL,\n' +
    '  tab_name VARCHAR(80),\n' +
    '  operation VARCHAR(32),\n' +
    '  actor_email VARCHAR(160),\n' +
    '  payload_json JSONB NOT NULL,\n' +
    '  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()\n' +
    ');'
  );
  statements.push(
    'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_sheets_snapshot_rows (\n' +
    '  spreadsheet_id VARCHAR(120) NOT NULL,\n' +
    '  tab_name VARCHAR(80) NOT NULL,\n' +
    '  row_index INTEGER NOT NULL,\n' +
    '  row_data JSONB NOT NULL,\n' +
    '  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),\n' +
    '  PRIMARY KEY (spreadsheet_id, tab_name, row_index)\n' +
    ');'
  );

  domainTables.forEach(function (tbl) {
    statements.push(
      'CREATE TABLE IF NOT EXISTS ' + qSchema + '.' + tbl.pgTable + ' (\n  ' +
      tbl.columns.join(',\n  ') +
      '\n);'
    );
  });

  statements.push('CREATE INDEX IF NOT EXISTS idx_hce_rt_tab_time ON ' + qSchema + '.hce_sheets_realtime_events (tab_name, created_at DESC);');
  statements.push('CREATE INDEX IF NOT EXISTS idx_hce_flowsheets_pat ON ' + qSchema + '.hce_flowsheets (patient_id, created_at DESC);');
  statements.push('CREATE INDEX IF NOT EXISTS idx_hce_records_pat ON ' + qSchema + '.hce_medical_records (patient_id, created_at DESC);');
  statements.push('CREATE INDEX IF NOT EXISTS idx_hce_messages_chan ON ' + qSchema + '.hce_case_messages (channel_id, created_at DESC);');
  statements.push('CREATE INDEX IF NOT EXISTS idx_hce_audit_time ON ' + qSchema + '.hce_audit_logs (created_at DESC);');
  statements.push('CREATE INDEX IF NOT EXISTS idx_hce_access_date ON ' + qSchema + '.hce_access_logs (date_ymd DESC, user_email);');

  const tablesDefinition = [
    { pgTable: 'hce_sheets_realtime_events', tabName: 'EVENT_STREAM' },
    { pgTable: 'hce_sheets_snapshot_rows', tabName: 'FULL_SNAPSHOT' },
  ].concat(domainTables.map(function (t) {
    return { pgTable: t.pgTable, tabName: t.tabName };
  }));

  return {
    schemaName: schemaName,
    tableCount: tablesDefinition.length,
    statements: statements,
    ddlSql: statements.join('\n\n'),
    tablesDefinition: tablesDefinition,
  };
}

function getPostgresConfigInternal_() {
  const sc = CacheService.getScriptCache();
  try {
    const cached = sc.get('hce_pg_cfg_v1');
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  let baseCfg = getDefaultPostgresConfig_();
  let statusObj = {
    lastSyncAt: '',
    lastFullBackupAt: '',
    lastSyncStatus: 'idle',
    lastSyncMessage: 'Sin sincronizaciones ejecutadas aún',
    totalEventsSynced: 0,
    lastBackedUpRows: 0,
    schemaInitialized: false,
    schemaTargetKey: '',
    schemaSentAt: '',
    schemaTablesCount: 15,
  };

  try {
    const cfgMap = readConfigMap_();
    if (cfgMap.POSTGRES_BACKUP_CONFIG_JSON) {
      try { baseCfg = normalizePostgresConfigInput_(JSON.parse(String(cfgMap.POSTGRES_BACKUP_CONFIG_JSON))); } catch (e1) {}
    }
    if (cfgMap.POSTGRES_BACKUP_STATUS_JSON) {
      try { statusObj = Object.assign({}, statusObj, JSON.parse(String(cfgMap.POSTGRES_BACKUP_STATUS_JSON))); } catch (e2) {}
    }
  } catch (e) {}

  const out = Object.assign({}, baseCfg, statusObj);
  try { sc.put('hce_pg_cfg_v1', JSON.stringify(out), 60); } catch (e) {}
  return out;
}

function getPostgresConfigForClient_() {
  const cfg = getPostgresConfigInternal_();
  let hasPassword = false;
  let hasApiToken = false;
  try {
    const props = PropertiesService.getScriptProperties();
    hasPassword = Boolean(props.getProperty('HCE_PG_PASSWORD'));
    hasApiToken = Boolean(props.getProperty('HCE_PG_API_TOKEN'));
  } catch (e) {}
  return Object.assign({}, cfg, {
    hasPassword: hasPassword,
    hasApiToken: hasApiToken,
    mirroredTabsCount: Object.keys(TABS).length,
    sqlTablesCount: 15,
  });
}

function savePostgresStatusSilent_(patch) {
  try {
    const cur = getPostgresConfigInternal_();
    const nextStatus = {
      lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : (cur.lastSyncAt || ''),
      lastFullBackupAt: patch.lastFullBackupAt !== undefined ? patch.lastFullBackupAt : (cur.lastFullBackupAt || ''),
      lastSyncStatus: patch.lastSyncStatus || cur.lastSyncStatus || 'idle',
      lastSyncMessage: String(patch.lastSyncMessage || cur.lastSyncMessage || '').slice(0, 260),
      totalEventsSynced: patch.totalEventsSynced !== undefined ? Number(patch.totalEventsSynced) : Number(cur.totalEventsSynced || 0),
      lastBackedUpRows: patch.lastBackedUpRows !== undefined ? Number(patch.lastBackedUpRows) : Number(cur.lastBackedUpRows || 0),
      schemaInitialized: patch.schemaInitialized !== undefined ? Boolean(patch.schemaInitialized) : Boolean(cur.schemaInitialized),
      schemaTargetKey: patch.schemaTargetKey !== undefined ? String(patch.schemaTargetKey || '') : String(cur.schemaTargetKey || ''),
      schemaSentAt: patch.schemaSentAt !== undefined ? String(patch.schemaSentAt || '') : String(cur.schemaSentAt || ''),
      schemaTablesCount: patch.schemaTablesCount !== undefined ? Number(patch.schemaTablesCount) : Number(cur.schemaTablesCount || 15),
    };
    upsertConfigKey_('POSTGRES_BACKUP_STATUS_JSON', JSON.stringify(nextStatus));
    try { CacheService.getScriptCache().remove('hce_pg_cfg_v1'); } catch (e) {}
  } catch (e) {}
}

function postPayloadToPostgresBridge_(cfg, payloadObj) {
  const urlCheck = validatePostgresBridgeUrl_(cfg.bridgeUrl);
  if (!urlCheck.ok) {
    return { ok: false, code: 0, message: urlCheck.reason };
  }
  const props = PropertiesService.getScriptProperties();
  const apiToken = String(props.getProperty('HCE_PG_API_TOKEN') || '').trim();
  const headers = {
    'Content-Type': 'application/json',
    'X-HCE-Source': 'google-apps-script',
  };
  if (apiToken) {
    headers.Authorization = 'Bearer ' + apiToken;
  }

  try {
    const resp = UrlFetchApp.fetch(urlCheck.url, {
      method: 'post',
      contentType: 'application/json',
      headers: headers,
      payload: JSON.stringify(payloadObj),
      muteHttpExceptions: true,
    });
    const code = resp.getResponseCode();
    const bodyText = String(resp.getContentText() || '').slice(0, 250);
    if (code >= 200 && code < 300) {
      return { ok: true, code: code, message: 'HTTP ' + code + ' OK' };
    }
    return { ok: false, code: code, message: 'HTTP ' + code + (bodyText ? (': ' + bodyText) : '') };
  } catch (err) {
    return { ok: false, code: 0, message: err && err.message ? err.message : String(err) };
  }
}

function ensurePostgresSchemaOnFirstConnection_(cfg, actorEmail, forceSend) {
  const curStatus = getPostgresConfigInternal_();
  const targetKey = getPostgresSchemaTargetKey_(cfg);
  const needsInit = Boolean(forceSend) || !curStatus.schemaInitialized || curStatus.schemaTargetKey !== targetKey;
  if (!needsInit) {
    return {
      ok: true,
      sent: false,
      alreadyInitialized: true,
      schemaName: cfg.schema || 'public',
      tableCount: curStatus.schemaTablesCount || 15,
      message: 'Esquema SQL ya inicializado previamente.',
    };
  }
  if (!cfg.bridgeUrl) {
    return { ok: false, sent: false, alreadyInitialized: false, message: 'Falta la URL HTTPS del receptor PostgreSQL.' };
  }

  const ss = getSpreadsheet_();
  const ddlInfo = buildPostgresBootstrapSql_(cfg.schema);
  const nowIso = new Date().toISOString();
  const payload = {
    eventType: 'schema_init',
    eventId: 'pg_ddl_' + Date.now(),
    timestamp: nowIso,
    isFirstConnection: true,
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    actorEmail: actorEmail || '',
    schemaName: ddlInfo.schemaName,
    tableCount: ddlInfo.tableCount,
    ddlSql: ddlInfo.ddlSql,
    statements: ddlInfo.statements,
    tablesDefinition: ddlInfo.tablesDefinition,
    targetPostgres: {
      host: cfg.host,
      port: cfg.port,
      database: cfg.database,
      schema: cfg.schema,
      user: cfg.user,
      sslMode: cfg.sslMode,
    },
  };

  const res = postPayloadToPostgresBridge_(cfg, payload);
  if (res.ok) {
    savePostgresStatusSilent_({
      lastSyncAt: nowIso,
      lastSyncStatus: 'ok',
      lastSyncMessage: 'Primera conexión: SQL de ' + ddlInfo.tableCount + ' tablas enviado (' + res.message + ')',
      totalEventsSynced: Number(curStatus.totalEventsSynced || 0) + 1,
      schemaInitialized: true,
      schemaTargetKey: targetKey,
      schemaSentAt: nowIso,
      schemaTablesCount: ddlInfo.tableCount,
    });
    logAudit_(actorEmail || 'system', 'POSTGRES_SCHEMA_INIT', cfg.database + '.' + ddlInfo.schemaName, ddlInfo.tableCount + ' tablas SQL enviadas en primera conexión');
    return {
      ok: true,
      sent: true,
      alreadyInitialized: false,
      schemaName: ddlInfo.schemaName,
      tableCount: ddlInfo.tableCount,
      httpMessage: res.message,
      message: 'Código SQL de creación de ' + ddlInfo.tableCount + ' tablas enviado al receptor PostgreSQL (' + res.message + ').',
    };
  }

  savePostgresStatusSilent_({
    lastSyncAt: nowIso,
    lastSyncStatus: 'error',
    lastSyncMessage: 'Error enviando SQL inicial: ' + res.message,
  });
  return {
    ok: false,
    sent: false,
    alreadyInitialized: false,
    schemaName: ddlInfo.schemaName,
    tableCount: ddlInfo.tableCount,
    message: res.message,
  };
}

function getPostgresBootstrapSqlPreview(schemaName) {
  requireAdminUser_();
  const cfg = getPostgresConfigInternal_();
  return buildPostgresBootstrapSql_(schemaName || cfg.schema || 'public');
}

function sendPostgresSchemaSqlNow(draftPayload) {
  const admin = requireAdminUser_();
  const saved = getPostgresConfigInternal_();
  const candidate = draftPayload ? normalizePostgresConfigInput_(draftPayload) : saved;
  if (!candidate.bridgeUrl) {
    throw new Error('Ingresa la URL HTTPS del puente receptor PostgreSQL antes de enviar el SQL.');
  }
  const chk = validatePostgresBridgeUrl_(candidate.bridgeUrl);
  if (!chk.ok) throw new Error(chk.reason);

  if (draftPayload && draftPayload.apiToken && String(draftPayload.apiToken).trim()) {
    try { PropertiesService.getScriptProperties().setProperty('HCE_PG_API_TOKEN', String(draftPayload.apiToken).trim()); } catch (e) {}
  }

  const initRes = ensurePostgresSchemaOnFirstConnection_(candidate, admin.email, true);
  invalidateCache_();
  if (!initRes.ok) {
    throw new Error('No se pudo enviar el código SQL a PostgreSQL: ' + initRes.message);
  }
  return {
    ok: true,
    tableCount: initRes.tableCount,
    schemaName: initRes.schemaName,
    message: initRes.message,
    snapshot: getLiveSnapshotInternal_(admin),
  };
}

function notifyPostgresSheetChange_(operation, tabName, recordData) {
  try {
    const sc = CacheService.getScriptCache();
    if (sc.get('hce_pg_in_flight')) return;
    let cfg = getPostgresConfigInternal_();
    if (!cfg || !cfg.enabled || !cfg.realtimeOnMutation || !cfg.bridgeUrl) return;

    sc.put('hce_pg_in_flight', '1', 5);
    try {
      const ss = getSpreadsheet_();
      const actor = (function () { try { return getActiveEmailLower_(); } catch (e) { return ''; } })();

      const targetKey = getPostgresSchemaTargetKey_(cfg);
      if (!cfg.schemaInitialized || cfg.schemaTargetKey !== targetKey) {
        const schemaBoot = ensurePostgresSchemaOnFirstConnection_(cfg, actor, false);
        if (schemaBoot.ok) {
          cfg = getPostgresConfigInternal_();
        }
      }

      const payload = {
        eventType: 'realtime_sheet_change',
        eventId: 'pg_evt_' + Date.now(),
        timestamp: new Date().toISOString(),
        spreadsheetId: ss.getId(),
        spreadsheetName: ss.getName(),
        actorEmail: actor,
        operation: operation,
        tabName: tabName,
        targetPostgres: {
          host: cfg.host,
          port: cfg.port,
          database: cfg.database,
          schema: cfg.schema,
          user: cfg.user,
          sslMode: cfg.sslMode,
        },
        record: recordData || {},
      };
      const sendRes = postPayloadToPostgresBridge_(cfg, payload);
      if (sendRes.ok) {
        savePostgresStatusSilent_({
          lastSyncAt: payload.timestamp,
          lastSyncStatus: 'ok',
          lastSyncMessage: 'Tiempo real OK (' + tabName + ' · ' + operation + ')',
          totalEventsSynced: Number(cfg.totalEventsSynced || 0) + 1,
        });
      } else {
        savePostgresStatusSilent_({
          lastSyncAt: payload.timestamp,
          lastSyncStatus: 'warn',
          lastSyncMessage: 'Aviso tiempo real (' + tabName + '): ' + sendRes.message,
        });
      }
    } finally {
      try { sc.remove('hce_pg_in_flight'); } catch (e) {}
    }
  } catch (e) {}
}

function updatePostgresBackupConfig(pgPayload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const prev = getPostgresConfigInternal_();
    const clean = normalizePostgresConfigInput_(pgPayload);
    if (clean.enabled && clean.bridgeUrl) {
      const chk = validatePostgresBridgeUrl_(clean.bridgeUrl);
      if (!chk.ok) throw new Error(chk.reason);
    }
    const props = PropertiesService.getScriptProperties();
    if (pgPayload && pgPayload.password !== undefined && String(pgPayload.password).trim() !== '') {
      props.setProperty('HCE_PG_PASSWORD', String(pgPayload.password));
    }
    if (pgPayload && pgPayload.apiToken !== undefined && String(pgPayload.apiToken).trim() !== '') {
      props.setProperty('HCE_PG_API_TOKEN', String(pgPayload.apiToken).trim());
    }
    if (pgPayload && pgPayload.clearPassword) {
      props.deleteProperty('HCE_PG_PASSWORD');
    }
    if (pgPayload && pgPayload.clearApiToken) {
      props.deleteProperty('HCE_PG_API_TOKEN');
    }

    const prevKey = getPostgresSchemaTargetKey_(prev);
    const nextKey = getPostgresSchemaTargetKey_(clean);
    if (prevKey !== nextKey) {
      savePostgresStatusSilent_({
        schemaInitialized: false,
        schemaTargetKey: nextKey,
      });
    }

    upsertConfigKey_('POSTGRES_BACKUP_CONFIG_JSON', JSON.stringify(clean));
    try { CacheService.getScriptCache().remove('hce_pg_cfg_v1'); } catch (e) {}
    logAudit_(admin.email, 'POSTGRES_CONFIG', clean.host || clean.bridgeUrl || 'PostgreSQL', (clean.enabled ? 'ACTIVADO' : 'DESACTIVADO') + ' · DB: ' + clean.database + '.' + clean.schema);

    let firstConnInfo = null;
    if (clean.enabled && clean.bridgeUrl) {
      firstConnInfo = ensurePostgresSchemaOnFirstConnection_(clean, admin.email, false);
    }

    invalidateCache_();
    const snap = getLiveSnapshotInternal_(admin);
    if (firstConnInfo && firstConnInfo.sent && firstConnInfo.ok) {
      snap.postgresSchemaInitMessage = firstConnInfo.message;
    }
    return snap;
  } finally {
    lock.releaseLock();
  }
}

function testPostgresBackupConnection(draftPayload) {
  const admin = requireAdminUser_();
  const saved = getPostgresConfigInternal_();
  const candidate = draftPayload ? normalizePostgresConfigInput_(draftPayload) : saved;
  if (!candidate.bridgeUrl) {
    throw new Error('Ingresa la URL HTTPS del puente receptor PostgreSQL antes de probar la conexión.');
  }
  const chk = validatePostgresBridgeUrl_(candidate.bridgeUrl);
  if (!chk.ok) throw new Error(chk.reason);

  if (draftPayload && draftPayload.apiToken && String(draftPayload.apiToken).trim()) {
    try { PropertiesService.getScriptProperties().setProperty('HCE_PG_API_TOKEN', String(draftPayload.apiToken).trim()); } catch (e) {}
  }

  const ss = getSpreadsheet_();
  const targetKey = getPostgresSchemaTargetKey_(candidate);
  const isFirst = !saved.schemaInitialized || saved.schemaTargetKey !== targetKey;
  const ddlInfo = buildPostgresBootstrapSql_(candidate.schema);

  const res = postPayloadToPostgresBridge_(candidate, {
    eventType: 'health_check',
    timestamp: new Date().toISOString(),
    isFirstConnection: isFirst,
    schemaName: ddlInfo.schemaName,
    ddlSql: isFirst ? ddlInfo.ddlSql : undefined,
    spreadsheetId: ss.getId(),
    spreadsheetName: ss.getName(),
    actorEmail: admin.email,
    targetPostgres: {
      host: candidate.host,
      port: candidate.port,
      database: candidate.database,
      schema: candidate.schema,
      user: candidate.user,
      sslMode: candidate.sslMode,
    },
  });

  if (!res.ok) {
    savePostgresStatusSilent_({
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'error',
      lastSyncMessage: 'Error de prueba: ' + res.message,
    });
    invalidateCache_();
    throw new Error('No se pudo conectar al servidor puente PostgreSQL: ' + res.message);
  }

  let schemaMsg = '';
  if (isFirst) {
    const schemaRes = ensurePostgresSchemaOnFirstConnection_(candidate, admin.email, true);
    if (!schemaRes.ok) {
      invalidateCache_();
      throw new Error('La conexión respondió, pero falló el envío del código SQL de tablas: ' + schemaRes.message);
    }
    schemaMsg = ' Primera conexión: se envió el código SQL para crear ' + schemaRes.tableCount + ' tablas en el esquema "' + schemaRes.schemaName + '".';
  } else {
    savePostgresStatusSilent_({
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'ok',
      lastSyncMessage: 'Conexión verificada (' + res.message + ')',
    });
  }

  invalidateCache_();
  return {
    ok: true,
    firstConnectionSqlSent: isFirst,
    tableCount: ddlInfo.tableCount,
    schemaName: ddlInfo.schemaName,
    message: 'Conexión exitosa con el receptor PostgreSQL (' + res.message + ').' + schemaMsg,
    snapshot: getLiveSnapshotInternal_(admin),
  };
}

function triggerPostgresFullBackup() {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    let cfg = getPostgresConfigInternal_();
    if (!cfg.enabled) {
      throw new Error('El respaldo PostgreSQL está desactivado. Activa la casilla en Configuración y guarda primero.');
    }
    if (!cfg.bridgeUrl) {
      throw new Error('Configura la URL HTTPS del servidor receptor PostgreSQL antes de enviar el respaldo completo.');
    }

    const schemaInitRes = ensurePostgresSchemaOnFirstConnection_(cfg, admin.email, false);
    if (!schemaInitRes.ok) {
      throw new Error('No se pudo inicializar el esquema SQL en PostgreSQL antes del respaldo: ' + schemaInitRes.message);
    }
    if (schemaInitRes.sent) {
      cfg = getPostgresConfigInternal_();
    }

    const ss = getSpreadsheet_();
    const tables = {};
    let totalRows = 0;
    const tabKeys = Object.keys(TABS);
    tabKeys.forEach(function (k) {
      const tabName = TABS[k];
      const rows = readTabObjects_(tabName) || [];
      tables[tabName] = {
        rowCount: rows.length,
        rows: rows,
      };
      totalRows += rows.length;
    });
    const encEnv = readEncryptedConfigEnvelope_();
    if (encEnv) {
      tables['hce_config_encrypted'] = {
        rowCount: 1,
        rows: [{ key: 'HCE_CONFIG_ENCRYPTED', value: JSON.stringify(encEnv) }],
      };
      totalRows += 1;
    }

    const nowIso = new Date().toISOString();
    const payload = {
      eventType: 'full_sheet_backup',
      eventId: 'pg_full_' + Date.now(),
      timestamp: nowIso,
      spreadsheetId: ss.getId(),
      spreadsheetName: ss.getName(),
      actorEmail: admin.email,
      targetPostgres: {
        host: cfg.host,
        port: cfg.port,
        database: cfg.database,
        schema: cfg.schema,
        user: cfg.user,
        sslMode: cfg.sslMode,
      },
      tabCount: tabKeys.length,
      totalRows: totalRows,
      tables: tables,
    };

    const sendRes = postPayloadToPostgresBridge_(cfg, payload);
    if (!sendRes.ok) {
      savePostgresStatusSilent_({
        lastSyncAt: nowIso,
        lastSyncStatus: 'error',
        lastSyncMessage: 'Error respaldo completo: ' + sendRes.message,
      });
      throw new Error('Fallo al enviar respaldo a PostgreSQL: ' + sendRes.message);
    }

    savePostgresStatusSilent_({
      lastSyncAt: nowIso,
      lastFullBackupAt: nowIso,
      lastSyncStatus: 'ok',
      lastSyncMessage: 'Respaldo completo OK (' + tabKeys.length + ' hojas · ' + totalRows + ' registros)',
      totalEventsSynced: Number(cfg.totalEventsSynced || 0) + 1,
      lastBackedUpRows: totalRows,
    });
    logAudit_(admin.email, 'POSTGRES_FULL_BACKUP', cfg.database + '.' + cfg.schema, tabKeys.length + ' hojas · ' + totalRows + ' registros respaldados');
    invalidateCache_();

    return {
      ok: true,
      firstConnectionSqlSent: Boolean(schemaInitRes.sent),
      tabCount: tabKeys.length,
      totalRows: totalRows,
      message: (schemaInitRes.sent ? ('Esquema SQL (' + schemaInitRes.tableCount + ' tablas) enviado + ') : '') +
        'Respaldo completo enviado a PostgreSQL: ' + tabKeys.length + ' hojas y ' + totalRows + ' registros.',
      snapshot: getLiveSnapshotInternal_(admin),
    };
  } finally {
    lock.releaseLock();
  }
}

function fastHash_(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(36) + '_' + (h2 >>> 0).toString(36);
}

function toBool_(v) {
  return v === true || String(v).toLowerCase() === 'true';
}

function randDelta_(maxStep) {
  return Math.round((Math.random() * 2 - 1) * maxStep);
}

function clampNum_(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

// ============================================================================
// SERVICIO REST-LIKE DE SOLO LECTURA: CENTRAL UTI MINDRAY
// ============================================================================

const UTI_REST_SCRIPT_PROP_KEY_ = 'UTI_REST_API_KEY';
const UTI_REST_CONFIG_KEY_ = 'UTI_REST_CONFIG_JSON';
const UTI_REST_STATUS_KEY_ = 'UTI_REST_STATUS_JSON';
const UTI_REST_CACHE_KEY_ = 'hce_uti_rest_cfg_v1';

function validateUtiRestUrl_(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) {
    return { ok: false, url: '', reason: 'Falta la URL HTTPS del servicio REST (Central UTI Mindray).' };
  }
  const m = clean.match(/^https:\/\/(script\.google\.com|script\.googleusercontent\.com)(\/[^\s"'<>#]*)?$/i);
  if (!m) {
    return {
      ok: false,
      url: '',
      reason: 'La URL debe usar HTTPS y apuntar a un despliegue de script.google.com (terminado en /exec).',
    };
  }
  return { ok: true, url: clean, reason: '' };
}

function redactUtiRestSecret_(text, secret) {
  const s = String(text || '');
  const sec = String(secret || '').trim();
  if (!sec || !s) return s;
  return s.split(sec).join('[REDACTED]');
}

function getUtiRestConfigInternal_() {
  const sc = CacheService.getScriptCache();
  try {
    const cached = sc.get(UTI_REST_CACHE_KEY_);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  let baseCfg = {
    enabled: false,
    baseUrl: '',
    cacheTtlSec: 5,
  };
  let statusObj = {
    lastTestAt: '',
    lastTestStatus: 'idle',
    lastTestMessage: 'Sin pruebas de conexión ejecutadas aún.',
    lastTestSummary: null,
  };

  try {
    const cfgMap = readConfigMap_();
    if (cfgMap[UTI_REST_CONFIG_KEY_]) {
      const parsed = JSON.parse(String(cfgMap[UTI_REST_CONFIG_KEY_]));
      if (parsed && typeof parsed === 'object') {
        baseCfg = {
          enabled: toBool_(parsed.enabled),
          baseUrl: String(parsed.baseUrl || '').trim().slice(0, 500),
          cacheTtlSec: clampNum_(Math.round(Number(parsed.cacheTtlSec) || 5), 1, 60),
        };
      }
    }
    if (cfgMap[UTI_REST_STATUS_KEY_]) {
      const parsedSt = JSON.parse(String(cfgMap[UTI_REST_STATUS_KEY_]));
      if (parsedSt && typeof parsedSt === 'object') {
        statusObj = Object.assign({}, statusObj, parsedSt);
      }
    }
  } catch (e) {}

  const out = Object.assign({}, baseCfg, statusObj);
  try { sc.put(UTI_REST_CACHE_KEY_, JSON.stringify(out), 60); } catch (e) {}
  return out;
}

function getUtiRestConfigForClient_() {
  const cfg = getUtiRestConfigInternal_();
  let hasApiKey = false;
  try {
    hasApiKey = Boolean(String(PropertiesService.getScriptProperties().getProperty(UTI_REST_SCRIPT_PROP_KEY_) || '').trim());
  } catch (e) {}
  return {
    enabled: Boolean(cfg.enabled),
    baseUrl: String(cfg.baseUrl || ''),
    cacheTtlSec: clampNum_(Math.round(Number(cfg.cacheTtlSec) || 5), 1, 60),
    hasApiKey: hasApiKey,
    lastTestAt: String(cfg.lastTestAt || ''),
    lastTestStatus: String(cfg.lastTestStatus || 'idle'),
    lastTestMessage: String(cfg.lastTestMessage || ''),
    lastTestSummary: cfg.lastTestSummary || null,
  };
}

function saveUtiRestStatusSilent_(patch) {
  try {
    const cur = getUtiRestConfigInternal_();
    const nextStatus = {
      lastTestAt: patch.lastTestAt !== undefined ? String(patch.lastTestAt || '') : String(cur.lastTestAt || ''),
      lastTestStatus: patch.lastTestStatus ? String(patch.lastTestStatus) : String(cur.lastTestStatus || 'idle'),
      lastTestMessage: String(patch.lastTestMessage !== undefined ? patch.lastTestMessage : (cur.lastTestMessage || '')).slice(0, 320),
      lastTestSummary: patch.lastTestSummary !== undefined ? patch.lastTestSummary : (cur.lastTestSummary || null),
    };
    upsertConfigKey_(UTI_REST_STATUS_KEY_, JSON.stringify(nextStatus));
    try { CacheService.getScriptCache().remove(UTI_REST_CACHE_KEY_); } catch (e) {}
  } catch (e) {}
}

function updateUtiRestConfig(payload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = payload && typeof payload === 'object' ? payload : {};
    const enabled = Boolean(p.enabled);
    const rawUrl = String(p.baseUrl || '').trim().slice(0, 500);
    if (rawUrl) {
      const check = validateUtiRestUrl_(rawUrl);
      if (!check.ok) {
        throw new Error(check.reason);
      }
    } else if (enabled) {
      throw new Error('Ingresa la URL HTTPS del servicio REST antes de activar la integración.');
    }

    const cacheTtlSec = clampNum_(Math.round(Number(p.cacheTtlSec) || 5), 1, 60);
    upsertConfigKey_(UTI_REST_CONFIG_KEY_, JSON.stringify({
      enabled: enabled,
      baseUrl: rawUrl,
      cacheTtlSec: cacheTtlSec,
    }));

    const props = PropertiesService.getScriptProperties();
    if (rawUrl) {
      props.setProperty('UTI_REST_API_URL', rawUrl);
    } else {
      props.deleteProperty('UTI_REST_API_URL');
    }
    try { syncMobilePortalCache_(null); } catch (syncErr) {}

    let keyNote = 'clave sin cambios';
    if (p.clearApiKey === true) {
      props.deleteProperty(UTI_REST_SCRIPT_PROP_KEY_);
      keyNote = 'clave eliminada';
    } else if (p.apiKey !== undefined && String(p.apiKey).trim() !== '') {
      const cleanKey = String(p.apiKey).trim().slice(0, 512);
      props.setProperty(UTI_REST_SCRIPT_PROP_KEY_, cleanKey);
      keyNote = 'clave actualizada en ScriptProperties';
    }

    const safeTarget = rawUrl ? rawUrl.split('?')[0].slice(0, 90) : 'Central UTI Mindray REST';
    logAudit_(
      admin.email,
      'UTI_REST_CONFIG',
      safeTarget,
      (enabled ? 'ACTIVADO' : 'DESACTIVADO') + ' · TTL ' + cacheTtlSec + 's · ' + keyNote
    );
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function invokeUtiRestPost_(baseUrl, apiKey, resource, optionsObj) {
  const urlCheck = validateUtiRestUrl_(baseUrl);
  if (!urlCheck.ok) {
    return { ok: false, code: 400, error: 'INVALID_ENDPOINT_URL', message: urlCheck.reason, data: null };
  }
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    return {
      ok: false,
      code: 503,
      error: 'REST_API_KEY_NOT_CONFIGURED',
      message: 'Falta la clave secreta UTI_REST_API_KEY. Guárdala en Configuración antes de probar.',
      data: null,
    };
  }

  const reqBody = {
    api: 1,
    token: cleanKey,
    resource: String(resource || 'health'),
  };
  if (optionsObj && typeof optionsObj === 'object') {
    const keys = Object.keys(optionsObj);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k !== 'api' && k !== 'token' && k !== 'resource' && optionsObj[k] !== undefined) {
        reqBody[k] = optionsObj[k];
      }
    }
  }

  try {
    const resp = UrlFetchApp.fetch(urlCheck.url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(reqBody),
      followRedirects: true,
      muteHttpExceptions: true,
    });
    const httpCode = resp.getResponseCode();
    const rawText = String(resp.getContentText() || '');
    if (httpCode < 200 || httpCode >= 300) {
      return {
        ok: false,
        code: httpCode || 502,
        error: 'HTTP_ERROR',
        message: 'El servicio respondió con HTTP ' + httpCode + '.',
        data: null,
      };
    }
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (eJson) {
      const looksHtml = /^\s*</.test(rawText);
      return {
        ok: false,
        code: 502,
        error: 'INVALID_JSON_RESPONSE',
        message: looksHtml
          ? 'El servicio devolvió HTML en lugar de JSON. Verifica que la URL termine en /exec y permita acceso al despliegue.'
          : 'El servicio devolvió un JSON inválido.',
        data: null,
      };
    }
    if (!parsed || typeof parsed !== 'object' || parsed.ok !== true || (typeof parsed.code === 'number' && parsed.code >= 400)) {
      const errCode = (parsed && typeof parsed.code === 'number') ? parsed.code : 502;
      const errKey = (parsed && parsed.error) ? String(parsed.error) : 'API_ERROR';
      const errMsg = (parsed && parsed.message)
        ? redactUtiRestSecret_(String(parsed.message), cleanKey)
        : ('Error ' + errCode + ' (' + errKey + ').');
      return {
        ok: false,
        code: errCode,
        error: errKey,
        message: errMsg.slice(0, 260),
        data: null,
      };
    }
    return {
      ok: true,
      code: Number(parsed.code || 200),
      error: '',
      message: 'Conexión exitosa.',
      cached: Boolean(parsed.cached),
      serverTimeIso: String(parsed.serverTimeIso || ''),
      data: parsed.data || null,
    };
  } catch (err) {
    const rawErr = err && err.message ? err.message : String(err);
    return {
      ok: false,
      code: 502,
      error: 'NETWORK_ERROR',
      message: redactUtiRestSecret_(rawErr, cleanKey).slice(0, 260),
      data: null,
    };
  }
}

function testUtiRestConnection(draftPayload) {
  const admin = requireAdminUser_();
  const savedCfg = getUtiRestConfigInternal_();
  const d = draftPayload && typeof draftPayload === 'object' ? draftPayload : {};
  const targetUrl = String(d.baseUrl !== undefined ? d.baseUrl : savedCfg.baseUrl || '').trim();
  const draftKey = (d.apiKey !== undefined && String(d.apiKey).trim() !== '') ? String(d.apiKey).trim() : '';
  const storedKey = String(PropertiesService.getScriptProperties().getProperty(UTI_REST_SCRIPT_PROP_KEY_) || '').trim();
  const effectiveKey = draftKey || storedKey;

  const res = invokeUtiRestPost_(targetUrl, effectiveKey, 'health', { noCache: true });
  const nowIso = new Date().toISOString();
  const rawSummary = (res.ok && res.data && res.data.summary && typeof res.data.summary === 'object')
    ? res.data.summary
    : null;
  let summary = rawSummary ? Object.assign({}, rawSummary) : null;

  let statusMsg = res.message;
  if (res.ok && summary) {
    const serverTotal = Number(summary.totalBeds || 0);
    const serverOcc = Number(summary.occupiedBeds || 0);
    const serverWithVitals = Number(summary.bedsWithVitals || 0);

    // Auditar camas reales para distinguir monitores CON señal vs camas marcadas ocupadas sin señal
    const bedsRes = invokeUtiRestPost_(targetUrl, effectiveKey, 'beds', {
      activeOnly: false,
      occupiedOnly: false,
      includeVitals: true,
      includeClinical: false,
      includeEcgWave: false,
      includeNetwork: false,
      noCache: true,
    });
    if (bedsRes && bedsRes.ok && bedsRes.data) {
      const rawBeds = Array.isArray(bedsRes.data.beds)
        ? bedsRes.data.beds
        : (Array.isArray(bedsRes.data) ? bedsRes.data : []);
      let activeSignalBeds = 0;
      let flaggedOccupiedBeds = 0;
      let staleOrOfflineOccupiedBeds = 0;
      const bedDiagnostics = [];
      for (let i = 0; i < rawBeds.length; i++) {
        const b = rawBeds[i];
        if (!b || typeof b !== 'object') continue;
        const sig = evaluateMonitorSignal_(b, MINDRAY_ONLINE_MAX_AGE_MS_);
        const isFlaggedOcc = b.occupied === true;
        if (isFlaggedOcc) flaggedOccupiedBeds++;
        if (sig.signalActive) {
          activeSignalBeds++;
        } else if (isFlaggedOcc || sig.hasRealVitals) {
          staleOrOfflineOccupiedBeds++;
        }
        if (bedDiagnostics.length < 24) {
          bedDiagnostics.push({
            bed: String(b.bed || b.bedId || b.id || ('#' + (i + 1))).trim().slice(0, 24),
            occupied: isFlaggedOcc,
            isMonitorActive: sig.isMonitorActiveExplicit,
            hasRealVitals: sig.hasRealVitals,
            ageMinutes: sig.ageMinutes,
            signalActive: sig.signalActive,
            reason: sig.reason,
          });
        }
      }
      summary.totalBeds = rawBeds.length || serverTotal;
      summary.serverOccupiedBeds = serverOcc;
      summary.serverBedsWithVitals = serverWithVitals;
      summary.flaggedOccupiedBeds = flaggedOccupiedBeds;
      summary.activeSignalBeds = activeSignalBeds;
      summary.staleOrOfflineOccupiedBeds = staleOrOfflineOccupiedBeds;
      summary.occupiedBeds = activeSignalBeds;
      summary.bedsWithVitals = activeSignalBeds;
      summary.maxAgeMinutes = Math.round(MINDRAY_ONLINE_MAX_AGE_MS_ / 60000);
      summary.mismatchWarning = serverOcc !== activeSignalBeds;
      summary.bedDiagnostics = bedDiagnostics;

      statusMsg = 'Conexión OK · ' + summary.totalBeds + ' camas · ' + activeSignalBeds + ' con señal activa';
      if (serverOcc !== activeSignalBeds) {
        statusMsg += ' (servidor reporta ' + serverOcc + ' ocupadas, ' + staleOrOfflineOccupiedBeds + ' sin señal/antiguas).';
      } else {
        statusMsg += ' (' + serverWithVitals + ' con signos en servidor).';
      }
    } else {
      statusMsg = 'Conexión OK · ' + serverTotal + ' camas (' + serverOcc + ' ocupadas según servidor, ' + serverWithVitals + ' con signos).';
    }
  }
  saveUtiRestStatusSilent_({
    lastTestAt: nowIso,
    lastTestStatus: res.ok ? 'ok' : 'error',
    lastTestMessage: statusMsg,
    lastTestSummary: summary,
  });
  logAudit_(
    admin.email,
    'UTI_REST_TEST',
    targetUrl ? targetUrl.split('?')[0].slice(0, 90) : 'Central UTI Mindray REST',
    (res.ok ? 'OK · ' : ('ERROR ' + res.code + ' (' + res.error + ') · ')) + statusMsg
  );
  invalidateCache_();
  return {
    ok: res.ok,
    code: res.code,
    error: res.error,
    message: statusMsg,
    summary: summary,
    snapshot: getLiveSnapshotInternal_(admin),
  };
}

function fetchUtiRestResource(resource, optionsObj) {
  requireClinicalUser_('clinico');
  const allowed = {
    catalog: 1, health: 1, all: 1, beds: 1, bed: 1,
    vitals: 1, clinical: 1, pending_adt: 1, config: 1,
  };
  const cleanRes = String(resource || '').trim().toLowerCase();
  if (!allowed[cleanRes]) {
    throw new Error('Recurso REST inválido: ' + cleanRes);
  }
  const cfg = getUtiRestConfigInternal_();
  if (!cfg.enabled) {
    throw new Error('El servicio REST Central UTI Mindray está desactivado en Configuración.');
  }
  const apiKey = String(PropertiesService.getScriptProperties().getProperty(UTI_REST_SCRIPT_PROP_KEY_) || '').trim();
  const safeOpts = Object.assign({}, (optionsObj && typeof optionsObj === 'object') ? optionsObj : {}, {
    includeNetwork: false,
  });
  const res = invokeUtiRestPost_(cfg.baseUrl, apiKey, cleanRes, safeOpts);
  if (!res.ok) {
    throw new Error('Error REST (' + res.code + ' ' + res.error + '): ' + res.message);
  }
  return res;
}

// ============================================================================
// CONCILIACIÓN EFICIENTE DE MONITORES MINDRAY EN LÍNEA -> INGRESOS / CAMAS
// ============================================================================

const MINDRAY_ONLINE_MAX_AGE_MS_ = 10 * 60 * 1000;

function ensurePatientBiometricColumns_() {
  try {
    const sheet = getOrRepairSheet_(TABS.PATIENTS);
    if (!sheet || sheet.getLastRow() < 1) return;
    const lastCol = Math.max(1, sheet.getLastColumn());
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
      return String(h || '').trim();
    });
    const required = ['weightKg', 'heightCm', 'broselowZone'];
    const toAdd = required.filter(function (col) { return headers.indexOf(col) === -1; });
    if (toAdd.length > 0) {
      sheet.getRange(1, lastCol + 1, 1, toAdd.length).setValues([toAdd]);
    }
  } catch (e) {}
}

function normalizeMatchText_(raw) {
  let s = String(raw || '').trim().toLowerCase();
  try {
    if (s.normalize) s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  } catch (e) {}
  return s.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeMatchId_(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeSexCode_(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  if (s === 'F' || s === 'FEMALE' || s === 'FEMENINO' || s === 'MUJER' || s === 'W') return 'F';
  if (s === 'M' || s === 'MALE' || s === 'MASCULINO' || s === 'HOMBRE' || s === 'H') return 'M';
  return '';
}

function computeBroselowZone_(weightKg, heightCm, isPediatric) {
  if (!isPediatric) return '';
  const h = Number(heightCm || 0);
  const w = Number(weightKg || 0);
  const zones = [
    { name: 'Gris', minH: 46, maxH: 59, minW: 3, maxW: 5.5 },
    { name: 'Rosa', minH: 59, maxH: 66, minW: 5.5, maxW: 7.5 },
    { name: 'Rojo', minH: 66, maxH: 74, minW: 7.5, maxW: 9.5 },
    { name: 'Morado', minH: 74, maxH: 84, minW: 9.5, maxW: 11.5 },
    { name: 'Amarillo', minH: 84, maxH: 97, minW: 11.5, maxW: 14.5 },
    { name: 'Blanco', minH: 97, maxH: 110, minW: 14.5, maxW: 18.5 },
    { name: 'Azul', minH: 110, maxH: 122, minW: 18.5, maxW: 23.5 },
    { name: 'Naranja', minH: 122, maxH: 135, minW: 23.5, maxW: 29.5 },
    { name: 'Verde', minH: 135, maxH: 146, minW: 29.5, maxW: 36.5 },
  ];
  if (h >= 46 && h <= 146) {
    for (let i = 0; i < zones.length; i++) {
      if (h >= zones[i].minH && h < zones[i].maxH) return zones[i].name;
    }
    return 'Verde';
  }
  if (w >= 2.5 && w <= 36.5) {
    for (let j = 0; j < zones.length; j++) {
      if (w >= zones[j].minW && w < zones[j].maxW) return zones[j].name;
    }
    return 'Verde';
  }
  return '';
}

function parseMonitorAgeFields_(info, clinical, ageCfg) {
  let birthDate = String(info.birthDate || info.dob || clinical.birthDate || '').trim().slice(0, 10);
  if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) birthDate = '';

  let age = info.ageYears !== undefined ? info.ageYears : (info.age !== undefined ? info.age : clinical.age);
  const cleanNumOrEmpty = function (v) {
    if (v === undefined || v === null || String(v).trim() === '') return '';
    const n = Number(v);
    return isNaN(n) ? '' : n;
  };
  let ageMonths = cleanNumOrEmpty(info.ageMonths !== undefined ? info.ageMonths : clinical.ageMonths);
  let ageDays = cleanNumOrEmpty(info.ageDays !== undefined ? info.ageDays : clinical.ageDays);

  if (typeof age === 'string') {
    const rawStr = age.trim().toLowerCase();
    if (!rawStr || rawStr === '--' || rawStr === '-' || rawStr === 'n/a' || rawStr === 'na' || rawStr === '?' || rawStr === 'null') {
      age = '';
    } else if (/^\d+(\.\d+)?$/.test(rawStr)) {
      age = Math.floor(Number(rawStr));
    } else {
      const ym = rawStr.match(/(\d+)\s*(a|y|año|anos|years?)/);
      const mm = rawStr.match(/(\d+)\s*(m|mes|meses|months?)/);
      const dm = rawStr.match(/(\d+)\s*(d|dia|dias|days?)/);
      if (ym || mm || dm) {
        age = ym ? Number(ym[1]) : 0;
        if (mm && ageMonths === '') ageMonths = Number(mm[1]);
        if (dm && ageDays === '') ageDays = Number(dm[1]);
      } else {
        age = '';
      }
    }
  } else if (typeof age === 'number' && !isNaN(age) && isFinite(age)) {
    age = Math.max(0, Math.min(120, Math.floor(age)));
  } else {
    age = '';
  }

  // Algunos monitores envían 0 como marcador cuando no se cargó la edad ni fecha de nacimiento
  if (!birthDate && age === 0 && ageMonths === '' && ageDays === '') {
    age = '';
  }

  const hasAnyAge = Boolean(birthDate || age !== '' || ageMonths !== '' || ageDays !== '');
  if (!hasAnyAge) {
    return {
      hasAge: false,
      birthDate: '',
      age: '',
      ageMonths: '',
      ageDays: '',
      ageGroup: '',
      isPediatric: false,
    };
  }

  const cls = classifyPatientAgeServer_({
    birthDate: birthDate,
    age: age,
    ageMonths: ageMonths,
    ageDays: ageDays,
    admittedAt: new Date().toISOString(),
  }, ageCfg);

  return {
    hasAge: cls.hasAge !== false,
    birthDate: birthDate,
    age: cls.age,
    ageMonths: cls.ageMonths,
    ageDays: cls.ageDays,
    ageGroup: cls.ageGroup,
    isPediatric: Boolean(cls.isPediatric),
  };
}

function extractNumericParam_(candidates) {
  for (let i = 0; i < candidates.length; i++) {
    const v = candidates[i];
    if (v === undefined || v === null || v === '') continue;
    const n = Number(String(v).replace(',', '.').replace(/[^0-9.\-]/g, ''));
    if (!isNaN(n) && n > 0) return Math.round(n * 10) / 10;
  }
  return '';
}

function parseMonitorTimestampMs_(raw) {
  if (raw === null || raw === undefined || raw === '') return NaN;
  if (typeof raw === 'number' && isFinite(raw)) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const s = String(raw).trim();
  if (!s) return NaN;
  if (/^\d{10,13}$/.test(s)) {
    const num = Number(s);
    return s.length <= 10 ? num * 1000 : num;
  }
  const isoMs = Date.parse(s);
  if (!isNaN(isoMs)) return isoMs;
  const latam = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (latam) {
    return new Date(
      Number(latam[3]),
      Number(latam[2]) - 1,
      Number(latam[1]),
      Number(latam[4] || 0),
      Number(latam[5] || 0),
      Number(latam[6] || 0)
    ).getTime();
  }
  return NaN;
}

function hasRealVitalSignal_(params) {
  if (!params || typeof params !== 'object') return false;
  const keys = Object.keys(params);
  for (let i = 0; i < keys.length; i++) {
    const v = params[keys[i]];
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') {
      if (isFinite(v) && v > 0) return true;
      continue;
    }
    const sv = String(v).trim().toUpperCase();
    if (!sv || sv === '--' || sv === '-' || sv === '---' || sv === 'N/A' || sv === 'NA' || sv === 'NULL' || sv === '?') {
      continue;
    }
    return true;
  }
  return false;
}

function evaluateMonitorSignal_(item, maxAgeMs) {
  const maxMs = (typeof maxAgeMs === 'number' && maxAgeMs > 0) ? maxAgeMs : MINDRAY_ONLINE_MAX_AGE_MS_;
  const lastData = item && item.lastData && typeof item.lastData === 'object' ? item.lastData : {};
  const params = lastData.params && typeof lastData.params === 'object' ? lastData.params : {};
  const lastTs = String(item.lastTimestamp || lastData.timestamp || '').trim();
  const tsMs = parseMonitorTimestampMs_(lastTs);
  const ageMs = !isNaN(tsMs) ? Math.max(0, Date.now() - tsMs) : NaN;
  const ageMinutes = !isNaN(ageMs) ? Math.round(ageMs / 60000) : null;
  const isFresh = !isNaN(ageMs) && ageMs <= maxMs;

  const isMonitorActiveExplicit = (typeof item.isMonitorActive === 'boolean')
    ? item.isMonitorActive
    : (typeof lastData.isMonitorActive === 'boolean' ? lastData.isMonitorActive : null);
  const hasRealVitals = hasRealVitalSignal_(params);

  let signalActive = false;
  let reason = 'sin_senal';
  if (isMonitorActiveExplicit === false) {
    signalActive = false;
    reason = 'monitor_inactivo';
  } else if (isMonitorActiveExplicit === true) {
    if (!isNaN(ageMs) && !isFresh) {
      signalActive = false;
      reason = 'dato_antiguo';
    } else if (!hasRealVitals && item.hasVitals === false) {
      signalActive = false;
      reason = 'sin_signos';
    } else {
      signalActive = true;
      reason = 'en_linea';
    }
  } else {
    // Sin bandera isMonitorActive: exigir signos vitales reales Y marca de tiempo reciente
    if (hasRealVitals && isFresh) {
      signalActive = true;
      reason = 'signos_recientes';
    } else if (hasRealVitals && !isNaN(ageMs)) {
      signalActive = false;
      reason = 'dato_antiguo';
    } else {
      signalActive = false;
      reason = 'sin_signos';
    }
  }

  return {
    signalActive: signalActive,
    reason: reason,
    isMonitorActiveExplicit: isMonitorActiveExplicit,
    hasRealVitals: hasRealVitals,
    lastTimestamp: lastTs,
    ageMinutes: ageMinutes,
    isFresh: isFresh,
  };
}

function extractMonitorPatientRecord_(item, fallbackUnit, ageCfg) {
  if (!item || typeof item !== 'object') return null;
  const info = item.patientInfo && typeof item.patientInfo === 'object' ? item.patientInfo : {};
  const lastData = item.lastData && typeof item.lastData === 'object' ? item.lastData : {};
  const params = lastData.params && typeof lastData.params === 'object' ? lastData.params : {};
  const clinical = item.clinicalSnapshot && typeof item.clinicalSnapshot === 'object' ? item.clinicalSnapshot : {};
  const stats = clinical.stats && typeof clinical.stats === 'object' ? clinical.stats : {};

  const rawBed = String(item.bed || item.bedId || item.id || info.bed || '').trim();
  const bedKey = canonicalBedKeyMobile_(rawBed, fallbackUnit);
  const sig = evaluateMonitorSignal_(item, MINDRAY_ONLINE_MAX_AGE_MS_);
  // Considerar ocupada / en línea ÚNICAMENTE si el monitor está enviando señal activa y reciente
  if (!sig.signalActive) return null;

  const lastTs = sig.lastTimestamp;
  const isMonitorActive = sig.signalActive;
  const hasVitals = sig.hasRealVitals;
  const fullName = String(info.name || info.fullName || clinical.patientName || lastData.patientName || '').trim().slice(0, 120);
  const docId = String(info.mrn || info.documentId || info.id || clinical.mrn || lastData.mrn || '').trim().slice(0, 32);

  const ageInfo = parseMonitorAgeFields_(info, clinical, ageCfg);
  const weightKg = extractNumericParam_([
    info.weightKg, info.weight, info.peso,
    params.WT, params.WEIGHT, params.wt,
    clinical.weightKg, clinical.weight, stats.weightKg,
  ]);
  const heightCm = extractNumericParam_([
    info.heightCm, info.height, info.talla,
    params.HT, params.HEIGHT, params.ht,
    clinical.heightCm, clinical.height, stats.heightCm,
  ]);
  const sex = normalizeSexCode_(info.sex || info.gender || info.sexo || clinical.sex || clinical.gender);
  const rawBroselow = String(info.broselow || info.broselowZone || info.broselowColor || clinical.broselow || clinical.broselowZone || '').trim().slice(0, 48);
  const isPedEffective = ageInfo.isPediatric || Boolean(rawBroselow) || (heightCm !== '' && Number(heightCm) > 45 && Number(heightCm) < 146 && weightKg !== '' && Number(weightKg) < 37);
  const broselowZone = rawBroselow || computeBroselowZone_(weightKg, heightCm, isPedEffective);
  const diagnosis = String(clinical.diagnosis || info.diagnosis || '').trim().slice(0, 300);

  return {
    monitorBedRaw: rawBed,
    bedKey: bedKey,
    fullName: fullName,
    documentId: docId,
    birthDate: ageInfo.birthDate,
    age: ageInfo.age,
    ageMonths: ageInfo.ageMonths,
    ageDays: ageInfo.ageDays,
    ageGroup: isPedEffective ? (ageInfo.ageGroup || 'Pediátrico') : (ageInfo.ageGroup || ''),
    isPediatric: isPedEffective,
    hasAge: ageInfo.hasAge,
    sex: sex,
    weightKg: weightKg,
    heightCm: heightCm,
    broselowZone: broselowZone,
    diagnosis: diagnosis,
    mode: String(item.mode || lastData.modeTag || 'NORMAL').toUpperCase(),
    isMonitorActive: isMonitorActive,
    hasVitals: hasVitals,
    lastTimestamp: lastTs,
    vitalsSummary: {
      HR: params.HR !== undefined ? params.HR : (params.hr !== undefined ? params.hr : null),
      SPO2: params.SPO2 !== undefined ? params.SPO2 : (params.spo2 !== undefined ? params.spo2 : null),
      RR: params.RR !== undefined ? params.RR : (params.rr !== undefined ? params.rr : null),
      TEMP: params.TEMP !== undefined ? params.TEMP : (params.temp !== undefined ? params.temp : null),
      NIBP: params.NIBP !== undefined ? params.NIBP : (params.nibp !== undefined ? params.nibp : null),
    },
  };
}

function compareMonitorAndPatient_(existingPat, monPat) {
  const diffs = [];
  const exName = normalizeMatchText_(existingPat.fullName);
  const mnName = normalizeMatchText_(monPat.fullName);
  const exId = normalizeMatchId_(existingPat.documentId || existingPat.historyNumber);
  const mnId = normalizeMatchId_(monPat.documentId);

  const idExact = Boolean(exId && mnId && exId === mnId);
  const idConflict = Boolean(exId && mnId && exId !== mnId);

  let nameSimilar = false;
  if (exName && mnName) {
    if (exName === mnName) {
      nameSimilar = true;
    } else {
      const exTokens = exName.split(' ').filter(function (t) { return t.length >= 3; });
      const mnTokens = mnName.split(' ').filter(function (t) { return t.length >= 3; });
      if (exTokens.length && mnTokens.length) {
        let shared = 0;
        exTokens.forEach(function (t) { if (mnTokens.indexOf(t) !== -1) shared++; });
        if (shared >= Math.min(2, Math.min(exTokens.length, mnTokens.length))) nameSimilar = true;
      }
    }
  }

  if (monPat.fullName && exName !== mnName) {
    diffs.push({ field: 'Nombre', systemValue: existingPat.fullName || '—', monitorValue: monPat.fullName });
  }
  if (monPat.documentId && exId !== mnId) {
    diffs.push({ field: 'ID / MRN', systemValue: existingPat.documentId || existingPat.historyNumber || '—', monitorValue: monPat.documentId });
  }
  if (monPat.hasAge && String(existingPat.age) !== String(monPat.age)) {
    diffs.push({
      field: 'Edad',
      systemValue: (existingPat.age !== '' && existingPat.age != null ? String(existingPat.age) + ' a' : '—'),
      monitorValue: String(monPat.age) + ' a' + (monPat.ageMonths ? (' ' + monPat.ageMonths + ' m') : ''),
    });
  }
  if (monPat.sex && String(existingPat.sex || '').toUpperCase() !== monPat.sex) {
    diffs.push({ field: 'Género', systemValue: existingPat.sex || '—', monitorValue: monPat.sex });
  }
  if (monPat.weightKg !== '' && Number(existingPat.weightKg || 0) !== Number(monPat.weightKg)) {
    diffs.push({ field: 'Peso (kg)', systemValue: existingPat.weightKg !== '' && existingPat.weightKg != null ? String(existingPat.weightKg) : '—', monitorValue: String(monPat.weightKg) });
  }
  if (monPat.heightCm !== '' && Number(existingPat.heightCm || 0) !== Number(monPat.heightCm)) {
    diffs.push({ field: 'Talla (cm)', systemValue: existingPat.heightCm !== '' && existingPat.heightCm != null ? String(existingPat.heightCm) : '—', monitorValue: String(monPat.heightCm) });
  }
  if (monPat.broselowZone && String(existingPat.broselowZone || '').toLowerCase() !== monPat.broselowZone.toLowerCase()) {
    diffs.push({ field: 'Broselow', systemValue: existingPat.broselowZone || '—', monitorValue: monPat.broselowZone });
  }

  let matchType = 'different_patient';
  if (idConflict) {
    matchType = 'different_patient';
  } else if ((idExact || nameSimilar) && diffs.length === 0) {
    matchType = 'exact_match';
  } else if (idExact || nameSimilar) {
    matchType = 'minor_edit';
  } else if (!monPat.fullName && !monPat.documentId) {
    matchType = 'unknown_identity';
  }

  return { matchType: matchType, idExact: idExact, nameSimilar: nameSimilar, diffs: diffs };
}

function findMatchingActivePatientInOtherBed_(activePatients, targetBedKey, monPat) {
  const mnId = normalizeMatchId_(monPat.documentId);
  const mnName = normalizeMatchText_(monPat.fullName);
  if (!mnId && !mnName) return null;
  for (let i = 0; i < activePatients.length; i++) {
    const p = activePatients[i];
    if (canonicalBedKeyMobile_(p.bedId, '') === targetBedKey) continue;
    const pId = normalizeMatchId_(p.documentId || p.historyNumber);
    const pName = normalizeMatchText_(p.fullName);
    if (mnId && pId && mnId === pId) return p;
    if (mnName && pName && mnName === pName) return p;
  }
  return null;
}

function admitMonitorPatientInternal_(user, bedCode, monPat, auditAction, auditNote) {
  ensurePatientBiometricColumns_();
  const ageCfg = getAgeConfig_();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const patId = 'pat_' + nowMs + '_' + Math.floor(Math.random() * 1000);
  const cls = monPat.hasAge
    ? classifyPatientAgeServer_({
        birthDate: monPat.birthDate || '',
        age: monPat.age,
        ageMonths: monPat.ageMonths !== undefined ? monPat.ageMonths : '',
        ageDays: monPat.ageDays !== undefined ? monPat.ageDays : '',
        ageGroup: monPat.ageGroup || '',
        admittedAt: now,
      }, ageCfg)
    : {
        hasAge: false,
        birthDate: '',
        age: '',
        ageMonths: '',
        ageDays: '',
        isPreterm: false,
        gestationalWeeks: '',
        isPediatric: false,
        ageGroup: '',
      };
  const hasRealAge = Boolean(monPat.hasAge && cls.hasAge !== false);
  const effectivePed = Boolean(monPat.isPediatric || cls.isPediatric);
  // Si el monitor no envía edad, omitir completamente la clasificación etaria (no asumir Neonato ni Adulto)
  const effectiveGroup = hasRealAge ? cls.ageGroup : '';
  const broselow = monPat.broselowZone || computeBroselowZone_(monPat.weightKg, monPat.heightCm, effectivePed);
  const fullName = String(monPat.fullName || ('Paciente Monitor ' + bedCode)).trim().slice(0, 120);
  const docId = String(monPat.documentId || '').trim().slice(0, 32);
  const diag = String(monPat.diagnosis || 'Ingreso sincronizado desde Central Mindray').trim().slice(0, 300);

  const patObj = {
    id: patId,
    bedId: bedCode,
    fullName: fullName,
    documentId: docId,
    historyNumber: docId || patId,
    birthDate: hasRealAge ? (monPat.birthDate || cls.birthDate || '') : '',
    age: hasRealAge ? cls.age : '',
    ageMonths: hasRealAge ? cls.ageMonths : '',
    ageDays: hasRealAge ? cls.ageDays : '',
    isPreterm: hasRealAge ? (cls.isPreterm || false) : '',
    gestationalWeeks: hasRealAge ? (cls.gestationalWeeks || '') : '',
    ageGroup: effectiveGroup,
    ageGroupManual: false,
    sex: monPat.sex === 'F' ? 'F' : (monPat.sex === 'M' ? 'M' : 'M'),
    bloodType: 'O+',
    admissionDiagnosis: diag,
    diagnosisCategory: inferDiagnosisCategory_(diag),
    severity: monPat.mode === 'INESTABLE' ? 'Crítico' : 'Vigilancia',
    careLevel: monPat.mode === 'INESTABLE' ? 'Cuidados Intensivos' : 'Cuidados Intermedios',
    apacheScore: '',
    sofaScore: '',
    sapsIIScore: '',
    prismIIIScore: '',
    ventilated: false,
    vasoactives: false,
    isolation: false,
    isolationType: '',
    originUnit: 'Central Mindray (REST)',
    allergies: 'Por verificar',
    informedConsent: false,
    authorizedCompanion: '',
    companionPhone: '',
    attendingDoctor: user.displayName || 'Por asignar',
    treatingDoctorsJson: '[]',
    status: 'active',
    admittedAt: now,
    dischargeDestination: '',
    dischargedAt: '',
    referralEntity: '',
    dischargeOutcome: '',
    deathCause: '',
    weightKg: monPat.weightKg !== '' ? monPat.weightKg : '',
    heightCm: monPat.heightCm !== '' ? monPat.heightCm : '',
    broselowZone: broselow || '',
  };

  appendObjectByHeaders_(TABS.PATIENTS, patObj, PATIENTS_HEADERS_);
  updateRowByKey_(TABS.BEDS, 'code', bedCode, {
    status: 'occupied',
    patientId: patId,
    patientName: fullName,
    severity: patObj.severity,
    updatedAt: now,
  });
  logAudit_(user.email, auditAction || 'MINDRAY_AUTO_ADMIT', bedCode + ' · ' + fullName, auditNote || 'Ingreso sincronizado desde REST Mindray');
  return patObj;
}

const MINDRAY_AUTO_SYNC_COOLDOWN_SEC_ = 120;
const MINDRAY_AUTO_SYNC_CACHE_KEY_ = 'hce_mindray_autosync_ts_v1';

function scanMindrayMonitorsAndReconcile(options) {
  const user = requireClinicalUser_('ocupacion');
  const opts = options && typeof options === 'object' ? options : {};
  const isAutoOnLoad = opts.isAutoOnLoad === true;
  const autoApply = opts.autoApplyAvailable !== false;

  const restCfg = getUtiRestConfigInternal_();
  if (!restCfg.enabled || !restCfg.baseUrl) {
    if (isAutoOnLoad) {
      return { ok: false, skippedUnconfigured: true, onlineCount: 0, autoAdmitted: [], autoUpdated: [], syncedOk: [], conflicts: [], noSignalOccupied: [], unmapped: [] };
    }
    throw new Error('Configura y activa el Servicio REST Central UTI Mindray en Administración > Configuración.');
  }
  const apiKey = String(PropertiesService.getScriptProperties().getProperty(UTI_REST_SCRIPT_PROP_KEY_) || '').trim();
  if (!apiKey) {
    if (isAutoOnLoad) {
      return { ok: false, skippedUnconfigured: true, onlineCount: 0, autoAdmitted: [], autoUpdated: [], syncedOk: [], conflicts: [], noSignalOccupied: [], unmapped: [] };
    }
    throw new Error('Falta la clave secreta UTI_REST_API_KEY en Administración > Configuración.');
  }

  // Control de enfriamiento en auto-sincronización al abrir la página para evitar saturar el REST remoto
  const scriptCache = CacheService.getScriptCache();
  if (isAutoOnLoad) {
    try {
      const lastAutoTs = scriptCache.get(MINDRAY_AUTO_SYNC_CACHE_KEY_);
      if (lastAutoTs && (Date.now() - Number(lastAutoTs)) < MINDRAY_AUTO_SYNC_COOLDOWN_SEC_ * 1000) {
        return {
          ok: true,
          skippedCooldown: true,
          cooldownSec: MINDRAY_AUTO_SYNC_COOLDOWN_SEC_,
          onlineCount: 0,
          autoAdmitted: [],
          autoUpdated: [],
          syncedOk: [],
          conflicts: [],
          noSignalOccupied: [],
          unmapped: [],
          snapshot: getLiveSnapshotInternal_(user),
        };
      }
      scriptCache.put(MINDRAY_AUTO_SYNC_CACHE_KEY_, String(Date.now()), MINDRAY_AUTO_SYNC_COOLDOWN_SEC_);
    } catch (e) {}
  }

  // Una sola consulta eficiente por lote (respeta TTL de caché de 5 s salvo noCache)
  const restRes = invokeUtiRestPost_(restCfg.baseUrl, apiKey, 'beds', {
    activeOnly: false,
    occupiedOnly: false,
    includeVitals: true,
    includeClinical: true,
    includeEcgWave: false,
    includeNetwork: false,
    noCache: opts.noCache === true,
  });
  if (!restRes.ok) {
    throw new Error('Error consultando REST Mindray (' + restRes.code + ' ' + restRes.error + '): ' + restRes.message);
  }

  const rawBeds = (restRes.data && Array.isArray(restRes.data.beds))
    ? restRes.data.beds
    : (Array.isArray(restRes.data) ? restRes.data : []);

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    ensurePatientBiometricColumns_();
    const ageCfg = getAgeConfig_();
    const branding = getBrandingConfig_();
    const unitCode = inferUnitCodeFromAreaName_(branding && branding.areaName);
    const localBeds = readTabObjects_(TABS.BEDS) || [];
    const allPatients = readTabObjects_(TABS.PATIENTS) || [];
    const activePatients = allPatients.filter(function (p) {
      const st = String(p.status || '').trim().toLowerCase();
      return st === 'active' || st === 'activo';
    });

    const localBedByKey = {};
    localBeds.forEach(function (b) {
      const k = canonicalBedKeyMobile_(b.code || b.bedNumber || b.id, unitCode);
      if (k) localBedByKey[k] = b;
    });
    const activePatById = {};
    const activePatByBedKey = {};
    activePatients.forEach(function (p) {
      activePatById[String(p.id)] = p;
      const bk = canonicalBedKeyMobile_(p.bedId, unitCode);
      if (bk && !activePatByBedKey[bk]) activePatByBedKey[bk] = p;
    });

    const autoAdmitted = [];
    const autoUpdated = [];
    const syncedOk = [];
    const conflicts = [];
    const noSignalOccupied = [];
    const unmapped = [];
    const matchedLocalBedKeys = {};
    let onlineCount = 0;
    let mutated = false;

    for (let i = 0; i < rawBeds.length; i++) {
      const monPat = extractMonitorPatientRecord_(rawBeds[i], unitCode, ageCfg);
      if (!monPat) continue;
      onlineCount++;

      const localBed = monPat.bedKey ? localBedByKey[monPat.bedKey] : null;
      if (!localBed) {
        unmapped.push({ monitorPatient: monPat, reason: 'No existe una cama equivalente en el portal.' });
        continue;
      }
      matchedLocalBedKeys[monPat.bedKey] = true;

      const bedCode = String(localBed.code || localBed.id);
      const bedStatus = String(localBed.status || 'available').toLowerCase();
      const otherBedPat = findMatchingActivePatientInOtherBed_(activePatients, monPat.bedKey, monPat);

      if (bedStatus === 'available') {
        if (otherBedPat) {
          conflicts.push({
            id: 'cf_' + bedCode + '_transfer',
            kind: 'BED_TRANSFER_CONFLICT',
            targetBedCode: bedCode,
            targetBedStatus: bedStatus,
            fromBedCode: otherBedPat.bedId,
            monitorPatient: monPat,
            currentPatient: null,
            otherBedPatient: {
              id: otherBedPat.id,
              bedId: otherBedPat.bedId,
              fullName: otherBedPat.fullName,
              documentId: otherBedPat.documentId || otherBedPat.historyNumber,
              age: otherBedPat.age,
              sex: otherBedPat.sex,
              weightKg: otherBedPat.weightKg || '',
              heightCm: otherBedPat.heightCm || '',
              broselowZone: otherBedPat.broselowZone || '',
            },
            diffs: compareMonitorAndPatient_(otherBedPat, monPat).diffs,
          });
        } else if (autoApply) {
          const admitted = admitMonitorPatientInternal_(
            user, bedCode, monPat, 'MINDRAY_AUTO_ADMIT',
            'Ingreso automático desde monitor en línea (' + (monPat.broselowZone ? ('Broselow ' + monPat.broselowZone) : 'adulto/sin Broselow') + ')'
          );
          activePatients.push(admitted);
          activePatById[admitted.id] = admitted;
          activePatByBedKey[monPat.bedKey] = admitted;
          autoAdmitted.push({ bedCode: bedCode, patientName: admitted.fullName, broselowZone: admitted.broselowZone });
          mutated = true;
        } else {
          conflicts.push({
            id: 'cf_' + bedCode + '_avail',
            kind: 'READY_TO_ADMIT',
            targetBedCode: bedCode,
            targetBedStatus: bedStatus,
            monitorPatient: monPat,
            currentPatient: null,
            diffs: [],
          });
        }
        continue;
      }

      if (bedStatus === 'cleaning') {
        conflicts.push({
          id: 'cf_' + bedCode + '_cleaning',
          kind: 'BED_CLEANING_CONFLICT',
          targetBedCode: bedCode,
          targetBedStatus: bedStatus,
          fromBedCode: otherBedPat ? otherBedPat.bedId : '',
          monitorPatient: monPat,
          currentPatient: null,
          otherBedPatient: otherBedPat ? { id: otherBedPat.id, bedId: otherBedPat.bedId, fullName: otherBedPat.fullName, documentId: otherBedPat.documentId || otherBedPat.historyNumber } : null,
          diffs: [],
        });
        continue;
      }

      // Cama marcada como ocupada
      const curPat = (localBed.patientId && activePatById[String(localBed.patientId)]) || activePatByBedKey[monPat.bedKey] || null;
      if (!curPat) {
        conflicts.push({
          id: 'cf_' + bedCode + '_occ_empty',
          kind: 'BED_OCCUPIED_NO_RECORD',
          targetBedCode: bedCode,
          targetBedStatus: bedStatus,
          monitorPatient: monPat,
          currentPatient: null,
          diffs: [],
        });
        continue;
      }

      const cmp = compareMonitorAndPatient_(curPat, monPat);
      if (cmp.matchType === 'exact_match' && cmp.diffs.length === 0) {
        syncedOk.push({ bedCode: bedCode, patientName: curPat.fullName });
        continue;
      }

      // Enriquecimiento silencioso si el paciente coincide exactamente por ID/nombre y solo faltaban campos biométricos
      const onlyMissingFill = (cmp.idExact || cmp.nameSimilar) && cmp.diffs.every(function (d) { return d.systemValue === '—'; });
      if (onlyMissingFill && !otherBedPat) {
        const patch = {};
        if (monPat.weightKg !== '' && (curPat.weightKg === '' || curPat.weightKg == null)) patch.weightKg = monPat.weightKg;
        if (monPat.heightCm !== '' && (curPat.heightCm === '' || curPat.heightCm == null)) patch.heightCm = monPat.heightCm;
        if (monPat.broselowZone && !curPat.broselowZone) patch.broselowZone = monPat.broselowZone;
        if (!curPat.documentId && monPat.documentId) patch.documentId = monPat.documentId;
        if (Object.keys(patch).length > 0) {
          updateRowByKey_(TABS.PATIENTS, 'id', String(curPat.id), patch);
          mutated = true;
          autoUpdated.push({ bedCode: bedCode, patientName: curPat.fullName, fields: Object.keys(patch) });
          continue;
        }
      }

      conflicts.push({
        id: 'cf_' + bedCode + '_' + cmp.matchType,
        kind: cmp.matchType === 'minor_edit' ? 'PATIENT_EDIT_DISPARITY' : 'OCCUPIED_PATIENT_MISMATCH',
        matchType: cmp.matchType,
        targetBedCode: bedCode,
        targetBedStatus: bedStatus,
        fromBedCode: otherBedPat ? otherBedPat.bedId : '',
        monitorPatient: monPat,
        currentPatient: {
          id: curPat.id,
          bedId: curPat.bedId,
          fullName: curPat.fullName,
          documentId: curPat.documentId || curPat.historyNumber,
          age: curPat.age,
          ageMonths: curPat.ageMonths || '',
          sex: curPat.sex,
          weightKg: curPat.weightKg !== undefined ? curPat.weightKg : '',
          heightCm: curPat.heightCm !== undefined ? curPat.heightCm : '',
          broselowZone: curPat.broselowZone || '',
          ageGroup: curPat.ageGroup || '',
        },
        otherBedPatient: otherBedPat ? {
          id: otherBedPat.id,
          bedId: otherBedPat.bedId,
          fullName: otherBedPat.fullName,
          documentId: otherBedPat.documentId || otherBedPat.historyNumber,
        } : null,
        diffs: cmp.diffs,
      });
    }

    // Pacientes ingresados localmente cuya cama NO reportó señal de monitor:
    // NUNCA se dan de alta automáticamente (posible baño, quirófano, procedimiento externo o deambulación).
    localBeds.forEach(function (lb) {
      const st = String(lb.status || '').toLowerCase();
      if (st !== 'occupied') return;
      const k = canonicalBedKeyMobile_(lb.code || lb.bedNumber || lb.id, unitCode);
      if (k && matchedLocalBedKeys[k]) return;
      const curPat = (lb.patientId && activePatById[String(lb.patientId)]) || (k ? activePatByBedKey[k] : null);
      noSignalOccupied.push({
        bedCode: String(lb.code || lb.id),
        patientName: String((curPat && curPat.fullName) || lb.patientName || 'Paciente ingresado'),
        reason: 'Sin señal temporal de monitor (posible baño, quirófano, procedimiento o deambulación). Se mantiene ingresado.',
      });
    });

    if (mutated) {
      invalidateCache_();
    }

    return {
      ok: true,
      scannedAt: new Date().toISOString(),
      cached: Boolean(restRes.cached),
      isAutoOnLoad: isAutoOnLoad,
      onlineCount: onlineCount,
      autoAdmitted: autoAdmitted,
      autoUpdated: autoUpdated,
      syncedOk: syncedOk,
      conflicts: conflicts,
      noSignalOccupied: noSignalOccupied,
      unmapped: unmapped,
      snapshot: getLiveSnapshotInternal_(user),
    };
  } finally {
    lock.releaseLock();
  }
}

function resolveMindrayAdmissionDecision(decision) {
  const user = requireClinicalUser_('ocupacion');
  assertCanManagePatients_(user);
  const d = decision && typeof decision === 'object' ? decision : {};
  const action = String(d.action || '').trim();
  const targetBedCode = String(d.targetBedCode || '').trim().slice(0, 16);
  const monPat = d.monitorPatient && typeof d.monitorPatient === 'object' ? d.monitorPatient : null;
  if (!targetBedCode || !monPat) {
    throw new Error('Faltan datos de la cama o del paciente del monitor.');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    ensurePatientBiometricColumns_();
    const now = new Date().toISOString();
    const ageCfg = getAgeConfig_();
    const targetBedKey = canonicalBedKeyMobile_(targetBedCode, '');
    const allPatients = readTabObjects_(TABS.PATIENTS) || [];
    let message = '';

    if (action === 'admit_override') {
      // Cerrar cualquier fila activa previa en la cama (ocupada por error)
      allPatients.forEach(function (ep) {
        const st = String(ep.status || '').toLowerCase();
        if ((st === 'active' || st === 'activo') && canonicalBedKeyMobile_(ep.bedId, '') === targetBedKey && ep.id) {
          updateRowByKey_(TABS.PATIENTS, 'id', String(ep.id), {
            status: 'discharged',
            dischargedAt: now,
            dischargeDestination: 'Reemplazado (cama ocupada/limpieza por error)',
          });
        }
      });
      const admitted = admitMonitorPatientInternal_(
        user, targetBedCode, monPat, 'MINDRAY_OVERRIDE_ADMIT',
        'Ingreso autorizado manualmente tras revisión de estado de cama'
      );
      message = 'Paciente ' + admitted.fullName + ' ingresado en ' + targetBedCode + '.';
    } else if (action === 'update_patient') {
      const curId = String(d.currentPatientId || '').trim();
      if (!curId) throw new Error('No se encontró el paciente actual a actualizar.');
      const cls = monPat.hasAge
        ? classifyPatientAgeServer_({
            birthDate: monPat.birthDate || '',
            age: monPat.age,
            ageMonths: monPat.ageMonths !== undefined ? monPat.ageMonths : '',
            ageDays: monPat.ageDays !== undefined ? monPat.ageDays : '',
            ageGroup: monPat.ageGroup || '',
            admittedAt: now,
          }, ageCfg)
        : null;
      const effectivePed = Boolean(monPat.isPediatric || (cls && cls.isPediatric));
      const patch = {};
      if (monPat.fullName) patch.fullName = String(monPat.fullName).slice(0, 120);
      if (monPat.documentId) patch.documentId = String(monPat.documentId).slice(0, 32);
      if (cls && cls.hasAge !== false) {
        patch.age = cls.age;
        patch.ageMonths = cls.ageMonths;
        patch.ageDays = cls.ageDays;
        patch.ageGroup = cls.ageGroup;
      }
      if (monPat.sex) patch.sex = monPat.sex === 'F' ? 'F' : 'M';
      if (monPat.weightKg !== '' && monPat.weightKg != null) patch.weightKg = monPat.weightKg;
      if (monPat.heightCm !== '' && monPat.heightCm != null) patch.heightCm = monPat.heightCm;
      const bro = monPat.broselowZone || computeBroselowZone_(monPat.weightKg, monPat.heightCm, effectivePed);
      if (bro) patch.broselowZone = bro;

      updateRowByKey_(TABS.PATIENTS, 'id', curId, patch);
      if (patch.fullName) {
        updateRowByKey_(TABS.BEDS, 'code', targetBedCode, { patientName: patch.fullName, updatedAt: now });
      }
      logAudit_(user.email, 'MINDRAY_UPDATE_PATIENT', targetBedCode + ' · ' + (patch.fullName || curId), 'Datos actualizados desde monitor REST: ' + Object.keys(patch).join(', '));
      message = 'Datos del paciente actualizados en ' + targetBedCode + '.';
    } else if (action === 'discharge_and_admit') {
      const curId = String(d.currentPatientId || '').trim();
      const validDest = ['Hospitalización', 'Hogar', 'Otra Institución', 'Egreso no notificado'];
      const rawDest = String(d.dischargeDestination || 'Egreso no notificado').trim();
      const dest = validDest.indexOf(rawDest) !== -1 ? rawDest : 'Egreso no notificado';
      if (curId) {
        updateRowByKey_(TABS.PATIENTS, 'id', curId, {
          status: dest === 'Otra Institución' ? 'transferred' : 'discharged',
          dischargeDestination: dest,
          dischargedAt: now,
          dischargeOutcome: 'Vivo',
        });
      }
      allPatients.forEach(function (ep) {
        const st = String(ep.status || '').toLowerCase();
        if ((st === 'active' || st === 'activo') && String(ep.id) !== curId && canonicalBedKeyMobile_(ep.bedId, '') === targetBedKey && ep.id) {
          updateRowByKey_(TABS.PATIENTS, 'id', String(ep.id), {
            status: 'discharged',
            dischargeDestination: dest,
            dischargedAt: now,
            dischargeOutcome: 'Vivo',
          });
        }
      });
      const admitted = admitMonitorPatientInternal_(
        user, targetBedCode, monPat, 'MINDRAY_DISCHARGE_AND_ADMIT',
        'Egreso previo (' + dest + ') + nuevo ingreso desde monitor REST'
      );
      message = 'Egreso registrado (' + dest + ') y ' + admitted.fullName + ' ingresado en ' + targetBedCode + '.';
    } else if (action === 'transfer_bed') {
      const fromBedCode = String(d.fromBedCode || '').trim().slice(0, 16);
      const fromBedKey = canonicalBedKeyMobile_(fromBedCode, '');
      const prevStatus = String(d.previousBedStatus || 'cleaning').toLowerCase() === 'available' ? 'available' : 'cleaning';
      if (!fromBedCode) throw new Error('Indica la cama de origen para realizar el cambio de cama.');
      const movingPat = allPatients.find(function (p) {
        const st = String(p.status || '').toLowerCase();
        return (st === 'active' || st === 'activo') && canonicalBedKeyMobile_(p.bedId, '') === fromBedKey;
      });
      if (!movingPat) throw new Error('No se encontró un paciente activo en la cama de origen ' + fromBedCode + '.');

      // Si la cama destino tenía otro paciente distinto, egresarlo como no notificado
      const curTargetId = String(d.currentPatientId || '').trim();
      if (curTargetId && curTargetId !== String(movingPat.id)) {
        updateRowByKey_(TABS.PATIENTS, 'id', curTargetId, {
          status: 'discharged',
          dischargeDestination: String(d.dischargeDestination || 'Egreso no notificado'),
          dischargedAt: now,
          dischargeOutcome: 'Vivo',
        });
      }

      const patch = { bedId: targetBedCode };
      if (monPat.weightKg !== '' && monPat.weightKg != null) patch.weightKg = monPat.weightKg;
      if (monPat.heightCm !== '' && monPat.heightCm != null) patch.heightCm = monPat.heightCm;
      if (monPat.broselowZone) patch.broselowZone = monPat.broselowZone;
      updateRowByKey_(TABS.PATIENTS, 'id', String(movingPat.id), patch);

      updateRowByKey_(TABS.BEDS, 'code', fromBedCode, {
        status: prevStatus,
        patientId: '',
        patientName: '',
        severity: 'Disponible',
        ventilated: false,
        attendingDoctor: '',
        updatedAt: now,
      });
      updateRowByKey_(TABS.BEDS, 'code', targetBedCode, {
        status: 'occupied',
        patientId: movingPat.id,
        patientName: movingPat.fullName,
        severity: movingPat.severity || 'Vigilancia',
        ventilated: Boolean(movingPat.ventilated),
        isolation: Boolean(movingPat.isolation),
        attendingDoctor: movingPat.attendingDoctor || '',
        updatedAt: now,
      });
      logAudit_(user.email, 'MINDRAY_TRANSFER_BED', fromBedCode + ' → ' + targetBedCode, 'Cambio de cama confirmado para ' + movingPat.fullName + ' (' + fromBedCode + ' -> ' + prevStatus + ')');
      message = movingPat.fullName + ' movido de ' + fromBedCode + ' a ' + targetBedCode + '.';
    } else {
      throw new Error('Acción de conciliación no válida: ' + action);
    }

    invalidateCache_();
    return {
      ok: true,
      message: message,
      snapshot: getLiveSnapshotInternal_(user),
    };
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// CONTROL DE EDICIÓN POR IP DE EQUIPO AUTORIZADO Y PERSONAL DE GUARDIA HOY
// ============================================================================

const EDIT_ACCESS_CONFIG_KEY_ = 'EDIT_ACCESS_CONFIG_JSON';
const EDIT_ACCESS_CACHE_KEY_ = 'hce_edit_access_cfg_v1';

function normalizeIpEntry_(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // IPv4 exacto o CIDR IPv4 (ej. 190.200.10.5 o 190.200.10.0/24)
  const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/);
  if (v4) {
    const octs = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])];
    if (octs.some(function (o) { return isNaN(o) || o < 0 || o > 255; })) return null;
    if (v4[5] !== undefined) {
      const mask = Number(v4[5]);
      if (isNaN(mask) || mask < 0 || mask > 32) return null;
      return octs.join('.') + '/' + mask;
    }
    return octs.join('.');
  }
  // IPv6 básico exacto (sin espacios ni caracteres extraños)
  if (/^[0-9a-fA-F:]{2,45}$/.test(s) && s.indexOf(':') !== -1) {
    return s.toLowerCase();
  }
  return null;
}

function ipv4ToInt_(ipStr) {
  const p = String(ipStr || '').split('.');
  if (p.length !== 4) return null;
  const o = p.map(Number);
  if (o.some(function (x) { return isNaN(x) || x < 0 || x > 255; })) return null;
  return (((o[0] << 24) >>> 0) + ((o[1] << 16) >>> 0) + ((o[2] << 8) >>> 0) + (o[3] >>> 0)) >>> 0;
}

function ipMatchesAllowlist_(candidateIp, allowlist) {
  const cleanIp = normalizeIpEntry_(candidateIp);
  if (!cleanIp || cleanIp.indexOf('/') !== -1) return false;
  const list = Array.isArray(allowlist) ? allowlist : [];
  const candV4 = cleanIp.indexOf(':') === -1 ? ipv4ToInt_(cleanIp) : null;

  for (let i = 0; i < list.length; i++) {
    const entry = normalizeIpEntry_(list[i]);
    if (!entry) continue;
    if (entry === cleanIp) return true;
    if (candV4 !== null && entry.indexOf('/') !== -1) {
      const parts = entry.split('/');
      const netInt = ipv4ToInt_(parts[0]);
      const bits = Number(parts[1]);
      if (netInt === null || isNaN(bits) || bits < 0 || bits > 32) continue;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if (((candV4 & mask) >>> 0) === ((netInt & mask) >>> 0)) return true;
    }
  }
  return false;
}

function getEditAccessConfigInternal_() {
  const sc = CacheService.getScriptCache();
  try {
    const cached = sc.get(EDIT_ACCESS_CACHE_KEY_);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  let cfg = {
    enabled: false,
    allowedIps: [],
    allowOnDutyToday: true,
    allowAdminsAlways: true,
    enforcementMode: 'ui_and_duty',
  };
  try {
    const cfgMap = readConfigMap_();
    if (cfgMap[EDIT_ACCESS_CONFIG_KEY_]) {
      const parsed = JSON.parse(String(cfgMap[EDIT_ACCESS_CONFIG_KEY_]));
      if (parsed && typeof parsed === 'object') {
        const cleanIps = Array.isArray(parsed.allowedIps)
          ? parsed.allowedIps.map(normalizeIpEntry_).filter(Boolean).slice(0, 100)
          : [];
        cfg = {
          enabled: Boolean(parsed.enabled),
          allowedIps: cleanIps,
          allowOnDutyToday: parsed.allowOnDutyToday !== false,
          allowAdminsAlways: parsed.allowAdminsAlways !== false,
          enforcementMode: parsed.enforcementMode === 'strict_duty_or_admin' ? 'strict_duty_or_admin' : 'ui_and_duty',
        };
      }
    }
  } catch (e) {}

  try { sc.put(EDIT_ACCESS_CACHE_KEY_, JSON.stringify(cfg), 60); } catch (e) {}
  return cfg;
}

function getEditAccessConfigForClient_() {
  const cfg = getEditAccessConfigInternal_();
  return {
    enabled: Boolean(cfg.enabled),
    allowedIps: (cfg.allowedIps || []).slice(),
    allowOnDutyToday: Boolean(cfg.allowOnDutyToday),
    allowAdminsAlways: Boolean(cfg.allowAdminsAlways),
    enforcementMode: cfg.enforcementMode,
  };
}

function isUserOnDutyToday_(user, dutyListOpt) {
  if (!user) return false;
  const userEmail = extractCleanEmail_(user.email || '');
  const userNormName = String(user.displayName || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(dr|dra|med|lic|lcda|lcdo)\.?\s+/g, '')
    .trim();
  const list = Array.isArray(dutyListOpt)
    ? dutyListOpt
    : (function () { try { return buildTodayDutyStaffList_(null, null) || []; } catch (e) { return []; } })();

  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (!d || !d.isOnDutyToday) continue;
    const dEmail = extractCleanEmail_(d.email || '');
    if (userEmail && dEmail && emailsEquivalent_(userEmail, dEmail)) return true;
    if (!dEmail && userNormName && d.name) {
      const dName = String(d.name)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\b(dr|dra|med|lic|lcda|lcdo)\.?\s+/g, '')
        .trim();
      if (dName && (dName === userNormName || dName.indexOf(userNormName) !== -1 || userNormName.indexOf(dName) !== -1)) {
        return true;
      }
    }
  }
  return false;
}

function evaluateEditAccess_(user, dutyListOpt) {
  const cfg = getEditAccessConfigInternal_();
  const isAdmin = Boolean(user && (user.isBootstrapAdmin || user.role === 'admin' || userCanAccessSection_(user, 'admin')));
  const onDuty = isUserOnDutyToday_(user, dutyListOpt);

  if (!cfg.enabled) {
    return {
      restricted: false,
      isAdmin: isAdmin,
      isOnDutyToday: onDuty,
      hasIpAllowlist: (cfg.allowedIps || []).length > 0,
      enforcementMode: cfg.enforcementMode,
      canModifyServer: true,
      needsIpCheck: false,
      matchedBy: 'policy_disabled',
      reason: 'Edición habilitada para usuarios con permiso de sección.',
    };
  }
  if (cfg.allowAdminsAlways && isAdmin) {
    return {
      restricted: true,
      isAdmin: true,
      isOnDutyToday: onDuty,
      hasIpAllowlist: (cfg.allowedIps || []).length > 0,
      enforcementMode: cfg.enforcementMode,
      canModifyServer: true,
      needsIpCheck: false,
      matchedBy: 'admin',
      reason: 'Acceso de edición autorizado (Administrador).',
    };
  }
  if (cfg.allowOnDutyToday && onDuty) {
    return {
      restricted: true,
      isAdmin: isAdmin,
      isOnDutyToday: true,
      hasIpAllowlist: (cfg.allowedIps || []).length > 0,
      enforcementMode: cfg.enforcementMode,
      canModifyServer: true,
      needsIpCheck: false,
      matchedBy: 'on_duty',
      reason: 'Acceso de edición autorizado desde cualquier dispositivo (Guardia fija de hoy).',
    };
  }
  const hasIps = (cfg.allowedIps || []).length > 0;
  return {
    restricted: true,
    isAdmin: isAdmin,
    isOnDutyToday: false,
    hasIpAllowlist: hasIps,
    enforcementMode: cfg.enforcementMode,
    canModifyServer: false,
    needsIpCheck: hasIps && cfg.enforcementMode !== 'strict_duty_or_admin',
    matchedBy: 'none',
    reason: hasIps
      ? 'Modo solo lectura: no figuras de guardia hoy. Solo se habilita edición desde una IP autorizada.'
      : 'Modo solo lectura: modificaciones reservadas al personal fijo de guardia hoy o administradores.',
  };
}

function assertCanModifyRecords_(user) {
  const cfg = getEditAccessConfigInternal_();
  if (!cfg.enabled) return;
  const ev = evaluateEditAccess_(user, null);
  if (ev.canModifyServer) return;
  if (cfg.enforcementMode === 'strict_duty_or_admin') {
    throw new Error('Modo solo lectura en servidor: solo el personal fijo de guardia hoy o administradores pueden guardar modificaciones.');
  }
}

function isAdminOrOnDutyToday_(user, dutyListOpt) {
  const isAdmin = Boolean(user && (user.isBootstrapAdmin || user.role === 'admin' || userCanAccessSection_(user, 'admin')));
  if (isAdmin) return true;
  return isUserOnDutyToday_(user, dutyListOpt);
}

function assertCanManagePatients_(user) {
  if (!isAdminOrOnDutyToday_(user, null)) {
    throw new Error('Acceso restringido: solo administradores y personal de guardia hoy pueden registrar ingresos, egresos o eliminar pacientes.');
  }
}

function updateEditAccessConfig(payload) {
  const admin = requireAdminUser_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = payload && typeof payload === 'object' ? payload : {};
    const rawIps = Array.isArray(p.allowedIps)
      ? p.allowedIps
      : String(p.allowedIpsText || '').split(/[\n,;]+/);
    const cleanIps = [];
    const invalidIps = [];
    rawIps.forEach(function (entry) {
      const t = String(entry || '').trim();
      if (!t) return;
      const norm = normalizeIpEntry_(t);
      if (norm) {
        if (cleanIps.indexOf(norm) === -1 && cleanIps.length < 100) cleanIps.push(norm);
      } else {
        invalidIps.push(t);
      }
    });
    if (invalidIps.length > 0) {
      throw new Error('IP o rango CIDR inválido: ' + invalidIps.slice(0, 3).join(', '));
    }

    const nextCfg = {
      enabled: Boolean(p.enabled),
      allowedIps: cleanIps,
      allowOnDutyToday: p.allowOnDutyToday !== false,
      allowAdminsAlways: p.allowAdminsAlways !== false,
      enforcementMode: p.enforcementMode === 'strict_duty_or_admin' ? 'strict_duty_or_admin' : 'ui_and_duty',
    };
    upsertConfigKey_(EDIT_ACCESS_CONFIG_KEY_, JSON.stringify(nextCfg));
    try { CacheService.getScriptCache().remove(EDIT_ACCESS_CACHE_KEY_); } catch (e) {}
    logAudit_(
      admin.email,
      'EDIT_ACCESS_CONFIG',
      nextCfg.enabled ? 'RESTRINGIDO' : 'LIBRE',
      'IPs autorizadas: ' + cleanIps.length + ' · Guardia hoy: ' + (nextCfg.allowOnDutyToday ? 'Sí' : 'No') + ' · Modo: ' + nextCfg.enforcementMode
    );
    invalidateCache_();
    return getLiveSnapshotInternal_(admin);
  } finally {
    lock.releaseLock();
  }
}

function checkEditAccessFromIp(clientIp) {
  const user = resolveCurrentUser_();
  const ev = evaluateEditAccess_(user, null);
  if (ev.canModifyServer) {
    return {
      allowed: true,
      ipMatched: false,
      matchedBy: ev.matchedBy,
      isOnDutyToday: ev.isOnDutyToday,
      reason: ev.reason,
    };
  }
  const cfg = getEditAccessConfigInternal_();
  const cleanIp = normalizeIpEntry_(clientIp);
  const ipOk = Boolean(cleanIp && ipMatchesAllowlist_(cleanIp, cfg.allowedIps));
  if (ipOk && cfg.enforcementMode !== 'strict_duty_or_admin') {
    return {
      allowed: true,
      ipMatched: true,
      matchedBy: 'ip_allowlist',
      isOnDutyToday: false,
      reason: 'Equipo autorizado por IP (' + cleanIp + ').',
    };
  }
  return {
    allowed: false,
    ipMatched: false,
    matchedBy: 'none',
    isOnDutyToday: false,
    reason: ev.reason,
  };
}

