/**
 * Hospital de Clínicas del Este (HCE) - Puente JSON Móvil (Android y iOS PWA)
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE ESTE ARCHIVO ($0/mes):
 * El portal principal (Código.gs) se implementa como "Usuario que accede a la aplicación web"
 * para identificar automáticamente la sesión de Google del médico/enfermera en escritorio.
 * Google bloquea las peticiones fetch() externas (GitHub Pages -> script.google.com) hacia
 * implementaciones configuradas como "Usuario que accede", devolviendo una página HTML de
 * inicio de sesión ("<!DOCTYPE html...") que genera el error "Unexpected token '<'".
 *
 * SOLUCIÓN GRATUITA EN 2 MINUTOS:
 * 1. Abre tu hoja de cálculo "HCE_UTI_Base_Datos" en Google Drive.
 * 2. Haz clic en Extensiones -> Apps Script.
 * 3. Pega este archivo completo (AppMovilPuente.gs) en el editor y guarda.
 *    (Si lo creas como proyecto aparte en script.google.com, pega el ID del Sheet en SPREADSHEET_ID).
 * 4. Haz clic en Implementar -> Nueva implementación -> Aplicación web:
 *      - Ejecutar como: Yo (tu cuenta administradora)
 *      - Quién tiene acceso: Cualquier usuario
 * 5. Copia la URL /exec generada y pégala en Configuración -> Verificación Móvil -> "URL Puente App Móvil".
 *
 * SEGURIDAD RBAC:
 * - Ningún paciente, mensaje ni aprobación se entrega a correos no autorizados en Staff_Users.
 * - La autorización de sesiones ("Sí, soy yo") exige el código secreto de 6 dígitos enviado al médico.
 */

const BRIDGE_CONFIG = {
  // Déjalo vacío '' si creas este script desde Extensiones -> Apps Script dentro de HCE_UTI_Base_Datos.
  // Si lo creas como proyecto separado, pega aquí el ID de la hoja HCE_UTI_Base_Datos.
  SPREADSHEET_ID: '',
  BOOTSTRAP_ADMIN_EMAIL: 'hceumc@gmail.com',
  DEFAULT_TELEMETRY_VIEWER_URL: 'https://script.google.com/macros/s/AKfycbyuvcwYRFo-cV9dqm6VlBkuUo-HO2171qfEJnNOoMTXgKrrythJwz6jRVRNDNPq1Zo5/exec',
};

const BRIDGE_TABS = {
  STAFF: 'Staff_Users',
  BEDS: 'Icu_Beds',
  PATIENTS: 'Patients',
  MESSAGES: 'Case_Messages',
  ALERTS: 'Urgent_Alerts',
  INTERNAL_PHONES: 'Internal_Directory',
  VERIFY_CHALLENGES: 'Verify_Challenges',
  MOBILE_SYNC: 'Mobile_Portal_Sync',
};

function jsonOut_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getBridgeSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const configuredId = String(BRIDGE_CONFIG.SPREADSHEET_ID || '').trim() ||
    String(props.getProperty('HCE_SPREADSHEET_ID') || '').trim() ||
    String(props.getProperty('HCE_OWNER_SPREADSHEET_ID') || '').trim() ||
    String(props.getProperty('HCE_UTI_SPREADSHEET_ID') || '').trim();
  if (configuredId) {
    return SpreadsheetApp.openById(configuredId);
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  try {
    const files = DriveApp.getFilesByName('HCE_UTI_Base_Datos');
    if (files.hasNext()) {
      const f = files.next();
      if (!f.isTrashed()) {
        return SpreadsheetApp.openById(f.getId());
      }
    }
  } catch (e) {}
  throw new Error('Configura SPREADSHEET_ID o crea este script desde Extensiones -> Apps Script dentro de HCE_UTI_Base_Datos.');
}

function readSheetObjects_(ss, tabName) {
  const sheet = ss.getSheetByName(tabName);
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(function (h) { return String(h || '').trim(); });
  const out = [];
  for (let r = 1; r < values.length; r++) {
    const obj = { _rowNumber: r + 1 };
    let hasAny = false;
    for (let c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      const val = values[r][c];
      if (val !== '' && val !== null && val !== undefined) hasAny = true;
      obj[headers[c]] = val instanceof Date ? val.toISOString() : val;
    }
    if (hasAny) out.push(obj);
  }
  return out;
}

