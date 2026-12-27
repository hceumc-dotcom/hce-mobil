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
};

const BRIDGE_TABS = {
  STAFF: 'Staff_Users',
  PATIENTS: 'Patients',
  MESSAGES: 'Case_Messages',
  ALERTS: 'Urgent_Alerts',
  VERIFY_CHALLENGES: 'Verify_Challenges',
};

function jsonOut_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function getBridgeSpreadsheet_() {
  const configuredId = String(BRIDGE_CONFIG.SPREADSHEET_ID || '').trim() ||
    String(PropertiesService.getScriptProperties().getProperty('HCE_SPREADSHEET_ID') || '').trim();
  if (configuredId) {
    return SpreadsheetApp.openById(configuredId);
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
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

function resolveAuthorizedStaff_(ss, rawIdentifier) {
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
    return {
      authorized: ok,
      missingEmail: false,
      email: cleanEmail,
      displayName: String(matched.displayName || cleanEmail.split('@')[0]),
      role: isBoot ? 'admin' : (role || 'pending'),
    };
  }

  if (emailsEqualBridge_(raw, bootEmail) || rawNoDots === bootPrefix) {
    return {
      authorized: true,
      missingEmail: false,
      email: bootEmail,
      displayName: 'Jefatura Médica',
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

function buildLauncherSummaryBridge_(params) {
  const ss = getBridgeSpreadsheet_();
  const unit = String((params && params.unit) || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
  const mode = String((params && params.mode) || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
  const rawEmail = String((params && params.email) || '').trim().toLowerCase();
  const clientDoctorName = normalizeNameBridge_((params && params.doctorName) || '');

  const staff = resolveAuthorizedStaff_(ss, rawEmail);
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

  const allPatients = readSheetObjects_(ss, BRIDGE_TABS.PATIENTS).filter(isPatientActiveBridge_);
  const resolvedNameNorm = normalizeNameBridge_(staff.displayName);
  const doctorPatients = allPatients.filter(function (p) {
    return patientMatchesDoctor_(p, staff.email, resolvedNameNorm, clientDoctorName);
  });

  const sortedMsgs = readSheetObjects_(ss, BRIDGE_TABS.MESSAGES)
    .sort(function (a, b) {
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    })
    .slice(0, 25)
    .map(function (m) {
      return {
        id: String(m.id || ''),
        unit: unit,
        channelId: String(m.channelId || 'general'),
        senderName: String(m.senderName || 'Equipo Clínico'),
        senderRole: String(m.senderRole || 'staff'),
        body: String(m.body || ''),
        priority: String(m.priority || 'normal') === 'urgent' ? 'urgent' : 'normal',
        createdAt: String(m.createdAt || new Date().toISOString()),
        isRead: false,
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

  return {
    ok: true,
    authorized: true,
    unit: unit,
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
    unreadMessages: sortedMsgs.length,
    activeAlertsCount: sortedAlerts.filter(function (a) { return a.status === 'active'; }).length,
    pendingApprovalsCount: pendingApprovals.length,
    messages: sortedMsgs,
    alerts: sortedAlerts,
    pendingApprovals: pendingApprovals,
    patientsPreview: chosenList.slice(0, 25).map(function (p) {
      const parts = String(p.fullName || 'P').trim().split(/\s+/);
      const initials = parts.slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('.') + '.';
      return {
        id: String(p.id || ''),
        bedCode: String(p.bedId || p.bedCode || 'Cama'),
        initials: initials,
        severity: String(p.severity || 'Estable'),
        ventilated: String(p.ventilated || '').toLowerCase() === 'true' || p.ventilated === true,
      };
    }),
    serverTime: new Date().toISOString(),
  };
}

function respondChallengeBridge_(challengeId, code, decision) {
  const ss = getBridgeSpreadsheet_();
  const sheet = ss.getSheetByName(BRIDGE_TABS.VERIFY_CHALLENGES);
  if (!sheet || sheet.getLastRow() < 2) {
    return { ok: false, error: 'La solicitud de verificación expiró o no existe.' };
  }
  const cleanId = String(challengeId || '').trim();
  const cleanCode = String(code || '').trim().toUpperCase();
  const cleanDecision = String(decision || '').trim().toLowerCase() === 'approve' ? 'approved' : 'denied';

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
      const expectedCode = String(data[r][codeCol] || '').trim().toUpperCase();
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
      }
      return jsonOut_({ ok: true, id: id, status: 'acknowledged' });
    }

    if (action === 'sendMessage') {
      const text = String(body.body || '').trim().slice(0, 600);
      if (!text) return jsonOut_({ ok: false, error: 'Escribe un mensaje antes de enviar.' });
      const priority = String(body.priority || 'normal') === 'urgent' ? 'urgent' : 'normal';
      const unit = String(body.unit || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
      const msgSheet = ss.getSheetByName(BRIDGE_TABS.MESSAGES);
      if (!msgSheet) return jsonOut_({ ok: false, error: 'Pestaña Case_Messages no encontrada.' });
      const msgId = 'msg_mob_' + Date.now();
      const nowIso = new Date().toISOString();
      const headers = msgSheet.getLastRow() >= 1
        ? msgSheet.getRange(1, 1, 1, Math.max(1, msgSheet.getLastColumn())).getValues()[0].map(function (h) { return String(h || '').trim(); })
        : ['id', 'channelId', 'patientName', 'senderEmail', 'senderName', 'senderRole', 'body', 'priority', 'createdAt'];
      const rowObj = {
        id: msgId,
        channelId: 'general',
        patientName: 'Canal ' + unit + ' (Móvil)',
        senderEmail: staff.email,
        senderName: staff.displayName,
        senderRole: staff.role,
        body: text,
        priority: priority,
        createdAt: nowIso,
      };
      msgSheet.appendRow(headers.map(function (h) { return rowObj[h] !== undefined ? rowObj[h] : ''; }));
      SpreadsheetApp.flush();
      return jsonOut_({ ok: true, id: msgId, message: rowObj });
    }

    return jsonOut_({ ok: false, error: 'Acción POST no soportada.' });
  } catch (err) {
    return jsonOut_({ ok: false, error: String((err && err.message) || err) });
  }
}