function extractEmailBridge_(raw) {
  const txt = String(raw || '').trim().toLowerCase().replace(/[<>"'()]/g, ' ');
  const m = txt.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  return m ? m[0] : '';
}

function canonicalEmailBridge_(email) {
  const clean = extractEmailBridge_(email);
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

function emailsEqualBridge_(a, b) {
  const ca = extractEmailBridge_(a);
  const cb = extractEmailBridge_(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  return canonicalEmailBridge_(ca) === canonicalEmailBridge_(cb);
}

function normalizeNameBridge_(txt) {
  return String(txt || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(dr|dra|med|lic|lcda|lcdo)\.?\s+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeEqualBridge_(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function isEmailPrefixBridge_(nameVal, emailVal) {
  const n = String(nameVal || '').trim().toLowerCase();
  if (!n) return true;
  const em = extractEmailBridge_(emailVal);
  if (!em) return false;
  const prefix = em.split('@')[0];
  const noDots = prefix.replace(/\./g, '');
  return n === em || n === prefix || n.replace(/\./g, '') === noDots;
}

function readMobileSyncMapBridge_(ss) {
  const out = {};
  const meta = {};
  try {
    const rows = readSheetObjects_(ss, BRIDGE_TABS.MOBILE_SYNC);
    rows.forEach(function (r) {
      const k = String(r.key || '').trim();
      if (!k || !r.valueJson) return;
      try {
        out[k] = JSON.parse(String(r.valueJson));
        meta[k] = { updatedAt: String(r.updatedAt || '') };
      } catch (e) {}
    });
  } catch (e) {}
  out.__meta = meta;
  return out;
}

function buildTelemetryBedUrlBridge_(baseUrl, bedCode) {
  const raw = String(baseUrl || BRIDGE_CONFIG.DEFAULT_TELEMETRY_VIEWER_URL || '').trim();
  if (!/^https?:\/\/[^\s"'<>]+$/i.test(raw)) return '';
  const cleanBed = String(bedCode || '').trim();
  const sep = raw.indexOf('?') === -1 ? '?' : '&';
  if (!cleanBed) return raw + sep + 'mode=central';
  return raw + sep + 'mode=visor_por_cama&bed=' + encodeURIComponent(cleanBed);
}

function readUtiRestBridgeSettings_(syncMap) {
  const props = PropertiesService.getScriptProperties();
  const portalMeta = (syncMap && syncMap.portal_meta && typeof syncMap.portal_meta === 'object') ? syncMap.portal_meta : {};
  const propUrl = String(props.getProperty('UTI_REST_API_URL') || props.getProperty('MINDRAY_REST_URL') || '').trim();
  const syncedUrl = String(portalMeta.utiRestUrl || '').trim();
  const url = /^https:\/\/script\.(google|googleusercontent)\.com\//i.test(propUrl)
    ? propUrl
    : (/^https:\/\/script\.(google|googleusercontent)\.com\//i.test(syncedUrl) ? syncedUrl : '');
  const key = String(props.getProperty('UTI_REST_API_KEY') || props.getProperty('REST_API_KEY') || '').trim();
  return { url: url, key: key };
}

function isSignalActiveBridge_(lastData, bedObj) {
  if (lastData && typeof lastData.isMonitorActive === 'boolean') return lastData.isMonitorActive;
  if (bedObj && typeof bedObj.isMonitorActive === 'boolean') return bedObj.isMonitorActive;
  const params = lastData && lastData.params && typeof lastData.params === 'object' ? lastData.params : null;
  if (params && Object.keys(params).length > 0) {
    const ts = lastData.timestamp || (bedObj && bedObj.lastTimestamp) || '';
    const ms = ts ? new Date(ts).getTime() : NaN;
    if (!isNaN(ms) && (Date.now() - ms) <= 15 * 60 * 1000) return true;
  }
  return false;
}

function getReadMsgSetBridge_(syncMap, email) {
  const set = {};
  const clean = canonicalEmailBridge_(email) || extractEmailBridge_(email);
  if (!clean || !syncMap || !syncMap.read_messages_map || typeof syncMap.read_messages_map !== 'object') {
    return set;
  }
  const list = syncMap.read_messages_map[clean];
  if (Array.isArray(list)) {
    for (let i = 0; i < list.length; i++) {
      const id = String(list[i] || '').trim();
      if (id) set[id] = true;
    }
  }
  return set;
}

function markMsgsReadBridge_(ss, email, ids) {
  const clean = canonicalEmailBridge_(email) || extractEmailBridge_(email);
  const cleanIds = (Array.isArray(ids) ? ids : []).map(function (x) { return String(x || '').trim(); }).filter(Boolean);
  if (!clean || !cleanIds.length) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    let sheet = ss.getSheetByName(BRIDGE_TABS.MOBILE_SYNC);
    if (!sheet) {
      sheet = ss.insertSheet(BRIDGE_TABS.MOBILE_SYNC);
      sheet.appendRow(['key', 'valueJson', 'updatedAt']);
    }
    const vals = sheet.getDataRange().getValues();
    let rowIdx = -1;
    let map = {};
    for (let r = 1; r < vals.length; r++) {
      if (String(vals[r][0] || '').trim() === 'read_messages_map') {
        rowIdx = r + 1;
        try { map = JSON.parse(String(vals[r][1] || '{}')) || {}; } catch (e) { map = {}; }
        break;
      }
    }
    const existing = Array.isArray(map[clean]) ? map[clean].slice() : [];
    const seen = {};
    existing.forEach(function (id) { seen[String(id)] = true; });
    cleanIds.forEach(function (id) {
      if (!seen[id]) {
        existing.push(id);
        seen[id] = true;
      }
    });
    map[clean] = existing.length > 180 ? existing.slice(existing.length - 180) : existing;
    const jsonStr = JSON.stringify(map);
    const nowIso = new Date().toISOString();
    if (jsonStr.length <= 45000) {
      if (rowIdx > 0) {
        sheet.getRange(rowIdx, 2, 1, 2).setValues([[jsonStr, nowIso]]);
      } else {
        sheet.appendRow(['read_messages_map', jsonStr, nowIso]);
      }
      SpreadsheetApp.flush();
    }
  } catch (e) {} finally {
    lock.releaseLock();
  }
}

function resolveTrueDisplayNameBridge_(ss, email, rawName, staffRows, patRows, syncMap) {
  const cleanEmail = extractEmailBridge_(email);
  const current = String(rawName || '').trim();
  if (current && !isEmailPrefixBridge_(current, cleanEmail)) {
    return current;
  }
  if (!cleanEmail) return current;
  const canon = canonicalEmailBridge_(cleanEmail);

  const contactsLookup = (syncMap && syncMap.contacts_lookup && typeof syncMap.contacts_lookup === 'object')
    ? syncMap.contacts_lookup
    : {};
  const lookupKeys = Object.keys(contactsLookup);
  for (let i = 0; i < lookupKeys.length; i++) {
    const k = lookupKeys[i];
    if (emailsEqualBridge_(k, cleanEmail)) {
      const candidate = String(contactsLookup[k] || '').trim();
      if (candidate && !isEmailPrefixBridge_(candidate, cleanEmail)) return candidate;
    }
  }

  for (let i = 0; i < (staffRows || []).length; i++) {
    const u = staffRows[i];
    if (emailsEqualBridge_(u.email, cleanEmail)) {
      const dn = String(u.displayName || '').trim();
      if (dn && !isEmailPrefixBridge_(dn, cleanEmail)) return dn;
    }
  }

  for (let i = 0; i < (patRows || []).length; i++) {
    const trStr = String((patRows[i] && patRows[i].treatingDoctorsJson) || '');
    if (!trStr || trStr.toLowerCase().indexOf('@') === -1) continue;
    try {
      const arr = JSON.parse(trStr);
      if (Array.isArray(arr)) {
        for (let j = 0; j < arr.length; j++) {
          const d = arr[j];
          if (d && d.email && emailsEqualBridge_(d.email, cleanEmail) && d.name && !isEmailPrefixBridge_(d.name, cleanEmail)) {
            return String(d.name).trim();
          }
        }
      }
    } catch (e) {}
  }

  // Como AppMovilPuente se ejecuta como "Yo" (cuenta matriz), podemos consultar People / ContactsApp si están activos
  try {
    if (typeof People !== 'undefined' && People.People) {
      if (typeof People.People.searchContacts === 'function') {
        const res = People.People.searchContacts({ query: cleanEmail, readMask: 'names,emailAddresses', pageSize: 5 });
        const results = (res && res.results) || [];
        for (let i = 0; i < results.length; i++) {
          const p = results[i].person;
          const nm = (p && p.names && p.names[0] && p.names[0].displayName) || '';
          if (nm && !isEmailPrefixBridge_(nm, cleanEmail)) return nm;
        }
      }
      if (People.OtherContacts && typeof People.OtherContacts.search === 'function') {
        const oRes = People.OtherContacts.search({ query: cleanEmail, readMask: 'names,emailAddresses', pageSize: 5 });
        const oList = (oRes && oRes.results) || [];
        for (let i = 0; i < oList.length; i++) {
          const p = oList[i].person;
          const nm = (p && p.names && p.names[0] && p.names[0].displayName) || '';
          if (nm && !isEmailPrefixBridge_(nm, cleanEmail)) return nm;
        }
      }
    }
  } catch (e) {}

  try {
    if (typeof ContactsApp !== 'undefined' && typeof ContactsApp.getContactsByEmailAddress === 'function') {
      const cs = ContactsApp.getContactsByEmailAddress(cleanEmail) || [];
      for (let i = 0; i < cs.length; i++) {
        const fn = String(cs[i].getFullName() || '').trim();
        if (fn && !isEmailPrefixBridge_(fn, cleanEmail)) return fn;
      }
    }
  } catch (e) {}

  return current || (canon ? canon.split('@')[0] : cleanEmail.split('@')[0]);
}

function healStaffDisplayNameBridge_(ss, matchedRow, resolvedName) {
  if (!matchedRow || !matchedRow._rowNumber || !resolvedName) return;
  if (isEmailPrefixBridge_(resolvedName, matchedRow.email)) return;
  if (!isEmailPrefixBridge_(matchedRow.displayName, matchedRow.email)) return;
  try {
    const sheet = ss.getSheetByName(BRIDGE_TABS.STAFF);
    if (!sheet || sheet.getLastRow() < 2) return;
    const hdrs = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0].map(function (h) { return String(h || '').trim(); });
    const col = hdrs.indexOf('displayName');
    if (col !== -1) {
      sheet.getRange(matchedRow._rowNumber, col + 1).setValue(resolvedName);
      SpreadsheetApp.flush();
    }
  } catch (e) {}
}

function resolveAuthorizedStaff_(ss, rawIdentifier, optPatRows, optSyncMap) {
  const raw = String(rawIdentifier || '').trim().toLowerCase();
  if (!raw) {
    return { authorized: false, missingEmail: true, email: '', displayName: '', role: '' };
  }
  const bootEmail = String(BRIDGE_CONFIG.BOOTSTRAP_ADMIN_EMAIL || 'hceumc@gmail.com').trim().toLowerCase();
  const bootPrefix = bootEmail.split('@')[0].replace(/\./g, '');
  const rawNoDots = raw.replace(/\./g, '');

  const staffRows = readSheetObjects_(ss, BRIDGE_TABS.STAFF);
  let matched = null;

  if (raw.indexOf('@') !== -1) {
    matched = staffRows.find(function (u) { return emailsEqualBridge_(u.email, raw); }) || null;
  } else {
    const candidates = staffRows.filter(function (u) {
      const em = extractEmailBridge_(u.email);
      if (!em) return false;
      const local = em.split('@')[0].replace(/\./g, '');
      return local === rawNoDots;
    });
    if (candidates.length === 1) {
      matched = candidates[0];
    } else if (candidates.length > 1) {
      const gmailMatch = candidates.find(function (u) { return /@gmail\.com$/i.test(String(u.email || '')); });
      matched = gmailMatch || candidates[0];
    }
  }

  if (matched) {
    const role = String(matched.role || '').trim().toLowerCase();
    const isBoot = emailsEqualBridge_(matched.email, bootEmail);
    const ok = isBoot || Boolean(role && role !== 'pending' && role !== 'unauthorized' && role !== 'none');
    const cleanEmail = extractEmailBridge_(matched.email) || raw;
    const patRows = optPatRows || readSheetObjects_(ss, BRIDGE_TABS.PATIENTS);
    const syncMap = optSyncMap || readMobileSyncMapBridge_(ss);
    const trueName = isBoot
      ? (isEmailPrefixBridge_(matched.displayName, cleanEmail) ? 'Jefatura Medicina Crítica HCE' : String(matched.displayName))
      : resolveTrueDisplayNameBridge_(ss, cleanEmail, matched.displayName, staffRows, patRows, syncMap);
    if (ok) {
      healStaffDisplayNameBridge_(ss, matched, trueName);
    }
    return {
      authorized: ok,
      missingEmail: false,
      email: cleanEmail,
      displayName: trueName,
      role: isBoot ? 'admin' : (role || 'pending'),
    };
  }

  if (emailsEqualBridge_(raw, bootEmail) || rawNoDots === bootPrefix) {
    return {
      authorized: true,
      missingEmail: false,
      email: bootEmail,
      displayName: 'Jefatura Medicina Crítica HCE',
      role: 'admin',
    };
  }

  return {
    authorized: false,
    missingEmail: false,
    email: raw,
    displayName: '',
    role: 'unauthorized',
  };
}

function getPendingApprovalsForEmail_(ss, targetEmail) {
  const rows = readSheetObjects_(ss, BRIDGE_TABS.VERIFY_CHALLENGES);
  const now = Date.now();
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (String(r.status || '').trim().toLowerCase() !== 'pending') continue;
    const expMs = new Date(r.expiresAt || 0).getTime();
    if (!expMs || isNaN(expMs) || expMs <= now) continue;
    if (!emailsEqualBridge_(r.email, targetEmail)) continue;
    out.push({
      challengeId: String(r.challengeId || ''),
      userEmail: String(r.email || '').trim().toLowerCase(),
      deviceInfo: String(r.deviceInfo || 'Computadora de escritorio'),
      networkLabel: String(r.networkLabel || 'Red hospitalaria / externa'),
      status: 'pending',
      createdAt: String(r.createdAt || ''),
      expiresAt: String(r.expiresAt || ''),
      remainingSec: Math.max(0, Math.round((expMs - now) / 1000)),
    });
  }
  out.sort(function (a, b) {
    return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
  });
  return out;
}

function isPatientActiveBridge_(p) {
  const st = String(p.status || '').trim().toLowerCase();
  if (st === 'active' || st === 'activo') return true;
  if (!st && !p.dischargedAt) return true;
  return false;
}

function patientMatchesDoctor_(p, staffEmail, resolvedName, clientDoctorName) {
  const targetEmail = extractEmailBridge_(staffEmail);
  const attRaw = String(p.attendingDoctor || '');
  const attNorm = normalizeNameBridge_(attRaw);
  const trStr = String(p.treatingDoctorsJson || '');

  let parsedDocs = [];
  if (trStr) {
    try {
      const arr = JSON.parse(trStr);
      if (Array.isArray(arr)) parsedDocs = arr;
    } catch (e) {}
  }

  for (let i = 0; i < parsedDocs.length; i++) {
    const d = parsedDocs[i];
    if (d && d.email && targetEmail && emailsEqualBridge_(d.email, targetEmail)) {
      return true;
    }
    const dNameNorm = normalizeNameBridge_(d && d.name);
    if (dNameNorm) {
      if (resolvedName && (dNameNorm.indexOf(resolvedName) !== -1 || resolvedName.indexOf(dNameNorm) !== -1)) return true;
      if (clientDoctorName && (dNameNorm.indexOf(clientDoctorName) !== -1 || clientDoctorName.indexOf(dNameNorm) !== -1)) return true;
    }
  }

  if (targetEmail && trStr.toLowerCase().indexOf(targetEmail) !== -1) return true;
  if (resolvedName && resolvedName.length >= 3) {
    if (attNorm && (attNorm.indexOf(resolvedName) !== -1 || resolvedName.indexOf(attNorm) !== -1)) return true;
  }
  if (clientDoctorName && clientDoctorName.length >= 3) {
    if (attNorm && (attNorm.indexOf(clientDoctorName) !== -1 || clientDoctorName.indexOf(attNorm) !== -1)) return true;
  }
  return false;
}

function buildDutyStaffBridge_(ss, syncMap, staffRows, forceCalendarRefresh) {
  const tz = Session.getScriptTimeZone() || 'America/Caracas';
  const todayYmd = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const shiftMeta = (syncMap && syncMap.__meta && syncMap.__meta.today_shifts) || null;
  const savedUpdatedAt = shiftMeta && shiftMeta.updatedAt ? String(shiftMeta.updatedAt) : '';
  let savedYmd = '';
  let savedAgeMs = Infinity;
  if (savedUpdatedAt) {
    const d = new Date(savedUpdatedAt);
    if (!isNaN(d.getTime())) {
      savedYmd = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
      savedAgeMs = Date.now() - d.getTime();
    }
  }
  const hasFreshCache = !forceCalendarRefresh &&
    syncMap && Array.isArray(syncMap.today_shifts) && syncMap.today_shifts.length > 0 &&
    savedYmd === todayYmd && savedAgeMs >= 0 && savedAgeMs <= 5 * 60 * 1000;

  if (hasFreshCache) {
    return syncMap.today_shifts;
  }
  const out = [];
  const seen = {};
  try {
    const cal = CalendarApp.getDefaultCalendar();
    if (cal) {
      const events = cal.getEventsForDay(new Date()) || [];
      events.forEach(function (ev, idx) {
        const title = String(ev.getTitle() || '').trim();
        if (!title) return;
        const cleanName = title.replace(/^guardia\s*(de|en)?\s*/i, '').replace(/^\([^)]+\)\s*/, '').trim() || title;
        const descEmail = extractEmailBridge_(ev.getDescription() || '');
        const key = descEmail || cleanName.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        const timeRange = ev.isAllDayEvent()
          ? 'Guardia 24h'
          : Utilities.formatDate(ev.getStartTime(), tz, 'HH:mm') + ' - ' + Utilities.formatDate(ev.getEndTime(), tz, 'HH:mm');
        out.push({
          id: 'duty_cal_' + idx,
          name: cleanName,
          role: 'Guardia programada',
          shiftLabel: 'Guardia de hoy',
          timeRange: timeRange,
          email: descEmail,
          phone: '',
          isOnDutyToday: true,
        });
      });
    }
  } catch (e) {}

  if (out.length === 0 && syncMap && Array.isArray(syncMap.today_shifts) && syncMap.today_shifts.length > 0 && savedYmd === todayYmd) {
    return syncMap.today_shifts;
  }

  if (out.length === 0) {
    (staffRows || []).forEach(function (u, idx) {
      const role = String(u.role || '').trim().toLowerCase();
      if (!role || role === 'pending' || role === 'unauthorized' || role === 'none') return;
      const em = extractEmailBridge_(u.email);
      if (!em || seen[em]) return;
      seen[em] = true;
      const nm = resolveTrueDisplayNameBridge_(ss, em, u.displayName, staffRows, [], syncMap);
      out.push({
        id: 'duty_st_' + idx,
        name: nm,
        role: String(u.specialty || u.role || 'Personal Clínico'),
        shiftLabel: 'Personal interno',
        timeRange: 'Disponible',
        email: em,
        phone: String(u.phone || ''),
        isOnDutyToday: false,
      });
    });
  }

  // Guardar copia fresca en Mobile_Portal_Sync cuando se consultó el calendario
  if (out.length > 0 && ss) {
    try {
      const syncSheet = ss.getSheetByName(BRIDGE_TABS.MOBILE_SYNC);
      if (syncSheet) {
        const vals = syncSheet.getDataRange().getValues();
        const nowIso = new Date().toISOString();
        let foundRow = -1;
        for (let r = 1; r < vals.length; r++) {
          if (String(vals[r][0] || '').trim() === 'today_shifts') {
            foundRow = r + 1;
            break;
          }
        }
        const jsonVal = JSON.stringify(out).slice(0, 45000);
        if (foundRow > 0) {
          syncSheet.getRange(foundRow, 2, 1, 2).setValues([[jsonVal, nowIso]]);
        } else {
          syncSheet.appendRow(['today_shifts', jsonVal, nowIso]);
        }
      }
    } catch (ce) {}
  }

  return out;
}

function getPresenceMapBridge_() {
  const sc = CacheService.getScriptCache();
  try {
    const c = sc.get('hce_presence_map_v1');
    if (c) {
      const p = JSON.parse(c);
      if (p && typeof p === 'object') return p;
    }
  } catch (e) {}
  try {
    const raw = PropertiesService.getScriptProperties().getProperty('HCE_PRESENCE_MAP_JSON');
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p === 'object') {
        try { sc.put('hce_presence_map_v1', raw, 1800); } catch (ce) {}
        return p;
      }
    }
  } catch (e) {}
  return {};
}

function touchPresenceBridge_(email, explicitStatus) {
  const cleanEmail = extractEmailBridge_(email);
  if (!cleanEmail) return {};
  const map = getPresenceMapBridge_();
  const prev = map[cleanEmail] && typeof map[cleanEmail] === 'object' ? map[cleanEmail] : {};
  const validExplicit = explicitStatus === 'online' || explicitStatus === 'typing' || explicitStatus === 'busy' || explicitStatus === 'dnd' || explicitStatus === 'offline';
  let nextStatus = validExplicit ? explicitStatus : (prev.status === 'busy' || prev.status === 'dnd' ? prev.status : 'online');
  map[cleanEmail] = { email: cleanEmail, status: nextStatus, lastSeenAt: new Date().toISOString() };
  const cutoff = Date.now() - 48 * 3600 * 1000;
  Object.keys(map).forEach(function (k) {
    const ts = map[k] && map[k].lastSeenAt ? new Date(map[k].lastSeenAt).getTime() : 0;
    if (ts && ts < cutoff) delete map[k];
  });
  const jsonStr = JSON.stringify(map);
  try { CacheService.getScriptCache().put('hce_presence_map_v1', jsonStr, 1800); } catch (e) {}
  try {
    const lastPersist = Number(CacheService.getScriptCache().get('hce_presence_persist_ts') || 0);
    if (validExplicit || !lastPersist || (Date.now() - lastPersist) > 30000) {
      PropertiesService.getScriptProperties().setProperty('HCE_PRESENCE_MAP_JSON', jsonStr.slice(0, 8000));
      CacheService.getScriptCache().put('hce_presence_persist_ts', String(Date.now()), 120);
    }
  } catch (e) {}
  return map;
}

function resolveOnlineStateBridge_(email, presenceMap) {
  const cleanEmail = extractEmailBridge_(email);
  const entry = cleanEmail && presenceMap ? presenceMap[cleanEmail] : null;
  if (!entry || !entry.lastSeenAt || entry.status === 'offline') {
    return { onlineStatus: 'offline', lastSeenAt: entry && entry.lastSeenAt ? String(entry.lastSeenAt) : '' };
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

function saveVoiceChunkBridge_(ss, rawAudioUrl) {
  const clean = String(rawAudioUrl || '').trim();
  if (!clean) return '';
  if (clean.length <= 45000) return clean;
  const limited = clean.slice(0, 3200000);
  const chunkSize = 44000;
  const chunkId = 'vc_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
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

function loadVoiceChunkBridge_(ss, chunkRef) {
  const ref = String(chunkRef || '').trim();
  if (!ref) return '';
  if (ref.indexOf('voice_chunk:') !== 0) return ref;
  const chunkId = ref.slice('voice_chunk:'.length).trim();
  const sheet = ss.getSheetByName('Voice_Chunks');
  if (!sheet || sheet.getLastRow() < 2) return '';
  const vals = sheet.getDataRange().getValues();
  const parts = [];
  for (let r = 1; r < vals.length; r++) {
    if (String(vals[r][0] || '').trim() === chunkId) {
      parts.push({ seq: Number(vals[r][1] || 0), data: String(vals[r][2] || '') });
    }
  }
  parts.sort(function (a, b) { return a.seq - b.seq; });
  return parts.map(function (p) { return p.data; }).join('');
}

function buildLauncherSummaryBridge_(params) {
  const ss = getBridgeSpreadsheet_();
  const mode = String((params && params.mode) || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
  const rawEmail = String((params && params.email) || '').trim().toLowerCase();
  const rawClientDoc = String((params && params.doctorName) || '').trim();

  const rawPatients = readSheetObjects_(ss, BRIDGE_TABS.PATIENTS);
  const syncMap = readMobileSyncMapBridge_(ss);
  const staff = resolveAuthorizedStaff_(ss, rawEmail, rawPatients, syncMap);

  if (staff.missingEmail) {
    return {
      ok: false,
      authorized: false,
      code: 'MISSING_EMAIL',
      error: 'Vincula tu correo autorizado para consultar pacientes y autorizaciones de la unidad.',
    };
  }
  if (!staff.authorized) {
    return {
      ok: false,
      authorized: false,
      code: 'UNAUTHORIZED',
      error: 'El usuario "' + rawEmail + '" no está autorizado en Staff_Users (RBAC) del portal. Pide al administrador habilitar tu acceso.',
    };
  }

  const reqPresence = String((params && params.presenceStatus) || '').trim().toLowerCase();
  const presenceMap = touchPresenceBridge_(staff.email, reqPresence || null);

  const portalMeta = (syncMap && syncMap.portal_meta && typeof syncMap.portal_meta === 'object') ? syncMap.portal_meta : {};
  const adminUnitCode = String(portalMeta.unitCode || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
  const unit = String((params && params.unit) || adminUnitCode).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || adminUnitCode;
  const telemetryViewerUrl = String(portalMeta.telemetryUrl || BRIDGE_CONFIG.DEFAULT_TELEMETRY_VIEWER_URL || '').trim();
  const refreshDuty = String((params && params.refreshDuty) || '') === '1';

  // Fuente canónica igual que el portal: Icu_Beds (status === 'occupied') con deduplicación estricta por cama e ID
  const canonicalBedKeyBridge_ = function (rawCode, rawNum) {
    const raw = String(rawCode || rawNum || '').trim().toUpperCase();
    if (!raw) return '';
    const m = raw.match(/^(?:([A-Z]{2,6})[-\s_]*)?0*(\d+)(?:\s|$|-|\()/);
    if (m) {
      const pfx = m[1] || '';
      const num = String(parseInt(m[2], 10));
      if (!pfx || pfx === 'CAMA' || pfx === 'BED' || pfx === 'CUB' || pfx === 'CUBICULO' || pfx === 'CUBÍCULO') {
        return adminUnitCode + '#' + num;
      }
      return pfx + '#' + num;
    }
    const c = raw.match(/(?:CAMA|BED|CUBICULO|CUBÍCULO|UTI|HOS|EME|NEO|PED|COR)[-\s_#]*0*(\d+)/);
    if (c) return adminUnitCode + '#' + String(parseInt(c[1], 10));
    return raw.replace(/[^A-Z0-9]/g, '');
  };

  const allBeds = readSheetObjects_(ss, BRIDGE_TABS.BEDS);
  const patById = {};
  const newestActiveByBed = {};
  rawPatients.forEach(function (p) {
    if (p && p.id) patById[String(p.id)] = p;
    if (isPatientActiveBridge_(p) && p.bedId) {
      const bKey = canonicalBedKeyBridge_(p.bedId, '');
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
      const bKey = canonicalBedKeyBridge_(bCode, b.bedNumber);
      if (!bCode || !bKey || seenBedKeys[bKey]) return;
      const linked = (b.patientId && patById[String(b.patientId)]) || newestActiveByBed[bKey] || null;
      const patIdVal = String((linked && linked.id) || b.patientId || ('bed_' + bKey));
      if (seenPatIds[patIdVal]) return;
      seenBedKeys[bKey] = true;
      seenPatIds[patIdVal] = true;
      allPatients.push({
        id: patIdVal,
        bedId: bCode,
        fullName: String((linked && linked.fullName) || b.patientName || 'Paciente'),
        severity: String(b.severity || (linked && linked.severity) || 'Estable'),
        careLevel: String((linked && linked.careLevel) || b.careLevel || ''),
        ventilated: String(b.ventilated !== '' && b.ventilated != null ? b.ventilated : ((linked && linked.ventilated) || '')).toLowerCase() === 'true' || b.ventilated === true || (linked && linked.ventilated === true),
        attendingDoctor: String(b.attendingDoctor || (linked && linked.attendingDoctor) || ''),
        treatingDoctorsJson: String((linked && linked.treatingDoctorsJson) || ''),
        companionPhone: String((linked && linked.companionPhone) || ''),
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

  const resolvedIsPlaceholder = isEmailPrefixBridge_(staff.displayName, staff.email);
  const resolvedNameNorm = resolvedIsPlaceholder ? '' : normalizeNameBridge_(staff.displayName);
  const clientDoctorName = isEmailPrefixBridge_(rawClientDoc, staff.email) ? '' : normalizeNameBridge_(rawClientDoc);

  const doctorPatients = allPatients.filter(function (p) {
    return patientMatchesDoctor_(p, staff.email, resolvedNameNorm, clientDoctorName);
  });

  const allRawMsgs = readSheetObjects_(ss, BRIDGE_TABS.MESSAGES);
  const mySlug = staff.email.replace(/[^a-z0-9]/g, '_');
  const dmParticipated = {};
  allRawMsgs.forEach(function (m) {
    const ch = String(m.channelId || '').trim();
    if ((ch.indexOf('dm_') === 0 || ch.indexOf('dm2__') === 0) && m.senderEmail && emailsEqualBridge_(m.senderEmail, staff.email)) {
      dmParticipated[ch] = true;
    }
  });
  const myReadSet = getReadMsgSetBridge_(syncMap, staff.email);
  const sortedMsgs = allRawMsgs
    .filter(function (m) {
      const ch = String(m.channelId || 'general').trim() || 'general';
      if (ch === 'general') return true;
      if (activePatientIds[ch]) return true;
      if (ch.indexOf('dm_') === 0 || ch.indexOf('dm2__') === 0) {
        if (dmParticipated[ch]) return true;
        const senderMatch = m.senderEmail && emailsEqualBridge_(m.senderEmail, staff.email);
        const targetMatch = ch === ('dm_' + mySlug) || ch.indexOf(mySlug) !== -1;
        return Boolean(senderMatch || targetMatch);
      }
      return false;
    })
    .sort(function (a, b) {
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    })
    .slice(0, 120)
    .map(function (m) {
      const msgId = String(m.id || '');
      const senderEm = String(m.senderEmail || '').trim().toLowerCase();
      const isOwn = Boolean(senderEm && emailsEqualBridge_(senderEm, staff.email));
      const audioRaw = String(m.audioUrl || '').trim();
      const mType = String(m.messageType || '').trim().toLowerCase();
      return {
        id: msgId,
        unit: unit,
        channelId: String(m.channelId || 'general'),
        patientName: String(m.patientName || ''),
        senderEmail: senderEm,
        senderName: String(m.senderName || 'Equipo Clínico'),
        senderRole: String(m.senderRole || 'staff'),
        body: String(m.body || ''),
        priority: String(m.priority || 'normal') === 'urgent' ? 'urgent' : 'normal',
        createdAt: String(m.createdAt || new Date().toISOString()),
        isRead: isOwn || Boolean(myReadSet[msgId]),
        messageType: (mType === 'voice' || audioRaw) ? 'voice' : 'text',
        audioUrl: audioRaw,
        durationSec: Number(m.durationSec || 0) || 0,
      };
    });

  const sortedAlerts = readSheetObjects_(ss, BRIDGE_TABS.ALERTS)
    .sort(function (a, b) {
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    })
    .slice(0, 15)
    .map(function (a) {
      return {
        id: String(a.id || ''),
        unit: unit,
        alertType: String(a.alertType || 'Alerta Clínica'),
        bedCode: String(a.bedCode || ''),
        message: String(a.message || ''),
        status: String(a.status || 'active').toLowerCase() === 'acknowledged' ? 'acknowledged' : 'active',
        createdAt: String(a.createdAt || new Date().toISOString()),
      };
    });

  const pendingApprovals = getPendingApprovalsForEmail_(ss, staff.email);
  const chosenList = mode === 'doctor' ? doctorPatients : allPatients;
  const staffRows = readSheetObjects_(ss, BRIDGE_TABS.STAFF);
  const dutyStaffRaw = buildDutyStaffBridge_(ss, syncMap, staffRows, refreshDuty);
  const dutyRefreshedAt = new Date().toISOString();
  const dutyStaff = dutyStaffRaw.map(function (d) {
    const st = resolveOnlineStateBridge_(d.email || '', presenceMap);
    return Object.assign({}, d, { onlineStatus: st.onlineStatus, lastSeenAt: st.lastSeenAt });
  });

  const dutyByEmail = {};
  dutyStaff.forEach(function (d) {
    if (d && d.email) dutyByEmail[String(d.email).toLowerCase()] = d;
  });
  const staffContacts = [];
  const seenScEmails = {};
  staffRows.forEach(function (u, idx) {
    const role = String(u.role || '').trim().toLowerCase();
    if (!role || role === 'pending' || role === 'unauthorized' || role === 'none') return;
    const em = extractEmailBridge_(u.email);
    if (!em || seenScEmails[em]) return;
    seenScEmails[em] = true;
    const nm = resolveTrueDisplayNameBridge_(ss, em, u.displayName, staffRows, rawPatients, syncMap);
    const duty = dutyByEmail[em] || null;
    const st = resolveOnlineStateBridge_(em, presenceMap, Boolean(duty && duty.isOnDutyToday));
    staffContacts.push({
      id: 'staff_' + idx,
      name: nm,
      email: em,
      role: String((duty && duty.role) || u.specialty || u.role || 'Personal Clínico'),
      phone: String((duty && duty.phone) || u.phone || ''),
      isOnDutyToday: Boolean(duty && duty.isOnDutyToday),
      timeRange: duty ? duty.timeRange : 'Disponible',
      onlineStatus: st.onlineStatus,
      lastSeenAt: st.lastSeenAt,
    });
  });
  dutyStaff.forEach(function (d) {
    const em = extractEmailBridge_(d.email || '');
    if (em && seenScEmails[em]) return;
    if (em) seenScEmails[em] = true;
    staffContacts.push({
      id: d.id,
      name: d.name,
      email: em,
      role: d.role,
      phone: d.phone || '',
      isOnDutyToday: Boolean(d.isOnDutyToday),
      timeRange: d.timeRange || 'Guardia hoy',
      onlineStatus: d.onlineStatus || 'offline',
      lastSeenAt: d.lastSeenAt || '',
    });
  });

  return {
    ok: true,
    authorized: true,
    unit: adminUnitCode,
    unitName: String(portalMeta.unitName || 'Unidad de Terapia Intensiva'),
    centerName: String(portalMeta.centerName || 'Hospital de Clínicas del Este'),
    logoUrl: String(portalMeta.logoUrl || ''),
    primaryColor: String(portalMeta.primaryColor || '#0B2D52'),
    accentColor: String(portalMeta.accentColor || '#0D9488'),
    telemetryUrl: telemetryViewerUrl,
    dutyRefreshedAt: dutyRefreshedAt,
    mode: mode,
    email: staff.email,
    resolvedEmail: staff.email,
    resolvedName: staff.displayName,
    resolvedRole: staff.role,
    totalPatients: allPatients.length,
    doctorPatients: doctorPatients.length,
    activeBadgeCount: mode === 'doctor' ? doctorPatients.length : allPatients.length,
    criticalCount: allPatients.filter(function (p) { return String(p.severity || '').toLowerCase().indexOf('cr') !== -1; }).length,
    ventilatedCount: allPatients.filter(function (p) { return String(p.ventilated || '').toLowerCase() === 'true' || p.ventilated === true; }).length,
    unreadMessages: sortedMsgs.filter(function (m) { return !m.isRead; }).length,
    activeAlertsCount: sortedAlerts.filter(function (a) { return a.status === 'active'; }).length,
    pendingApprovalsCount: pendingApprovals.length,
    messages: sortedMsgs,
    alerts: sortedAlerts,
    pendingApprovals: pendingApprovals,
    dutyStaff: dutyStaff,
    staffContacts: staffContacts,
    patientsPreview: chosenList.slice(0, 30).map(function (p) {
      const parts = String(p.fullName || 'P').trim().split(/\s+/);
      const initials = parts.slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('.') + '.';
      let primaryDoc = null;
      if (p.treatingDoctorsJson) {
        try {
          const parsed = JSON.parse(String(p.treatingDoctorsJson));
          if (Array.isArray(parsed) && parsed.length) primaryDoc = parsed[0];
        } catch (e) {}
      }
      const docMatch = staffContacts.find(function (sc) {
        return (primaryDoc && primaryDoc.email && emailsEqualBridge_(sc.email, primaryDoc.email)) ||
          (p.attendingDoctor && sc.name && String(p.attendingDoctor).toLowerCase().indexOf(sc.name.toLowerCase()) !== -1);
      });
      const bedCodeVal = String(p.bedId || p.bedCode || 'Cama');
      return {
        id: String(p.id || ''),
        bedCode: bedCodeVal,
        fullName: String(p.fullName || 'Paciente'),
        initials: initials,
        severity: String(p.severity || 'Estable'),
        careLevel: String(p.careLevel || ''),
        ventilated: String(p.ventilated || '').toLowerCase() === 'true' || p.ventilated === true,
        attendingDoctor: String(p.attendingDoctor || (primaryDoc && primaryDoc.name) || ''),
        doctorPhone: String((primaryDoc && primaryDoc.phone) || (docMatch && docMatch.phone) || ''),
        companionPhone: String(p.companionPhone || ''),
        telemetryBedUrl: buildTelemetryBedUrlBridge_(telemetryViewerUrl, bedCodeVal),
      };
    }),
    serverTime: new Date().toISOString(),
  };
}

function normalizeVerifyCodeBridge_(val) {
  const raw = String(val || '').replace(/[\s-]/g, '').toUpperCase();
  const digits = raw.replace(/\D/g, '');
  if (digits.length > 0 && digits.length <= 6 && raw === digits) {
    return ('000000' + digits).slice(-6);
  }
  return digits || raw;
}

function respondChallengeBridge_(challengeId, code, decision) {
  const ss = getBridgeSpreadsheet_();
  const sheet = ss.getSheetByName(BRIDGE_TABS.VERIFY_CHALLENGES);
  if (!sheet || sheet.getLastRow() < 2) {
    return { ok: false, error: 'La solicitud de verificación expiró o no existe.' };
  }
  const cleanId = String(challengeId || '').trim();
  const cleanCode = normalizeVerifyCodeBridge_(code);
  const cleanDecision = String(decision || '').trim().toLowerCase() === 'approve' ? 'approved' : 'denied';
  if (!cleanCode || cleanCode.length < 6) {
    return { ok: false, error: 'Ingresa los 6 dígitos del código de verificación.' };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const data = sheet.getDataRange().getValues();
    const headers = data[0].map(function (h) { return String(h || '').trim(); });
    const colIdx = function (name) { return headers.indexOf(name); };
    const idCol = colIdx('challengeId');
    const codeCol = colIdx('code');
    const statusCol = colIdx('status');
    const attemptsCol = colIdx('attempts');
    const expCol = colIdx('expiresAt');
    const respCol = colIdx('respondedAt');

    for (let r = data.length - 1; r >= 1; r--) {
      if (String(data[r][idCol] || '').trim() !== cleanId) continue;
      const curStatus = String(data[r][statusCol] || 'pending').trim().toLowerCase();
      const expMs = new Date(data[r][expCol] || 0).getTime();
      if (!expMs || expMs < Date.now()) {
        sheet.getRange(r + 1, statusCol + 1).setValue('expired');
        SpreadsheetApp.flush();
        return { ok: false, error: 'La solicitud de verificación expiró.' };
      }
      if (curStatus && curStatus !== 'pending') {
        return { ok: false, error: 'Esta solicitud de verificación ya fue respondida.' };
      }
      const attempts = Number(data[r][attemptsCol] || 0);
      if (attempts >= 5) {
        sheet.getRange(r + 1, statusCol + 1).setValue('expired');
        SpreadsheetApp.flush();
        return { ok: false, error: 'Se superó el límite de intentos para este código.' };
      }
      const expectedCode = normalizeVerifyCodeBridge_(data[r][codeCol]);
      if (!safeEqualBridge_(expectedCode, cleanCode)) {
        sheet.getRange(r + 1, attemptsCol + 1).setValue(attempts + 1);
        SpreadsheetApp.flush();
        return { ok: false, error: 'El código de verificación no coincide.' };
      }
      const nowIso = new Date().toISOString();
      sheet.getRange(r + 1, statusCol + 1).setValue(cleanDecision);
      if (respCol !== -1) sheet.getRange(r + 1, respCol + 1).setValue(nowIso);
      SpreadsheetApp.flush();
      return { ok: true, status: cleanDecision, respondedAt: nowIso };
    }
    return { ok: false, error: 'La solicitud de verificación expiró o no existe.' };
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || 'launcherSummary').trim();
    if (action === 'launcherSummary') {
      return jsonOut_(buildLauncherSummaryBridge_(params));
    }
    if (action === 'verifyPending') {
      const ss = getBridgeSpreadsheet_();
      const staff = resolveAuthorizedStaff_(ss, params.email || '');
      if (!staff.authorized) {
        return jsonOut_({ ok: false, authorized: false, pending: [], error: 'Usuario no autorizado.' });
      }
      return jsonOut_({ ok: true, authorized: true, pending: getPendingApprovalsForEmail_(ss, staff.email) });
    }
    if (action === 'getVoiceAudio') {
      const ss = getBridgeSpreadsheet_();
      const ref = String(params.id || '').trim();
      const audioUrl = loadVoiceChunkBridge_(ss, ref);
      return jsonOut_({ ok: Boolean(audioUrl), audioUrl: audioUrl });
    }
    if (action === 'telemetryBed') {
      const ss = getBridgeSpreadsheet_();
      const syncMap = readMobileSyncMapBridge_(ss);
      const staff = resolveAuthorizedStaff_(ss, params.email || '', null, syncMap);
      if (!staff.authorized) {
        return jsonOut_({ ok: false, authorized: false, message: 'Usuario no autorizado para consultar telemetría.' });
      }
      const portalMeta = (syncMap && syncMap.portal_meta && typeof syncMap.portal_meta === 'object') ? syncMap.portal_meta : {};
      const telBase = String(portalMeta.telemetryUrl || BRIDGE_CONFIG.DEFAULT_TELEMETRY_VIEWER_URL || '').trim();
      const bedCode = String(params.bed || '').trim();
      const telBedUrl = buildTelemetryBedUrlBridge_(telBase, bedCode);
      if (!bedCode) {
        return jsonOut_({ ok: false, telemetryUrl: telBedUrl, message: 'Cama no especificada.' });
      }
      const rest = readUtiRestBridgeSettings_(syncMap);
      if (!rest.url || !rest.key) {
        const missing = [];
        if (!rest.url) missing.push('UTI_REST_API_URL');
        if (!rest.key) missing.push('UTI_REST_API_KEY');
        return jsonOut_({
          ok: false,
          telemetryUrl: telBedUrl,
          message: 'Falta configurar en Propiedades de script del puente móvil: ' + missing.join(' y ') + '. Ve a Apps Script → Configuración del proyecto → Propiedades de script, agrégalas y vuelve a implementar.',
        });
      }
      try {
        const resp = UrlFetchApp.fetch(rest.url, {
          method: 'post',
          contentType: 'application/json',
          followRedirects: true,
          muteHttpExceptions: true,
          payload: JSON.stringify({
            api: 1,
            token: rest.key,
            resource: 'bed',
            bed: bedCode,
            includeVitals: true,
            includeNetwork: false,
            noCache: true,
          }),
        });
        const text = resp.getContentText() || '{}';
        const json = JSON.parse(text);
        if (!json || !json.ok || Number(json.code) !== 200 || !json.data) {
          return jsonOut_({
            ok: false,
            telemetryUrl: telBedUrl,
            message: (json && json.message) ? String(json.message) : 'No se encontró señal de monitor para esta cama.',
          });
        }
        const b = json.data;
        const lastData = b.lastData || {};
        const signalActive = isSignalActiveBridge_(lastData, b);
        return jsonOut_({
          ok: true,
          telemetryUrl: telBedUrl,
          data: {
            bed: String(b.bed || b.code || bedCode),
            signalActive: signalActive,
            isMonitorActive: signalActive,
            lastTimestamp: String(lastData.timestamp || b.lastTimestamp || ''),
            modeTag: String(lastData.modeTag || b.mode || ''),
            patientName: String((b.patientInfo && b.patientInfo.name) || ''),
            params: (lastData.params && typeof lastData.params === 'object') ? lastData.params : {},
            paramMeta: (lastData.paramMeta && typeof lastData.paramMeta === 'object') ? lastData.paramMeta : {},
            ecgDiagStatus: String(lastData.ecgDiagStatus || ''),
            source: 'mindray_rest',
          },
        });
      } catch (restErr) {
        return jsonOut_({
          ok: false,
          telemetryUrl: telBedUrl,
          message: 'Error al consultar telemetría REST en vivo: ' + String((restErr && restErr.message) || restErr),
        });
      }
    }
    if (action === 'ping') {
      return jsonOut_({ ok: true, service: 'HCE AppMovilPuente', serverTime: new Date().toISOString() });
    }
    return jsonOut_({ ok: false, error: 'Acción GET no soportada.' });
  } catch (err) {
    return jsonOut_({ ok: false, error: String((err && err.message) || err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '{}';
    const body = JSON.parse(raw);
    const action = String(body.action || '').trim();

    if (action === 'verifyRespond') {
      return jsonOut_(respondChallengeBridge_(body.challengeId, body.code, body.decision));
    }

    const ss = getBridgeSpreadsheet_();
    const staff = resolveAuthorizedStaff_(ss, body.email || '');
    if (!staff.authorized) {
      return jsonOut_({ ok: false, error: 'Solo los usuarios autorizados pueden realizar acciones en la unidad.' });
    }

    if (action === 'launcherAck') {
      const id = String(body.id || '').trim();
      const ids = Array.isArray(body.ids)
        ? body.ids.map(function (x) { return String(x || '').trim(); }).filter(Boolean)
        : (id ? [id] : []);
      const type = String(body.type || 'message');
      if (type === 'alert' && id) {
        const sheet = ss.getSheetByName(BRIDGE_TABS.ALERTS);
        if (sheet && sheet.getLastRow() >= 2) {
          const vals = sheet.getDataRange().getValues();
          const hdrs = vals[0].map(function (h) { return String(h || '').trim(); });
          const idCol = hdrs.indexOf('id');
          const stCol = hdrs.indexOf('status');
          const ackCol = hdrs.indexOf('acknowledgedByName');
          if (idCol !== -1 && stCol !== -1) {
            for (let r = 1; r < vals.length; r++) {
              if (String(vals[r][idCol] || '').trim() === id) {
                sheet.getRange(r + 1, stCol + 1).setValue('acknowledged');
                if (ackCol !== -1) sheet.getRange(r + 1, ackCol + 1).setValue(staff.displayName);
                SpreadsheetApp.flush();
                break;
              }
            }
          }
        }
      } else if (type === 'message' && ids.length > 0) {
        markMsgsReadBridge_(ss, staff.email, ids);
      }
      return jsonOut_({ ok: true, id: id, ids: ids, status: 'acknowledged' });
    }

    if (action === 'presence') {
      const st = String(body.status || 'online').trim().toLowerCase();
      const map = touchPresenceBridge_(staff.email, st);
      return jsonOut_({ ok: true, status: st, presenceMap: map });
    }

    if (action === 'sendMessage') {
      const isVoice = String(body.messageType || '').toLowerCase() === 'voice' && Boolean(body.audioUrl);
      const audioUrl = isVoice ? saveVoiceChunkBridge_(ss, body.audioUrl) : '';
      const durationSec = isVoice ? Math.max(1, Math.min(300, Math.round(Number(body.durationSec) || 1))) : 0;
      const text = String(body.body || '').trim().slice(0, 2000) || (isVoice ? ('Nota de voz (' + durationSec + ' s)') : '');
      if (!text && !audioUrl) return jsonOut_({ ok: false, error: 'Escribe un mensaje o graba una nota de voz antes de enviar.' });
      const priority = String(body.priority || 'normal') === 'urgent' ? 'urgent' : 'normal';
      const unit = String(body.unit || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
      const channelId = String(body.channelId || 'general').trim().slice(0, 80) || 'general';
      const patientName = String(body.patientName || ('Canal ' + unit + ' (Móvil)')).trim().slice(0, 120);
      const msgSheet = ss.getSheetByName(BRIDGE_TABS.MESSAGES);
      if (!msgSheet) return jsonOut_({ ok: false, error: 'Pestaña Case_Messages no encontrada.' });
      const msgId = 'msg_mob_' + Date.now();
      const nowIso = new Date().toISOString();
      const neededHeaders = ['id', 'channelId', 'patientName', 'senderEmail', 'senderName', 'senderRole', 'body', 'priority', 'createdAt', 'messageType', 'audioUrl', 'durationSec'];
      let headers = msgSheet.getLastRow() >= 1
        ? msgSheet.getRange(1, 1, 1, Math.max(1, msgSheet.getLastColumn())).getValues()[0].map(function (h) { return String(h || '').trim(); })
        : [];
      if (!headers.length || !headers[0]) {
        headers = neededHeaders.slice();
        msgSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      } else {
        const missing = neededHeaders.filter(function (nh) { return headers.indexOf(nh) === -1; });
        if (missing.length > 0) {
          msgSheet.getRange(1, headers.length + 1, 1, missing.length).setValues([missing]);
          headers = headers.concat(missing);
        }
      }
      const rowObj = {
        id: msgId,
        channelId: channelId,
        patientName: patientName,
        senderEmail: staff.email,
        senderName: staff.displayName,
        senderRole: staff.role,
        body: text,
        priority: priority,
        createdAt: nowIso,
        messageType: isVoice ? 'voice' : 'text',
        audioUrl: audioUrl,
        durationSec: isVoice ? durationSec : '',
      };
      msgSheet.appendRow(headers.map(function (h) { return rowObj[h] !== undefined ? rowObj[h] : ''; }));
      touchPresenceBridge_(staff.email, null);
      try {
        CacheService.getScriptCache().removeAll(['hce_uti_snapshot_v4', 'hce_uti_snapshot_v5']);
      } catch (ce) {}
      SpreadsheetApp.flush();
      return jsonOut_({ ok: true, id: msgId, message: rowObj });
    }

    return jsonOut_({ ok: false, error: 'Acción POST no soportada.' });
  } catch (err) {
    return jsonOut_({ ok: false, error: String((err && err.message) || err) });
  }
}
