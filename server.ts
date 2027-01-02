import express from 'express';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';
import crypto from 'crypto';
import zlib from 'zlib';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';
import {
  UtiMindrayApiError,
  createUtiMindrayClientFromEnv,
  type UtiClinicalSection,
  type UtiMode,
} from './server/utiMindrayClient.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = 3000;
const isProd = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface SessionVerifyChallenge {
  challengeId: string;
  code: string;
  userEmail: string;
  deviceInfo: string;
  networkLabel?: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: number;
  expiresAt: number;
  respondedAt: number | null;
  attempts?: number;
}

const sessionVerifyChallenges = new Map<string, SessionVerifyChallenge>();
const SESSION_VERIFY_TTL_MS = 5 * 60 * 1000;

function escapeHtmlServer(raw: unknown): string {
  return String(raw == null ? '' : raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function purgeExpiredVerifyChallenges(): void {
  const now = Date.now();
  for (const [id, ch] of sessionVerifyChallenges.entries()) {
    if (now > ch.expiresAt + 10 * 60 * 1000) {
      sessionVerifyChallenges.delete(id);
    } else if (ch.status === 'pending' && now > ch.expiresAt) {
      ch.status = 'expired';
    }
  }
}

function generateVerifyCode6Server(): string {
  return String(crypto.randomInt(100000, 1000000));
}

const DEFAULT_NORMATIVA_AI_PROMPT = [
  'Eres un editor médico-normativo especializado en Unidades de Terapia Intensiva (adultos y pediátricos).',
  'Analiza el documento clínico o reglamento adjunto y conviértelo en un fragmento HTML semántico, limpio, buscable y listo para anexar a la Normativa UTI del Hospital de Clínicas del Este.',
  'Reglas obligatorias:',
  '1. Preserva íntegra la información clínica, numeración, umbrales de scores (SAPS II, PRISM III, APACHE II, SOFA), horarios, accesos físicos, responsabilidades por rol y referencias normativas.',
  '2. Elimina párrafos accidentalmente duplicados y corrige errores tipográficos evidentes sin alterar el sentido médico o legal.',
  '3. Usa únicamente etiquetas HTML seguras: h3, h4, p, ul, ol, li, table, thead, tbody, tr, th, td, blockquote, strong, em, code, div, span, br, hr. Nunca incluyas script, style, iframe, formularios ni atributos de eventos.',
  '4. Si el texto establece reglas diferenciadas para pacientes pediátricos y adultos, sepáralas claramente en una tabla comparativa o subsecciones.',
  '5. Responde estrictamente en JSON con: title, category, audience (General|Adulto|Pediátrico|Enfermería|Médicos), summary, keywords y htmlFragment.',
].join('\n');

function sanitizeNormativaHtmlServer(rawHtml: string): string {
  let s = String(rawHtml || '');
  s = s.replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)\b[^>]*\/?>/gi, '');
  s = s.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/(href|src)\s*=\s*("|')?\s*(javascript|vbscript|data):[^"'\s>]*\2?/gi, '');
  const allowed: Record<string, 1> = {
    h3: 1, h4: 1, h5: 1, p: 1, ul: 1, ol: 1, li: 1,
    table: 1, thead: 1, tbody: 1, tfoot: 1, tr: 1, th: 1, td: 1,
    blockquote: 1, strong: 1, b: 1, em: 1, i: 1, u: 1, br: 1, hr: 1,
    div: 1, span: 1, code: 1, pre: 1,
  };
  s = s.replace(/<\/?([a-zA-Z0-9]+)(\s[^>]*)?>/g, (full, tag, attrs) => {
    const low = String(tag || '').toLowerCase();
    if (!allowed[low]) return '';
    if (full.charAt(1) === '/') return '</' + low + '>';
    const cleanAttrs: string[] = [];
    if (attrs) {
      const cm = String(attrs).match(/\bclass\s*=\s*("([^"]*)"|'([^']*)')/i);
      if (cm) {
        const cv = String(cm[2] || cm[3] || '').replace(/[^a-zA-Z0-9_\-\s]/g, '').slice(0, 80);
        if (cv) cleanAttrs.push('class="' + cv + '"');
      }
      const cs = String(attrs).match(/\bcolspan\s*=\s*"?(\d{1,2})"?/i);
      if (cs) cleanAttrs.push('colspan="' + cs[1] + '"');
      const rs = String(attrs).match(/\browspan\s*=\s*"?(\d{1,2})"?/i);
      if (rs) cleanAttrs.push('rowspan="' + rs[1] + '"');
    }
    return '<' + low + (cleanAttrs.length ? ' ' + cleanAttrs.join(' ') : '') + (low === 'br' || low === 'hr' ? ' />' : '>');
  });
  return s.trim();
}

const GAS_FILES = ['appsscript.json', 'Código.gs', 'CroquisArea.gs', 'AppMovilPuente.gs', 'Index.html', 'README.md'] as const;

const PREVIEW_SHIM = `<script>
(function () {
  var db = {
    globalCenterBranding: {
      centerName: 'Hospital de Clínicas del Este',
      locationLabel: 'Av. La Auyama, Los Robles · Porlamar',
      logoUrl: '/assets/aistudio/IMG_1890_49092bc7.jpg',
      colors: {
        primary: '#0B2D52',
        primaryDark: '#071F3A',
        accent: '#0D9488',
        stripe1: '#E11D2E',
        stripe2: '#091D3E'
      }
    },
    branding: {
      useGlobalBranding: true,
      centerName: 'Hospital de Clínicas del Este',
      areaName: 'Unidad de Terapia Intensiva',
      locationLabel: 'Av. La Auyama, Los Robles · Porlamar',
      logoUrl: '/assets/aistudio/IMG_1890_49092bc7.jpg',
      carouselImages: [
        '/assets/hce/uti-1.png',
        '/assets/hce/uti-2.png',
        '/assets/hce/uti-3.png'
      ],
      driveFolderId: 'drv_portal_hce_demo',
      driveFolderName: 'Portal_Clinico_Imagenes',
      driveFolderUrl: 'https://drive.google.com/drive/folders/drv_portal_hce_demo',
      colors: {
        primary: '#0B2D52',
        primaryDark: '#071F3A',
        accent: '#0D9488',
        stripe1: '#E11D2E',
        stripe2: '#091D3E'
      }
    },
    areaLayout: {
      floorLocation: 'Piso 2 · Torre Clínica',
      wings: [
        { id: 'wing_polivalente', name: 'Polivalente', floorNote: 'Piso 2 · Ala Central' },
        { id: 'wing_pediatrica', name: 'Pediátrica', floorNote: 'Piso 2 · Ala Pediátrica' },
        { id: 'wing_coronaria', name: 'Coronaria', floorNote: 'Piso 2 · Ala Cardiovascular' },
        { id: 'wing_neonatal', name: 'Neonatal', floorNote: 'Piso 2 · Ala Neonatal' },
        { id: 'wing_aislamiento', name: 'Aislamiento', floorNote: 'Piso 2 · Presión Negativa' }
      ]
    },
    areaSketch: {
      canvasWidth: 900,
      canvasHeight: 540,
      gridSize: 10,
      items: [
        { id: 'sk_est_1', kind: 'estacion', label: 'Estación Central de Enfermería', borderColor: '#E11D2E', fillColor: '#FEF2F2', x: 340, y: 20, width: 120, height: 120, linkedBedCode: '', dependencyType: '' },
        { id: 'sk_acc_1', kind: 'acceso', label: 'Acceso Principal', borderColor: '#D97706', fillColor: '#FFFBEB', x: 20, y: 20, width: 76, height: 76, linkedBedCode: '', dependencyType: '' },
        { id: 'sk_dep_1', kind: 'configurable', label: 'Área de Descanso', borderColor: '#7C3AED', fillColor: '#F5F3FF', x: 650, y: 20, width: 110, height: 110, linkedBedCode: '', dependencyType: 'Área de Descanso' },
        { id: 'sk_dep_2', kind: 'configurable', label: 'Sanitarios', borderColor: '#0284C7', fillColor: '#F0F9FF', x: 780, y: 20, width: 100, height: 100, linkedBedCode: '', dependencyType: 'Instalaciones Sanitarias' },
        { id: 'sk_pas_1', kind: 'pasillo', label: 'Pasillo Central', borderColor: '#64748B', fillColor: '#F1F5F9', x: 20, y: 160, width: 860, height: 60, linkedBedCode: '', dependencyType: '' },
        { id: 'sk_bed_1', kind: 'cama', label: 'UTI-01', borderColor: '#0D9488', fillColor: '#F0FDFA', x: 20, y: 240, width: 90, height: 90, linkedBedCode: 'UTI-01', dependencyType: '' },
        { id: 'sk_bed_2', kind: 'cama', label: 'UTI-02', borderColor: '#0D9488', fillColor: '#F0FDFA', x: 150, y: 240, width: 90, height: 90, linkedBedCode: 'UTI-02', dependencyType: '' },
        { id: 'sk_bed_3', kind: 'cama', label: 'UTI-03', borderColor: '#0D9488', fillColor: '#F0FDFA', x: 280, y: 240, width: 90, height: 90, linkedBedCode: 'UTI-03', dependencyType: '' },
        { id: 'sk_bed_4', kind: 'cama', label: 'UTI-04', borderColor: '#0D9488', fillColor: '#F0FDFA', x: 410, y: 240, width: 90, height: 90, linkedBedCode: 'UTI-04', dependencyType: '' },
        { id: 'sk_bed_5', kind: 'cama', label: 'UTI-05', borderColor: '#0D9488', fillColor: '#F0FDFA', x: 540, y: 240, width: 90, height: 90, linkedBedCode: 'UTI-05', dependencyType: '' },
        { id: 'sk_bed_6', kind: 'cama', label: 'UTI-06', borderColor: '#0D9488', fillColor: '#F0FDFA', x: 20, y: 350, width: 90, height: 90, linkedBedCode: 'UTI-06', dependencyType: '' },
        { id: 'sk_bed_7', kind: 'cama', label: 'UTI-07', borderColor: '#B91C1C', fillColor: '#FEF2F2', x: 150, y: 350, width: 90, height: 90, linkedBedCode: 'UTI-07', dependencyType: '' }
      ]
    },
    ageConfig: {
      neonatalChronologicalMaxDays: 28,
      pretermWeeksThreshold: 37,
      neonatalCorrectedMaxDays: 28,
      pediatricMaxYears: 15,
      pediatricMaxMonths: 11,
      adultMinYears: 16,
      adultMinMonths: 0
    },
    normativaConfig: {
      versionLabel: 'Versión 5 · 2025',
      driveFolderId: '',
      driveFolderName: 'Normativa_UTI_HCE',
      driveFolderUrl: '',
      sourcePdfUrl: '/assets/aistudio/PROPUESTA_PRELIMINAR_NORMAS_UCI__revisado__5__b0a51f58.pdf',
      htmlFileId: '',
      htmlFileUrl: '/normativa-uti-hce.html',
      aiEndpointUrl: '/api/normativa/convert-document',
      aiModel: 'gemini-helium',
      aiPrompt: [
        'Eres un editor médico-normativo especializado en Unidades de Terapia Intensiva (adultos y pediátricos).',
        'Analiza el documento clínico o reglamento adjunto y conviértelo en un fragmento HTML semántico, limpio, buscable y listo para anexar a la Normativa UTI del Hospital de Clínicas del Este.',
        'Reglas obligatorias:',
        '1. Preserva íntegra la información clínica, numeración, umbrales de scores (SAPS II, PRISM III, APACHE II, SOFA), horarios, accesos físicos, responsabilidades por rol y referencias normativas.',
        '2. Elimina párrafos accidentalmente duplicados y corrige errores tipográficos evidentes sin alterar el sentido médico o legal.',
        '3. Usa únicamente etiquetas HTML seguras: h3, h4, p, ul, ol, li, table, thead, tbody, tr, th, td, blockquote, strong, em, code, div, span, br, hr. Nunca incluyas script, style, iframe, formularios ni atributos de eventos.',
        '4. Si el texto establece reglas diferenciadas para pacientes pediátricos y adultos, sepáralas claramente en una tabla comparativa o subsecciones.',
        '5. Responde estrictamente en JSON con: title, category, audience (General|Adulto|Pediátrico|Enfermería|Médicos), summary, keywords y htmlFragment.'
      ].join('\\n')
    },
    normativaDocs: [],
    telemetryConfig: {
      telemetryUrl: 'https://script.google.com/macros/s/AKfycbyuvcwYRFo-cV9dqm6VlBkuUo-HO2171qfEJnNOoMTXgKrrythJwz6jRVRNDNPq1Zo5/exec',
      defaultRotSec: 30,
      telemetryScriptId: '',
      telemetrySheetId: '',
      authorizedEmails: ['hceumc@gmail.com', 'uti-jefatura@hce.com.ve', 'uti-medicos@hce.com.ve', 'uti-enfermeria@hce.com.ve', 'avargas@hce.com.ve', 'mflores@hce.com.ve']
    },
    utiRestConfig: {
      enabled: false,
      baseUrl: '',
      cacheTtlSec: 5,
      hasApiKey: false,
      lastTestAt: '',
      lastTestStatus: 'idle',
      lastTestMessage: 'Sin pruebas de conexión ejecutadas aún.',
      lastTestSummary: null
    },
    postgresConfig: {
      enabled: false,
      connectionMode: 'bridge_http',
      bridgeUrl: '',
      host: '',
      port: 5432,
      database: 'hce_uti_backup',
      schema: 'public',
      user: 'hce_backup',
      sslMode: 'require',
      realtimeOnMutation: true,
      hasPassword: false,
      hasApiToken: false,
      lastSyncAt: '',
      lastFullBackupAt: '',
      lastSyncStatus: 'idle',
      lastSyncMessage: 'Sin sincronizaciones ejecutadas aún',
      totalEventsSynced: 0,
      lastBackedUpRows: 0,
      mirroredTabsCount: 14,
      sqlTablesCount: 16,
      schemaInitialized: false,
      schemaTargetKey: '',
      schemaSentAt: '',
      schemaTablesCount: 16
    },
    driveFiles: [
      { id: 'drv_logo', name: 'Logo_Centro_HCE.jpg', mimeType: 'image/jpeg', url: '/assets/aistudio/IMG_1890_49092bc7.jpg' },
      { id: 'drv_s1', name: 'Area_Clinica_1.png', mimeType: 'image/png', url: '/assets/hce/uti-1.png' },
      { id: 'drv_s2', name: 'Area_Clinica_2.png', mimeType: 'image/png', url: '/assets/hce/uti-2.png' },
      { id: 'drv_s3', name: 'Area_Clinica_3.png', mimeType: 'image/png', url: '/assets/hce/uti-3.png' }
    ],
    accessGroups: [
      { key: 'admin', name: 'Jefatura / Admin', baseRole: 'admin', entries: 'uti-jefatura@hce.com.ve, hceumc@gmail.com', allowedSections: ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa', 'financiero', 'admin'] },
      { key: 'doctor', name: 'Médicos', baseRole: 'doctor', entries: 'uti-medicos@hce.com.ve', allowedSections: ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa', 'financiero'] },
      { key: 'nurse', name: 'Enfermería', baseRole: 'nurse', entries: 'uti-enfermeria@hce.com.ve', allowedSections: ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa'] }
    ],
    groupConfig: {
      admin: 'uti-jefatura@hce.com.ve, hceumc@gmail.com',
      doctor: 'uti-medicos@hce.com.ve',
      nurse: 'uti-enfermeria@hce.com.ve'
    },
    calendarRoles: [
      { key: 'intensivistas', label: 'Intensivistas', calendarId: 'cal_intensivistas_hce', shiftGroup: 'interno', assignedEntries: 'uti-intensivistas@hce.com.ve, Dr. Alejandro Vargas, Dra. Sofía Mendoza' },
      { key: 'residentes', label: 'Residentes', calendarId: 'cal_residentes_hce', shiftGroup: 'interno', assignedEntries: 'uti-residentes@hce.com.ve, Dr. Gabriel Morales, Dra. Valentina Ríos' },
      { key: 'enfermeria', label: 'Personal de Enfermería', calendarId: 'cal_enfermeria_hce', shiftGroup: 'interno', assignedEntries: 'uti-enfermeria@hce.com.ve, Lcda. María Flores' },
      { key: 'otras', label: 'Otras especialidades', calendarId: 'cal_otras_hce', shiftGroup: 'otros', assignedEntries: 'interconsultas@hce.com.ve, Dr. Ricardo Quintero' }
    ],
    calendarConfig: {
      residentes: 'cal_residentes_hce',
      intensivistas: 'cal_intensivistas_hce',
      enfermeria: 'cal_enfermeria_hce',
      otras: 'cal_otras_hce'
    },
    availableCalendars: [
      { id: 'cal_intensivistas_hce', name: 'Guardias · Médicos Intensivistas HCE', description: 'Turnos de adjuntos UTI', isOwnedByMe: true, timeZone: 'America/Caracas' },
      { id: 'cal_residentes_hce', name: 'Guardias · Residentes Medicina Crítica', description: 'Rotación de residentes UTI', isOwnedByMe: true, timeZone: 'America/Caracas' },
      { id: 'cal_enfermeria_hce', name: 'Guardias · Personal de Enfermería UTI', description: 'Turnos diurnos y nocturnos enfermería', isOwnedByMe: true, timeZone: 'America/Caracas' },
      { id: 'cal_otras_hce', name: 'Guardias · Interconsultas y Otras Especialidades', description: 'Cardiología, Nefrología y Cirugía de guardia', isOwnedByMe: false, timeZone: 'America/Caracas' }
    ],
    customShifts: [],
    staffList: [
      {
        email: 'hceumc@gmail.com',
        displayName: 'Jefatura Medicina Crítica HCE',
        role: 'admin',
        specialty: 'Medicina Crítica',
        phone: '+58 414 789 4410',
        authSource: 'Jefatura Inicial'
      },
      {
        email: 'avargas@hce.com.ve',
        displayName: 'Dr. Alejandro Vargas',
        role: 'doctor',
        specialty: 'Terapia Intensiva',
        phone: '+58 414 555 2010',
        authSource: 'Google Groups (uti-medicos@hce.com.ve)'
      },
      {
        email: 'mflores@hce.com.ve',
        displayName: 'Lcda. María Flores',
        role: 'nurse',
        specialty: 'Enfermería UTI',
        phone: '+58 424 555 3090',
        authSource: 'Google Groups (uti-enfermeria@hce.com.ve)'
      }
    ],
    beds: [
      { id: 'UTI-01', bedNumber: 1, code: 'UTI-01', area: 'Polivalente', status: 'occupied', patientId: 'pat_01', patientName: 'Carlos Eduardo Marcano', severity: 'Vigilancia', ventilated: false, isolation: false, attendingDoctor: 'Dr. Alejandro Vargas', assignedNurse: 'Lcda. María Flores' },
      { id: 'UTI-02', bedNumber: 2, code: 'UTI-02', area: 'Polivalente', status: 'occupied', patientId: 'pat_02', patientName: 'Carmen Teresa Salazar', severity: 'Crítico', ventilated: true, isolation: false, attendingDoctor: 'Dr. Alejandro Vargas, Dr. Ricardo Quintero', assignedNurse: 'Lcda. María Flores' },
      { id: 'UTI-03', bedNumber: 3, code: 'UTI-03', area: 'Pediátrica', status: 'occupied', patientId: 'pat_03', patientName: 'Mateo Alejandro Velásquez', severity: 'Estable', ventilated: false, isolation: false, attendingDoctor: 'Dra. Sofía Mendoza', assignedNurse: 'Lcdo. Luis Rodríguez' },
      { id: 'UTI-04', bedNumber: 4, code: 'UTI-04', area: 'Coronaria', status: 'occupied', patientId: 'pat_04', patientName: 'Yolanda del Valle Rivas', severity: 'Vigilancia', ventilated: true, isolation: false, attendingDoctor: 'Dra. Sofía Mendoza', assignedNurse: 'Lcdo. Luis Rodríguez' },
      { id: 'UTI-05', bedNumber: 5, code: 'UTI-05', area: 'Neonatal', status: 'occupied', patientId: 'pat_05', patientName: 'RN Sofía Valentina Guerra', severity: 'Vigilancia', ventilated: false, isolation: false, attendingDoctor: 'Dr. Alejandro Vargas', assignedNurse: 'Lcda. Carmen Díaz' },
      { id: 'UTI-06', bedNumber: 6, code: 'UTI-06', area: 'Polivalente', status: 'available', patientId: '', patientName: '', severity: 'Disponible', ventilated: false, isolation: false, attendingDoctor: '', assignedNurse: 'Lcda. Carmen Díaz' },
      { id: 'UTI-07', bedNumber: 7, code: 'UTI-07', area: 'Aislamiento', status: 'occupied', patientId: 'pat_07', patientName: 'Milagros Josefina Acosta', severity: 'Crítico', ventilated: true, isolation: true, attendingDoctor: 'Dra. Sofía Mendoza', assignedNurse: 'Lcda. María Flores' },
      { id: 'UTI-08', bedNumber: 8, code: 'UTI-08', area: 'Coronaria', status: 'occupied', patientId: 'pat_08', patientName: 'Héctor Ramón Patiño', severity: 'Estable', ventilated: false, isolation: false, attendingDoctor: 'Dr. Alejandro Vargas', assignedNurse: 'Lcdo. Luis Rodríguez' },
      { id: 'UTI-09', bedNumber: 9, code: 'UTI-09', area: 'Polivalente', status: 'cleaning', patientId: '', patientName: '', severity: 'Disponible', ventilated: false, isolation: false, attendingDoctor: '', assignedNurse: 'Lcda. Carmen Díaz' },
      { id: 'UTI-10', bedNumber: 10, code: 'UTI-10', area: 'Aislamiento', status: 'available', patientId: '', patientName: '', severity: 'Disponible', ventilated: false, isolation: true, attendingDoctor: '', assignedNurse: 'Lcda. María Flores' }
    ],
    patients: [
      { id: 'pat_01', bedId: 'UTI-01', fullName: 'Carlos Eduardo Marcano', documentId: 'V-11.428.910', historyNumber: 'HC-2026-0101', birthDate: '', age: 64, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'M', bloodType: 'O+', admissionDiagnosis: 'Postoperatorio inmediato de revascularización miocárdica + HTA', diagnosisCategory: 'Postoperatorio', severity: 'Vigilancia', careLevel: 'Cuidados Intermedios', apacheScore: 14, sofaScore: 4, sapsIIScore: 28, prismIIIScore: '', ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Quirófano', allergies: 'Dipirona', informedConsent: true, authorizedCompanion: 'Elena Marcano', companionPhone: '+58 414 701 1122', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [{ id: 'c1', name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }], status: 'active', admittedAt: '2026-12-22T10:21:02.715Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_02', bedId: 'UTI-02', fullName: 'Carmen Teresa Salazar', documentId: 'V-13.892.341', historyNumber: 'HC-2026-0102', birthDate: '', age: 71, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'F', bloodType: 'A+', admissionDiagnosis: 'Choque séptico de foco pulmonar + SDRA moderado', diagnosisCategory: 'Sepsis / Shock', severity: 'Crítico', careLevel: 'Cuidados Intensivos', apacheScore: 26, sofaScore: 11, sapsIIScore: 52, prismIIIScore: '', ventilated: true, vasoactives: true, isolation: false, isolationType: '', originUnit: 'Trauma Shock', allergies: 'Penicilinas', informedConsent: true, authorizedCompanion: 'Luis Salazar', companionPhone: '+58 424 702 3344', attendingDoctor: 'Dr. Alejandro Vargas, Dr. Ricardo Quintero', treatingDoctors: [{ id: 'c1', name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }, { id: 'c8', name: 'Dr. Ricardo Quintero', role: 'Otras especialidades · Cardiología', specialty: 'Cardiología', phone: '+58 414 877 6204', email: 'rquintero@hce.com.ve' }], status: 'active', admittedAt: '2026-12-19T10:21:02.715Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_03', bedId: 'UTI-03', fullName: 'Mateo Alejandro Velásquez', documentId: 'H-09.812.004', historyNumber: 'HC-2026-0103', birthDate: '', age: 8, ageMonths: 4, ageDays: '', isPreterm: false, gestationalWeeks: '', ageGroup: 'Pediátrico', ageGroupManual: false, sex: 'M', bloodType: 'B+', admissionDiagnosis: 'Crisis asmática moderada en resolución', diagnosisCategory: 'Respiratorio', severity: 'Estable', careLevel: 'Cuidados Intermedios', apacheScore: '', sofaScore: '', sapsIIScore: '', prismIIIScore: 8, ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Ana Velásquez (Madre - 24h)', companionPhone: '+58 412 703 5566', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [{ id: 'c2', name: 'Dra. Sofía Mendoza', role: 'Intensivistas · Médico Adjunto', specialty: 'Terapia Intensiva', phone: '+58 424 812 9045', email: 'smendoza@hce.com.ve' }], status: 'active', admittedAt: '2026-12-23T08:15:00.000Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_04', bedId: 'UTI-04', fullName: 'Yolanda del Valle Rivas', documentId: 'V-10.344.219', historyNumber: 'HC-2026-0104', birthDate: '', age: 67, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'F', bloodType: 'O-', admissionDiagnosis: 'Edema agudo de pulmón cardiogénico + Fibrilación auricular', diagnosisCategory: 'Cardiovascular', severity: 'Vigilancia', careLevel: 'Cuidados Intensivos', apacheScore: 18, sofaScore: 6, sapsIIScore: 36, prismIIIScore: '', ventilated: true, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'Sulfamidas', informedConsent: true, authorizedCompanion: 'Pedro Rivas', companionPhone: '+58 414 704 7788', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [{ id: 'c2', name: 'Dra. Sofía Mendoza', role: 'Intensivistas · Médico Adjunto', specialty: 'Terapia Intensiva', phone: '+58 424 812 9045', email: 'smendoza@hce.com.ve' }], status: 'active', admittedAt: '2026-12-21T14:20:00.000Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_05', bedId: 'UTI-05', fullName: 'RN Sofía Valentina Guerra', documentId: 'RN-2026-005', historyNumber: 'HC-2026-0105', birthDate: '', age: 0, ageMonths: 0, ageDays: 19, isPreterm: true, gestationalWeeks: 34, ageGroup: 'Neonato', ageGroupManual: false, sex: 'F', bloodType: 'A-', admissionDiagnosis: 'Prematuro tardío en vigilancia respiratoria neonatal', diagnosisCategory: 'Neonatal / Pediátrico', severity: 'Vigilancia', careLevel: 'Cuidados Intermedios', apacheScore: '', sofaScore: '', sapsIIScore: '', prismIIIScore: 12, ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Hospitalización', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'María Guerra (Madre - 24h)', companionPhone: '+58 416 705 9900', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [{ id: 'c1', name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }], status: 'active', admittedAt: '2026-12-24T09:10:00.000Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_07', bedId: 'UTI-07', fullName: 'Milagros Josefina Acosta', documentId: 'V-12.665.308', historyNumber: 'HC-2026-0107', birthDate: '', age: 61, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'F', bloodType: 'O+', admissionDiagnosis: 'Neumonía nosocomial por K. pneumoniae BLEE + Insuficiencia respiratoria', diagnosisCategory: 'Respiratorio', severity: 'Crítico', careLevel: 'Cuidados Intensivos', apacheScore: 28, sofaScore: 12, sapsIIScore: 56, prismIIIScore: '', ventilated: true, vasoactives: true, isolation: true, isolationType: 'Infectocontagioso', originUnit: 'Hospitalización', allergies: 'AINEs', informedConsent: true, authorizedCompanion: 'José Acosta', companionPhone: '+58 424 707 1234', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [{ id: 'c2', name: 'Dra. Sofía Mendoza', role: 'Intensivistas · Médico Adjunto', specialty: 'Terapia Intensiva', phone: '+58 424 812 9045', email: 'smendoza@hce.com.ve' }], status: 'active', admittedAt: '2026-12-18T06:45:00.000Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_08', bedId: 'UTI-08', fullName: 'Héctor Ramón Patiño', documentId: 'V-8.441.520', historyNumber: 'HC-2026-0108', birthDate: '', age: 69, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'M', bloodType: 'AB+', admissionDiagnosis: 'Bloqueo AV completo con marcapasos transitorio estable', diagnosisCategory: 'Cardiovascular', severity: 'Estable', careLevel: 'Cuidados Coronarios', apacheScore: 11, sofaScore: 3, sapsIIScore: 22, prismIIIScore: '', ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Rosa Patiño', companionPhone: '+58 414 708 4321', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [{ id: 'c1', name: 'Dr. Alejandro Vargas', role: 'Intensivistas · Jefe de Unidad', specialty: 'Medicina Crítica', phone: '+58 414 789 4410', email: 'avargas@hce.com.ve' }], status: 'active', admittedAt: '2026-12-25T11:30:00.000Z', dischargeDestination: '', dischargedAt: '', referralEntity: '', dischargeOutcome: '', deathCause: '' },
      { id: 'pat_h01', bedId: 'UTI-06', fullName: 'Luis Alfredo Martínez', documentId: 'V-9.210.443', historyNumber: 'HC-2026-0082', birthDate: '', age: 54, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'M', bloodType: 'O+', admissionDiagnosis: 'Infarto agudo de miocardio con elevación del ST Killip II', diagnosisCategory: 'Cardiovascular', severity: 'Vigilancia', careLevel: 'Cuidados Intensivos', apacheScore: 15, sofaScore: 5, sapsIIScore: 31, prismIIIScore: '', ventilated: false, vasoactives: true, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Nora Martínez', companionPhone: '+58 414 600 1101', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [], status: 'discharged', admittedAt: '2026-11-03T09:00:00.000Z', dischargeDestination: 'Hospitalización', dischargedAt: '2026-11-08T14:00:00.000Z', referralEntity: '', dischargeOutcome: 'Vivo', deathCause: '' },
      { id: 'pat_h02', bedId: 'UTI-09', fullName: 'Raúl Enrique Navarro', documentId: 'V-5.102.883', historyNumber: 'HC-2026-0085', birthDate: '', age: 78, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'M', bloodType: 'A+', admissionDiagnosis: 'Choque séptico abdominal secundario a perforación intestinal', diagnosisCategory: 'Sepsis / Shock', severity: 'Crítico', careLevel: 'Cuidados Intensivos', apacheScore: 31, sofaScore: 14, sapsIIScore: 68, prismIIIScore: '', ventilated: true, vasoactives: true, isolation: false, isolationType: '', originUnit: 'Quirófano', allergies: 'Penicilinas', informedConsent: true, authorizedCompanion: 'Carla Navarro', companionPhone: '+58 424 600 2202', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [], status: 'discharged', admittedAt: '2026-11-10T04:30:00.000Z', dischargeDestination: 'Morgue', dischargedAt: '2026-11-14T16:45:00.000Z', referralEntity: '', dischargeOutcome: 'Fallecido >24h (Atribuible)', deathCause: 'Falla multiorgánica refractaria' },
      { id: 'pat_h03', bedId: 'UTI-01', fullName: 'Beatriz Elena Córdova', documentId: 'V-14.331.209', historyNumber: 'HC-2026-0089', birthDate: '', age: 42, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'F', bloodType: 'B+', admissionDiagnosis: 'Cetoacidosis diabética severa descompensada', diagnosisCategory: 'Metabólico / Renal', severity: 'Vigilancia', careLevel: 'Cuidados Intermedios', apacheScore: 12, sofaScore: 3, sapsIIScore: '', prismIIIScore: '', ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'José Córdova', companionPhone: '+58 412 600 3303', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [], status: 'discharged', admittedAt: '2026-12-01T07:20:00.000Z', dischargeDestination: 'Hogar', dischargedAt: '2026-12-04T15:10:00.000Z', referralEntity: '', dischargeOutcome: 'Vivo', deathCause: '' },
      { id: 'pat_h04', bedId: 'UTI-03', fullName: 'Santiago David Pérez', documentId: 'H-2026-0091', historyNumber: 'HC-2026-0091', birthDate: '', age: 0, ageMonths: 7, ageDays: 12, isPreterm: false, gestationalWeeks: 39, ageGroup: 'Pediátrico', ageGroupManual: false, sex: 'M', bloodType: 'O+', admissionDiagnosis: 'Bronquiolitis grave por VSR + insuficiencia respiratoria', diagnosisCategory: 'Respiratorio', severity: 'Crítico', careLevel: 'Cuidados Intensivos', apacheScore: '', sofaScore: '', sapsIIScore: '', prismIIIScore: 22, ventilated: true, vasoactives: false, isolation: true, isolationType: 'Infectocontagioso', originUnit: 'Emergencia', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Laura Pérez (Madre)', companionPhone: '+58 414 600 4404', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [], status: 'discharged', admittedAt: '2026-12-02T19:00:00.000Z', dischargeDestination: 'Hospitalización', dischargedAt: '2026-12-07T11:30:00.000Z', referralEntity: '', dischargeOutcome: 'Vivo', deathCause: '' },
      { id: 'pat_h05', bedId: 'UTI-05', fullName: 'Camila Andrea Rojas', documentId: 'H-2026-0094', historyNumber: 'HC-2026-0094', birthDate: '', age: 1, ageMonths: 6, ageDays: 5, isPreterm: false, gestationalWeeks: 38, ageGroup: 'Pediátrico', ageGroupManual: false, sex: 'F', bloodType: 'A+', admissionDiagnosis: 'Sepsis de origen urinario con respuesta inflamatoria sistémica', diagnosisCategory: 'Sepsis / Shock', severity: 'Vigilancia', careLevel: 'Cuidados Intermedios', apacheScore: '', sofaScore: '', sapsIIScore: '', prismIIIScore: 15, ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Hospitalización', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Rosa Rojas (Madre)', companionPhone: '+58 424 600 5505', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [], status: 'discharged', admittedAt: '2026-11-18T12:00:00.000Z', dischargeDestination: 'Hospitalización', dischargedAt: '2026-11-22T10:00:00.000Z', referralEntity: '', dischargeOutcome: 'Vivo', deathCause: '' },
      { id: 'pat_h06', bedId: 'UTI-06', fullName: 'Valentina Sofía León', documentId: 'H-2026-0096', historyNumber: 'HC-2026-0096', birthDate: '', age: 14, ageMonths: 3, ageDays: '', isPreterm: false, gestationalWeeks: '', ageGroup: 'Pediátrico', ageGroupManual: false, sex: 'F', bloodType: 'O-', admissionDiagnosis: 'Traumatismo craneoencefálico moderado por accidente vial', diagnosisCategory: 'Trauma / Neurológico', severity: 'Vigilancia', careLevel: 'Cuidados Intensivos', apacheScore: '', sofaScore: '', sapsIIScore: '', prismIIIScore: 18, ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Trauma Shock', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Miguel León (Padre)', companionPhone: '+58 416 600 6606', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [], status: 'transferred', admittedAt: '2026-12-05T03:40:00.000Z', dischargeDestination: 'Otra Institución', dischargedAt: '2026-12-08T17:20:00.000Z', referralEntity: 'Hospital Central Luis Razetti', dischargeOutcome: 'Vivo', deathCause: '' },
      { id: 'pat_h07', bedId: 'UTI-10', fullName: 'Andrés Felipe Brito', documentId: 'V-19.882.114', historyNumber: 'HC-2026-0098', birthDate: '', age: 29, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'M', bloodType: 'O+', admissionDiagnosis: 'Politraumatismo grave + hemorragia cerebral masiva', diagnosisCategory: 'Trauma / Neurológico', severity: 'Crítico', careLevel: 'Cuidados Intensivos', apacheScore: 34, sofaScore: 15, sapsIIScore: 74, prismIIIScore: '', ventilated: true, vasoactives: true, isolation: false, isolationType: '', originUnit: 'Trauma Shock', allergies: 'Desconocidas', informedConsent: false, authorizedCompanion: 'Pedro Brito', companionPhone: '+58 414 600 7707', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [], status: 'discharged', admittedAt: '2026-12-10T22:10:00.000Z', dischargeDestination: 'Morgue', dischargedAt: '2026-12-11T10:30:00.000Z', referralEntity: '', dischargeOutcome: 'Fallecido ≤24h', deathCause: 'Enclavamiento amigdalino / TCE irreversible' },
      { id: 'pat_h08', bedId: 'UTI-09', fullName: 'María Auxiliadora Gil', documentId: 'V-4.219.770', historyNumber: 'HC-2025-0412', birthDate: '', age: 86, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'F', bloodType: 'A-', admissionDiagnosis: 'ACV isquémico extenso + neumonía broncoaspirativa', diagnosisCategory: 'Trauma / Neurológico', severity: 'Crítico', careLevel: 'Cuidados Intensivos', apacheScore: 24, sofaScore: 9, sapsIIScore: 49, prismIIIScore: '', ventilated: true, vasoactives: true, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'AINEs', informedConsent: true, authorizedCompanion: 'Lucía Gil', companionPhone: '+58 424 600 8808', attendingDoctor: 'Dra. Sofía Mendoza', treatingDoctors: [], status: 'discharged', admittedAt: '2025-09-14T11:00:00.000Z', dischargeDestination: 'Morgue', dischargedAt: '2025-09-21T08:15:00.000Z', referralEntity: '', dischargeOutcome: 'Fallecido >24h (Atribuible)', deathCause: 'Choque séptico pulmonar tardío' },
      { id: 'pat_h09', bedId: 'UTI-05', fullName: 'Diego Alejandro Luna', documentId: 'H-2025-0388', historyNumber: 'HC-2025-0388', birthDate: '', age: 4, ageMonths: 2, ageDays: '', isPreterm: false, gestationalWeeks: '', ageGroup: 'Pediátrico', ageGroupManual: false, sex: 'M', bloodType: 'O+', admissionDiagnosis: 'Status epiléptico febril en resolución', diagnosisCategory: 'Trauma / Neurológico', severity: 'Vigilancia', careLevel: 'Cuidados Intermedios', apacheScore: '', sofaScore: '', sapsIIScore: '', prismIIIScore: '', ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Emergencia', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Marta Luna (Madre)', companionPhone: '+58 412 600 9909', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [], status: 'discharged', admittedAt: '2025-10-03T16:30:00.000Z', dischargeDestination: 'Hospitalización', dischargedAt: '2025-10-06T12:00:00.000Z', referralEntity: '', dischargeOutcome: 'Vivo', deathCause: '' },
      { id: 'pat_h10', bedId: 'UTI-01', fullName: 'Roberto José Figueroa', documentId: 'V-16.544.018', historyNumber: 'HC-2026-0060', birthDate: '', age: 38, ageMonths: '', ageDays: '', isPreterm: '', gestationalWeeks: '', ageGroup: 'Adulto', ageGroupManual: false, sex: 'M', bloodType: 'AB+', admissionDiagnosis: 'Postoperatorio de resección tumoral abdominal compleja', diagnosisCategory: 'Postoperatorio', severity: 'Estable', careLevel: 'Cuidados Intermedios', apacheScore: 8, sofaScore: 2, sapsIIScore: 9, prismIIIScore: '', ventilated: false, vasoactives: false, isolation: false, isolationType: '', originUnit: 'Quirófano', allergies: 'Ninguna conocida', informedConsent: true, authorizedCompanion: 'Sofía Figueroa', companionPhone: '+58 414 600 1010', attendingDoctor: 'Dr. Alejandro Vargas', treatingDoctors: [], status: 'discharged', admittedAt: '2026-06-15T13:15:00.000Z', dischargeDestination: 'Hogar', dischargedAt: '2026-06-17T11:00:00.000Z', referralEntity: '', dischargeOutcome: 'Vivo', deathCause: '' }
    ],
    internalDirectory: [
      { id: 'int_1', area: 'Central Telefónica / Recepción', extension: '1000', phone: '0295-260-1000', contactName: 'Operadora de Turno', location: 'Planta Baja · Hall Principal', notes: 'Atención 24 horas y transferencias' },
      { id: 'int_2', area: 'Estación de Enfermería del Área', extension: '2101', phone: '0295-260-2101', contactName: 'Supervisión de Guardia', location: 'Piso 2 · Control Central', notes: 'Línea prioritaria de cubículos' },
      { id: 'int_3', area: 'Emergencia y Triaje', extension: '1110', phone: '0295-260-1110', contactName: 'Médico Coordinador Emergencia', location: 'Planta Baja · Ala Norte', notes: 'Código rojo / traslados inmediatos' },
      { id: 'int_4', area: 'Laboratorio Clínico', extension: '1320', phone: '0295-260-1320', contactName: 'Bioanálisis de Guardia', location: 'Piso 1 · Laboratorio', notes: 'Gasometrías, hematología y cultivos STAT' },
      { id: 'int_5', area: 'Imagenología / Rayos X y TAC', extension: '1410', phone: '0295-260-1410', contactName: 'Técnico Radiólogo', location: 'Planta Baja · Imagenología', notes: 'Portátil de Rx y tomografía urgente' },
      { id: 'int_6', area: 'Banco de Sangre', extension: '1355', phone: '0295-260-1355', contactName: 'Hemoterapia', location: 'Piso 1 · Ala Este', notes: 'Pruebas cruzadas y hemoderivados' }
    ],
    financialRecords: [
      { id: 'fin_1', doctorEmail: 'hceumc@gmail.com', doctorName: 'Jefatura Médica', period: '2026-11', concept: 'Honorarios por Coordinación y Guardias Clínicas', patientRef: 'Carlos Eduardo Marcano (HC-2026-0101)', bedCode: 'UTI-01', grossAmount: 1250, retentionPct: 10, retentionAmount: 125, netAmount: 1125, currency: 'USD', status: 'Pagado', paymentDate: '2026-11-20', notes: 'Liquidación quincenal aprobada' },
      { id: 'fin_2', doctorEmail: 'hceumc@gmail.com', doctorName: 'Jefatura Médica', period: '2026-11', concept: 'Procedimientos Invasivos e Interconsultas', patientRef: 'Carmen Teresa Salazar (HC-2026-0102)', bedCode: 'UTI-02', grossAmount: 840, retentionPct: 10, retentionAmount: 84, netAmount: 756, currency: 'USD', status: 'Pendiente', paymentDate: '', notes: 'Corte administrativo vigente' },
      { id: 'fin_3', doctorEmail: 'avargas@hce.com.ve', doctorName: 'Dr. Alejandro Vargas', period: '2026-11', concept: 'Guardia Intensivista y Evoluciones Diarias', patientRef: 'Carlos Eduardo Marcano (HC-2026-0101)', bedCode: 'UTI-01', grossAmount: 960, retentionPct: 10, retentionAmount: 96, netAmount: 864, currency: 'USD', status: 'Pagado', paymentDate: '2026-11-18', notes: 'Transferencia confirmada' },
      { id: 'fin_4', doctorEmail: 'smendoza@hce.com.ve', doctorName: 'Dra. Sofía Mendoza', period: '2026-11', concept: 'Guardia Adjunta y Soporte Ventilatorio', patientRef: 'Milagros Josefina Acosta (HC-2026-0107)', bedCode: 'UTI-07', grossAmount: 1100, retentionPct: 10, retentionAmount: 110, netAmount: 990, currency: 'USD', status: 'Pendiente', paymentDate: '', notes: 'Pendiente por cierre de mes' }
    ],
    messages: [
      { id: 'msg_1', channelId: 'general', senderName: 'Jefatura UTI HCE', senderRole: 'admin', body: 'Entrega de guardia completada. UTI-02 y UTI-07 bajo soporte ventilatorio invasivo.', priority: 'normal', createdAt: new Date().toISOString() },
      { id: 'msg_2', channelId: 'pat_02', senderName: 'Dr. Alejandro Vargas', senderRole: 'doctor', body: 'Junta Médica UTI-02 (APACHE II 26 / SOFA 11): lactato arterial en descenso (2.4 mmol/L) tras ajuste de fluidoterapia guiada por ecografía.', priority: 'normal', createdAt: new Date(Date.now() - 1800000).toISOString() },
      { id: 'msg_3', channelId: 'pat_02', senderName: 'Dr. Ricardo Quintero', senderRole: 'doctor', body: 'Interconsulta Cardiología: FEVI 48% conservada sin derrame pericárdico. Consenso: mantener PEEP 12 cmH2O y titular vasopresor.', priority: 'normal', createdAt: new Date(Date.now() - 1200000).toISOString() },
      { id: 'msg_4', channelId: 'pat_02', senderName: 'Lcda. María Flores', senderRole: 'nurse', body: 'Registro horario 02:00: PAM 68 mmHg con Norepinefrina a 0.24 mcg/kg/min, SpO2 94%, diuresis 45 mL/h.', priority: 'normal', createdAt: new Date(Date.now() - 600000).toISOString() },
      { id: 'msg_5', channelId: 'pat_02', senderName: 'Jefatura UTI HCE', senderRole: 'admin', body: 'Consenso de sala: sostener meta PAM >= 65 mmHg y reevaluar gases arteriales en 2 horas.', priority: 'urgent', createdAt: new Date().toISOString() }
    ],
    alerts: [
      { id: 'alert_1', alertType: 'Desaturación / Ajuste Ventilatorio', bedCode: 'UTI-07', message: 'SpO2 89% con FiO2 75%. Evaluar reclutamiento alveolar.', status: 'active', createdAt: new Date().toISOString() }
    ],
    flowsheets: {
      pat_02: [{ hr: 118, sbp: 88, dbp: 52, map: 64, spo2: 91, temp: 38.4, vasopressors: 'Norepinefrina 0.28 mcg/kg/min', nursingNote: 'Control horario registrado.', recordedByName: 'Lcda. María Flores', createdAt: new Date().toISOString() }]
    },
    records: {
      pat_02: [{ entryType: 'historia_ingreso', title: 'Historia Clínica de Ingreso a Terapia Intensiva', subjective: 'Disnea progresiva e hipotensión.', objective: 'VCV PEEP 12, FiO2 65%, PAM 64.', assessment: 'Choque séptico pulmonar.', plan: 'Meropenem + Norepinefrina.', authorName: 'Dr. Alejandro Vargas', createdAt: new Date().toISOString() }]
    },
    accessSessionConfig: {
      inactivityTimeoutSec: 900
    },
    previewSessionClosed: false,
    auditLogs: [
      { id: 'aud_1', action: 'GAS_PREVIEW_READY', target: 'Google Sheets + Groups + Drive', details: 'Vista previa local del entorno Apps Script', actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() },
      { id: 'aud_2', action: 'ADMISSION_PATIENT', target: 'UTI-02 · Carmen Teresa Salazar', details: 'Ingreso (Adulto / Crítico)', actorEmail: 'avargas@hce.com.ve', createdAt: new Date(Date.now() - 86400000).toISOString() }
    ],
    accessLogs: [
      {
        id: 'acc_preview_1',
        userEmail: 'hceumc@gmail.com',
        displayName: 'Jefatura Medicina Crítica HCE',
        userRole: 'Jefatura / Admin',
        connectedAt: new Date(Date.now() - 300000).toISOString(),
        lastSeenAt: new Date().toISOString(),
        durationSec: 300,
        durationLabel: '5 min',
        changesCount: 1,
        changeTypes: 'GAS_PREVIEW_READY',
        changesSummary: 'GAS_PREVIEW_READY: Google Sheets + Groups + Drive',
        dateYmd: new Date().toISOString().slice(0, 10),
        sessionStatus: 'active'
      },
      {
        id: 'acc_preview_2',
        userEmail: 'avargas@hce.com.ve',
        displayName: 'Dr. Alejandro Vargas',
        userRole: 'Médicos',
        connectedAt: new Date(Date.now() - 86400000 - 2400000).toISOString(),
        lastSeenAt: new Date(Date.now() - 86400000).toISOString(),
        durationSec: 2400,
        durationLabel: '40 min',
        changesCount: 2,
        changeTypes: 'ADMISSION_PATIENT, MEDICAL_RECORD',
        changesSummary: 'ADMISSION_PATIENT: UTI-02 · MEDICAL_RECORD: Historia de Ingreso',
        dateYmd: new Date(Date.now() - 86400000).toISOString().slice(0, 10),
        sessionStatus: 'closed'
      },
      {
        id: 'acc_preview_3',
        userEmail: 'mflores@hce.com.ve',
        displayName: 'Lcda. María Flores',
        userRole: 'Enfermería',
        connectedAt: new Date(Date.now() - 3600000).toISOString(),
        lastSeenAt: new Date(Date.now() - 2700000).toISOString(),
        durationSec: 900,
        durationLabel: '15 min',
        changesCount: 0,
        changeTypes: '',
        changesSummary: 'Conexión inicial al portal · Sesión cerrada por inactividad',
        dateYmd: new Date().toISOString().slice(0, 10),
        sessionStatus: 'closed'
      }
    ]
  };

  function formatDurPreview(sec) {
    var s = Math.max(0, Math.round(Number(sec || 0)));
    if (s < 60) return s + ' s';
    var mins = Math.floor(s / 60);
    var r = s % 60;
    if (mins < 60) return r > 0 ? (mins + ' min ' + r + ' s') : (mins + ' min');
    var h = Math.floor(mins / 60);
    var rm = mins % 60;
    return rm > 0 ? (h + ' h ' + rm + ' min') : (h + ' h');
  }

  function touchPreviewAccessSession(actorEmail, displayName, userRole, isInitialConnect) {
    var nowMs = Date.now();
    var nowIso = new Date(nowMs).toISOString();
    var todayStr = formatYmd(new Date(nowMs));
    var cleanEmail = String(actorEmail || 'hceumc@gmail.com').trim().toLowerCase();
    var timeoutSec = Math.max(15, Math.min(900, Math.round(Number((db.accessSessionConfig && db.accessSessionConfig.inactivityTimeoutSec) || 900))));
    var timeoutMs = timeoutSec * 1000;

    if (isInitialConnect) {
      db.previewSessionClosed = false;
    } else if (db.previewSessionClosed) {
      return { sessionExpired: true, reason: 'closed' };
    }

    var latestForUser = (db.accessLogs || []).find(function (a) {
      return String(a.userEmail || '').toLowerCase() === cleanEmail;
    });

    var activeSess = null;
    if (latestForUser && latestForUser.sessionStatus !== 'closed') {
      var lastMs = new Date(latestForUser.lastSeenAt || latestForUser.connectedAt || 0).getTime();
      if (!isNaN(lastMs) && (nowMs - lastMs) <= timeoutMs) {
        activeSess = latestForUser;
      } else if (!isNaN(lastMs) && (nowMs - lastMs) > timeoutMs) {
        latestForUser.sessionStatus = 'closed';
        if (String(latestForUser.changesSummary || '').indexOf('Sesión') === -1) {
          latestForUser.changesSummary = (latestForUser.changesSummary ? (latestForUser.changesSummary + ' · ') : '') + 'Sesión expirada por inactividad';
        }
        if (!isInitialConnect) {
          db.previewSessionClosed = true;
          return { sessionExpired: true, reason: 'inactivity_timeout' };
        }
      }
    } else if (!isInitialConnect && latestForUser && latestForUser.sessionStatus === 'closed') {
      db.previewSessionClosed = true;
      return { sessionExpired: true, reason: 'closed' };
    }

    if (!activeSess) {
      activeSess = {
        id: 'acc_' + nowMs + '_' + Math.floor(Math.random() * 1000),
        userEmail: cleanEmail,
        displayName: displayName || 'Jefatura Medicina Crítica HCE',
        userRole: userRole || 'Jefatura / Admin',
        connectedAt: nowIso,
        lastSeenAt: nowIso,
        durationSec: 0,
        durationLabel: '0 s',
        changesCount: 0,
        changeTypes: '',
        changesSummary: 'Conexión inicial al portal',
        dateYmd: todayStr,
        sessionStatus: 'active'
      };
      db.accessLogs.unshift(activeSess);
    }

    var connMs = new Date(activeSess.connectedAt).getTime();
    var dur = !isNaN(connMs) ? Math.max(0, Math.round((nowMs - connMs) / 1000)) : 0;
    activeSess.lastSeenAt = nowIso;
    activeSess.durationSec = dur;
    activeSess.durationLabel = formatDurPreview(dur);
    activeSess.sessionStatus = 'active';
    return activeSess;
  }

  function recordPreviewAuditAndAccess(actorEmail, action, target, details, tabName) {
    var nowIso = new Date().toISOString();
    var cleanEmail = String(actorEmail || 'hceumc@gmail.com').toLowerCase();
    db.auditLogs.unshift({
      id: 'aud_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      action: action,
      target: target,
      details: details || '',
      actorEmail: cleanEmail,
      createdAt: nowIso
    });
    var activeSess = touchPreviewAccessSession(cleanEmail, 'Jefatura Medicina Crítica HCE', 'Jefatura / Admin', true);
    activeSess.changesCount = Number(activeSess.changesCount || 0) + 1;
    var typesArr = activeSess.changeTypes ? activeSess.changeTypes.split(',').map(function (t) { return t.trim(); }).filter(Boolean) : [];
    if (typesArr.indexOf(action) === -1) typesArr.push(action);
    activeSess.changeTypes = typesArr.join(', ');
    var prevSum = (activeSess.changesSummary && activeSess.changesSummary !== 'Conexión inicial al portal') ? activeSess.changesSummary.split(' · ') : [];
    prevSum.unshift(action + ': ' + target);
    activeSess.changesSummary = prevSum.slice(0, 4).join(' · ');

    if (db.postgresConfig && db.postgresConfig.enabled && db.postgresConfig.realtimeOnMutation && db.postgresConfig.bridgeUrl) {
      db.postgresConfig.lastSyncAt = nowIso;
      db.postgresConfig.lastSyncStatus = 'ok';
      db.postgresConfig.totalEventsSynced = Number(db.postgresConfig.totalEventsSynced || 0) + 1;
      db.postgresConfig.lastSyncMessage = 'Tiempo real OK (' + (tabName || action) + ' · Vista Previa)';
    }
  }

  function jitter(val, d, min, max) {
    return Math.max(min, Math.min(max, Math.round(val + (Math.random() * 2 - 1) * d)));
  }

  function formatYmd(dt) {
    var y = dt.getFullYear();
    var m = String(dt.getMonth() + 1).padStart(2, '0');
    var d = String(dt.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }

  function buildDemoShiftsForRange(startDt, endDt) {
    var roleMap = {};
    (db.calendarRoles || []).forEach(function (r) { roleMap[r.key] = r; });
    var roster = [
      { staffName: 'Dr. Alejandro Vargas', roleCategory: 'intensivistas', title: 'Guardia Diurna UTI · Dr. Alejandro Vargas', hStart: 7, hEnd: 19, desc: 'Cobertura cubículos 1-10' },
      { staffName: 'Dra. Sofía Mendoza', roleCategory: 'intensivistas', title: 'Guardia Nocturna UTI · Dra. Sofía Mendoza', hStart: 19, hEnd: 31, desc: 'Turno nocturno Medicina Crítica' },
      { staffName: 'Dr. Gabriel Morales', roleCategory: 'residentes', title: 'Residente de Guardia · Dr. Gabriel Morales', hStart: 7, hEnd: 19, desc: 'Evoluciones y procedimientos UTI' },
      { staffName: 'Dra. Valentina Ríos', roleCategory: 'residentes', title: 'Residente Nocturno · Dra. Valentina Ríos', hStart: 19, hEnd: 31, desc: 'Guardia residente noche' },
      { staffName: 'Lcda. María Flores', roleCategory: 'enfermeria', title: 'Supervisión Enfermería · Lcda. María Flores', hStart: 7, hEnd: 19, desc: 'Cubículos 1-5 y Aislamiento' },
      { staffName: 'Lcdo. Luis Rodríguez', roleCategory: 'enfermeria', title: 'Turno Vespertino · Lcdo. Luis Rodríguez', hStart: 13, hEnd: 21, desc: 'UTI Coronaria' },
      { staffName: 'Dr. Ricardo Quintero', roleCategory: 'otras', title: 'Cardiología de Guardia · Dr. Ricardo Quintero', hStart: 8, hEnd: 20, desc: 'Interconsultas UTI y Hemodinamia' }
    ];
    var calNameMap = {};
    (db.availableCalendars || []).forEach(function (c) { calNameMap[c.id] = c.name; });
    var out = [];
    var cur = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate());
    while (cur <= endDt) {
      var daySeed = cur.getDate();
      roster.forEach(function (r, idx) {
        if (formatYmd(cur) !== formatYmd(new Date()) && (idx + daySeed) % 2 === 1) return;
        var st = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate(), r.hStart, 0, 0);
        var en = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate(), r.hEnd, 0, 0);
        var roleObj = roleMap[r.roleCategory] || (db.calendarRoles && db.calendarRoles[idx % db.calendarRoles.length]);
        if (!roleObj) return;
        out.push({
          id: 'ev_' + formatYmd(cur) + '_' + idx,
          title: r.title,
          staffName: r.staffName,
          description: r.desc,
          location: 'UTI - HCE Porlamar',
          start: st.toISOString(),
          end: en.toISOString(),
          allDay: false,
          roleCategory: roleObj.key,
          roleLabel: roleObj.label,
          calendarName: calNameMap[roleObj.calendarId] || roleObj.label
        });
      });
      cur.setDate(cur.getDate() + 1);
    }
    db.customShifts.forEach(function (cs) {
      var csDate = new Date(cs.start);
      if (csDate >= startDt && csDate <= endDt) out.push(cs);
    });
    out.sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
    return out;
  }

  function currentUserObj() {
    var adminGrp = (db.accessGroups || []).find(function (g) { return g.key === 'admin' || g.baseRole === 'admin'; });
    var staffRec = (db.staffList || []).find(function (s) { return String(s.email || '').toLowerCase() === 'hceumc@gmail.com'; });
    return {
      email: 'hceumc@gmail.com',
      displayName: 'Jefatura Medicina Crítica HCE',
      phone: (staffRec && staffRec.phone) || '',
      role: 'admin',
      roleKey: adminGrp ? adminGrp.key : 'admin',
      roleLabel: adminGrp ? adminGrp.name : 'Jefatura / Admin',
      isBootstrapAdmin: true,
      allowedSections: ['ocupacion', 'estadisticas', 'guardias', 'directorio', 'directorio_interno', 'clinico', 'chat', 'normativa', 'financiero', 'admin'],
      canAccessClinicalHistory: true,
      canEditMedicalOrders: true,
      canEditNursingFlowsheet: true,
      canBroadcastUrgentAlerts: true,
      canManageCalendarShifts: true,
      spreadsheetUrl: '#preview-google-sheet'
    };
  }

  function normalizeAgeConfigPreview(raw) {
    var def = {
      neonatalChronologicalMaxDays: 28,
      pretermWeeksThreshold: 37,
      neonatalCorrectedMaxDays: 28,
      pediatricMaxYears: 15,
      pediatricMaxMonths: 11,
      adultMinYears: 16,
      adultMinMonths: 0
    };
    var src = raw && typeof raw === 'object' ? raw : {};
    function clampInt(val, min, max, fb) {
      var n = Number(val);
      if (val === '' || val === null || val === undefined || isNaN(n)) return fb;
      return Math.max(min, Math.min(max, Math.round(n)));
    }
    var pedMaxYears = clampInt(src.pediatricMaxYears, 0, 25, def.pediatricMaxYears);
    var pedMaxMonths;
    if (src.pediatricMaxMonths !== '' && src.pediatricMaxMonths !== null && src.pediatricMaxMonths !== undefined && !isNaN(Number(src.pediatricMaxMonths))) {
      pedMaxMonths = clampInt(src.pediatricMaxMonths, 0, 11, def.pediatricMaxMonths);
    } else if (src.adultMinYears != null && Number(src.adultMinYears) > pedMaxYears) {
      pedMaxMonths = 11;
    } else {
      pedMaxMonths = def.pediatricMaxMonths;
    }
    var pedTotalMonths = pedMaxYears * 12 + pedMaxMonths;
    var adultTotalMonths = pedTotalMonths + 1;
    return {
      neonatalChronologicalMaxDays: clampInt(src.neonatalChronologicalMaxDays, 1, 180, def.neonatalChronologicalMaxDays),
      pretermWeeksThreshold: clampInt(src.pretermWeeksThreshold, 22, 40, def.pretermWeeksThreshold),
      neonatalCorrectedMaxDays: clampInt(src.neonatalCorrectedMaxDays, 1, 180, def.neonatalCorrectedMaxDays),
      pediatricMaxYears: pedMaxYears,
      pediatricMaxMonths: pedMaxMonths,
      adultMinYears: Math.floor(adultTotalMonths / 12),
      adultMinMonths: adultTotalMonths % 12
    };
  }

  function normalizeBirthDateYmdPreview(val) {
    if (!val) return '';
    var s = String(val).trim();
    var m = s.match(/^(\\d{4})-(\\d{2})-(\\d{2})/);
    if (!m) return '';
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return '';
    return m[1] + '-' + m[2] + '-' + m[3];
  }

  function calcAgeFromBirthDatePreview(birthYmd, refDateInput) {
    var clean = normalizeBirthDateYmdPreview(birthYmd);
    if (!clean) return null;
    var bp = clean.split('-');
    var birth = new Date(Number(bp[0]), Number(bp[1]) - 1, Number(bp[2]), 12, 0, 0, 0);
    var ref = new Date();
    if (refDateInput) {
      var parsedRef = new Date(refDateInput);
      if (!isNaN(parsedRef.getTime())) ref = new Date(parsedRef.getFullYear(), parsedRef.getMonth(), parsedRef.getDate(), 12, 0, 0, 0);
    } else {
      ref = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate(), 12, 0, 0, 0);
    }
    if (birth.getTime() > ref.getTime()) return null;
    var years = ref.getFullYear() - birth.getFullYear();
    var months = ref.getMonth() - birth.getMonth();
    var days = ref.getDate() - birth.getDate();
    if (days < 0) {
      var prevMonthLastDay = new Date(ref.getFullYear(), ref.getMonth(), 0).getDate();
      days += prevMonthLastDay;
      months -= 1;
    }
    if (months < 0) {
      months += 12;
      years -= 1;
    }
    if (years < 0) return null;
    var totalDays = Math.max(0, Math.floor((ref.getTime() - birth.getTime()) / 86400000));
    return { years: years, months: months, days: days, totalDays: totalDays };
  }

  function classifyAgePreview(patientLike, cfgInput) {
    var cfg = normalizeAgeConfigPreview(cfgInput || db.ageConfig);
    var p = patientLike || {};
    var birthDate = normalizeBirthDateYmdPreview(p.birthDate);
    var refDate = p.admittedAt || p.referenceDate || '';
    var dobAge = birthDate ? calcAgeFromBirthDatePreview(birthDate, refDate) : null;

    var rawAge = dobAge ? dobAge.years : ((p.age !== '' && p.age != null && !isNaN(Number(p.age))) ? Math.max(0, Math.floor(Number(p.age))) : 0);
    var hasInputMonths = p.ageMonths !== '' && p.ageMonths != null && !isNaN(Number(p.ageMonths));
    var hasInputDays = p.ageDays !== '' && p.ageDays != null && !isNaN(Number(p.ageDays));
    var rawAgeMonths = dobAge ? dobAge.months : (hasInputMonths ? Math.max(0, Math.min(11, Math.floor(Number(p.ageMonths)))) : 0);
    var rawAgeDaysInput = hasInputDays ? Math.max(0, Math.floor(Number(p.ageDays))) : 0;

    var rawDaysComp = 0;
    var totalAgeDays = 0;
    if (dobAge) {
      rawDaysComp = dobAge.days;
      totalAgeDays = dobAge.totalDays;
    } else if (rawAge === 0 && rawAgeMonths === 0 && rawAgeDaysInput > 30) {
      totalAgeDays = rawAgeDaysInput;
      rawAge = Math.floor(totalAgeDays / 365);
      var remAfterY = totalAgeDays - rawAge * 365;
      rawAgeMonths = Math.min(11, Math.floor(remAfterY / 30));
      rawDaysComp = Math.max(0, remAfterY - rawAgeMonths * 30);
    } else if (rawAge >= 2) {
      rawDaysComp = 0;
      totalAgeDays = Math.round((rawAge * 12 + rawAgeMonths) * 30.4375);
    } else {
      rawDaysComp = hasInputDays && rawAgeDaysInput <= 30 ? rawAgeDaysInput : 0;
      totalAgeDays = Math.round((rawAge * 12 + rawAgeMonths) * 30.4375) + rawDaysComp;
    }

    var isPretermInput = p.isPreterm === true || p.isPreterm === 'true' || p.isPreterm === 1;
    var rawGwInput = (p.gestationalWeeks !== '' && p.gestationalWeeks != null && !isNaN(Number(p.gestationalWeeks)))
      ? Math.max(20, Math.min(42, Number(p.gestationalWeeks)))
      : '';
    var effectiveGwForCalc = rawGwInput !== '' ? rawGwInput : (isPretermInput ? 34 : 39);
    var pretermActive = isPretermInput && effectiveGwForCalc < cfg.pretermWeeksThreshold;
    var correctedDays = pretermActive ? Math.round(totalAgeDays - (40 - effectiveGwForCalc) * 7) : totalAgeDays;

    var pedMaxTotalMonths = cfg.pediatricMaxYears * 12 + cfg.pediatricMaxMonths;
    var adultMinTotalMonths = pedMaxTotalMonths + 1;
    var patTotalMonths = rawAge >= 1
      ? (rawAge * 12 + rawAgeMonths)
      : (rawAgeMonths > 0 ? rawAgeMonths : Math.floor(totalAgeDays / 30.4375));

    function formatYm(y, m) {
      return y + 'a' + (m > 0 ? ' ' + m + 'm' : '');
    }

    var autoAgeGroup = 'Adulto';
    var isBoundaryAge = false;
    var boundaryReason = '';
    var allowedManualGroups = [];

    if (rawAge >= 1 || patTotalMonths > 11) {
      var boundaryMinMonths = Math.max(12, adultMinTotalMonths - 12);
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
      var evalDays = pretermActive ? correctedDays : totalAgeDays;
      var limitDays = pretermActive ? cfg.neonatalCorrectedMaxDays : cfg.neonatalChronologicalMaxDays;
      autoAgeGroup = evalDays <= limitDays ? 'Neonato' : 'Pediátrico';
      if (Math.abs(evalDays - limitDays) <= 7) {
        isBoundaryAge = true;
        allowedManualGroups = ['Neonato', 'Pediátrico'];
        boundaryReason = (pretermActive ? 'Edad corregida ' + correctedDays + 'd' : 'Edad cronológica ' + totalAgeDays + 'd') +
          ' en límite neonatal (' + limitDays + 'd ± 7d).';
      } else {
        boundaryReason = (pretermActive
          ? 'Prematuro ' + effectiveGwForCalc + ' sem: edad corregida ' + correctedDays + 'd vs límite ' + limitDays + 'd'
          : 'Edad cronológica ' + totalAgeDays + 'd vs límite ' + limitDays + 'd') + ' (' + autoAgeGroup + ' automático).';
      }
    }

    var explicitGroup = String(p.ageGroup || '').trim();
    var wantsManual = isBoundaryAge && (p.ageGroupManual === true || (explicitGroup && allowedManualGroups.indexOf(explicitGroup) !== -1 && explicitGroup !== autoAgeGroup));
    var finalGroup = (isBoundaryAge && allowedManualGroups.indexOf(explicitGroup) !== -1 && (p.ageGroupManual === true || explicitGroup !== autoAgeGroup))
      ? explicitGroup
      : autoAgeGroup;

    var isPediatric = finalGroup === 'Neonato' || finalGroup === 'Pediátrico';
    var storedMonths = '';
    var storedDays = '';
    if (rawAge < 2) {
      storedMonths = rawAgeMonths;
      storedDays = rawDaysComp;
    } else if (rawAge < 12) {
      storedMonths = rawAgeMonths;
      storedDays = '';
    } else {
      storedMonths = dobAge ? dobAge.months : '';
      storedDays = '';
    }

    var storedIsPreterm = isPediatric ? isPretermInput : '';
    var storedGw = isPediatric
      ? (rawGwInput !== '' ? rawGwInput : (isPretermInput ? 34 : ''))
      : '';

    return {
      birthDate: birthDate,
      age: rawAge,
      ageMonths: storedMonths,
      ageDays: storedDays,
      totalAgeDays: totalAgeDays,
      isPreterm: storedIsPreterm,
      gestationalWeeks: storedGw,
      isPediatric: isPediatric,
      correctedAgeDays: isPediatric ? correctedDays : '',
      autoAgeGroup: autoAgeGroup,
      isBoundaryAge: isBoundaryAge,
      boundaryReason: boundaryReason,
      allowedManualGroups: allowedManualGroups,
      ageGroupManual: Boolean(wantsManual && finalGroup !== autoAgeGroup),
      ageGroup: finalGroup
    };
  }

  function effectiveBrandingPreview() {
    if (db.branding.useGlobalBranding !== false) {
      return Object.assign({}, db.branding, {
        useGlobalBranding: true,
        centerName: db.globalCenterBranding.centerName,
        locationLabel: db.globalCenterBranding.locationLabel,
        logoUrl: db.globalCenterBranding.logoUrl,
        colors: Object.assign({}, db.globalCenterBranding.colors)
      });
    }
    return db.branding;
  }

  function snapshot() {
    // Telemetría de muestra eliminada: solo se muestra telemetría real desde el Visor/REST Mindray.
    var telemetry = {};
    var enrichedPatients = db.patients.map(function (p) {
      var cls = classifyAgePreview(p, db.ageConfig);
      return Object.assign({}, p, {
        birthDate: cls.birthDate,
        age: cls.age,
        ageMonths: cls.ageMonths,
        ageDays: cls.ageDays,
        totalAgeDays: cls.totalAgeDays,
        isPreterm: cls.isPreterm,
        gestationalWeeks: cls.gestationalWeeks,
        isPediatric: cls.isPediatric,
        correctedAgeDays: cls.correctedAgeDays,
        autoAgeGroup: cls.autoAgeGroup,
        isBoundaryAge: cls.isBoundaryAge,
        boundaryReason: cls.boundaryReason,
        allowedManualGroups: cls.allowedManualGroups,
        ageGroupManual: cls.ageGroupManual,
        ageGroup: cls.ageGroup
      });
    });
    var authSet = { 'hceumc@gmail.com': true };
    (db.accessGroups || []).forEach(function (g) {
      if (Array.isArray(g.allowedSections) && g.allowedSections.indexOf('clinico') !== -1) {
        String(g.entries || '').split(/[,\\s;]+/).forEach(function (e) {
          var em = e.trim().toLowerCase();
          if (em.indexOf('@') !== -1) authSet[em] = true;
        });
      }
    });
    (db.staffList || []).forEach(function (s) {
      if (!s.email || s.role === 'pending') return;
      var grp = (db.accessGroups || []).find(function (g) { return g.key === s.role || g.baseRole === s.role; });
      if (!grp || (grp.allowedSections || []).indexOf('clinico') !== -1) {
        authSet[String(s.email).trim().toLowerCase()] = true;
      }
    });
    db.telemetryConfig.authorizedEmails = Object.keys(authSet);
    return JSON.parse(JSON.stringify({
      branding: effectiveBrandingPreview(),
      globalCenterBranding: db.globalCenterBranding,
      areaLayout: db.areaLayout,
      areaSketch: db.areaSketch,
      ageConfig: db.ageConfig,
      accessSessionConfig: db.accessSessionConfig,
      telemetryConfig: db.telemetryConfig,
      beds: db.beds,
      patients: enrichedPatients,
      internalDirectory: db.internalDirectory,
      financialRecords: db.financialRecords,
      messages: db.messages,
      alerts: db.alerts,
      telemetry: telemetry,
      normativaConfig: db.normativaConfig,
      normativaDocs: (db.normativaDocs || []).filter(function (d) { return d.status !== 'deleted'; }),
      staffList: db.staffList,
      groupConfig: db.groupConfig,
      accessGroups: db.accessGroups,
      calendarConfig: db.calendarConfig,
      calendarRoles: db.calendarRoles,
      currentUser: currentUserObj(),
      isOnDutyToday: true,
      canManagePatients: true,
      databaseInfo: {
        spreadsheetId: 'preview-sheet-hce-uti',
        spreadsheetName: 'HCE_UTI_Base_Datos (Vista Previa)',
        spreadsheetUrl: '#preview-google-sheet',
        ownerEmail: 'hceumc@gmail.com',
        configRows: 13,
        encryptedConfigEnabled: true,
        encryptedConfigFileName: 'HCE_UTI_Config_Encriptado.json',
        encryptedConfigFileUrl: '',
        encryptedConfigKeyCount: 13,
        encryptedConfigUpdatedAt: new Date().toISOString(),
        encryptedConfigAlg: 'HCE-SHA256-CTR-HMAC256',
        legacyConfigSheetPresent: false,
        auditRows: db.auditLogs.length,
        bedsCount: db.beds.length,
        patientsCount: db.patients.length,
        hasRequiredTabs: true,
        knownBackupsCount: 1
      },
      auditLogs: db.auditLogs,
      accessLogs: db.accessLogs,
      postgresConfig: db.postgresConfig,
      utiRestConfig: db.utiRestConfig,
      portalExecUrl: '',
      mobileVerifyConfig: db.mobileVerifyConfig || { enableGmailVerify: true, enableGoogleChatVerify: false, hasGoogleChatWebhook: false, googleChatWebhookMasked: '', launcherAppUrl: '', mobileBridgeUrl: '', smsConfigured: false },
      matrixOriginInfo: {
        sourceAccount: 'hceumc@gmail.com',
        isMatrixSession: true,
        contactsCount: 3,
        contactsSyncedAt: new Date().toISOString(),
        calendarsCount: (db.availableCalendars || []).length,
        calendarsSyncedAt: new Date().toISOString(),
        groupsCount: (db.accessGroups || []).length,
        groupsSyncedAt: new Date().toISOString()
      },
      serverTime: new Date().toISOString()
    }));
  }

  function makeRunner(onOk, onErr) {
    var api = {
      withSuccessHandler: function (fn) { return makeRunner(fn, onErr); },
      withFailureHandler: function (fn) { return makeRunner(onOk, fn); },
      getInitialBundle: function () {
        setTimeout(function () {
          touchPreviewAccessSession('hceumc@gmail.com', 'Jefatura Medicina Crítica HCE', 'Jefatura / Admin', true);
          var today = formatYmd(new Date());
          var p = today.split('-');
          var startDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 0, 0, 0, 0);
          var endDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 23, 59, 59, 999);
          var winStartDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 14, 0, 0, 0, 0);
          var winEndDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + 21, 23, 59, 59, 999);
          var todayShiftsList = buildDemoShiftsForRange(startDt, endDt);
          onOk && onOk({
            user: currentUserObj(),
            snapshot: snapshot(),
            todayShiftsData: {
              mode: 'dia',
              anchorDate: today,
              todayYmd: today,
              rangeStart: today,
              rangeEnd: today,
              windowStart: formatYmd(winStartDt),
              windowEnd: formatYmd(winEndDt),
              calendarConfig: db.calendarConfig,
              calendarRoles: db.calendarRoles,
              calendarStatuses: (db.calendarRoles || []).map(function (r) {
                var cnt = todayShiftsList.filter(function (s) { return s.roleCategory === r.key; }).length;
                return { key: r.key, label: r.label, shiftGroup: r.shiftGroup || 'interno', calendarId: r.calendarId || '', status: cnt > 0 ? 'ok' : 'empty', rangeCount: cnt, httpCode: 200, error: '' };
              }),
              windowShifts: buildDemoShiftsForRange(winStartDt, winEndDt),
              shifts: todayShiftsList
            },
            availableCalendars: JSON.parse(JSON.stringify(db.availableCalendars))
          });
        }, 40);
      },
      getLiveSnapshot: function () {
        setTimeout(function () {
          var st = touchPreviewAccessSession('hceumc@gmail.com', 'Jefatura Medicina Crítica HCE', 'Jefatura / Admin', false);
          if (st && st.sessionExpired) {
            onOk && onOk({ sessionExpired: true, sessionExpiredReason: st.reason || 'inactivity_timeout', serverTime: new Date().toISOString() });
            return;
          }
          onOk && onOk(snapshot());
        }, 30);
      },
      closeUserAccessSession: function (reasonInput) {
        var reason = String(reasonInput || 'inactivity_timeout').toLowerCase();
        var tag = reason === 'manual' ? 'Sesión cerrada manualmente' : 'Sesión cerrada por inactividad';
        db.previewSessionClosed = true;
        var nowMs = Date.now();
        var nowIso = new Date(nowMs).toISOString();
        var activeSess = (db.accessLogs || []).find(function (a) {
          return String(a.userEmail || '').toLowerCase() === 'hceumc@gmail.com' && a.sessionStatus !== 'closed';
        });
        if (activeSess) {
          var connMs = new Date(activeSess.connectedAt).getTime();
          var dur = !isNaN(connMs) ? Math.max(0, Math.round((nowMs - connMs) / 1000)) : 0;
          activeSess.lastSeenAt = nowIso;
          activeSess.durationSec = dur;
          activeSess.durationLabel = formatDurPreview(dur);
          activeSess.sessionStatus = 'closed';
          if (String(activeSess.changesSummary || '').indexOf('Sesión cerrada') === -1) {
            activeSess.changesSummary = (activeSess.changesSummary ? (activeSess.changesSummary + ' · ') : '') + tag;
          }
        }
        onOk && onOk({ ok: true, closed: true, reason: reason });
      },
      admitPatient: function (form) {
        var nowMs = Date.now();
        var nowIso = new Date(nowMs).toISOString();
        var cleanName = String((form && form.fullName) || '').trim();
        var cleanBed = String((form && form.bedCode) || '').trim();
        var dup = db.patients.find(function (p) {
          if (p.status !== 'active') return false;
          if (String(p.bedId || '').trim() !== cleanBed) return false;
          if (String(p.fullName || '').trim().toLowerCase() !== cleanName.toLowerCase()) return false;
          var t = p.admittedAt ? new Date(p.admittedAt).getTime() : 0;
          return t && (nowMs - t) <= 30000;
        });
        if (dup) {
          onOk && onOk(snapshot());
          return;
        }
        var pid = 'pat_' + nowMs;
        var docName = String((form && form.attendingDoctor) || 'Por asignar').trim();
        var docMeta = form && form.attendingDoctorMeta && typeof form.attendingDoctorMeta === 'object' ? form.attendingDoctorMeta : null;
        var cls = classifyAgePreview({
          birthDate: form && form.birthDate,
          admittedAt: nowIso,
          age: form && form.age !== '' && form.age != null ? Number(form.age) : '',
          ageMonths: form && form.ageMonths !== '' && form.ageMonths != null ? Number(form.ageMonths) : '',
          ageDays: form && form.ageDays !== '' && form.ageDays != null ? Number(form.ageDays) : '',
          isPreterm: form && (form.isPreterm === true || form.isPreterm === 'true'),
          gestationalWeeks: form && form.gestationalWeeks !== '' && form.gestationalWeeks != null ? Number(form.gestationalWeeks) : '',
          ageGroup: form && form.ageGroup,
          ageGroupManual: Boolean(form && form.ageGroupManual === true)
        }, db.ageConfig);
        var isIso = Boolean(form && form.isolation);
        var isVent = Boolean(form && form.ventilated);
        var isVaso = Boolean(form && form.vasoactives);
        var validDest = ['Hospitalización', 'Hogar', 'Otra Institución', 'Morgue'];
        var sapsVal = (!cls.isPediatric && form && form.sapsIIScore !== '' && form.sapsIIScore != null) ? Number(form.sapsIIScore) : '';
        var prismVal = (cls.isPediatric && form && form.prismIIIScore !== '' && form.prismIIIScore != null) ? Number(form.prismIIIScore) : '';
        var careLv = (form && form.careLevel) ? String(form.careLevel) : ((isVent || isVaso || (!cls.isPediatric && sapsVal !== '' && sapsVal >= 10) || (cls.isPediatric && prismVal !== '' && prismVal >= 20)) ? 'Cuidados Intensivos' : 'Cuidados Intermedios');
        db.patients.push({
          id: pid,
          bedId: cleanBed,
          fullName: cleanName,
          documentId: String((form && form.documentId) || '').trim(),
          historyNumber: String((form && (form.historyNumber || form.documentId)) || pid).trim(),
          birthDate: cls.birthDate,
          age: cls.age,
          ageMonths: cls.ageMonths,
          ageDays: cls.ageDays,
          isPreterm: cls.isPreterm,
          gestationalWeeks: cls.gestationalWeeks,
          ageGroup: cls.ageGroup,
          ageGroupManual: cls.ageGroupManual,
          sex: String((form && form.sex) || 'M').trim(),
          bloodType: String((form && form.bloodType) || 'O+').trim(),
          admissionDiagnosis: String((form && form.diagnosis) || '').trim(),
          diagnosisCategory: String((form && form.diagnosisCategory) || (function (d) {
            var t = String(d || '').toLowerCase();
            if (/sepsis|s[eé]ptic|choque s|shock s|bacteriem|infecci/.test(t)) return 'Sepsis / Shock';
            if (/postop|post-op|revasculariz|resecci|laparotom|cirug|quir[uú]rg/.test(t)) return 'Postoperatorio';
            if (/neonat|prematur|rn\b/.test(t)) return 'Neonatal / Pediátrico';
            if (/infarto|coronari|cardio|edema agudo|arritm|bloqueo av|fibrilaci|insuficiencia card/.test(t)) return 'Cardiovascular';
            if (/neumon|sdra|asm[aá]t|bronquiolit|insuficiencia resp|epoc|respirat/.test(t)) return 'Respiratorio';
            if (/trauma|tce|craneo|acv|ictu|hemorragia cereb|epil[eé]pt|neurol/.test(t)) return 'Trauma / Neurológico';
            if (/cetoacidos|diab[eé]t|renal|metab[oó]l|electrol|hep[aá]t/.test(t)) return 'Metabólico / Renal';
            return 'Otros';
          })(form && form.diagnosis)).trim(),
          severity: String((form && form.severity) || 'Vigilancia').trim(),
          careLevel: careLv,
          apacheScore: cls.isPediatric ? '' : 14,
          sofaScore: cls.isPediatric ? '' : 4,
          sapsIIScore: sapsVal,
          prismIIIScore: prismVal,
          ventilated: isVent,
          vasoactives: isVaso,
          isolation: isIso,
          isolationType: isIso ? String((form && form.isolationType) || 'Infectocontagioso') : '',
          originUnit: String((form && form.originUnit) || ''),
          allergies: String((form && form.allergies) || 'Ninguna conocida').trim(),
          informedConsent: (form && form.informedConsent !== '' && form.informedConsent != null) ? Boolean(form.informedConsent === true || form.informedConsent === 'true') : '',
          authorizedCompanion: String((form && form.authorizedCompanion) || '').trim(),
          companionPhone: String((form && form.companionPhone) || '').trim(),
          attendingDoctor: docName,
          treatingDoctors: docName ? [{
            id: docMeta && docMeta.id ? docMeta.id : '',
            name: docName,
            role: docMeta && docMeta.role ? docMeta.role : 'Médico Tratante',
            specialty: docMeta && docMeta.specialty ? docMeta.specialty : '',
            phone: docMeta && docMeta.phone ? docMeta.phone : '',
            email: docMeta && docMeta.email ? docMeta.email : ''
          }] : [],
          status: 'active',
          admittedAt: nowIso,
          dischargeDestination: '',
          dischargedAt: '',
          referralEntity: '',
          dischargeOutcome: '',
          deathCause: ''
        });
        db.beds.forEach(function (b) {
          if (b.code === cleanBed) {
            b.status = 'occupied'; b.patientId = pid; b.patientName = cleanName; b.severity = String((form && form.severity) || 'Vigilancia'); b.ventilated = isVent; b.isolation = isIso; b.attendingDoctor = docName;
          }
        });
        onOk && onOk(snapshot());
      },
      dischargePatient: function (bedCode, patId, outcome, destination, referralEntity, deathCause) {
        var validDest = ['Hospitalización', 'Hogar', 'Otra Institución', 'Morgue'];
        var cleanDest = validDest.indexOf(String(destination || '')) !== -1 ? String(destination) : (outcome === 'transferred' ? 'Otra Institución' : 'Hospitalización');
        var isTrans = outcome === 'transferred' || cleanDest === 'Otra Institución';
        var nowIso = new Date().toISOString();
        var cleanCause = cleanDest === 'Morgue' ? String(deathCause || '').trim().slice(0, 300) : '';
        db.patients.forEach(function (p) {
          if (p.id === patId) {
            var admMs = p.admittedAt ? new Date(p.admittedAt).getTime() : NaN;
            var stayHours = !isNaN(admMs) ? Math.max(0, (Date.now() - admMs) / 3600000) : 0;
            p.status = isTrans ? 'transferred' : 'discharged';
            p.dischargeDestination = cleanDest;
            p.dischargedAt = nowIso;
            p.referralEntity = cleanDest === 'Otra Institución' ? String(referralEntity || '') : '';
            if (cleanDest === 'Morgue') {
              p.dischargeOutcome = stayHours > 24 ? 'Fallecido >24h (Atribuible)' : 'Fallecido ≤24h';
              p.deathCause = cleanCause;
            } else {
              p.dischargeOutcome = 'Vivo';
              p.deathCause = '';
            }
          }
        });
        db.beds.forEach(function (b) {
          if (b.code === bedCode) { b.status = 'cleaning'; b.patientId = ''; b.patientName = ''; b.severity = 'Disponible'; b.ventilated = false; b.attendingDoctor = ''; }
        });
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: isTrans ? 'TRANSFER_ICU' : 'DISCHARGE_ICU', target: bedCode, details: 'Egreso a: ' + cleanDest + (referralEntity ? ' (' + referralEntity + ')' : '') + (cleanCause ? ' · Causa: ' + cleanCause : ''), actorEmail: 'hceumc@gmail.com', createdAt: nowIso });
        onOk && onOk(snapshot());
      },
      markBedReady: function (bedCode) {
        db.beds.forEach(function (b) { if (b.code === bedCode) { b.status = 'available'; b.severity = 'Disponible'; } });
        onOk && onOk(snapshot());
      },
      getAvailableCalendars: function () {
        onOk && onOk(JSON.parse(JSON.stringify(db.availableCalendars)));
      },
      updateCalendarConfig: function (calCfgOrList) {
        if (Array.isArray(calCfgOrList)) {
          db.calendarRoles = calCfgOrList.map(function (r, idx) {
            return {
              key: r.key || ('rubro_' + (idx + 1)),
              label: r.label || ('Rubro ' + (idx + 1)),
              calendarId: r.calendarId || '',
              shiftGroup: r.shiftGroup === 'otros' ? 'otros' : 'interno',
              assignedEntries: r.assignedEntries || ''
            };
          });
        } else {
          db.calendarRoles = (db.calendarRoles || []).map(function (r) {
            return {
              key: r.key,
              label: r.label,
              calendarId: (calCfgOrList && calCfgOrList[r.key] != null) ? calCfgOrList[r.key] : r.calendarId,
              shiftGroup: r.shiftGroup || (r.key === 'otras' ? 'otros' : 'interno'),
              assignedEntries: r.assignedEntries || ''
            };
          });
        }
        var cfgMap = {};
        db.calendarRoles.forEach(function (r) { cfgMap[r.key] = r.calendarId; });
        db.calendarConfig = cfgMap;
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'CALENDAR_ROLES_CONFIG', target: 'Calendarios y Áreas de Guardia', details: JSON.stringify(db.calendarRoles), actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        var calSnap = snapshot();
        var activeCals = db.calendarRoles.filter(function (r) { return Boolean(r.calendarId); });
        calSnap.calendarSyncSummary = {
          calendarsChecked: activeCals.length,
          usersChecked: db.staffList.filter(function (s) { return s.role !== 'pending'; }).length,
          added: [],
          upgraded: [],
          alreadyHad: ['hceumc@gmail.com'],
          skipped: [],
          errors: [],
          message: 'Permisos de lectura sincronizados en ' + activeCals.length + ' calendario(s) para usuarios con acceso a Roles de Guardia (Vista Previa).'
        };
        onOk && onOk(calSnap);
      },
      getCalendarShifts: function (mode, dateStr) {
        var cleanMode = mode === 'semana' ? 'semana' : 'dia';
        var today = formatYmd(new Date());
        var ymd = /^\\d{4}-\\d{2}-\\d{2}$/.test(String(dateStr || '')) ? String(dateStr) : today;
        var p = ymd.split('-');
        var startDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 0, 0, 0, 0);
        var endDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 23, 59, 59, 999);
        if (cleanMode === 'semana') {
          var dow = startDt.getDay();
          var diffToMon = dow === 0 ? -6 : 1 - dow;
          startDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + diffToMon, 0, 0, 0, 0);
          endDt = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate() + 6, 23, 59, 59, 999);
        }
        var winStartDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 14, 0, 0, 0, 0);
        var winEndDt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + 21, 23, 59, 59, 999);
        var rangeShiftsList = buildDemoShiftsForRange(startDt, endDt);
        onOk && onOk({
          mode: cleanMode,
          anchorDate: ymd,
          todayYmd: today,
          rangeStart: formatYmd(startDt),
          rangeEnd: formatYmd(endDt),
          windowStart: formatYmd(winStartDt),
          windowEnd: formatYmd(winEndDt),
          calendarConfig: db.calendarConfig,
          calendarRoles: db.calendarRoles,
          calendarStatuses: (db.calendarRoles || []).map(function (r) {
            var cnt = rangeShiftsList.filter(function (s) { return s.roleCategory === r.key; }).length;
            if (!r.calendarId && db.calendarRoles.some(function (x) { return Boolean(x.calendarId); })) {
              return { key: r.key, label: r.label, shiftGroup: r.shiftGroup || 'interno', calendarId: '', status: 'unassigned', rangeCount: 0, httpCode: 0, error: 'Sin Google Calendar asignado en Configuración' };
            }
            return { key: r.key, label: r.label, shiftGroup: r.shiftGroup || 'interno', calendarId: r.calendarId || '', status: cnt > 0 ? 'ok' : 'empty', rangeCount: cnt, httpCode: 200, error: '' };
          }),
          windowShifts: buildDemoShiftsForRange(winStartDt, winEndDt),
          shifts: rangeShiftsList
        });
      },
      createCalendarShift: function (p) {
        var matchedRole = (db.calendarRoles || []).find(function (r) { return r.key === p.roleCategory; });
        var cat = matchedRole ? matchedRole.key : ((db.calendarRoles[0] && db.calendarRoles[0].key) || 'intensivistas');
        var rawParts = String(p.title || '').split(/[·|\-]+/);
        var staff = rawParts.length > 1 ? rawParts[rawParts.length - 1].trim() : p.title;
        db.customShifts.push({
          id: 'ev_new_' + Date.now(),
          title: p.title,
          staffName: staff,
          description: p.description || '',
          location: 'UTI - HCE Porlamar',
          start: p.startIso,
          end: p.endIso,
          allDay: false,
          roleCategory: cat,
          roleLabel: matchedRole ? matchedRole.label : cat,
          calendarName: 'Calendario configurado'
        });
        api.getCalendarShifts(p.mode || 'dia', p.anchorDate || formatYmd(new Date()));
      },
      getDirectoryContacts: function (_forceRefresh, scopeInput) {
        var cleanScope = (scopeInput === 'personal' || scopeInput === 'both') ? scopeInput : 'matrix';
        var matrixContacts = [
          { id: 'gc_1', name: 'Dr. Carlos Navarro', role: 'Cardiología · Interconsultas', specialty: 'Cardiología', phone: '+58 414 771 2201', email: 'cnavarro@hce.com.ve', source: 'Google Contacts (hceumc@gmail.com)', originType: 'matrix', originAccount: 'hceumc@gmail.com', labels: ['Cardiología', 'Interconsultas', 'Adulto'] },
          { id: 'gc_2', name: 'Dra. Elena Paredes', role: 'Infectología · Interconsultas', specialty: 'Infectología', phone: '+58 424 619 8840', email: 'eparedes@hce.com.ve', source: 'Google Contacts (hceumc@gmail.com)', originType: 'matrix', originAccount: 'hceumc@gmail.com', labels: ['Interconsultas', 'Adulto', 'Pediátrico'] },
          { id: 'gc_3', name: 'Dr. Luisana Márquez', role: 'Neonatología · Interconsultas', specialty: 'Neonatología', phone: '+58 412 908 3315', email: 'lmarquez@hce.com.ve', source: 'Google Contacts (hceumc@gmail.com)', originType: 'matrix', originAccount: 'hceumc@gmail.com', labels: ['Interconsultas', 'Neonato', 'Pediátrico'] }
        ];
        var personalContacts = [
          { id: 'gcp_1', name: 'Dr. Rafael Mendoza (Agenda Personal)', role: 'Nefrología · Contacto Personal', specialty: 'Nefrología', phone: '+58 414 555 0192', email: 'rmendoza.nefro@gmail.com', source: 'Google Contacts Personal (hceumc@gmail.com)', originType: 'personal', originAccount: 'hceumc@gmail.com', labels: ['Agenda Personal', 'Nefrología', 'Adulto'] },
          { id: 'gcp_2', name: 'Ing. José Gregorio Silva', role: 'Soporte Biomédico · Telemetría', specialty: 'Ingeniería Clínica', phone: '+58 412 555 0834', email: 'jsilva.biomed@gmail.com', source: 'Google Contacts Personal (hceumc@gmail.com)', originType: 'personal', originAccount: 'hceumc@gmail.com', labels: ['Agenda Personal', 'Biomédica'] }
        ];
        var outContacts = cleanScope === 'personal'
          ? personalContacts
          : (cleanScope === 'both' ? matrixContacts.concat(personalContacts) : matrixContacts);
        var labelSet = {};
        outContacts.forEach(function (c) {
          (c.labels || []).forEach(function (lbl) { labelSet[lbl] = true; });
        });
        onOk && onOk({
          contacts: outContacts,
          labels: Object.keys(labelSet).sort(),
          scope: cleanScope,
          sourceAccount: 'hceumc@gmail.com',
          personalAccount: 'hceumc@gmail.com',
          syncedAt: new Date().toISOString(),
          isMatrixOrigin: cleanScope !== 'personal',
          isMatrixSession: true,
          readOnly: true,
          needsMatrixSync: false
        });
      },
      getPatientClinicalData: function (pid) {
        onOk && onOk({ flowsheets: db.flowsheets[pid] || [], records: db.records[pid] || [] });
      },
      saveFlowsheet: function (pid, form) {
        db.flowsheets[pid] = db.flowsheets[pid] || [];
        db.flowsheets[pid].unshift({ hr: form.hr, sbp: form.sbp, dbp: form.dbp, map: Math.round((+form.sbp + 2 * +form.dbp) / 3), spo2: form.spo2, temp: 37.0, vasopressors: form.vasopressors, nursingNote: form.nursingNote, recordedByName: 'Jefatura HCE', createdAt: new Date().toISOString() });
        onOk && onOk({ flowsheets: db.flowsheets[pid], records: db.records[pid] || [] });
      },
      saveMedicalRecord: function (pid, form) {
        db.records[pid] = db.records[pid] || [];
        db.records[pid].unshift({ entryType: 'evolucion_soap', title: form.title, subjective: form.subjective, objective: form.objective, assessment: form.assessment, plan: form.plan, authorName: 'Jefatura HCE', createdAt: new Date().toISOString() });
        onOk && onOk({ flowsheets: db.flowsheets[pid] || [], records: db.records[pid] });
      },
      assignPatientTreatingDoctors: function (pid, doctorsList, ageGroup, historyNumber, ageDetails) {
        var cleanDocs = Array.isArray(doctorsList) ? doctorsList : [];
        var summaryStr = cleanDocs.map(function (d) { return d.name; }).join(', ') || 'Por asignar';
        var det = ageDetails && typeof ageDetails === 'object' ? ageDetails : {};
        db.patients.forEach(function (p) {
          if (p.id === pid) {
            p.treatingDoctors = cleanDocs;
            p.attendingDoctor = summaryStr;
            var cls = classifyAgePreview({
              birthDate: det.birthDate !== undefined ? det.birthDate : p.birthDate,
              admittedAt: p.admittedAt,
              age: det.age !== undefined && det.age !== '' ? det.age : p.age,
              ageMonths: det.ageMonths !== undefined && det.ageMonths !== '' ? det.ageMonths : p.ageMonths,
              ageDays: det.ageDays !== undefined ? det.ageDays : p.ageDays,
              isPreterm: det.isPreterm !== undefined ? det.isPreterm : p.isPreterm,
              gestationalWeeks: det.gestationalWeeks !== undefined && det.gestationalWeeks !== '' ? det.gestationalWeeks : p.gestationalWeeks,
              ageGroup: ageGroup || p.ageGroup,
              ageGroupManual: det.ageGroupManual !== undefined ? det.ageGroupManual : (Boolean(ageGroup) && p.ageGroup !== ageGroup)
            }, db.ageConfig);
            p.birthDate = cls.birthDate;
            p.age = cls.age;
            p.ageMonths = cls.ageMonths;
            p.ageDays = cls.ageDays;
            p.isPreterm = cls.isPreterm;
            p.gestationalWeeks = cls.gestationalWeeks;
            p.ageGroup = cls.ageGroup;
            p.ageGroupManual = cls.ageGroupManual;
            if (det.careLevel !== undefined) p.careLevel = det.careLevel;
            p.sapsIIScore = !cls.isPediatric ? (det.sapsIIScore !== undefined ? det.sapsIIScore : p.sapsIIScore) : '';
            p.prismIIIScore = cls.isPediatric ? (det.prismIIIScore !== undefined ? det.prismIIIScore : p.prismIIIScore) : '';
            if (det.ventilated !== undefined) p.ventilated = Boolean(det.ventilated);
            if (det.vasoactives !== undefined) p.vasoactives = Boolean(det.vasoactives);
            if (det.isolation !== undefined) p.isolation = Boolean(det.isolation);
            p.isolationType = p.isolation ? (det.isolationType !== undefined ? det.isolationType : (p.isolationType || 'Infectocontagioso')) : '';
            if (det.originUnit !== undefined) p.originUnit = det.originUnit;
            if (det.informedConsent !== undefined) p.informedConsent = det.informedConsent;
            if (det.authorizedCompanion !== undefined) p.authorizedCompanion = det.authorizedCompanion;
            if (det.companionPhone !== undefined) p.companionPhone = det.companionPhone;
            if (historyNumber) p.historyNumber = historyNumber;
            db.beds.forEach(function (b) {
              if (b.code === p.bedId) {
                b.attendingDoctor = summaryStr;
                b.ventilated = Boolean(p.ventilated);
                b.isolation = Boolean(p.isolation);
              }
            });
          }
        });
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'ASSIGN_TREATING_DOCTORS', target: pid, details: summaryStr, actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      updateNormativaConfig: function (payload) {
        var p = payload && typeof payload === 'object' ? payload : {};
        var cur = db.normativaConfig || {};
        db.normativaConfig = {
          versionLabel: String(p.versionLabel != null ? p.versionLabel : (cur.versionLabel || 'Versión 5 · 2025')).trim().slice(0, 80),
          driveFolderId: String(p.driveFolderId || cur.driveFolderId || '').trim(),
          driveFolderName: String(p.driveFolderName != null ? p.driveFolderName : (cur.driveFolderName || 'Normativa_UTI_HCE')).trim().slice(0, 120),
          driveFolderUrl: String(p.driveFolderUrl || '').trim(),
          sourcePdfUrl: String(p.sourcePdfUrl || cur.sourcePdfUrl || '').trim(),
          htmlFileId: String(p.htmlFileId || '').trim(),
          htmlFileUrl: String(p.htmlFileUrl || cur.htmlFileUrl || '').trim(),
          aiEndpointUrl: String(p.aiEndpointUrl || cur.aiEndpointUrl || '/api/normativa/convert-document').trim(),
          aiModel: (p.aiModel === 'gemini-4-hydrogen') ? 'gemini-4-hydrogen' : 'gemini-helium',
          aiPrompt: String(p.aiPrompt != null ? p.aiPrompt : (cur.aiPrompt || '')).trim() || cur.aiPrompt
        };
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'NORMATIVA_CONFIG', target: db.normativaConfig.versionLabel, details: 'Configuración y prompt IA actualizados', actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      saveNormativaAnnex: function (payload) {
        var p = payload && typeof payload === 'object' ? payload : {};
        var title = String(p.title || '').trim();
        if (!title) { onErr && onErr(new Error('El título del anexo es obligatorio.')); return; }
        var rawHtml = String(p.htmlContent || p.htmlFragment || '');
        var clean = rawHtml
          .replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link)\\b[^>]*>[\\s\\S]*?<\\/\\1>/gi, '')
          .replace(/<(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base)\\b[^>]*\\/?>/gi, '')
          .replace(/\\s+on[a-z]+\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)/gi, '')
          .replace(/(href|src)\\s*=\\s*("|')?\\s*(javascript|vbscript|data):[^"'\\s>]*\\2?/gi, '');
        var allowedTags = { h3:1, h4:1, h5:1, p:1, ul:1, ol:1, li:1, table:1, thead:1, tbody:1, tfoot:1, tr:1, th:1, td:1, blockquote:1, strong:1, b:1, em:1, i:1, u:1, br:1, hr:1, div:1, span:1, code:1, pre:1 };
        clean = clean.replace(/<\\/?([a-zA-Z0-9]+)(\\s[^>]*)?>/g, function (full, tag, attrs) {
          var low = String(tag || '').toLowerCase();
          if (!allowedTags[low]) return '';
          if (full.charAt(1) === '/') return '</' + low + '>';
          var ca = [];
          if (attrs) {
            var cm = attrs.match(/\\bclass\\s*=\\s*("([^"]*)"|'([^']*)')/i);
            if (cm) { var cv = String(cm[2] || cm[3] || '').replace(/[^a-zA-Z0-9_\\-\\s]/g, '').slice(0, 80); if (cv) ca.push('class="' + cv + '"'); }
            var cs = attrs.match(/\\bcolspan\\s*=\\s*"?(\\d{1,2})"?/i);
            if (cs) ca.push('colspan="' + cs[1] + '"');
            var rs = attrs.match(/\\browspan\\s*=\\s*"?(\\d{1,2})"?/i);
            if (rs) ca.push('rowspan="' + rs[1] + '"');
          }
          return '<' + low + (ca.length ? ' ' + ca.join(' ') : '') + (low === 'br' || low === 'hr' ? ' />' : '>');
        }).trim();
        db.normativaDocs.push({
          id: 'nrm_' + Date.now(),
          title: title,
          category: String(p.category || 'Anexo Operativo'),
          audience: String(p.audience || 'General'),
          summary: String(p.summary || ''),
          keywords: String(p.keywords || ''),
          sourceFileName: String(p.sourceFileName || ''),
          htmlContent: clean,
          createdByEmail: 'hceumc@gmail.com',
          createdByName: 'Jefatura Medicina Crítica HCE',
          createdAt: new Date().toISOString(),
          status: 'active'
        });
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'NORMATIVA_ANNEX_ADD', target: title, details: String(p.category || 'Anexo Operativo'), actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      deleteNormativaAnnex: function (annexId) {
        db.normativaDocs.forEach(function (d) { if (d.id === annexId) d.status = 'deleted'; });
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'NORMATIVA_ANNEX_DELETE', target: String(annexId || ''), details: 'Anexo retirado', actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      saveInternalExtension: function (form) {
        var found = false;
        db.internalDirectory.forEach(function (item) {
          if (form.id && item.id === form.id) {
            found = true;
            item.area = form.area;
            item.extension = form.extension;
            item.phone = form.phone || '';
            item.contactName = form.contactName || '';
            item.location = form.location || '';
            item.notes = form.notes || '';
          }
        });
        if (!found) {
          db.internalDirectory.push({
            id: 'int_' + Date.now(),
            area: form.area,
            extension: form.extension,
            phone: form.phone || '',
            contactName: form.contactName || '',
            location: form.location || '',
            notes: form.notes || ''
          });
        }
        onOk && onOk(snapshot());
      },
      deleteInternalExtension: function (id) {
        db.internalDirectory = db.internalDirectory.filter(function (x) { return x.id !== id; });
        onOk && onOk(snapshot());
      },
      saveFinancialRecord: function (form) {
        var gross = Number(form.grossAmount || 0);
        var retPct = Number(form.retentionPct != null && form.retentionPct !== '' ? form.retentionPct : 10);
        var retAmt = Number(((gross * retPct) / 100).toFixed(2));
        var netAmt = Number((gross - retAmt).toFixed(2));
        db.financialRecords.unshift({
          id: 'fin_' + Date.now(),
          doctorEmail: String(form.doctorEmail || '').toLowerCase(),
          doctorName: form.doctorName || '',
          period: form.period || '2026-11',
          concept: form.concept || '',
          patientRef: form.patientRef || '',
          bedCode: form.bedCode || '',
          grossAmount: gross,
          retentionPct: retPct,
          retentionAmount: retAmt,
          netAmount: netAmt,
          currency: 'USD',
          status: form.status || 'Pendiente',
          paymentDate: form.status === 'Pagado' ? formatYmd(new Date()) : '',
          notes: ''
        });
        onOk && onOk(snapshot());
      },
      updateFinancialStatus: function (id, newStatus) {
        db.financialRecords.forEach(function (r) {
          if (r.id === id) {
            r.status = newStatus;
            r.paymentDate = newStatus === 'Pagado' ? formatYmd(new Date()) : '';
          }
        });
        onOk && onOk(snapshot());
      },
      updateBrandingConfig: function (payload) {
        if (payload && typeof payload === 'object') {
          db.branding = Object.assign({}, db.branding, payload, {
            colors: Object.assign({}, db.branding.colors, payload.colors || {})
          });
          if (db.branding.useGlobalBranding !== false) {
            db.globalCenterBranding = {
              centerName: db.branding.centerName,
              locationLabel: db.branding.locationLabel,
              logoUrl: db.branding.logoUrl,
              colors: Object.assign({}, db.branding.colors)
            };
          }
        }
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'BRANDING_CONFIG', target: db.branding.centerName + ' · ' + db.branding.areaName, details: db.branding.useGlobalBranding !== false ? 'Definición global y unidad actualizadas' : 'Identidad local de unidad actualizada', actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      updateAreaLayoutConfig: function (payload) {
        try {
          var src = payload && typeof payload === 'object' ? payload : {};
          var floorLoc = String(src.floorLocation || db.areaLayout.floorLocation || 'Piso 2').trim();
          var rawWings = Array.isArray(src.wings) ? src.wings : db.areaLayout.wings;
          var cleanWings = [];
          var seenW = {};
          rawWings.forEach(function (w, idx) {
            var nm = String(typeof w === 'string' ? w : (w && w.name) || '').trim();
            if (!nm || seenW[nm.toLowerCase()]) return;
            seenW[nm.toLowerCase()] = true;
            cleanWings.push({ id: (w && w.id) || ('wing_' + idx), name: nm, floorNote: String((w && w.floorNote) || '').trim() });
          });
          if (cleanWings.length === 0) cleanWings = db.areaLayout.wings.slice();
          db.areaLayout = { floorLocation: floorLoc, wings: cleanWings };

          if (Array.isArray(src.beds)) {
            var existingById = {};
            db.beds.forEach(function (b) { existingById[String(b.id || b.code)] = b; });
            var keptIds = {};
            var seenCodes = {};
            var nextBeds = [];
            var fallbackWing = cleanWings[0].name;
            for (var i = 0; i < src.beds.length; i++) {
              var ib = src.beds[i] || {};
              var rawCode = String(ib.code || ib.bedNumber || '').trim();
              if (!rawCode) continue;
              if (seenCodes[rawCode.toLowerCase()]) {
                throw new Error('Identificador de cama duplicado: ' + rawCode);
              }
              seenCodes[rawCode.toLowerCase()] = true;
              var prev = existingById[String(ib.id || rawCode)] || db.beds.find(function (eb) { return String(eb.code || '').toLowerCase() === rawCode.toLowerCase(); }) || null;
              if (prev) keptIds[String(prev.id)] = true;
              var wingName = String(ib.area || (prev && prev.area) || fallbackWing).trim() || fallbackWing;
              nextBeds.push({
                id: prev ? prev.id : String(ib.id || rawCode),
                bedNumber: ib.bedNumber !== '' && ib.bedNumber != null ? ib.bedNumber : (i + 1),
                code: rawCode,
                area: wingName,
                status: prev ? prev.status : 'available',
                patientId: prev ? prev.patientId : '',
                patientName: prev ? prev.patientName : '',
                severity: prev ? prev.severity : 'Disponible',
                ventilated: prev ? Boolean(prev.ventilated) : false,
                isolation: ib.isolation !== undefined ? Boolean(ib.isolation) : (prev ? Boolean(prev.isolation) : false),
                attendingDoctor: prev ? prev.attendingDoctor : '',
                assignedNurse: ib.assignedNurse || (prev && prev.assignedNurse) || 'Por asignar'
              });
            }
            for (var j = 0; j < db.beds.length; j++) {
              var eb = db.beds[j];
              if (!keptIds[String(eb.id)] && eb.status === 'occupied') {
                throw new Error('No se puede eliminar la cama ocupada ' + eb.code + '. Egresa al paciente primero.');
              }
            }
            db.beds = nextBeds;
          }
          db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'AREA_LAYOUT_CONFIG', target: floorLoc, details: db.beds.length + ' camas en ' + cleanWings.length + ' alas', actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
          onOk && onOk(snapshot());
        } catch (err) {
          if (onErr) onErr(err);
          else throw err;
        }
      },
      saveAreaSketchConfig: function (payload) {
        var src = payload && typeof payload === 'object' ? payload : {};
        var cw = Math.max(600, Math.min(2000, Math.round(Number(src.canvasWidth) || 900)));
        var ch = Math.max(400, Math.min(1600, Math.round(Number(src.canvasHeight) || 540)));
        var gs = Math.max(5, Math.min(40, Math.round(Number(src.gridSize) || 10)));
        var items = Array.isArray(src.items) ? src.items.map(function (it, idx) {
          var w = Math.max(36, Math.min(cw, Math.round(Number(it.width) || 90)));
          var h = Math.max(36, Math.min(ch, Math.round(Number(it.height) || 90)));
          return {
            id: String(it.id || ('sk_' + idx)),
            kind: String(it.kind || 'cubiculo'),
            label: String(it.label || 'Elemento'),
            borderColor: String(it.borderColor || '#0B2D52'),
            fillColor: String(it.fillColor || '#EFF6FF'),
            x: Math.max(0, Math.min(cw - w, Math.round(Number(it.x) || 0))),
            y: Math.max(0, Math.min(ch - h, Math.round(Number(it.y) || 0))),
            width: w,
            height: h,
            linkedBedCode: String(it.linkedBedCode || ''),
            dependencyType: String(it.dependencyType || '')
          };
        }) : [];
        db.areaSketch = { canvasWidth: cw, canvasHeight: ch, gridSize: gs, items: items, updatedAt: new Date().toISOString() };
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'AREA_SKETCH_CONFIG', target: 'Croquis del Área', details: items.length + ' piezas', actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      updateAgeConfig: function (payload) {
        db.ageConfig = normalizeAgeConfigPreview(payload);
        db.auditLogs.unshift({
          id: 'aud_' + Date.now(),
          action: 'AGE_CONFIG',
          target: 'Edades y Grupos Etarios',
          details: 'Neonato <= ' + db.ageConfig.neonatalChronologicalMaxDays + 'd (corr <= ' + db.ageConfig.neonatalCorrectedMaxDays + 'd, EG<' + db.ageConfig.pretermWeeksThreshold + 's) | Ped <= ' + db.ageConfig.pediatricMaxYears + 'a ' + db.ageConfig.pediatricMaxMonths + 'm | Adulto >= ' + db.ageConfig.adultMinYears + 'a ' + db.ageConfig.adultMinMonths + 'm',
          actorEmail: 'hceumc@gmail.com',
          createdAt: new Date().toISOString()
        });
        onOk && onOk(snapshot());
      },
      updateTelemetryConfig: function (payload) {
        var rawUrl = String((payload && payload.telemetryUrl) || '').trim();
        var defUrl = 'https://script.google.com/macros/s/AKfycbyuvcwYRFo-cV9dqm6VlBkuUo-HO2171qfEJnNOoMTXgKrrythJwz6jRVRNDNPq1Zo5/exec';
        var rawRot = Number(payload && payload.defaultRotSec);
        var rotSec = (payload && payload.defaultRotSec != null && !isNaN(rawRot)) ? Math.max(5, Math.min(300, Math.round(rawRot))) : 30;
        db.telemetryConfig = Object.assign({}, db.telemetryConfig, {
          telemetryUrl: /^https?:\\/\\/[^\\s"'<>]+$/i.test(rawUrl) ? rawUrl : defUrl,
          defaultRotSec: rotSec,
          telemetryScriptId: String((payload && payload.telemetryScriptId) || '').trim(),
          telemetrySheetId: String((payload && payload.telemetrySheetId) || '').trim()
        });
        db.auditLogs.unshift({
          id: 'aud_' + Date.now(),
          action: 'TELEMETRY_CONFIG',
          target: 'Acceso a Página de Telemetría',
          details: db.telemetryConfig.telemetryUrl + ' | rot=' + rotSec + 's',
          actorEmail: 'hceumc@gmail.com',
          createdAt: new Date().toISOString()
        });
        var s = snapshot();
        s.telemetrySyncSummary = {
          usersAuthorized: (s.telemetryConfig.authorizedEmails || []).length,
          authorizedEmails: s.telemetryConfig.authorizedEmails || [],
          added: [],
          revoked: [],
          alreadyHad: [],
          skipped: [],
          errors: [],
          message: 'Lista TELEMETRY_AUTHORIZED_USERS actualizada para ' + (s.telemetryConfig.authorizedEmails || []).length + ' cuenta(s) con Acceso Clínico y Telemetría (Vista Previa).'
        };
        onOk && onOk(s);
      },
      ensureBrandingDriveFolder: function (folderId, folderName) {
        db.branding.driveFolderId = folderId || db.branding.driveFolderId || 'drv_portal_hce_demo';
        db.branding.driveFolderName = folderName || db.branding.driveFolderName || 'Portal_Clinico_Imagenes';
        db.branding.driveFolderUrl = 'https://drive.google.com/drive/folders/' + db.branding.driveFolderId;
        onOk && onOk({
          folderId: db.branding.driveFolderId,
          folderName: db.branding.driveFolderName,
          folderUrl: db.branding.driveFolderUrl,
          files: db.driveFiles,
          branding: effectiveBrandingPreview(),
          snapshot: snapshot()
        });
      },
      uploadBrandingMedia: function (kind, slotIndex, fileName, mimeType, base64Data, folderId) {
        var safeMime = String(mimeType || 'image/webp').toLowerCase();
        var rawName = String(fileName || 'imagen_subida.webp');
        var safeName = safeMime === 'image/webp' && !/\.webp$/i.test(rawName)
          ? (rawName.replace(/\.[^.]+$/, '') + '.webp')
          : rawName;
        var dataUrl = 'data:' + safeMime + ';base64,' + (base64Data || '');
        if (kind === 'logo') {
          db.branding.logoUrl = dataUrl;
          if (db.branding.useGlobalBranding !== false) {
            db.globalCenterBranding.logoUrl = dataUrl;
          }
        } else if (kind === 'carousel') {
          var idx = Number(slotIndex);
          if (!isNaN(idx) && idx >= 0 && idx < db.branding.carouselImages.length) {
            db.branding.carouselImages[idx] = dataUrl;
          } else {
            db.branding.carouselImages.push(dataUrl);
          }
        }
        db.driveFiles.unshift({ id: 'drv_' + Date.now(), name: safeName, mimeType: safeMime, url: dataUrl });
        onOk && onOk({
          fileId: db.driveFiles[0].id,
          fileName: db.driveFiles[0].name,
          fileUrl: dataUrl,
          folderId: folderId || db.branding.driveFolderId,
          folderName: db.branding.driveFolderName,
          folderUrl: db.branding.driveFolderUrl,
          files: db.driveFiles,
          branding: effectiveBrandingPreview(),
          snapshot: snapshot()
        });
      },
      sendCaseMessage: function (ch, _name, body, prio) {
        db.messages.push({ id: 'm_' + Date.now(), channelId: ch, senderName: 'Jefatura HCE', senderRole: 'admin', body: body, priority: prio, createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      broadcastUrgentAlert: function (type, bed, _pat, msg) {
        db.alerts.unshift({ id: 'a_' + Date.now(), alertType: type, bedCode: bed, message: msg, status: 'active', createdAt: new Date().toISOString() });
        onOk && onOk(snapshot());
      },
      acknowledgeAlert: function (id) {
        db.alerts.forEach(function (a) { if (a.id === id) a.status = 'acknowledged'; });
        onOk && onOk(snapshot());
      },
      updateGroupConfig: function (a, d, n) {
        if (Array.isArray(a)) {
          db.accessGroups = a.map(function (g, idx) {
            return {
              key: g.key || ('acceso_' + (idx + 1)),
              name: g.name || ('Rubro ' + (idx + 1)),
              baseRole: g.baseRole || 'doctor',
              entries: g.entries || '',
              allowedSections: Array.isArray(g.allowedSections) ? g.allowedSections : []
            };
          });
          var findEnt = function (k) {
            var f = db.accessGroups.find(function (g) { return g.key === k || g.baseRole === k; });
            return f ? f.entries : '';
          };
          db.groupConfig = { admin: findEnt('admin'), doctor: findEnt('doctor'), nurse: findEnt('nurse') };
        } else {
          db.groupConfig = { admin: a, doctor: d, nurse: n };
        }
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'GOOGLE_GROUPS_CONFIG', target: 'Autorizaciones RBAC', details: db.accessGroups.map(function (g) { return g.name; }).join(', '), actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        var grpSnap = snapshot();
        var grpCalCount = (db.calendarRoles || []).filter(function (r) { return Boolean(r.calendarId); }).length;
        grpSnap.calendarSyncSummary = {
          calendarsChecked: grpCalCount,
          usersChecked: db.staffList.filter(function (s) { return s.role !== 'pending'; }).length,
          added: [],
          upgraded: [],
          alreadyHad: ['hceumc@gmail.com'],
          skipped: [],
          errors: [],
          message: 'Permisos de lectura verificados en ' + grpCalCount + ' calendario(s) de guardia (Vista Previa).'
        };
        grpSnap.driveSyncSummary = {
          added: [],
          alreadyHad: ['hceumc@gmail.com'],
          skipped: [],
          message: 'Autorizaciones guardadas, Google Sheet compartido y permisos de calendarios sincronizados (Vista Previa).'
        };
        onOk && onOk(grpSnap);
      },
      addAuthorizedStaffUser: function (email, displayName, roleKey, _spec, phone) {
        var clean = String(email || '').trim().toLowerCase();
        var cleanPhone = String(phone || '').trim();
        if (cleanPhone) {
          var digits = cleanPhone.replace(/\D/g, '');
          if (digits.length < 8 || digits.length > 15) {
            onErr && onErr(new Error('Número móvil inválido. Usa formato internacional (8 a 15 dígitos).'));
            return;
          }
          cleanPhone = '+' + digits;
        }
        try {
          fetch('/api/preview/rbac-phone', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: clean, phone: cleanPhone })
          }).catch(function () {});
        } catch (_e) {}
        var exists = db.staffList.some(function (s) { return s.email === clean; });
        if (exists) {
          db.staffList.forEach(function (s) {
            if (s.email === clean) {
              s.role = roleKey || 'doctor';
              if (displayName) s.displayName = displayName;
              if (cleanPhone) s.phone = cleanPhone;
              s.authSource = 'Aprobado manualmente por Jefatura';
            }
          });
        } else if (clean) {
          db.staffList.push({
            email: clean,
            displayName: displayName || clean.split('@')[0],
            role: roleKey || 'doctor',
            phone: cleanPhone,
            authSource: 'Aprobado manualmente por Jefatura'
          });
        }
        var snap = snapshot();
        var activeCals = (db.calendarRoles || []).filter(function (r) { return Boolean(r.calendarId); });
        snap.calendarSyncSummary = {
          calendarsChecked: activeCals.length,
          usersChecked: db.staffList.filter(function (s) { return s.role !== 'pending'; }).length,
          added: clean ? [clean + ' (' + activeCals.length + ' cal)'] : [],
          upgraded: [],
          alreadyHad: [],
          skipped: [],
          errors: [],
          message: clean ? ('Lectura en ' + activeCals.length + ' calendario(s) de guardia habilitada para ' + clean + ' (Vista Previa).') : ''
        };
        snap.driveSyncSummary = {
          added: clean ? [clean] : [],
          alreadyHad: [],
          skipped: [],
          message: 'Usuario ' + clean + ' pre-autorizado y con acceso al Google Sheet y calendarios listo (Vista Previa).'
        };
        onOk && onOk(snap);
      },
      updateStaffPermissions: function (email, u) {
        if (u && Object.prototype.hasOwnProperty.call(u, 'phone')) {
          var rawPh = String(u.phone || '').trim();
          var normPh = '';
          if (rawPh) {
            var phDigits = rawPh.replace(/\D/g, '');
            if (phDigits.length < 8 || phDigits.length > 15) {
              onErr && onErr(new Error('Número móvil inválido. Usa formato internacional (8 a 15 dígitos).'));
              return;
            }
            normPh = '+' + phDigits;
          }
          try {
            fetch('/api/preview/rbac-phone', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email: String(email || '').trim().toLowerCase(), phone: normPh })
            }).catch(function () {});
          } catch (_e) {}
        }
        db.staffList.forEach(function (s) {
          if (String(s.email || '').toLowerCase() === String(email || '').toLowerCase()) {
            if (u && u.role) s.role = u.role;
            if (u && Object.prototype.hasOwnProperty.call(u, 'phone')) {
              var rp = String(u.phone || '').trim();
              s.phone = rp ? ('+' + rp.replace(/\D/g, '')) : '';
            }
            if (u && Object.prototype.hasOwnProperty.call(u, 'customAllowedSections')) {
              if (u.customAllowedSections === null || u.customAllowedSections === '') {
                s.customAllowedSections = '';
              } else if (Array.isArray(u.customAllowedSections)) {
                s.customAllowedSections = u.customAllowedSections.length ? JSON.stringify(u.customAllowedSections) : '__NONE__';
                s.authSource = 'Aprobado manualmente por Jefatura';
              }
            }
          }
        });
        var snap = snapshot();
        var activeCals = (db.calendarRoles || []).filter(function (r) { return Boolean(r.calendarId); });
        snap.calendarSyncSummary = {
          calendarsChecked: activeCals.length,
          usersChecked: db.staffList.filter(function (s) { return s.role !== 'pending'; }).length,
          added: [email + ' (' + activeCals.length + ' cal)'],
          upgraded: [],
          alreadyHad: [],
          skipped: [],
          errors: [],
          message: 'Permisos de lectura en ' + activeCals.length + ' calendario(s) sincronizados para ' + email + ' (Vista Previa).'
        };
        onOk && onOk(snap);
      },
      recoverDatabaseSpreadsheet: function (manualIdOrUrl) {
        var snap = snapshot();
        db.auditLogs.unshift({
          id: 'aud_' + Date.now(),
          action: 'DB_RECOVERY',
          target: manualIdOrUrl || 'HCE_UTI_Base_Datos',
          details: 'Vista previa de recuperación automática en Drive',
          actorEmail: 'hceumc@gmail.com',
          createdAt: new Date().toISOString()
        });
        snap = snapshot();
        onOk && onOk({
          recoveredId: snap.databaseInfo.spreadsheetId,
          spreadsheetName: snap.databaseInfo.spreadsheetName,
          spreadsheetUrl: snap.databaseInfo.spreadsheetUrl,
          message: 'Conectado a "' + snap.databaseInfo.spreadsheetName + '" (' + snap.databaseInfo.configRows + ' claves encriptadas, ' + snap.databaseInfo.auditRows + ' bitácora).',
          databaseInfo: snap.databaseInfo,
          snapshot: snap
        });
      },
      exportEncryptedConfigJson: function () {
        var nowIso = new Date().toISOString();
        var env = {
          v: 1,
          alg: 'HCE-SHA256-CTR-HMAC256',
          updatedAt: nowIso,
          keyCount: 13,
          iv: 'cHJldmlldy1pdi0xNmJ5dGU=',
          ct: 'cHJldmlldy1jaXBoZXJ0ZXh0LWVuY3J5cHRlZC1qc29u',
          mac: 'cHJldmlldy1obWFjLXNoYTI1Ni10YWctMjU2Yml0cw=='
        };
        onOk && onOk({
          ok: true,
          fileName: 'HCE_UTI_Config_Encriptado.json',
          alg: env.alg,
          keyCount: env.keyCount,
          updatedAt: env.updatedAt,
          driveFileUrl: '',
          jsonText: JSON.stringify(env, null, 2)
        });
      },
      syncDatabasePermissions: function () {
        var snap = snapshot();
        var activeCals = (db.calendarRoles || []).filter(function (r) { return Boolean(r.calendarId); });
        var calRes = {
          calendarsChecked: activeCals.length,
          usersChecked: db.staffList.filter(function (s) { return s.role !== 'pending'; }).length,
          added: [],
          upgraded: [],
          alreadyHad: ['hceumc@gmail.com'],
          skipped: [],
          errors: [],
          message: 'Lectura verificada en ' + activeCals.length + ' calendario(s) de guardia (Vista Previa).'
        };
        onOk && onOk({
          added: [],
          alreadyHad: ['hceumc@gmail.com'],
          skipped: [],
          calendarSyncSummary: calRes,
          message: 'Permisos de vista previa sincronizados en Drive y ' + activeCals.length + ' calendario(s) de guardia.',
          databaseInfo: snap.databaseInfo,
          snapshot: snap
        });
      },
      syncGuardiasCalendarPermissions: function () {
        var snap = snapshot();
        var activeCals = (db.calendarRoles || []).filter(function (r) { return Boolean(r.calendarId); });
        var usersCount = db.staffList.filter(function (s) { return s.role !== 'pending'; }).length;
        var calRes = {
          calendarsChecked: activeCals.length,
          usersChecked: usersCount,
          added: [],
          upgraded: [],
          alreadyHad: ['hceumc@gmail.com'],
          skipped: [],
          errors: [],
          message: 'Permisos lector verificados en ' + activeCals.length + ' calendario(s) matriz para ' + usersCount + ' cuenta(s) autorizada(s) (Vista Previa).'
        };
        onOk && onOk({
          calendarSyncSummary: calRes,
          message: calRes.message,
          snapshot: snap
        });
      },
      syncMatrixOriginResources: function () {
        var snap = snapshot();
        var calsCount = (db.availableCalendars || []).length;
        var msg = 'Cuenta matriz (hceumc@gmail.com) sincronizada en Vista Previa: 3 contactos · ' + calsCount + ' calendarios · ' + (db.accessGroups || []).length + ' grupos · Permisos lector verificados para usuarios autorizados.';
        db.auditLogs.unshift({ id: 'aud_' + Date.now(), action: 'MATRIX_ORIGIN_SYNC', target: 'hceumc@gmail.com', details: msg, actorEmail: 'hceumc@gmail.com', createdAt: new Date().toISOString() });
        onOk && onOk({
          isMatrixSession: true,
          sourceAccount: 'hceumc@gmail.com',
          contactsCount: 3,
          calendarsCount: calsCount,
          groupsCount: (db.accessGroups || []).length,
          message: msg,
          snapshot: snapshot()
        });
      },
      syncTelemetryAccessPermissions: function () {
        var snap = snapshot();
        var emails = (snap.telemetryConfig && snap.telemetryConfig.authorizedEmails) || ['hceumc@gmail.com'];
        var telRes = {
          usersAuthorized: emails.length,
          authorizedEmails: emails,
          added: [],
          revoked: [],
          alreadyHad: emails,
          skipped: [],
          errors: [],
          message: 'Autorizaciones de telemetría verificadas para ' + emails.length + ' cuenta(s) con Acceso Clínico y Telemetría (Vista Previa).'
        };
        onOk && onOk({
          telemetrySyncSummary: telRes,
          message: telRes.message,
          snapshot: snap
        });
      },
      getTelemetryViewerUrl: function (modeInput, bedInput, rotInput) {
        var snap = snapshot();
        var base = (snap.telemetryConfig && snap.telemetryConfig.telemetryUrl) || '';
        var m = String(modeInput || '').trim().toLowerCase();
        var b = String(bedInput || '').trim();
        var finalMode = m === 'visor' ? 'visor' : ((m === 'visor_por_cama' || (b && m !== 'central')) ? (b ? 'visor_por_cama' : 'central') : 'central');
        var url = base + '?mode=' + encodeURIComponent(finalMode) + (finalMode === 'visor_por_cama' ? '&bed=' + encodeURIComponent(b) : '');
        if (finalMode === 'visor' && rotInput && Number(rotInput) !== 30) {
          url += '&rot=' + encodeURIComponent(String(Math.max(5, Math.min(300, Math.round(Number(rotInput))))));
        }
        onOk && onOk({ url: url, mode: finalMode, bed: b, authorized: true, userEmail: 'hceumc@gmail.com' });
      },
      updateAccessSessionConfig: function (payload) {
        var n = Number(payload && payload.inactivityTimeoutSec);
        var sec = (!isNaN(n) && isFinite(n)) ? Math.max(15, Math.min(900, Math.round(n))) : 900;
        db.accessSessionConfig = { inactivityTimeoutSec: sec };
        recordPreviewAuditAndAccess('hceumc@gmail.com', 'ACCESS_SESSION_CONFIG', 'Inactividad de Sesión', 'Límite de inactividad configurado en ' + sec + ' segundos (' + formatDurPreview(sec) + ')', 'Config');
        onOk && onOk(snapshot());
      },
      getPostgresBootstrapSqlPreview: function (schemaInput) {
        var schemaName = String(schemaInput || db.postgresConfig.schema || 'public').trim().replace(/[^a-zA-Z0-9_]/g, '') || 'public';
        var qSchema = '"' + schemaName + '"';
        var stmts = [
          'CREATE SCHEMA IF NOT EXISTS ' + qSchema + ';',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_sheets_realtime_events (\\n  id BIGSERIAL PRIMARY KEY,\\n  event_id VARCHAR(80) UNIQUE NOT NULL,\\n  event_type VARCHAR(40) NOT NULL,\\n  spreadsheet_id VARCHAR(120) NOT NULL,\\n  tab_name VARCHAR(80),\\n  operation VARCHAR(32),\\n  actor_email VARCHAR(160),\\n  payload_json JSONB NOT NULL,\\n  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()\\n);',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_sheets_snapshot_rows (\\n  spreadsheet_id VARCHAR(120) NOT NULL,\\n  tab_name VARCHAR(80) NOT NULL,\\n  row_index INTEGER NOT NULL,\\n  row_data JSONB NOT NULL,\\n  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),\\n  PRIMARY KEY (spreadsheet_id, tab_name, row_index)\\n);',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_config (key VARCHAR(120) PRIMARY KEY, value TEXT, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_staff_users (email VARCHAR(160) PRIMARY KEY, display_name VARCHAR(160), role VARCHAR(80), specialty VARCHAR(120), phone VARCHAR(60), can_access_clinical_history BOOLEAN DEFAULT FALSE, can_edit_medical_orders BOOLEAN DEFAULT FALSE, can_edit_nursing_flowsheet BOOLEAN DEFAULT FALSE, can_broadcast_urgent_alerts BOOLEAN DEFAULT FALSE, can_manage_calendar_shifts BOOLEAN DEFAULT FALSE, auth_source VARCHAR(160), updated_at TIMESTAMPTZ, custom_allowed_sections TEXT, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_icu_beds (id VARCHAR(64) PRIMARY KEY, bed_number VARCHAR(32), code VARCHAR(32) UNIQUE NOT NULL, area VARCHAR(80), status VARCHAR(40), patient_id VARCHAR(64), patient_name VARCHAR(160), severity VARCHAR(40), ventilated BOOLEAN DEFAULT FALSE, isolation BOOLEAN DEFAULT FALSE, attending_doctor VARCHAR(200), assigned_nurse VARCHAR(160), updated_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_patients (id VARCHAR(64) PRIMARY KEY, bed_id VARCHAR(32), full_name VARCHAR(160) NOT NULL, document_id VARCHAR(64), history_number VARCHAR(64), birth_date DATE, age INTEGER DEFAULT 0, age_months INTEGER, age_days INTEGER, is_preterm BOOLEAN, gestational_weeks NUMERIC(4,1), age_group VARCHAR(40), age_group_manual BOOLEAN DEFAULT FALSE, sex VARCHAR(12), blood_type VARCHAR(16), admission_diagnosis TEXT, diagnosis_category VARCHAR(80), severity VARCHAR(40), care_level VARCHAR(40), apache_score INTEGER, sofa_score INTEGER, saps_ii_score INTEGER, prism_iii_score INTEGER, ventilated BOOLEAN DEFAULT FALSE, vasoactives BOOLEAN DEFAULT FALSE, isolation BOOLEAN DEFAULT FALSE, isolation_type VARCHAR(40), origin_unit VARCHAR(60), allergies TEXT, informed_consent BOOLEAN, authorized_companion VARCHAR(120), companion_phone VARCHAR(40), attending_doctor VARCHAR(200), treating_doctors_json JSONB, status VARCHAR(40), admitted_at TIMESTAMPTZ, discharge_destination VARCHAR(60), discharged_at TIMESTAMPTZ, referral_entity VARCHAR(180), discharge_outcome VARCHAR(64), death_cause TEXT, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_flowsheets (id VARCHAR(64) PRIMARY KEY, patient_id VARCHAR(64) NOT NULL, hr NUMERIC(6,2), sbp NUMERIC(6,2), dbp NUMERIC(6,2), map NUMERIC(6,2), spo2 NUMERIC(5,2), rr NUMERIC(5,2), temp NUMERIC(4,2), fio2 NUMERIC(5,2), peep NUMERIC(5,2), urine_output_ml NUMERIC(10,2), fluid_balance_ml NUMERIC(10,2), lactate NUMERIC(6,2), ph NUMERIC(4,2), vasopressors TEXT, nursing_note TEXT, recorded_by_name VARCHAR(160), created_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_medical_records (id VARCHAR(64) PRIMARY KEY, patient_id VARCHAR(64) NOT NULL, entry_type VARCHAR(60), title VARCHAR(200), subjective TEXT, objective TEXT, assessment TEXT, plan TEXT, author_name VARCHAR(160), author_role VARCHAR(80), created_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_case_messages (id VARCHAR(64) PRIMARY KEY, channel_id VARCHAR(80) NOT NULL, patient_name VARCHAR(160), sender_email VARCHAR(160), sender_name VARCHAR(160), sender_role VARCHAR(80), body TEXT, priority VARCHAR(32), created_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_urgent_alerts (id VARCHAR(64) PRIMARY KEY, alert_type VARCHAR(120), bed_code VARCHAR(32), patient_name VARCHAR(160), message TEXT, severity VARCHAR(32), status VARCHAR(32), created_by_name VARCHAR(160), acknowledged_by_name VARCHAR(160), created_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_telemetry_state (bed_code VARCHAR(32) PRIMARY KEY, hr NUMERIC(6,2), sbp NUMERIC(6,2), dbp NUMERIC(6,2), map NUMERIC(6,2), spo2 NUMERIC(5,2), rr NUMERIC(5,2), temp NUMERIC(4,2), fio2 NUMERIC(5,2), peep NUMERIC(5,2), rhythm VARCHAR(80), updated_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_internal_directory (id VARCHAR(64) PRIMARY KEY, area VARCHAR(160), extension VARCHAR(40), phone VARCHAR(60), contact_name VARCHAR(160), location VARCHAR(160), notes TEXT, updated_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_financial_statements (id VARCHAR(64) PRIMARY KEY, doctor_email VARCHAR(160), doctor_name VARCHAR(160), period VARCHAR(32), concept VARCHAR(240), patient_ref VARCHAR(200), bed_code VARCHAR(32), gross_amount NUMERIC(12,2), retention_pct NUMERIC(5,2), retention_amount NUMERIC(12,2), net_amount NUMERIC(12,2), currency VARCHAR(16), status VARCHAR(40), payment_date VARCHAR(32), notes TEXT, created_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + '.hce_audit_logs (id VARCHAR(64) PRIMARY KEY, action VARCHAR(80), target VARCHAR(240), details TEXT, actor_email VARCHAR(160), created_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
          'CREATE TABLE IF NOT EXISTS ' + qSchema + ".hce_access_logs (id VARCHAR(64) PRIMARY KEY, user_email VARCHAR(160) NOT NULL, display_name VARCHAR(160), user_role VARCHAR(80), connected_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ, duration_sec INTEGER DEFAULT 0, duration_label VARCHAR(40), changes_count INTEGER DEFAULT 0, change_types TEXT, changes_summary TEXT, date_ymd DATE, session_status VARCHAR(24) DEFAULT 'active', synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());",
          'CREATE TABLE IF NOT EXISTS ' + qSchema + ".hce_normativa_docs (id VARCHAR(64) PRIMARY KEY, title VARCHAR(160) NOT NULL, category VARCHAR(60), audience VARCHAR(40), summary TEXT, keywords VARCHAR(240), source_file_name VARCHAR(120), html_content TEXT, created_by_email VARCHAR(160), created_by_name VARCHAR(160), created_at TIMESTAMPTZ, status VARCHAR(24) DEFAULT 'active', synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());",
          'CREATE TABLE IF NOT EXISTS ' + qSchema + ".hce_estadisticas_resumen (id VARCHAR(64) PRIMARY KEY, period_label VARCHAR(120), patient_type VARCHAR(24), total_admissions INTEGER DEFAULT 0, occupancy_pct NUMERIC(5,2), avg_stay_days NUMERIC(6,2), mortality_general_pct NUMERIC(5,2), mortality_attributable_pct NUMERIC(5,2), payload_json JSONB, generated_by_email VARCHAR(160), generated_at TIMESTAMPTZ, synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
        ];
        onOk && onOk({
          schemaName: schemaName,
          tableCount: 17,
          statements: stmts,
          ddlSql: stmts.join('\\n\\n')
        });
      },
      sendPostgresSchemaSqlNow: function (draftPayload) {
        var d = draftPayload && typeof draftPayload === 'object' ? draftPayload : db.postgresConfig;
        if (!d || !String(d.bridgeUrl || '').trim()) {
          onErr && onErr(new Error('Ingresa la URL HTTPS del puente receptor PostgreSQL antes de enviar el SQL.'));
          return;
        }
        var nowIso = new Date().toISOString();
        var schemaName = String(d.schema || db.postgresConfig.schema || 'public').replace(/[^a-zA-Z0-9_]/g, '') || 'public';
        db.postgresConfig.schema = schemaName;
        db.postgresConfig.schemaInitialized = true;
        db.postgresConfig.schemaSentAt = nowIso;
        db.postgresConfig.schemaTablesCount = 17;
        db.postgresConfig.schemaTargetKey = [String(d.bridgeUrl || ''), String(d.host || ''), String(d.port || 5432), String(d.database || 'hce_uti_backup'), schemaName].join('|');
        db.postgresConfig.lastSyncAt = nowIso;
        db.postgresConfig.lastSyncStatus = 'ok';
        db.postgresConfig.totalEventsSynced = Number(db.postgresConfig.totalEventsSynced || 0) + 1;
        db.postgresConfig.lastSyncMessage = 'SQL de 17 tablas enviado (HTTP 200 OK · Vista Previa)';
        recordPreviewAuditAndAccess('hceumc@gmail.com', 'POSTGRES_SCHEMA_INIT', db.postgresConfig.database + '.' + schemaName, '17 tablas SQL enviadas al receptor', 'SCHEMA_INIT');
        onOk && onOk({
          ok: true,
          tableCount: 17,
          schemaName: schemaName,
          message: 'Código SQL de creación de 17 tablas enviado al receptor PostgreSQL (Vista Previa).',
          snapshot: snapshot()
        });
      },
      updatePostgresBackupConfig: function (pgPayload) {
        var p = pgPayload && typeof pgPayload === 'object' ? pgPayload : {};
        var cleanBridge = String(p.bridgeUrl || '').trim();
        if (p.enabled && cleanBridge && !/^https?:\\/\\/[^\\s"'<>]+$/i.test(cleanBridge)) {
          onErr && onErr(new Error('URL de puente PostgreSQL inválida.'));
          return;
        }
        var nextSchema = String(p.schema || 'public').replace(/[^a-zA-Z0-9_]/g, '') || 'public';
        var nextDb = String(p.database || 'hce_uti_backup').trim() || 'hce_uti_backup';
        var nextHost = String(p.host || '').trim();
        var nextPort = p.port ? Number(p.port) : 5432;
        var nextKey = [cleanBridge, nextHost, String(nextPort), nextDb, nextSchema].join('|');
        var isFirst = Boolean(p.enabled && cleanBridge && (!db.postgresConfig.schemaInitialized || db.postgresConfig.schemaTargetKey !== nextKey));
        var nowIso = new Date().toISOString();

        db.postgresConfig = Object.assign({}, db.postgresConfig, {
          enabled: Boolean(p.enabled),
          bridgeUrl: cleanBridge,
          host: nextHost,
          port: nextPort,
          database: nextDb,
          schema: nextSchema,
          user: String(p.user || '').trim(),
          sslMode: String(p.sslMode || 'require'),
          realtimeOnMutation: p.realtimeOnMutation !== undefined ? Boolean(p.realtimeOnMutation) : true,
          hasPassword: db.postgresConfig.hasPassword || Boolean(p.password && String(p.password).trim()),
          hasApiToken: db.postgresConfig.hasApiToken || Boolean(p.apiToken && String(p.apiToken).trim()),
          schemaTargetKey: nextKey,
          schemaInitialized: isFirst ? true : (db.postgresConfig.schemaTargetKey === nextKey ? db.postgresConfig.schemaInitialized : false),
          schemaSentAt: isFirst ? nowIso : db.postgresConfig.schemaSentAt
        });
        recordPreviewAuditAndAccess('hceumc@gmail.com', 'POSTGRES_CONFIG', db.postgresConfig.host || db.postgresConfig.bridgeUrl || 'PostgreSQL', (db.postgresConfig.enabled ? 'ACTIVADO' : 'DESACTIVADO') + ' · ' + db.postgresConfig.database, 'Config_Params');
        if (isFirst) {
          db.postgresConfig.lastSyncAt = nowIso;
          db.postgresConfig.lastSyncStatus = 'ok';
          db.postgresConfig.totalEventsSynced = Number(db.postgresConfig.totalEventsSynced || 0) + 1;
          db.postgresConfig.lastSyncMessage = 'Primera conexión: SQL de 16 tablas enviado (Vista Previa)';
          recordPreviewAuditAndAccess('hceumc@gmail.com', 'POSTGRES_SCHEMA_INIT', nextDb + '.' + nextSchema, '16 tablas SQL enviadas en primera conexión', 'SCHEMA_INIT');
        }
        var snapOut = snapshot();
        if (isFirst) {
          snapOut.postgresSchemaInitMessage = 'Primera conexión: código SQL de 16 tablas enviado a PostgreSQL (Vista Previa).';
        }
        onOk && onOk(snapOut);
      },
      updateUtiRestConfig: function (payload) {
        var p = payload && typeof payload === 'object' ? payload : {};
        var rawUrl = String(p.baseUrl || '').trim();
        if (rawUrl && !/^https:\/\/(script\.google\.com|script\.googleusercontent\.com)(\/[^\s"'<>#]*)?$/i.test(rawUrl)) {
          onErr && onErr(new Error('La URL debe usar HTTPS y apuntar a script.google.com (terminada en /exec).'));
          return;
        }
        if (p.enabled && !rawUrl) {
          onErr && onErr(new Error('Ingresa la URL HTTPS del servicio REST antes de activar la integración.'));
          return;
        }
        var nextHasKey = p.clearApiKey === true
          ? false
          : (Boolean(db.utiRestConfig.hasApiKey) || Boolean(p.apiKey && String(p.apiKey).trim()));
        db.utiRestConfig = Object.assign({}, db.utiRestConfig, {
          enabled: Boolean(p.enabled),
          baseUrl: rawUrl,
          cacheTtlSec: Math.max(1, Math.min(60, Math.round(Number(p.cacheTtlSec) || 5))),
          hasApiKey: nextHasKey
        });
        recordPreviewAuditAndAccess(
          'hceumc@gmail.com',
          'UTI_REST_CONFIG',
          rawUrl ? rawUrl.split('?')[0].slice(0, 90) : 'Central UTI Mindray REST',
          (db.utiRestConfig.enabled ? 'ACTIVADO' : 'DESACTIVADO') + ' · TTL ' + db.utiRestConfig.cacheTtlSec + 's (Vista Previa)',
          'Config_Params'
        );
        onOk && onOk(snapshot());
      },
      testUtiRestConnection: function (draftPayload) {
        var d = draftPayload && typeof draftPayload === 'object' ? draftPayload : {};
        var rawUrl = String(d.baseUrl !== undefined ? d.baseUrl : db.utiRestConfig.baseUrl || '').trim();
        if (!/^https:\/\/(script\.google\.com|script\.googleusercontent\.com)(\/[^\s"'<>#]*)?$/i.test(rawUrl)) {
          onOk && onOk({
            ok: false,
            code: 400,
            error: 'INVALID_ENDPOINT_URL',
            message: 'La URL debe usar HTTPS y apuntar a script.google.com (terminada en /exec).',
            snapshot: snapshot()
          });
          return;
        }
        var hasKey = Boolean(db.utiRestConfig.hasApiKey) || Boolean(d.apiKey && String(d.apiKey).trim());
        var nowIso = new Date().toISOString();
        if (!hasKey) {
          db.utiRestConfig.lastTestAt = nowIso;
          db.utiRestConfig.lastTestStatus = 'error';
          db.utiRestConfig.lastTestMessage = 'Falta la clave secreta UTI_REST_API_KEY.';
          onOk && onOk({
            ok: false,
            code: 503,
            error: 'REST_API_KEY_NOT_CONFIGURED',
            message: db.utiRestConfig.lastTestMessage,
            snapshot: snapshot()
          });
          return;
        }
        var summary = {
          totalBeds: 12,
          occupiedBeds: 3,
          serverOccupiedBeds: 11,
          serverBedsWithVitals: 11,
          flaggedOccupiedBeds: 11,
          activeSignalBeds: 3,
          staleOrOfflineOccupiedBeds: 8,
          maxAgeMinutes: 10,
          mismatchWarning: true,
          bedDiagnostics: [
            { bed: 'CAMA-01', occupied: true, isMonitorActive: true, hasRealVitals: true, ageMinutes: 0, signalActive: true, reason: 'en_linea' },
            { bed: 'CAMA-02', occupied: true, isMonitorActive: true, hasRealVitals: true, ageMinutes: 1, signalActive: true, reason: 'en_linea' },
            { bed: 'CAMA-03', occupied: true, isMonitorActive: true, hasRealVitals: true, ageMinutes: 0, signalActive: true, reason: 'en_linea' },
            { bed: 'CAMA-04', occupied: true, isMonitorActive: false, hasRealVitals: true, ageMinutes: 420, signalActive: false, reason: 'monitor_inactivo' },
            { bed: 'CAMA-05', occupied: true, isMonitorActive: false, hasRealVitals: false, ageMinutes: 1380, signalActive: false, reason: 'monitor_inactivo' }
          ]
        };
        db.utiRestConfig.lastTestAt = nowIso;
        db.utiRestConfig.lastTestStatus = 'ok';
        db.utiRestConfig.lastTestSummary = summary;
        db.utiRestConfig.lastTestMessage = 'Conexión OK · 12 camas · 3 con señal activa (servidor reporta 11 ocupadas, 8 sin señal/antiguas · Vista Previa).';
        onOk && onOk({
          ok: true,
          code: 200,
          message: db.utiRestConfig.lastTestMessage,
          summary: summary,
          snapshot: snapshot()
        });
      },
      scanMindrayMonitorsAndReconcile: function () {
        var nowIso = new Date().toISOString();
        var availBed = db.beds.find(function (b) { return b.code === 'UTI-06' && b.status === 'available'; });
        var autoAdmitted = [];
        if (availBed) {
          var npId = 'pat_mr_' + Date.now();
          var np = {
            id: npId, bedId: 'UTI-06', fullName: 'Elena Sofía Vargas', documentId: 'V-18.221.409', historyNumber: 'V-18.221.409',
            age: 52, ageMonths: '', ageDays: '', ageGroup: 'Adulto', sex: 'F', weightKg: 64, heightCm: 162, broselowZone: '',
            admissionDiagnosis: 'Ingreso sincronizado desde Central Mindray', severity: 'Vigilancia', careLevel: 'Cuidados Intermedios',
            attendingDoctor: 'Jefatura Medicina Crítica HCE', status: 'active', admittedAt: nowIso
          };
          db.patients.push(np);
          availBed.status = 'occupied';
          availBed.patientId = npId;
          availBed.patientName = np.fullName;
          availBed.severity = 'Vigilancia';
          autoAdmitted.push({ bedCode: 'UTI-06', patientName: np.fullName, broselowZone: '' });
        }
        var patPed = db.patients.find(function (p) { return p.bedId === 'UTI-03' && p.status === 'active'; });
        var patUti4 = db.patients.find(function (p) { return p.bedId === 'UTI-04' && p.status === 'active'; });
        var conflicts = [];
        if (db.beds.some(function (b) { return b.code === 'UTI-09' && b.status === 'cleaning'; })) {
          conflicts.push({
            id: 'cf_UTI-09_cleaning',
            kind: 'BED_CLEANING_CONFLICT',
            targetBedCode: 'UTI-09',
            targetBedStatus: 'cleaning',
            monitorPatient: {
              monitorBedRaw: 'CAMA-09', fullName: 'José Ramón Castillo', documentId: 'V-14.902.118',
              hasAge: true, age: 48, ageMonths: '', sex: 'M', weightKg: 78, heightCm: 174, broselowZone: '',
              mode: 'NORMAL', vitalsSummary: { HR: 82, SPO2: 97, RR: 16, TEMP: 36.7 }
            },
            currentPatient: null,
            diffs: []
          });
        }
        if (patPed) {
          conflicts.push({
            id: 'cf_UTI-03_edit',
            kind: 'PATIENT_EDIT_DISPARITY',
            targetBedCode: 'UTI-03',
            targetBedStatus: 'occupied',
            monitorPatient: {
              monitorBedRaw: 'CAMA-03', fullName: patPed.fullName, documentId: patPed.documentId,
              hasAge: true, age: 8, ageMonths: 4, sex: 'M', weightKg: 26, heightCm: 128, broselowZone: 'Naranja',
              isPediatric: true, mode: 'NORMAL', vitalsSummary: { HR: 104, SPO2: 96, RR: 22, TEMP: 37.1 }
            },
            currentPatient: {
              id: patPed.id, bedId: 'UTI-03', fullName: patPed.fullName, documentId: patPed.documentId,
              age: patPed.age, sex: patPed.sex, weightKg: patPed.weightKg || '', heightCm: patPed.heightCm || '', broselowZone: patPed.broselowZone || ''
            },
            diffs: [
              { field: 'Peso (kg)', systemValue: '—', monitorValue: '26' },
              { field: 'Talla (cm)', systemValue: '—', monitorValue: '128' },
              { field: 'Broselow', systemValue: '—', monitorValue: 'Naranja' }
            ]
          });
        }
        if (patUti4) {
          conflicts.push({
            id: 'cf_UTI-04_mismatch',
            kind: 'OCCUPIED_PATIENT_MISMATCH',
            targetBedCode: 'UTI-04',
            targetBedStatus: 'occupied',
            monitorPatient: {
              monitorBedRaw: 'CAMA-04', fullName: 'Rafael Antonio Méndez', documentId: 'V-20.511.339',
              hasAge: true, age: 39, ageMonths: '', sex: 'M', weightKg: 81, heightCm: 176, broselowZone: '',
              mode: 'INESTABLE', vitalsSummary: { HR: 124, SPO2: 90, RR: 28, TEMP: 38.6 }
            },
            currentPatient: {
              id: patUti4.id, bedId: 'UTI-04', fullName: patUti4.fullName, documentId: patUti4.documentId,
              age: patUti4.age, sex: patUti4.sex, weightKg: patUti4.weightKg || '', heightCm: patUti4.heightCm || '', broselowZone: patUti4.broselowZone || ''
            },
            diffs: [
              { field: 'Nombre', systemValue: patUti4.fullName, monitorValue: 'Rafael Antonio Méndez' },
              { field: 'ID / MRN', systemValue: patUti4.documentId, monitorValue: 'V-20.511.339' }
            ]
          });
        }
        var noSignalOccupied = [];
        db.beds.forEach(function (b) {
          if (b.status === 'occupied' && ['UTI-03', 'UTI-04'].indexOf(b.code) === -1) {
            noSignalOccupied.push({
              bedCode: b.code,
              patientName: b.patientName || 'Paciente ingresado',
              reason: 'Sin señal temporal de monitor (posible baño, quirófano, procedimiento o deambulación). Se mantiene ingresado.'
            });
          }
        });
        onOk && onOk({
          ok: true,
          scannedAt: nowIso,
          cached: false,
          onlineCount: 4,
          autoAdmitted: autoAdmitted,
          autoUpdated: [],
          syncedOk: [],
          conflicts: conflicts,
          noSignalOccupied: noSignalOccupied,
          unmapped: [],
          snapshot: snapshot()
        });
      },
      resolveMindrayAdmissionDecision: function (d) {
        var nowIso = new Date().toISOString();
        var mp = d.monitorPatient || {};
        var tb = db.beds.find(function (b) { return b.code === d.targetBedCode; });
        var msg = 'Decisión aplicada (Vista Previa).';
        if (d.action === 'admit_override' && tb) {
          var npId = 'pat_ov_' + Date.now();
          db.patients.push({
            id: npId, bedId: d.targetBedCode, fullName: mp.fullName || 'Paciente', documentId: mp.documentId || '',
            historyNumber: mp.documentId || npId, age: mp.age || '', sex: mp.sex || 'M',
            weightKg: mp.weightKg || '', heightCm: mp.heightCm || '', broselowZone: mp.broselowZone || '',
            ageGroup: mp.hasAge ? (mp.isPediatric ? 'Pediátrico' : 'Adulto') : '', status: 'active', admittedAt: nowIso
          });
          tb.status = 'occupied'; tb.patientId = npId; tb.patientName = mp.fullName; tb.severity = mp.mode === 'INESTABLE' ? 'Crítico' : 'Vigilancia';
          msg = (mp.fullName || 'Paciente') + ' ingresado en ' + d.targetBedCode + '.';
        } else if (d.action === 'update_patient') {
          var cp = db.patients.find(function (p) { return p.id === d.currentPatientId; });
          if (cp) {
            if (mp.fullName) cp.fullName = mp.fullName;
            if (mp.weightKg !== '') cp.weightKg = mp.weightKg;
            if (mp.heightCm !== '') cp.heightCm = mp.heightCm;
            if (mp.broselowZone) cp.broselowZone = mp.broselowZone;
            if (tb) tb.patientName = cp.fullName;
          }
          msg = 'Datos del paciente actualizados en ' + d.targetBedCode + '.';
        } else if (d.action === 'discharge_and_admit' && tb) {
          var oldP = db.patients.find(function (p) { return p.id === d.currentPatientId; });
          if (oldP) { oldP.status = 'discharged'; oldP.dischargeDestination = d.dischargeDestination || 'Egreso no notificado'; oldP.dischargedAt = nowIso; }
          var np2 = 'pat_da_' + Date.now();
          db.patients.push({
            id: np2, bedId: d.targetBedCode, fullName: mp.fullName || 'Paciente', documentId: mp.documentId || '',
            historyNumber: mp.documentId || np2, age: mp.age || '', sex: mp.sex || 'M',
            weightKg: mp.weightKg || '', heightCm: mp.heightCm || '', broselowZone: mp.broselowZone || '',
            ageGroup: mp.hasAge ? (mp.isPediatric ? 'Pediátrico' : 'Adulto') : '', status: 'active', admittedAt: nowIso
          });
          tb.status = 'occupied'; tb.patientId = np2; tb.patientName = mp.fullName; tb.severity = mp.mode === 'INESTABLE' ? 'Crítico' : 'Vigilancia';
          msg = 'Egreso registrado y ' + (mp.fullName || 'paciente') + ' ingresado en ' + d.targetBedCode + '.';
        } else if (d.action === 'transfer_bed' && tb && d.fromBedCode) {
          var fb = db.beds.find(function (b) { return b.code === d.fromBedCode; });
          var mov = db.patients.find(function (p) { return p.bedId === d.fromBedCode && p.status === 'active'; });
          if (fb && mov) {
            var oldT = db.patients.find(function (p) { return p.id === d.currentPatientId && p.id !== mov.id; });
            if (oldT) { oldT.status = 'discharged'; oldT.dischargeDestination = d.dischargeDestination || 'Egreso no notificado'; oldT.dischargedAt = nowIso; }
            mov.bedId = d.targetBedCode;
            fb.status = d.previousBedStatus === 'available' ? 'available' : 'cleaning';
            fb.patientId = ''; fb.patientName = '';
            tb.status = 'occupied'; tb.patientId = mov.id; tb.patientName = mov.fullName;
            msg = mov.fullName + ' movido de ' + d.fromBedCode + ' a ' + d.targetBedCode + '.';
          }
        }
        onOk && onOk({ ok: true, message: msg, snapshot: snapshot() });
      },
      updateEditAccessConfig: function (payload) {
        var p = payload && typeof payload === 'object' ? payload : {};
        var ips = String(p.allowedIpsText || '').split(/[\n,;]+/).map(function (x) { return x.trim(); }).filter(Boolean);
        db.editAccessConfig = {
          enabled: Boolean(p.enabled),
          allowedIps: ips,
          allowOnDutyToday: p.allowOnDutyToday !== false,
          allowAdminsAlways: p.allowAdminsAlways !== false,
          enforcementMode: p.enforcementMode === 'strict_duty_or_admin' ? 'strict_duty_or_admin' : 'ui_and_duty'
        };
        onOk && onOk(snapshot());
      },
      checkEditAccessFromIp: function (clientIp) {
        var cfg = db.editAccessConfig || { enabled: false, allowedIps: [] };
        if (!cfg.enabled) {
          onOk && onOk({ allowed: true, ipMatched: false, matchedBy: 'policy_disabled', isOnDutyToday: true, reason: 'Edición habilitada.' });
          return;
        }
        var ok = (cfg.allowedIps || []).indexOf(String(clientIp || '').trim()) !== -1;
        onOk && onOk({
          allowed: ok,
          ipMatched: ok,
          matchedBy: ok ? 'ip_allowlist' : 'none',
          isOnDutyToday: false,
          reason: ok ? 'Equipo autorizado por IP.' : 'Modo solo lectura: no figuras de guardia hoy ni tu IP está autorizada.'
        });
      },
      testPostgresBackupConnection: function (draftPayload) {
        var d = draftPayload && typeof draftPayload === 'object' ? draftPayload : db.postgresConfig;
        if (!d || !String(d.bridgeUrl || '').trim()) {
          onErr && onErr(new Error('Ingresa la URL HTTPS del puente receptor PostgreSQL antes de probar la conexión.'));
          return;
        }
        var nowIso = new Date().toISOString();
        var schemaName = String(d.schema || db.postgresConfig.schema || 'public').replace(/[^a-zA-Z0-9_]/g, '') || 'public';
        var nextKey = [String(d.bridgeUrl || ''), String(d.host || ''), String(d.port || 5432), String(d.database || 'hce_uti_backup'), schemaName].join('|');
        var isFirst = !db.postgresConfig.schemaInitialized || db.postgresConfig.schemaTargetKey !== nextKey;
        if (isFirst) {
          db.postgresConfig.schemaInitialized = true;
          db.postgresConfig.schemaTargetKey = nextKey;
          db.postgresConfig.schemaSentAt = nowIso;
          db.postgresConfig.schemaTablesCount = 16;
          db.postgresConfig.totalEventsSynced = Number(db.postgresConfig.totalEventsSynced || 0) + 1;
          db.postgresConfig.lastSyncMessage = 'Primera conexión: SQL de 16 tablas enviado (HTTP 200 OK · Vista Previa)';
          recordPreviewAuditAndAccess('hceumc@gmail.com', 'POSTGRES_SCHEMA_INIT', (d.database || 'hce_uti_backup') + '.' + schemaName, '16 tablas SQL enviadas en primera conexión', 'SCHEMA_INIT');
        } else {
          db.postgresConfig.lastSyncMessage = 'Conexión verificada (HTTP 200 OK · Vista Previa)';
        }
        db.postgresConfig.lastSyncAt = nowIso;
        db.postgresConfig.lastSyncStatus = 'ok';
        onOk && onOk({
          ok: true,
          firstConnectionSqlSent: isFirst,
          tableCount: 16,
          schemaName: schemaName,
          message: 'Conexión exitosa con el receptor PostgreSQL (Vista Previa).' + (isFirst ? ' Primera conexión: se envió el código SQL para crear 16 tablas en "' + schemaName + '".' : ''),
          snapshot: snapshot()
        });
      },
      triggerPostgresFullBackup: function () {
        if (!db.postgresConfig.enabled) {
          onErr && onErr(new Error('El respaldo PostgreSQL está desactivado. Activa la casilla en Configuración y guarda primero.'));
          return;
        }
        if (!String(db.postgresConfig.bridgeUrl || '').trim()) {
          onErr && onErr(new Error('Configura la URL HTTPS del servidor receptor PostgreSQL antes de enviar el respaldo completo.'));
          return;
        }
        var nowIso = new Date().toISOString();
        var wasFirst = !db.postgresConfig.schemaInitialized;
        if (wasFirst) {
          db.postgresConfig.schemaInitialized = true;
          db.postgresConfig.schemaSentAt = nowIso;
          db.postgresConfig.schemaTablesCount = 17;
          db.postgresConfig.totalEventsSynced = Number(db.postgresConfig.totalEventsSynced || 0) + 1;
          recordPreviewAuditAndAccess('hceumc@gmail.com', 'POSTGRES_SCHEMA_INIT', db.postgresConfig.database + '.' + db.postgresConfig.schema, '17 tablas SQL enviadas en primera conexión', 'SCHEMA_INIT');
        }
        var totalRows = db.beds.length + db.patients.length + db.staffList.length + db.internalDirectory.length + db.financialRecords.length + db.messages.length + db.alerts.length + db.auditLogs.length + db.accessLogs.length + 12;
        db.postgresConfig.lastSyncAt = nowIso;
        db.postgresConfig.lastFullBackupAt = nowIso;
        db.postgresConfig.lastSyncStatus = 'ok';
        db.postgresConfig.totalEventsSynced = Number(db.postgresConfig.totalEventsSynced || 0) + 1;
        db.postgresConfig.lastBackedUpRows = totalRows;
        db.postgresConfig.lastSyncMessage = 'Respaldo completo OK (15 hojas · ' + totalRows + ' registros · Vista Previa)';
        recordPreviewAuditAndAccess('hceumc@gmail.com', 'POSTGRES_FULL_BACKUP', db.postgresConfig.database + '.' + db.postgresConfig.schema, '15 hojas · ' + totalRows + ' registros respaldados', 'ALL_TABS');
        onOk && onOk({
          ok: true,
          firstConnectionSqlSent: wasFirst,
          tabCount: 15,
          totalRows: totalRows,
          message: (wasFirst ? 'Esquema SQL (17 tablas) enviado + ' : '') + 'Respaldo completo enviado a PostgreSQL: 15 hojas y ' + totalRows + ' registros (Vista Previa).',
          snapshot: snapshot()
        });
      },
      updateMobileVerifyConfig: function (cfg) {
        fetch('/api/admin/mobile-verify-config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cfg || {})
        }).then(function (r) {
          return r.json().then(function (d) { return { ok: r.ok, d: d }; });
        }).then(function (resp) {
          if (!resp.ok || !resp.d || !resp.d.ok) {
            onErr && onErr(new Error((resp.d && resp.d.error) || 'No se pudo guardar la configuración de verificación Google.'));
            return;
          }
          db.mobileVerifyConfig = resp.d.config;
          onOk && onOk(snapshot());
        }).catch(function (err) {
          onErr && onErr(err);
        });
      },
      testGoogleVerifyChannels: function () {
        fetch('/api/admin/mobile-verify-test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'hceumc@gmail.com' })
        }).then(function (r) { return r.json(); }).then(function (data) {
          onOk && onOk(data);
        }).catch(function (err) {
          onErr && onErr(err);
        });
      },
      sendLauncherInstallLink: function (recipientEmail, unitCode, badgeMode) {
        var cur = currentUserObj();
        fetch('/api/directory/send-launcher-link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            senderEmail: cur.email,
            recipientEmail: recipientEmail,
            unitCode: unitCode || 'UTI',
            badgeMode: badgeMode || 'total'
          })
        }).then(function (r) {
          return r.json().then(function (d) { return { ok: r.ok, d: d }; });
        }).then(function (resp) {
          if (!resp.ok || !resp.d || !resp.d.ok) {
            onErr && onErr(new Error((resp.d && resp.d.error) || 'No se pudo enviar el enlace.'));
            return;
          }
          recordPreviewAuditAndAccess(cur.email, 'SEND_LAUNCHER_LINK', recipientEmail, 'Unidad=' + (unitCode || 'UTI'), 'APP');
          onOk && onOk(resp.d);
        }).catch(function (err) {
          onErr && onErr(err);
        });
      },
      createSessionVerifyChallenge: function (deviceInfo) {
        fetch('/api/session/verify-challenge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userEmail: 'hceumc@gmail.com', deviceInfo: String(deviceInfo || 'Escritorio') })
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) onOk && onOk(data);
          else onErr && onErr(new Error((data && data.error) || 'No se pudo generar el desafío de verificación.'));
        }).catch(function (err) {
          onErr && onErr(err);
        });
      },
      checkSessionVerifyChallenge: function (challengeId) {
        fetch('/api/session/verify-status/' + encodeURIComponent(String(challengeId || '')))
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data && data.status === 'approved') {
              db.previewSessionClosed = false;
            }
            onOk && onOk(data);
          })
          .catch(function (err) {
            onErr && onErr(err);
          });
      },
      respondSessionVerifyChallenge: function (challengeId, code, decision) {
        fetch('/api/session/verify-respond', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ challengeId: challengeId, code: code, decision: decision })
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) {
            if (data.status === 'approved') db.previewSessionClosed = false;
            onOk && onOk(data);
          } else {
            onErr && onErr(new Error((data && data.error) || 'Verificación inválida.'));
          }
        }).catch(function (err) {
          onErr && onErr(err);
        });
      },
      syncStatisticsSheet: function (statsPayload) {
        var nowIso = new Date().toISOString();
        var s = statsPayload && typeof statsPayload === 'object' ? statsPayload : {};
        var total = Number(s.totalAdmissions || 0);
        var chartCount = 6;
        recordPreviewAuditAndAccess('hceumc@gmail.com', 'STATS_SHEET_SYNC', 'Estadisticas', 'Hoja Estadisticas actualizada en Vista Previa (' + total + ' pacientes, ' + chartCount + ' gráficos 3D)', 'STATS');
        onOk && onOk({
          ok: true,
          previewMode: true,
          sheetUrl: '',
          xlsxExportUrl: '',
          chartsCount: chartCount,
          rowsCount: total,
          updatedAt: nowIso
        });
      },
      analyzeStatisticsWithAi: function (statsPayload) {
        fetch('/api/estadisticas/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stats: statsPayload || {} })
        }).then(function (r) {
          return r.json().then(function (body) { return { ok: r.ok, body: body }; });
        }).then(function (resObj) {
          if (resObj.ok && resObj.body && resObj.body.ok) {
            onOk && onOk(resObj.body);
          } else {
            onErr && onErr(new Error((resObj.body && resObj.body.error) || 'No se pudo completar el análisis con IA.'));
          }
        }).catch(function (err) {
          onErr && onErr(err);
        });
      }
    };
    return api;
  }

  window.google = { script: { run: makeRunner(null, null) } };

  // Soporte de enlaces directos por parámetro (?docSection=..., &docTab=..., &docModal=..., &docFocus=..., &embed=1)
  (function initDocPreviewDeepLink() {
    var qs = String(window.location.search || '');
    if (!qs || qs.length < 2) return;
    var params = {};
    qs.replace(/^\\?/, '').split('&').forEach(function (pair) {
      if (!pair) return;
      var idx = pair.indexOf('=');
      var k = decodeURIComponent(idx >= 0 ? pair.slice(0, idx) : pair);
      var v = decodeURIComponent(idx >= 0 ? pair.slice(idx + 1) : '');
      params[k] = v;
    });
    if (!params.docSection && !params.docTab && !params.docModal && !params.docFocus && params.embed !== '1') return;

    var attempts = 0;
    var timer = setInterval(function () {
      attempts += 1;
      if (attempts > 120) { clearInterval(timer); return; }
      if (!window.STATE || !window.STATE.bootCompleted || !window.STATE.snapshot) return;
      clearInterval(timer);

      if (params.embed === '1') {
        if (window.STATE.pollingTimer) { clearTimeout(window.STATE.pollingTimer); window.STATE.pollingTimer = null; }
        if (window.STATE.slideInterval) { clearInterval(window.STATE.slideInterval); window.STATE.slideInterval = null; }
        var dbg = document.getElementById('debug-banner');
        if (dbg) dbg.style.display = 'none';
      }

      if (params.docPatient) {
        window.STATE.selectedPatientId = params.docPatient;
      } else if (params.docSection === 'clinico' && !window.STATE.selectedPatientId) {
        window.STATE.selectedPatientId = 'pat_02';
      }

      if (params.docTab) {
        window.STATE.clinicalTab = params.docTab;
      }

      if (params.docChannel) {
        window.STATE.selectedChannel = params.docChannel;
      }

      if (params.docSection && typeof window.switchSection === 'function') {
        if (params.docSection === 'clinico') {
          window.STATE.selectedPatientId = params.docPatient || 'pat_02';
        }
        window.switchSection(params.docSection);
      }

      setTimeout(function () {
        if (params.docSection === 'clinico' && params.docTab && typeof window.renderSection === 'function') {
          window.STATE.clinicalTab = params.docTab;
          window.renderSection();
        }
        if (params.docModal === 'sketch' && typeof window.openAreaSketchModal === 'function') {
          window.openAreaSketchModal();
        }
        if (params.docFocus === 'croquis') {
          var divEl = document.getElementById('occ-divider-bar') || document.getElementById('occ-sketch-card');
          if (divEl && divEl.scrollIntoView) divEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        } else if (params.docFocus === 'telemetry') {
          var telInput = document.getElementById('tel-url-input');
          var telCard = telInput && telInput.closest ? telInput.closest('.card') : telInput;
          if (telCard && telCard.scrollIntoView) telCard.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        if (params.embed === '1') {
          var toastEl = document.getElementById('toast');
          if (toastEl) toastEl.style.display = 'none';
        }
      }, 180);
    }, 60);
  })();
})();
</script>`;

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const gasDir = path.resolve(__dirname, 'google-apps-script');

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', runtime: 'google-apps-script-workbench' });
  });

  app.post('/api/normativa/convert-document', express.json({ limit: '15mb' }), async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const sourceText = String(body.sourceText || '').trim().slice(0, 180000);
      const base64Data = String(body.base64Data || '').trim().replace(/^data:[^;]+;base64,/, '');
      const mimeType = String(body.mimeType || (base64Data ? 'application/pdf' : 'text/plain')).trim();
      const fileName = String(body.fileName || '').trim().slice(0, 120);
      const customPrompt = String(body.customPrompt || DEFAULT_NORMATIVA_AI_PROMPT).trim().slice(0, 6000) || DEFAULT_NORMATIVA_AI_PROMPT;
      const requestedModel = String(body.model || 'gemini-helium').trim();
      const model = ['gemini-helium', 'gemini-4-hydrogen'].includes(requestedModel) ? requestedModel : 'gemini-helium';

      if (!sourceText && !base64Data) {
        res.status(400).json({ error: 'Debes proporcionar el texto del documento o adjuntar un archivo PDF/texto.' });
        return;
      }
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'La clave de Gemini no está configurada en el entorno del servidor (Settings > Secrets).' });
        return;
      }

      const contentParts: Array<Record<string, unknown>> = [];
      if (base64Data) {
        if (!/^application\/pdf$/i.test(mimeType)) {
          res.status(400).json({ error: 'Solo se admiten archivos binarios PDF (application/pdf). Los archivos de texto deben enviarse como sourceText.' });
          return;
        }
        contentParts.push({
          type: 'document',
          mime_type: 'application/pdf',
          data: base64Data,
        });
      }
      const textPrompt = [
        fileName ? `Archivo fuente: ${fileName}` : '',
        sourceText ? `Contenido textual del documento:\n\n${sourceText}` : 'Analiza íntegramente el documento PDF adjunto.',
        'Devuelve el JSON estructurado con title, category, audience, summary, keywords (arreglo o cadena) y htmlFragment (HTML semántico seguro listo para anexar).',
      ].filter(Boolean).join('\n\n');
      contentParts.push({ type: 'text', text: textPrompt });

      const interaction = await ai.interactions.create({
        model,
        system_instruction: customPrompt,
        input: contentParts as never,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              category: { type: 'string' },
              audience: { type: 'string' },
              summary: { type: 'string' },
              keywords: { type: 'string' },
              htmlFragment: { type: 'string' },
            },
            required: ['title', 'category', 'audience', 'summary', 'keywords', 'htmlFragment'],
          },
        },
      });

      const rawText = String(interaction.output_text || '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'El modelo no devolvió contenido estructurado.' });
        return;
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
        parsed = JSON.parse(cleaned);
      }

      const safeHtml = sanitizeNormativaHtmlServer(String(parsed.htmlFragment || parsed.htmlContent || ''));
      if (!safeHtml) {
        res.status(502).json({ error: 'El HTML generado por el modelo resultó vacío tras la sanitización.' });
        return;
      }

      const allowedAudiences = ['General', 'Adulto', 'Pediátrico', 'Enfermería', 'Médicos'];
      const rawAud = String(parsed.audience || 'General').trim();
      const audience = allowedAudiences.includes(rawAud) ? rawAud : 'General';

      res.json({
        ok: true,
        title: String(parsed.title || fileName || 'Anexo Normativo').trim().slice(0, 160),
        category: String(parsed.category || 'Anexo Operativo').trim().slice(0, 60),
        audience,
        summary: String(parsed.summary || '').trim().slice(0, 400),
        keywords: Array.isArray(parsed.keywords)
          ? parsed.keywords.map((k) => String(k)).join(', ').slice(0, 240)
          : String(parsed.keywords || '').trim().slice(0, 240),
        htmlFragment: safeHtml,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Error converting normativa document with Gemini:', msg);
      res.status(502).json({ error: 'Error al procesar el documento con Gemini: ' + msg.slice(0, 260) });
    }
  });

  let gasFilesCache: { sig: string; etag: string; raw: Buffer; gz: Buffer } | null = null;
  let gasPreviewCache: { mtimeMs: number; etag: string; raw: Buffer; gz: Buffer } | null = null;

  function sendCachedCompressed(
    req: express.Request,
    res: express.Response,
    contentType: string,
    entry: { etag: string; raw: Buffer; gz: Buffer }
  ) {
    res.setHeader('Content-Type', contentType);
    res.setHeader('ETag', entry.etag);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === entry.etag) {
      res.status(304).end();
      return;
    }
    const accept = String(req.headers['accept-encoding'] || '');
    if (/\bgzip\b/i.test(accept)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.send(entry.gz);
      return;
    }
    res.send(entry.raw);
  }

  app.get('/api/edit-access/my-ip', (req, res) => {
    const rawIp = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '').trim();
    const isLoopback = !rawIp || rawIp === '127.0.0.1' || rawIp === '::1';
    res.json({ ok: true, ip: rawIp, isLoopback });
  });

  app.get('/api/gas/files', (req, res) => {
    try {
      const sigParts: string[] = [];
      for (const fileName of GAS_FILES) {
        const resolved = path.resolve(gasDir, fileName);
        if (!resolved.startsWith(gasDir + path.sep)) continue;
        if (fs.existsSync(resolved)) {
          const st = fs.statSync(resolved);
          sigParts.push(`${fileName}:${st.mtimeMs}:${st.size}`);
        } else {
          sigParts.push(`${fileName}:0:0`);
        }
      }
      const sig = sigParts.join('|');
      if (!gasFilesCache || gasFilesCache.sig !== sig) {
        const files: Record<string, string> = {};
        for (const fileName of GAS_FILES) {
          const resolved = path.resolve(gasDir, fileName);
          if (!resolved.startsWith(gasDir + path.sep)) continue;
          files[fileName] = fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf-8') : '';
        }
        const raw = Buffer.from(JSON.stringify({ files }), 'utf-8');
        const gz = zlib.gzipSync(raw, { level: 6 });
        const etag = '"' + crypto.createHash('sha1').update(sig).digest('hex').slice(0, 16) + '"';
        gasFilesCache = { sig, etag, raw, gz };
      }
      sendCachedCompressed(req, res, 'application/json; charset=utf-8', gasFilesCache);
    } catch (err) {
      console.error('Error reading Apps Script files:', err);
      res.status(500).json({ error: 'No se pudieron leer los archivos de Google Apps Script.' });
    }
  });

  app.get('/api/gas/download', async (_req, res) => {
    try {
      const zip = new JSZip();
      for (const fileName of GAS_FILES) {
        const resolved = path.resolve(gasDir, fileName);
        if (!resolved.startsWith(gasDir + path.sep)) continue;
        if (fs.existsSync(resolved)) {
          zip.file(`hce-uti-apps-script/${fileName}`, fs.readFileSync(resolved, 'utf-8'));
        }
      }
      const buf = await zip.generateAsync({ type: 'nodebuffer' });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="HCE-UTI-GoogleAppsScript.zip"');
      res.send(buf);
    } catch (err) {
      console.error('Error building Apps Script zip:', err);
      res.status(500).json({ error: 'Error al empaquetar Google Apps Script.' });
    }
  });

  const previewStaffPhones = new Map<string, string>([
    ['hceumc@gmail.com', '+584147894410'],
    ['avargas@hce.com.ve', '+584145552010'],
    ['mflores@hce.com.ve', '+584245553090'],
  ]);
  const normalizePhoneE164Server = (raw: string): string => {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) return '';
    return '+' + digits;
  };
  const maskPhoneServer = (phone: string): string => {
    const norm = normalizePhoneE164Server(phone);
    if (!norm) return '';
    const digits = norm.replace(/\D/g, '');
    const head = digits.length > 10 ? `+${digits.slice(0, digits.length - 10)} ` : '';
    return `${head}••• ••• ${digits.slice(-4)}`;
  };
  const maskEmailServer = (email: string): string => {
    const s = String(email || '').trim().toLowerCase();
    const at = s.indexOf('@');
    if (at <= 0) return s;
    const u = s.slice(0, at);
    return `${u.slice(0, u.length <= 3 ? 1 : 3)}***${s.slice(at)}`;
  };
  const isSafeHttpsWebhookUrlServer = (rawUrl: string): boolean => {
    try {
      const u = new URL(String(rawUrl || '').trim());
      if (u.protocol !== 'https:') return false;
      const h = u.hostname.toLowerCase();
      if (!h || h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '169.254.169.254' || h === '::1') return false;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
      return true;
    } catch {
      return false;
    }
  };
  const buildGoogleReauthUrlServer = (email: string): string => {
    const cleanEmail = String(email || '').trim().toLowerCase();
    let url = 'https://accounts.google.com/ServiceLogin?passive=false';
    if (cleanEmail) url += `&Email=${encodeURIComponent(cleanEmail)}`;
    return url;
  };

  app.post('/api/preview/rbac-phone', express.json({ limit: '4kb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      res.status(400).json({ ok: false, error: 'Correo inválido.' });
      return;
    }
    const rawPhone = String(body.phone || '').trim();
    if (!rawPhone) {
      previewStaffPhones.delete(email);
      res.json({ ok: true, email, phone: '' });
      return;
    }
    const norm = normalizePhoneE164Server(rawPhone);
    if (!norm) {
      res.status(400).json({ ok: false, error: 'Número móvil inválido.' });
      return;
    }
    previewStaffPhones.set(email, norm);
    res.json({ ok: true, email, maskedPhone: maskPhoneServer(norm) });
  });

  const previewMobileVerify = {
    enableGmailVerify: true,
    enableGoogleChatVerify: Boolean(process.env.GOOGLE_CHAT_VERIFY_WEBHOOK_URL),
    googleChatWebhookUrl: String(process.env.GOOGLE_CHAT_VERIFY_WEBHOOK_URL || '').trim(),
    launcherAppUrl: String(process.env.LAUNCHER_APP_URL || '').trim(),
    mobileBridgeUrl: String(process.env.MOBILE_BRIDGE_URL || '').trim(),
  };
  const previewAuthorizedEmails = new Set<string>([
    'hceumc@gmail.com',
    'avargas@hce.com.ve',
    'smendoza@hce.com.ve',
    'rquintero@hce.com.ve',
    'mflores@hce.com.ve',
    'greymolinaro@gmail.com',
  ]);
  const previewStaffNames = new Map<string, string>([
    ['hceumc@gmail.com', 'Jefatura Médica'],
    ['avargas@hce.com.ve', 'Dr. Alejandro Vargas'],
    ['smendoza@hce.com.ve', 'Dra. Sofía Mendoza'],
    ['rquintero@hce.com.ve', 'Dr. Ricardo Quintero'],
    ['mflores@hce.com.ve', 'Lcda. María Flores'],
    ['greymolinaro@gmail.com', 'Grey Molinaro'],
  ]);
  const isSafeGoogleChatWebhookUrlServer = (rawUrl: string): boolean => {
    const s = String(rawUrl || '').trim();
    if (!/^https:\/\/chat\.googleapis\.com\/v1\/spaces\//i.test(s)) return false;
    return isSafeHttpsWebhookUrlServer(s);
  };
  const maskGoogleChatWebhookServer = (rawUrl: string): string => {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    const m = s.match(/^(https:\/\/[^/]+\/v1\/spaces\/[^/?]+)/i);
    return m ? `${m[1]}/messages?key=•••` : 'https://••• (configurado)';
  };
  const getMobileVerifyClientConfig = () => ({
    enableGmailVerify: previewMobileVerify.enableGmailVerify,
    enableGoogleChatVerify: previewMobileVerify.enableGoogleChatVerify,
    hasGoogleChatWebhook: Boolean(previewMobileVerify.googleChatWebhookUrl && isSafeHttpsWebhookUrlServer(previewMobileVerify.googleChatWebhookUrl)),
    googleChatWebhookMasked: previewMobileVerify.googleChatWebhookUrl ? maskGoogleChatWebhookServer(previewMobileVerify.googleChatWebhookUrl) : '',
    launcherAppUrl: previewMobileVerify.launcherAppUrl && isSafeHttpsWebhookUrlServer(previewMobileVerify.launcherAppUrl) ? previewMobileVerify.launcherAppUrl : '',
    mobileBridgeUrl: previewMobileVerify.mobileBridgeUrl && isSafeHttpsWebhookUrlServer(previewMobileVerify.mobileBridgeUrl) ? previewMobileVerify.mobileBridgeUrl : '',
    smsConfigured: Boolean(String(process.env.SMS_VERIFY_WEBHOOK_URL || '').trim()),
  });

  app.post('/api/admin/mobile-verify-config', express.json({ limit: '8kb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const newUrl = String(body.googleChatWebhookUrl || '').trim();
    if (newUrl) {
      if (!isSafeGoogleChatWebhookUrlServer(newUrl)) {
        const isBrowserLink = /^https?:\/\/chat\.google\.com\//i.test(newUrl);
        res.status(400).json({
          ok: false,
          error: isBrowserLink
            ? 'Pegaste el enlace del navegador de un chat, no un Webhook entrante. Abre un Espacio de Google Chat (requiere Google Workspace) → Administrar webhooks → Agregar webhook, y copia la URL que empieza por https://chat.googleapis.com/v1/spaces/... (si usas cuenta @gmail.com personal, usa Gmail o la App Móvil).'
            : 'URL de webhook inválida. Debe iniciar con https://chat.googleapis.com/v1/spaces/...',
        });
        return;
      }
      previewMobileVerify.googleChatWebhookUrl = newUrl;
    } else if (body.clearGoogleChatWebhook) {
      previewMobileVerify.googleChatWebhookUrl = '';
    }
    if (Object.prototype.hasOwnProperty.call(body, 'launcherAppUrl')) {
      const nextLauncher = String(body.launcherAppUrl || '').trim();
      if (!nextLauncher) {
        previewMobileVerify.launcherAppUrl = '';
      } else if (!isSafeHttpsWebhookUrlServer(nextLauncher)) {
        res.status(400).json({ ok: false, error: 'La URL de la App Móvil debe iniciar con https://...' });
        return;
      } else {
        previewMobileVerify.launcherAppUrl = nextLauncher;
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'mobileBridgeUrl')) {
      const nextBridge = String(body.mobileBridgeUrl || '').trim();
      if (!nextBridge) {
        previewMobileVerify.mobileBridgeUrl = '';
      } else if (!isSafeHttpsWebhookUrlServer(nextBridge)) {
        res.status(400).json({ ok: false, error: 'La URL Puente debe iniciar con https://...' });
        return;
      } else {
        previewMobileVerify.mobileBridgeUrl = nextBridge;
      }
    }
    previewMobileVerify.enableGmailVerify = body.enableGmailVerify !== false;
    previewMobileVerify.enableGoogleChatVerify = Boolean(body.enableGoogleChatVerify);
    res.json({ ok: true, config: getMobileVerifyClientConfig() });
  });

  app.post('/api/directory/send-launcher-link', express.json({ limit: '4kb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const senderEmail = String(body.senderEmail || '').trim().toLowerCase();
    const recipientEmail = String(body.recipientEmail || '').trim().toLowerCase();
    const unitCode = String(body.unitCode || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
    const badgeMode = String(body.badgeMode || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
    if (!senderEmail || !previewAuthorizedEmails.has(senderEmail)) {
      res.status(403).json({ ok: false, error: 'Solo los usuarios autorizados pueden enviar el enlace de la aplicación móvil.' });
      return;
    }
    if (!recipientEmail || !previewAuthorizedEmails.has(recipientEmail)) {
      res.status(403).json({ ok: false, error: 'Solo los usuarios autorizados en el portal pueden recibir el enlace.' });
      return;
    }
    const base = previewMobileVerify.launcherAppUrl || `${String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim()}://${String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim()}`;
    const sep = base.includes('?') ? '&' : '?';
    let installUrl = `${base}${sep}launcher=1&unit=${encodeURIComponent(unitCode)}&mode=${encodeURIComponent(badgeMode)}&email=${encodeURIComponent(recipientEmail)}`;
    if (previewMobileVerify.mobileBridgeUrl) {
      installUrl += `&api=${encodeURIComponent(previewMobileVerify.mobileBridgeUrl)}`;
    }
    res.json({
      ok: true,
      recipientEmail,
      unitCode,
      previewMode: true,
      installUrl,
      message: `Enlace preparado para ${maskEmailServer(recipientEmail)} (en Apps Script publicado se envía vía Gmail).`,
    });
  });

  app.post('/api/admin/mobile-verify-test', express.json({ limit: '4kb' }), async (req, res) => {
    const cfg = getMobileVerifyClientConfig();
    const parts: string[] = [];
    let chatOk = false;
    if (cfg.enableGmailVerify) {
      parts.push('Gmail activo (en Apps Script desplegado envía la notificación al móvil vía MailApp)');
    } else {
      parts.push('Gmail desactivado');
    }
    if (cfg.enableGoogleChatVerify && previewMobileVerify.googleChatWebhookUrl && isSafeHttpsWebhookUrlServer(previewMobileVerify.googleChatWebhookUrl)) {
      try {
        const resp = await fetch(previewMobileVerify.googleChatWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'Prueba de verificación móvil · Portal UTI HCE\nLas alertas de reapertura de sesión llegarán a este espacio de Google Chat.' }),
        });
        chatOk = resp.ok;
        parts.push(chatOk ? 'Google Chat enviado' : `Error Google Chat HTTP ${resp.status}`);
      } catch {
        parts.push('No se pudo conectar con Google Chat');
      }
    } else if (cfg.enableGoogleChatVerify) {
      parts.push('Google Chat activo pero sin URL de webhook guardada');
    }
    res.json({ ok: chatOk || cfg.enableGmailVerify, gmailOk: false, chatOk, message: parts.join(' · ') });
  });

  // --- Verificación móvil "Sí, soy yo" para reapertura de sesión en escritorio ---
  app.post('/api/session/verify-challenge', express.json({ limit: '16kb' }), async (req, res) => {
    purgeExpiredVerifyChallenges();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const userEmail = String(body.userEmail || 'hceumc@gmail.com').trim().toLowerCase().slice(0, 160);
    const deviceInfo = String(body.deviceInfo || 'Computadora de escritorio').trim().slice(0, 160);
    const registeredPhone = normalizePhoneE164Server(previewStaffPhones.get(userEmail) || '');
    const challengeId = 'ver_' + crypto.randomBytes(12).toString('hex');
    const code = generateVerifyCode6Server();
    const now = Date.now();
    const expiresAt = now + SESSION_VERIFY_TTL_MS;
    const rawClientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const isInternalNetwork = /^(::ffff:)?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|127\.|::1$)/i.test(rawClientIp);
    const networkOriginHint = String(body.networkOrigin || '').trim().toLowerCase();
    const networkLabel =
      networkOriginHint === 'hospital'
        ? 'Red interna hospitalaria'
        : networkOriginHint === 'external'
        ? 'Red externa (remota)'
        : isInternalNetwork
        ? 'Red interna hospitalaria'
        : 'Red externa (remota)';
    sessionVerifyChallenges.set(challengeId, {
      challengeId,
      code,
      userEmail,
      deviceInfo,
      networkLabel,
      status: 'pending',
      createdAt: now,
      expiresAt,
      respondedAt: null,
      attempts: 0,
    });
    const protoHeader = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
    const baseUrl = `${protoHeader}://${hostHeader}`;
    // El enlace de aprobación NUNCA se devuelve al ordenador en la respuesta JSON
    const verifyUrl = `${baseUrl}/verify-session?challenge=${encodeURIComponent(challengeId)}&code=${encodeURIComponent(code)}`;

    let smsSent = false;
    let smsConfigured = false;
    let chatSent = false;
    let chatConfigured = false;
    const smsUrl = String(process.env.SMS_VERIFY_WEBHOOK_URL || '').trim();
    const smsToken = String(process.env.SMS_VERIFY_WEBHOOK_TOKEN || '').trim();
    if (smsUrl && isSafeHttpsWebhookUrlServer(smsUrl)) {
      smsConfigured = true;
      if (registeredPhone) {
        try {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (smsToken) headers['Authorization'] = `Bearer ${smsToken}`;
          const smsRes = await fetch(smsUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              channel: 'sms',
              phone: registeredPhone,
              email: userEmail,
              code,
              verifyUrl,
              deviceInfo,
              message: `Portal UTI HCE: Código ${code}. Autorizar en móvil: ${verifyUrl}`,
              expiresAt: new Date(expiresAt).toISOString(),
            }),
          });
          smsSent = smsRes.ok;
        } catch {
          smsSent = false;
        }
      }
    }

    const chatUrl = String(previewMobileVerify.googleChatWebhookUrl || process.env.GOOGLE_CHAT_VERIFY_WEBHOOK_URL || '').trim();
    if (previewMobileVerify.enableGoogleChatVerify && chatUrl && isSafeHttpsWebhookUrlServer(chatUrl)) {
      chatConfigured = true;
      try {
        const chatRes = await fetch(chatUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: `Verificación de acceso Portal UTI HCE\nUsuario: ${userEmail}${registeredPhone ? ` (${maskPhoneServer(registeredPhone)})` : ''}\nEquipo: ${deviceInfo}\nCódigo: *${code}*\nAutorizar en móvil: ${verifyUrl}`,
          }),
        });
        chatSent = chatRes.ok;
      } catch {
        chatSent = false;
      }
    }

    const notes: string[] = [];
    if (smsSent) {
      notes.push(`Mensaje SMS enviado al móvil registrado (${maskPhoneServer(registeredPhone)}).`);
    } else if (!registeredPhone) {
      notes.push('No tienes un número móvil registrado en RBAC.');
    } else if (!smsConfigured) {
      notes.push('Vista previa sin webhook SMS configurado (SMS_VERIFY_WEBHOOK_URL). En Apps Script desplegado el envío llega a Gmail (API Google) y al canal SMS/Chat si se configura.');
    }
    if (chatSent) notes.push('Aviso enviado a Google Chat.');

    res.json({
      ok: true,
      challengeId,
      code,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSec: Math.round(SESSION_VERIFY_TTL_MS / 1000),
      mailSent: false,
      smsSent,
      smsConfigured,
      chatSent,
      chatConfigured,
      hasRegisteredPhone: Boolean(registeredPhone),
      maskedPhone: maskPhoneServer(registeredPhone),
      maskedEmail: maskEmailServer(userEmail),
      deliveryNote: notes.join(' '),
      googleReauthUrl: buildGoogleReauthUrlServer(userEmail),
      status: 'pending',
    });
  });

  app.get('/api/session/verify-status/:challengeId', (req, res) => {
    purgeExpiredVerifyChallenges();
    const challengeId = String(req.params.challengeId || '').trim();
    const ch = sessionVerifyChallenges.get(challengeId);
    if (!ch) {
      res.status(404).json({ ok: false, status: 'expired', error: 'Solicitud de verificación no encontrada o expirada.' });
      return;
    }
    if (ch.status === 'pending' && Date.now() > ch.expiresAt) {
      ch.status = 'expired';
    }
    res.json({
      ok: true,
      challengeId: ch.challengeId,
      status: ch.status,
      expiresAt: new Date(ch.expiresAt).toISOString(),
      respondedAt: ch.respondedAt ? new Date(ch.respondedAt).toISOString() : '',
    });
  });

  app.post('/api/session/verify-respond', express.json({ limit: '16kb' }), (req, res) => {
    purgeExpiredVerifyChallenges();
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const challengeId = String(body.challengeId || '').trim();
    const code = String(body.code || '').replace(/[\s-]/g, '').trim();
    const decision = String(body.decision || '').trim().toLowerCase();
    const ch = sessionVerifyChallenges.get(challengeId) as (typeof sessionVerifyChallenges extends Map<string, infer V> ? V & { attempts?: number } : never) | undefined;
    if (!ch) {
      res.status(404).json({ ok: false, status: 'expired', error: 'Solicitud de verificación no encontrada o expirada.' });
      return;
    }
    if (Date.now() > ch.expiresAt) {
      ch.status = 'expired';
      res.status(410).json({ ok: false, status: 'expired', error: 'El código de verificación ha expirado.' });
      return;
    }
    if (ch.status !== 'pending') {
      res.status(409).json({ ok: false, status: ch.status, error: 'Esta solicitud ya fue respondida.' });
      return;
    }
    if ((ch.attempts || 0) >= 5) {
      ch.status = 'expired';
      res.status(429).json({ ok: false, status: 'expired', error: 'Se superó el límite de intentos.' });
      return;
    }
    const expectedNormalized = String(ch.code || '').replace(/[\s-]/g, '').trim();
    const providedBuf = Buffer.from(code, 'utf8');
    const expectedBuf = Buffer.from(expectedNormalized, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      ch.attempts = (ch.attempts || 0) + 1;
      res.status(403).json({ ok: false, error: 'El código de verificación no coincide.' });
      return;
    }
    if (decision !== 'approve' && decision !== 'deny') {
      res.status(400).json({ ok: false, error: 'Decisión inválida.' });
      return;
    }
    ch.status = decision === 'approve' ? 'approved' : 'denied';
    ch.respondedAt = Date.now();
    res.json({
      ok: true,
      challengeId: ch.challengeId,
      status: ch.status,
      respondedAt: new Date(ch.respondedAt).toISOString(),
    });
  });

  app.get('/verify-session', (req, res) => {
    purgeExpiredVerifyChallenges();
    const challengeId = String(req.query.challenge || '').trim();
    const codeParam = String(req.query.code || '').replace(/[\s-]/g, '').trim();
    const decisionParam = String(req.query.decision || '').trim().toLowerCase();
    const isDirect = String(req.query.direct || '') === '1' && (decisionParam === 'approve' || decisionParam === 'deny');
    const ch = challengeId ? sessionVerifyChallenges.get(challengeId) : undefined;
    const expectedNorm = ch ? String(ch.code || '').replace(/[\s-]/g, '').trim() : '';
    const isCodeMatch = Boolean(ch && codeParam && Buffer.from(codeParam, 'utf8').length === Buffer.from(expectedNorm, 'utf8').length && crypto.timingSafeEqual(Buffer.from(codeParam, 'utf8'), Buffer.from(expectedNorm, 'utf8')));
    const isValid = Boolean(ch && ch.status === 'pending' && Date.now() <= ch.expiresAt && isCodeMatch);

    if (isDirect) {
      let ok = false;
      let approved = decisionParam === 'approve';
      let resultMsg = 'Esta solicitud no es válida, ya fue respondida o expiró.';
      if (isValid && ch) {
        ch.status = approved ? 'approved' : 'denied';
        ch.respondedAt = Date.now();
        ok = true;
        resultMsg = approved
          ? 'Acceso autorizado correctamente. Ya puedes volver a tu computadora.'
          : 'Acceso bloqueado correctamente por seguridad.';
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Verificación · UTI HCE</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;background:#0B2D52;padding:18px;}.card{width:100%;max-width:400px;background:#fff;border-radius:18px;padding:28px 24px;text-align:center;}.msg{font-size:14px;font-weight:600;padding:14px;border-radius:12px;margin:14px 0;background:${ok ? (approved ? '#ECFDF5' : '#FEF2F2') : '#FFFBEB'};color:${ok ? (approved ? '#065F46' : '#991B1B') : '#92400E'};}small{color:#64748B;}</style></head><body><div class="card"><h1>${ok ? (approved ? 'Sesión autorizada' : 'Acceso bloqueado') : 'No se pudo procesar'}</h1><div class="msg">${escapeHtmlServer(resultMsg)}</div><small>Puedes cerrar esta pestaña.</small></div></body></html>`);
      return;
    }

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Verificación de Sesión · UTI HCE</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:Inter,system-ui,-apple-system,sans-serif;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#0f172a;padding:18px;}
  .card{width:100%;max-width:420px;background:#fff;border-radius:18px;padding:28px 24px;box-shadow:0 24px 60px rgba(0,0,0,.35);text-align:center;}
  .brand{font-size:12px;font-weight:700;letter-spacing:.08em;color:#1d4ed8;text-transform:uppercase;margin-bottom:8px;}
  h1{margin:0 0 8px;font-size:21px;color:#0f172a;}
  p{margin:0 0 14px;font-size:14px;line-height:1.5;color:#475569;}
  .code{font-size:32px;font-weight:800;letter-spacing:.24em;background:#eff6ff;color:#1e3a8a;border:2px solid #bfdbfe;border-radius:12px;padding:14px 10px;margin:14px 0;}
  .meta{font-size:12px;color:#64748b;background:#f8fafc;border-radius:10px;padding:10px 12px;margin-bottom:18px;text-align:left;}
  .btn{display:block;width:100%;border:0;border-radius:12px;padding:14px;font-size:15px;font-weight:700;cursor:pointer;margin-bottom:10px;}
  .btn-ok{background:#059669;color:#fff;}
  .btn-no{background:#fee2e2;color:#991b1b;}
  .btn:disabled{opacity:.6;cursor:not-allowed;}
  .msg{font-size:14px;font-weight:600;padding:12px;border-radius:10px;margin-top:10px;}
  .ok{background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;}
  .err{background:#fef2f2;color:#991b1b;border:1px solid #fecaca;}
</style>
</head>
<body>
  <div class="card">
    <div class="brand">Hospital Clínicas del Este · UTI</div>
    <h1>¿Intentas reiniciar tu sesión?</h1>
    ${isValid && ch ? `
      <p>Confirma que este código coincide con el mostrado en tu computadora de escritorio:</p>
      <div class="code">${escapeHtmlServer(ch.code)}</div>
      <div class="meta">
        <strong>Usuario:</strong> ${escapeHtmlServer(ch.userEmail)}<br/>
        <strong>Equipo:</strong> ${escapeHtmlServer(ch.deviceInfo)}
      </div>
      <div id="actions">
        <button id="btnYes" class="btn btn-ok" type="button">Sí, soy yo</button>
        <button id="btnNo" class="btn btn-no" type="button">No fui yo</button>
      </div>
      <div id="statusMsg"></div>
      <script>
        (function(){
          var cid = ${JSON.stringify(ch.challengeId)};
          var code = ${JSON.stringify(ch.code)};
          function sendDecision(dec){
            var by = document.getElementById('btnYes');
            var bn = document.getElementById('btnNo');
            by.disabled = true; bn.disabled = true;
            fetch('/api/session/verify-respond', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ challengeId: cid, code: code, decision: dec })
            }).then(function(r){ return r.json().then(function(d){ return { ok: r.ok, d: d }; }); })
            .then(function(res){
              var box = document.getElementById('statusMsg');
              var acts = document.getElementById('actions');
              if (res.ok && res.d.ok) {
                acts.style.display = 'none';
                box.className = 'msg ' + (dec === 'approve' ? 'ok' : 'err');
                box.textContent = dec === 'approve'
                  ? 'Acceso confirmado. Ya puedes volver a tu computadora de escritorio.'
                  : 'Reapertura bloqueada correctamente.';
              } else {
                box.className = 'msg err';
                box.textContent = (res.d && res.d.error) || 'No se pudo procesar la respuesta.';
                by.disabled = false; bn.disabled = false;
              }
            }).catch(function(){
              var box = document.getElementById('statusMsg');
              box.className = 'msg err';
              box.textContent = 'Error de conexión. Intenta nuevamente.';
              by.disabled = false; bn.disabled = false;
            });
          }
          document.getElementById('btnYes').addEventListener('click', function(){ sendDecision('approve'); });
          document.getElementById('btnNo').addEventListener('click', function(){ sendDecision('deny'); });
        })();
      </script>
    ` : `
      <div class="msg err">Esta solicitud de verificación no es válida, ya fue respondida o expiró.</div>
    `}
  </div>
</body>
</html>`;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  // --- App de Inicio Móvil (Android/iOS PWA): resumen de unidad, mensajería, aprobaciones pendientes y manifiesto dinámico ---
  interface LauncherPatientRef {
    id: string;
    bedCode: string;
    unit: string;
    fullName: string;
    initials: string;
    severity: 'Crítico' | 'Vigilancia' | 'Estable';
    ventilated: boolean;
    doctorEmails: string[];
    doctorNames: string[];
  }
  interface LauncherMessage {
    id: string;
    unit: string;
    channelId: string;
    patientName?: string;
    senderEmail?: string;
    senderName: string;
    senderRole: string;
    body: string;
    priority: 'normal' | 'urgent';
    createdAt: string;
    readBy: string[];
    messageType?: 'text' | 'voice';
    audioUrl?: string;
    durationSec?: number;
  }
  interface LauncherAlert {
    id: string;
    unit: string;
    alertType: string;
    bedCode: string;
    message: string;
    status: 'active' | 'acknowledged';
    createdAt: string;
  }

  const launcherPatients: LauncherPatientRef[] = [
    { id: 'pat_01', bedCode: 'UTI-01', unit: 'UTI', fullName: 'Carlos Mendoza', initials: 'C.M.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['avargas@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Alejandro Vargas', 'Jefatura Medicina Crítica HCE'] },
    { id: 'pat_02', bedCode: 'UTI-02', unit: 'UTI', fullName: 'Carmen Silva', initials: 'C.S.', severity: 'Crítico', ventilated: true, doctorEmails: ['avargas@hce.com.ve', 'rquintero@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Alejandro Vargas', 'Dr. Ricardo Quintero'] },
    { id: 'pat_03', bedCode: 'UTI-03', unit: 'UTI', fullName: 'Manuel Valera', initials: 'M.V.', severity: 'Estable', ventilated: false, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'pat_04', bedCode: 'UTI-04', unit: 'UTI', fullName: 'Yolanda del Valle Rivas', initials: 'Y.R.', severity: 'Vigilancia', ventilated: true, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'pat_05', bedCode: 'UTI-05', unit: 'UTI', fullName: 'Samuel Gómez', initials: 'S.G.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['avargas@hce.com.ve'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'pat_07', bedCode: 'UTI-07', unit: 'UTI', fullName: 'Miriam Alarcón', initials: 'M.A.', severity: 'Crítico', ventilated: true, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'pat_08', bedCode: 'UTI-08', unit: 'UTI', fullName: 'Héctor Paredes', initials: 'H.P.', severity: 'Estable', ventilated: false, doctorEmails: ['avargas@hce.com.ve'], doctorNames: ['Dr. Alejandro Vargas'] },
    // Unidades clínicas adicionales del Hospital de Clínicas del Este
    { id: 'hos_01', bedCode: 'HOS-201', unit: 'HOS', fullName: 'Luis González', initials: 'L.G.', severity: 'Estable', ventilated: false, doctorEmails: ['avargas@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'hos_02', bedCode: 'HOS-204', unit: 'HOS', fullName: 'Ana Pérez', initials: 'A.P.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'hos_03', bedCode: 'HOS-206', unit: 'HOS', fullName: 'Rosa Delgado', initials: 'R.D.', severity: 'Estable', ventilated: false, doctorEmails: ['avargas@hce.com.ve'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'hos_04', bedCode: 'HOS-208', unit: 'HOS', fullName: 'Marcos Castro', initials: 'M.C.', severity: 'Estable', ventilated: false, doctorEmails: ['rquintero@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Ricardo Quintero'] },
    { id: 'hos_05', bedCode: 'HOS-210', unit: 'HOS', fullName: 'Julia Franco', initials: 'J.F.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'hos_06', bedCode: 'HOS-212', unit: 'HOS', fullName: 'Pedro Navarro', initials: 'P.N.', severity: 'Estable', ventilated: false, doctorEmails: ['avargas@hce.com.ve'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'eme_01', bedCode: 'EME-01', unit: 'EME', fullName: 'Diego Rojas', initials: 'D.R.', severity: 'Crítico', ventilated: true, doctorEmails: ['avargas@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'eme_02', bedCode: 'EME-02', unit: 'EME', fullName: 'Valeria Torres', initials: 'V.T.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'eme_03', bedCode: 'EME-04', unit: 'EME', fullName: 'Elena Brito', initials: 'E.B.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['avargas@hce.com.ve'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'eme_04', bedCode: 'EME-05', unit: 'EME', fullName: 'Kevin Morales', initials: 'K.M.', severity: 'Estable', ventilated: false, doctorEmails: ['rquintero@hce.com.ve'], doctorNames: ['Dr. Ricardo Quintero'] },
    { id: 'neo_01', bedCode: 'NEO-01', unit: 'NEO', fullName: 'RN López', initials: 'RN.L.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['smendoza@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'neo_02', bedCode: 'NEO-02', unit: 'NEO', fullName: 'RN Martínez', initials: 'RN.M.', severity: 'Crítico', ventilated: true, doctorEmails: ['avargas@hce.com.ve'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'ped_01', bedCode: 'PED-01', unit: 'PED', fullName: 'Sofía León', initials: 'S.L.', severity: 'Estable', ventilated: false, doctorEmails: ['smendoza@hce.com.ve'], doctorNames: ['Dra. Sofía Mendoza'] },
    { id: 'ped_02', bedCode: 'PED-02', unit: 'PED', fullName: 'Tomás Arias', initials: 'T.A.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['avargas@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Alejandro Vargas'] },
    { id: 'cor_01', bedCode: 'COR-01', unit: 'COR', fullName: 'Hugo Peña', initials: 'H.P.', severity: 'Vigilancia', ventilated: false, doctorEmails: ['rquintero@hce.com.ve', 'hceumc@gmail.com'], doctorNames: ['Dr. Ricardo Quintero'] },
    { id: 'cor_02', bedCode: 'COR-02', unit: 'COR', fullName: 'Gabriel Suárez', initials: 'G.S.', severity: 'Crítico', ventilated: true, doctorEmails: ['rquintero@hce.com.ve'], doctorNames: ['Dr. Ricardo Quintero'] },
  ];

  const previewPresenceMap = new Map<string, { status: 'online' | 'typing' | 'busy' | 'dnd' | 'offline'; lastSeenAt: string }>();
  previewPresenceMap.set('avargas@hce.com.ve', { status: 'online', lastSeenAt: new Date().toISOString() });
  previewPresenceMap.set('smendoza@hce.com.ve', { status: 'online', lastSeenAt: new Date().toISOString() });
  previewPresenceMap.set('mflores@hce.com.ve', { status: 'offline', lastSeenAt: new Date(Date.now() - 300000).toISOString() });
  previewPresenceMap.set('hceumc@gmail.com', { status: 'online', lastSeenAt: new Date().toISOString() });

  const previewDutyStaff = [
    {
      id: 'duty_vargas',
      name: 'Dr. Alejandro Vargas',
      role: 'Médico Intensivista',
      shiftLabel: 'Guardia de hoy',
      timeRange: '07:00 - 19:00',
      email: 'avargas@hce.com.ve',
      phone: '+58 414 210 1122',
      isOnDutyToday: true,
    },
    {
      id: 'duty_mendoza',
      name: 'Dra. Sofía Mendoza',
      role: 'Residente UTI',
      shiftLabel: 'Guardia de hoy',
      timeRange: '07:00 - 07:00',
      email: 'smendoza@hce.com.ve',
      phone: '+58 414 310 2244',
      isOnDutyToday: true,
    },
    {
      id: 'duty_flores',
      name: 'Lcda. María Flores',
      role: 'Enfermería UTI',
      shiftLabel: 'Guardia de hoy',
      timeRange: '07:00 - 19:00',
      email: 'mflores@hce.com.ve',
      phone: '+58 412 555 0180',
      isOnDutyToday: true,
    },
  ];

  const launcherMessages: LauncherMessage[] = [
    {
      id: 'msg_1',
      unit: 'UTI',
      channelId: 'general',
      patientName: 'Canal General UTI',
      senderName: 'Jefatura UTI HCE',
      senderRole: 'admin',
      body: 'Entrega de guardia completada. UTI-02 y UTI-07 bajo soporte ventilatorio invasivo.',
      priority: 'normal',
      createdAt: new Date(Date.now() - 3600000).toISOString(),
      readBy: [],
    },
    {
      id: 'msg_2',
      unit: 'UTI',
      channelId: 'pat_02',
      patientName: 'UTI-02 · Carmen Silva',
      senderName: 'Dr. Alejandro Vargas',
      senderRole: 'doctor',
      body: 'Junta Médica UTI-02: lactato arterial en descenso (2.4 mmol/L) tras ajuste de fluidoterapia guiada por ecografía.',
      priority: 'normal',
      createdAt: new Date(Date.now() - 1800000).toISOString(),
      readBy: [],
    },
    {
      id: 'msg_3',
      unit: 'UTI',
      channelId: 'pat_02',
      patientName: 'UTI-02 · Carmen Silva',
      senderName: 'Lcda. María Flores',
      senderRole: 'nurse',
      body: 'Control horario: PAM 68 mmHg con Norepinefrina 0.24 mcg/kg/min, SpO2 94%, diuresis 45 mL/h.',
      priority: 'normal',
      createdAt: new Date(Date.now() - 600000).toISOString(),
      readBy: [],
    },
    {
      id: 'msg_5',
      unit: 'UTI',
      channelId: 'pat_02',
      patientName: 'UTI-02 · Carmen Silva',
      senderName: 'Jefatura UTI HCE',
      senderRole: 'admin',
      body: 'Consenso de sala: sostener meta PAM ≥ 65 mmHg y reevaluar gases arteriales en 2 horas.',
      priority: 'urgent',
      createdAt: new Date(Date.now() - 180000).toISOString(),
      readBy: [],
    },
    {
      id: 'msg_hos_1',
      unit: 'HOS',
      channelId: 'general',
      patientName: 'Canal General HOS',
      senderName: 'Supervisión Hospitalización',
      senderRole: 'nurse',
      body: 'Se completaron rondas de piso 2. Alta probable en HOS-206 posterior a evaluación de cardiología.',
      priority: 'normal',
      createdAt: new Date(Date.now() - 2400000).toISOString(),
      readBy: [],
    },
    {
      id: 'msg_eme_1',
      unit: 'EME',
      channelId: 'general',
      patientName: 'Canal General EME',
      senderName: 'Coordinación Emergencia',
      senderRole: 'doctor',
      body: 'Cubículo EME-01 en protocolo de estabilización; pendiente cama de traslado si requiere soporte continuo.',
      priority: 'urgent',
      createdAt: new Date(Date.now() - 900000).toISOString(),
      readBy: [],
    },
  ];

  const launcherAlerts: LauncherAlert[] = [
    {
      id: 'alert_1',
      unit: 'UTI',
      alertType: 'Desaturación / Ajuste Ventilatorio',
      bedCode: 'UTI-07',
      message: 'SpO2 89% con FiO2 75%. Evaluar reclutamiento alveolar.',
      status: 'active',
      createdAt: new Date(Date.now() - 420000).toISOString(),
    },
    {
      id: 'alert_eme_1',
      unit: 'EME',
      alertType: 'Prioridad Triaje',
      bedCode: 'EME-01',
      message: 'Ingreso en sala de shock esperando valoración de Medicina Crítica.',
      status: 'active',
      createdAt: new Date(Date.now() - 780000).toISOString(),
    },
  ];

  const normalizeUnitCode = (raw: unknown): string => {
    const clean = String(raw || 'UTI')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4);
    return clean || 'UTI';
  };

  app.get('/api/session/verify-pending', (req, res) => {
    purgeExpiredVerifyChallenges();
    const emailFilter = String(req.query.email || '').trim().toLowerCase();
    const now = Date.now();
    const pending = Array.from(sessionVerifyChallenges.values())
      .filter((ch) => ch.status === 'pending' && now <= ch.expiresAt)
      .filter((ch) => !emailFilter || ch.userEmail === emailFilter)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((ch) => ({
        challengeId: ch.challengeId,
        userEmail: ch.userEmail,
        deviceInfo: ch.deviceInfo,
        networkLabel: ch.networkLabel || 'Red externa (remota)',
        status: ch.status,
        createdAt: new Date(ch.createdAt).toISOString(),
        expiresAt: new Date(ch.expiresAt).toISOString(),
        remainingSec: Math.max(0, Math.round((ch.expiresAt - now) / 1000)),
        // El código secreto NUNCA se devuelve aquí: el usuario debe confirmar el código visible en la pantalla del escritorio
      }));
    res.json({ ok: true, pending });
  });

  app.get('/api/launcher/summary', (req, res) => {
    purgeExpiredVerifyChallenges();
    const unit = normalizeUnitCode(req.query.unit);
    const mode = String(req.query.mode || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
    const rawEmailInput = String(req.query.email || '').trim().toLowerCase();
    const resolvedEmail = rawEmailInput.includes('@')
      ? rawEmailInput
      : Array.from(previewAuthorizedEmails).find((e) => e.split('@')[0] === rawEmailInput) || rawEmailInput;
    const email = resolvedEmail;
    const resolvedName = previewStaffNames.get(resolvedEmail) || (resolvedEmail ? resolvedEmail.split('@')[0] : '');
    const doctorName = String(req.query.doctorName || resolvedName || '').trim().toLowerCase();
    const now = Date.now();

    const unitPatients = launcherPatients.filter((p) => p.unit === unit);
    const scopedPatients = unitPatients.length > 0 ? unitPatients : launcherPatients.filter((p) => p.unit === 'UTI');
    const activePatIds = new Set(scopedPatients.map((p) => p.id));
    const doctorPatients = scopedPatients.filter((p) => {
      if (!email && !doctorName) return false;
      const emailMatch = email && p.doctorEmails.some((e) => e.toLowerCase() === email);
      const nameMatch = doctorName && p.doctorNames.some((n) => n.toLowerCase().includes(doctorName));
      return Boolean(emailMatch || nameMatch);
    });

    const reqPresence = String(req.query.presenceStatus || '').trim().toLowerCase();
    if (email) {
      const validP = reqPresence === 'online' || reqPresence === 'typing' || reqPresence === 'busy' || reqPresence === 'dnd' || reqPresence === 'offline';
      const prevP = previewPresenceMap.get(email);
      previewPresenceMap.set(email, {
        status: validP ? (reqPresence as 'online' | 'typing' | 'busy' | 'dnd' | 'offline') : (prevP?.status === 'busy' || prevP?.status === 'dnd' ? prevP.status : 'online'),
        lastSeenAt: new Date().toISOString(),
      });
    }

    const enrichedDutyStaff = previewDutyStaff.map((d) => {
      const p = previewPresenceMap.get(d.email.toLowerCase());
      let resolved: 'online' | 'typing' | 'busy' | 'dnd' | 'offline' = 'offline';
      if (p) {
        const ageMs = Date.now() - new Date(p.lastSeenAt).getTime();
        if (p.status === 'offline') resolved = 'offline';
        else if (p.status === 'typing' && ageMs <= 12000) resolved = 'typing';
        else if ((p.status === 'busy' || p.status === 'dnd') && ageMs <= 900000) resolved = p.status;
        else if (ageMs <= 90000) resolved = 'online';
        else resolved = 'offline';
      }
      return {
        ...d,
        onlineStatus: resolved,
        lastSeenAt: p ? p.lastSeenAt : '',
      };
    });

    const unitMessages = launcherMessages
      .filter((m) => (m.unit === unit || m.unit === 'ALL') && (m.channelId === 'general' || m.channelId.startsWith('dm_') || m.channelId.startsWith('dm2__') || activePatIds.has(m.channelId)))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((m) => ({
        id: m.id,
        unit: m.unit,
        channelId: m.channelId,
        patientName: m.patientName || '',
        senderEmail: m.senderEmail || '',
        senderName: m.senderName,
        senderRole: m.senderRole,
        body: m.body,
        priority: m.priority,
        createdAt: m.createdAt,
        isRead: email
          ? (Boolean(m.senderEmail && m.senderEmail.toLowerCase() === email) || m.readBy.includes(email))
          : m.readBy.length > 0,
        messageType: m.messageType || 'text',
        audioUrl: m.audioUrl || '',
        durationSec: m.durationSec || 0,
      }));

    const unitAlerts = launcherAlerts
      .filter((a) => a.unit === unit)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const pendingApprovals = Array.from(sessionVerifyChallenges.values())
      .filter((ch) => ch.status === 'pending' && now <= ch.expiresAt)
      .filter((ch) => !email || ch.userEmail === email)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((ch) => ({
        challengeId: ch.challengeId,
        userEmail: ch.userEmail,
        deviceInfo: ch.deviceInfo,
        networkLabel: ch.networkLabel || 'Red externa (remota)',
        status: ch.status,
        createdAt: new Date(ch.createdAt).toISOString(),
        expiresAt: new Date(ch.expiresAt).toISOString(),
        remainingSec: Math.max(0, Math.round((ch.expiresAt - now) / 1000)),
      }));

    const totalPatients = scopedPatients.length;
    const myPatientsCount = doctorPatients.length;
    const activeBadgeCount = mode === 'doctor' ? myPatientsCount : totalPatients;
    const unreadMessages = unitMessages.filter((m) => !m.isRead).length;
    const activeAlertsCount = unitAlerts.filter((a) => a.status === 'active').length;

    const defaultTelUrl = 'https://script.google.com/macros/s/AKfycbyuvcwYRFo-cV9dqm6VlBkuUo-HO2171qfEJnNOoMTXgKrrythJwz6jRVRNDNPq1Zo5/exec';
    const refreshDuty = String(req.query.refreshDuty || '') === '1';
    const dutyRefreshedAt = new Date().toISOString();

    res.json({
      ok: true,
      authorized: true,
      unit,
      unitName: 'Unidad de Terapia Intensiva',
      centerName: 'Hospital de Clínicas del Este',
      telemetryUrl: defaultTelUrl,
      dutyRefreshedAt,
      dutyRefreshed: refreshDuty,
      mode,
      email,
      resolvedEmail,
      resolvedName,
      totalPatients,
      doctorPatients: myPatientsCount,
      activeBadgeCount,
      criticalCount: scopedPatients.filter((p) => p.severity === 'Crítico').length,
      ventilatedCount: scopedPatients.filter((p) => p.ventilated).length,
      unreadMessages,
      activeAlertsCount,
      pendingApprovalsCount: pendingApprovals.length,
      messages: unitMessages,
      alerts: unitAlerts,
      pendingApprovals,
      dutyStaff: enrichedDutyStaff,
      staffContacts: enrichedDutyStaff,
      patientsPreview: (mode === 'doctor' ? doctorPatients : scopedPatients).map((p) => {
        const docMatch = enrichedDutyStaff.find((d) =>
          p.doctorEmails.some((e) => e.toLowerCase() === d.email.toLowerCase()) ||
          p.doctorNames.some((n) => n.toLowerCase().includes(d.name.toLowerCase()))
        );
        const careLevelVal = p.severity === 'Crítico'
          ? 'Cuidados Intensivos'
          : (p.ventilated ? 'Cuidados Intensivos' : 'Cuidados Intermedios');
        const telBedUrl = `${defaultTelUrl}?mode=visor_por_cama&bed=${encodeURIComponent(p.bedCode)}`;
        return {
          id: p.id,
          bedCode: p.bedCode,
          fullName: p.fullName,
          initials: p.initials,
          severity: p.severity,
          careLevel: careLevelVal,
          ventilated: p.ventilated,
          attendingDoctor: p.doctorNames[0] || '',
          doctorPhone: docMatch?.phone || '',
          companionPhone: '',
          telemetryBedUrl: telBedUrl,
        };
      }),
      serverTime: new Date().toISOString(),
    });
  });

  app.post('/api/launcher/presence', express.json({ limit: '4kb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const email = String(body.email || '').trim().toLowerCase();
    const rawSt = String(body.status || 'online').trim().toLowerCase();
    const status = (rawSt === 'online' || rawSt === 'typing' || rawSt === 'busy' || rawSt === 'dnd' || rawSt === 'offline') ? rawSt : 'online';
    if (email) {
      previewPresenceMap.set(email, { status, lastSeenAt: new Date().toISOString() });
    }
    res.json({ ok: true, status });
  });

  app.post('/api/launcher/messages/ack', express.json({ limit: '16kb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const type = String(body.type || 'message');
    const id = String(body.id || '').trim();
    const rawIds: string[] = Array.isArray(body.ids)
      ? body.ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : (id ? [id] : []);
    const email = String(body.email || '').trim().toLowerCase() || 'usuario';
    if (!rawIds.length) {
      res.status(400).json({ ok: false, error: 'Identificador requerido.' });
      return;
    }
    if (type === 'alert') {
      const alert = launcherAlerts.find((a) => a.id === rawIds[0]);
      if (!alert) {
        res.status(404).json({ ok: false, error: 'Alerta no encontrada.' });
        return;
      }
      alert.status = 'acknowledged';
      res.json({ ok: true, id: rawIds[0], status: alert.status });
      return;
    }
    let updated = 0;
    for (const msgId of rawIds) {
      const msg = launcherMessages.find((m) => m.id === msgId);
      if (msg) {
        if (!msg.readBy.includes(email)) {
          msg.readBy.push(email);
        }
        updated += 1;
      }
    }
    res.json({ ok: true, id: rawIds[0], ids: rawIds, updated, isRead: true });
  });

  app.post('/api/launcher/messages/send', express.json({ limit: '4mb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const unit = normalizeUnitCode(body.unit);
    const channelId = String(body.channelId || 'general').trim().slice(0, 80) || 'general';
    const patientName = String(body.patientName || `Canal General ${unit}`).trim().slice(0, 120);
    const isVoice = String(body.messageType || '').toLowerCase() === 'voice' && Boolean(body.audioUrl);
    const audioUrl = isVoice ? String(body.audioUrl || '').trim().slice(0, 3000000) : '';
    const durationSec = isVoice ? Math.max(1, Math.min(300, Math.round(Number(body.durationSec) || 1))) : 0;
    const text = String(body.body || '').trim().slice(0, 1200) || (isVoice ? `Nota de voz (${durationSec} s)` : '');
    const senderName = String(body.senderName || 'Personal Clínico').trim().slice(0, 80);
    const senderRole = String(body.senderRole || 'doctor').trim().slice(0, 32);
    const priority = String(body.priority || 'normal') === 'urgent' ? 'urgent' : 'normal';
    const email = String(body.email || '').trim().toLowerCase();
    if (!text && !audioUrl) {
      res.status(400).json({ ok: false, error: 'Escribe un mensaje o graba una nota de voz antes de enviar.' });
      return;
    }
    const item: LauncherMessage = {
      id: 'msg_' + crypto.randomBytes(6).toString('hex'),
      unit,
      channelId,
      patientName,
      senderEmail: email,
      senderName,
      senderRole,
      body: text,
      priority,
      createdAt: new Date().toISOString(),
      readBy: email ? [email] : [],
      messageType: isVoice ? 'voice' : 'text',
      audioUrl,
      durationSec,
    };
    launcherMessages.unshift(item);
    res.json({ ok: true, message: item });
  });

  app.get('/api/launcher/manifest.webmanifest', (req, res) => {
    const unit = normalizeUnitCode(req.query.unit);
    const unitName = String(req.query.name || `Unidad ${unit}`).trim().slice(0, 60);
    const mode = String(req.query.mode || 'total').toLowerCase() === 'doctor' ? 'doctor' : 'total';
    const shortName = 'HCE';
    const startUrl = `/?launcher=1&unit=${encodeURIComponent(unit)}&mode=${encodeURIComponent(mode)}`;
    const manifest = {
      id: startUrl,
      name: `HCE ${unit} · ${unitName}`,
      short_name: shortName,
      description: `Acceso móvil y autorizaciones de escritorio para ${unitName} del Hospital de Clínicas del Este.`,
      start_url: startUrl,
      scope: '/',
      display: 'standalone',
      orientation: 'portrait',
      theme_color: '#0B2D52',
      background_color: '#0B2D52',
      lang: 'es',
      icons: [
        { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    };
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(JSON.stringify(manifest));
  });

  // --- Análisis estadístico con IA (Gemini Interactions API) ---
  app.post('/api/estadisticas/analyze', express.json({ limit: '2mb' }), async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const stats = body.stats && typeof body.stats === 'object' ? body.stats : null;
      if (!stats) {
        res.status(400).json({ error: 'Se requieren los datos estadísticos agregados del período.' });
        return;
      }
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({ error: 'La clave de Gemini no está configurada en el entorno del servidor (Settings > Secrets).' });
        return;
      }
      const requestedModel = String(body.model || 'gemini-helium').trim();
      const model = ['gemini-helium', 'gemini-4-hydrogen'].includes(requestedModel) ? requestedModel : 'gemini-helium';

      const sysPrompt = [
        'Eres un médico intensivista senior y epidemiólogo clínico especializado en auditoría de calidad de Unidades de Terapia Intensiva mixtas (adultos y pediátricos).',
        'Analiza los datos estadísticos agregados del período y compáralos con la literatura y estándares internacionales de referencia:',
        '- Adultos: SAPS II (Le Gall et al., JAMA 1993: 0-29 ~5-10%, 30-40 ~15-25%, 41-52 ~30-50%, >=53 >50-75%), APACHE II (Knaus et al., CCM 1985), mortalidad UCI general internacional típica 10-20% (ajustada por case-mix/SMR), estadía media UCI 3-6 días, ocupación óptima 75-85%.',
        '- Pediátricos: PRISM III (Pollack et al., CCM 1996: <20 bajo/intermedio, 20-29 moderado-alto, >=30 alto riesgo), mortalidad UCIP internacional típica 2-6% (en centros terciarios con alta complejidad puede subir según PRISM III).',
        '- Mortalidad atribuible (>24 h desde ingreso): distingue de la mortalidad precoz (<=24 h, a menudo vinculada a condición irreversible de llegada o traslado tardío).',
        'REGLA CRÍTICA: Si el conjunto contiene pocos pacientes (n < 30) o scores incompletos/estimados, debes indicarlo explícitamente como limitación metodológica y no exagerar significancia estadística.',
        'Responde exclusivamente en español, en JSON estructurado, con rigor clínico, objetividad y sin inventar cifras no contenidas en el payload.',
      ].join('\n');

      const userText = 'Analiza el siguiente resumen estadístico agregado de la UTI del Hospital Clínicas del Este:\n\n' + JSON.stringify(stats).slice(0, 120000);

      const interaction = await ai.interactions.create({
        model,
        system_instruction: sysPrompt,
        input: userText,
        store: false,
        generation_config: { thinking_level: 'minimal' } as never,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              executiveSummary: { type: 'string' },
              complexityByDiagnosis: { type: 'string' },
              severityIndicesAnalysis: { type: 'string' },
              mortalityVsInternational: { type: 'string' },
              smrNote: { type: 'string' },
              benchmarks: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    indicator: { type: 'string' },
                    unitValue: { type: 'string' },
                    internationalRef: { type: 'string' },
                    status: { type: 'string' },
                    interpretation: { type: 'string' },
                  },
                  required: ['indicator', 'unitValue', 'internationalRef', 'status', 'interpretation'],
                },
              },
              recommendations: {
                type: 'array',
                items: { type: 'string' },
              },
              limitations: { type: 'string' },
            },
            required: [
              'executiveSummary',
              'complexityByDiagnosis',
              'severityIndicesAnalysis',
              'mortalityVsInternational',
              'smrNote',
              'benchmarks',
              'recommendations',
              'limitations',
            ],
          },
        },
      });

      const rawText = String(interaction.output_text || '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'El modelo no devolvió un análisis estructurado.' });
        return;
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
        parsed = JSON.parse(cleaned);
      }

      res.json({
        ok: true,
        generatedAt: new Date().toISOString(),
        model,
        analysis: parsed,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Error analyzing statistics with Gemini:', msg);
      res.status(502).json({ error: 'Error al generar análisis estadístico con IA: ' + msg.slice(0, 260) });
    }
  });

  // --- Proxy de solo lectura para Central UTI Mindray (clave solo en servidor) ---
  const utiMindrayClient = createUtiMindrayClientFromEnv({ cacheTtlMs: 5_000 });
  const VALID_UTI_SECTIONS = new Set<UtiClinicalSection>([
    'all',
    'patient',
    'stats',
    'balance',
    'orders',
    'devices',
    'imaging',
  ]);

  const parseQueryBool = (val: unknown): boolean | undefined => {
    if (val === undefined || val === '') return undefined;
    const s = String(val).trim().toLowerCase();
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
    return undefined;
  };

  const parseQueryBed = (val: unknown): string | undefined => {
    if (val === undefined) return undefined;
    const s = String(val).trim().slice(0, 40);
    if (!s) return undefined;
    if (!/^[A-Za-z0-9_\-\s]+$/.test(s)) {
      throw new UtiMindrayApiError({
        code: 400,
        error: 'INVALID_BED_ID',
        message: 'Identificador de cama inválido.',
      });
    }
    return s;
  };

  const parseQueryMode = (val: unknown): UtiMode | undefined => {
    if (val === undefined || val === '') return undefined;
    const s = String(val).trim().toUpperCase();
    if (s === 'NORMAL' || s === 'INESTABLE') return s;
    throw new UtiMindrayApiError({
      code: 400,
      error: 'INVALID_MODE_FILTER',
      message: 'modeFilter debe ser NORMAL o INESTABLE.',
    });
  };

  const parseQuerySection = (val: unknown): UtiClinicalSection | undefined => {
    if (val === undefined || val === '') return undefined;
    const s = String(val).trim().toLowerCase() as UtiClinicalSection;
    if (VALID_UTI_SECTIONS.has(s)) return s;
    throw new UtiMindrayApiError({
      code: 400,
      error: 'INVALID_SECTION',
      message: 'Sección clínica inválida. Valores permitidos: all, patient, stats, balance, orders, devices, imaging.',
    });
  };

  const parseQueryParamsList = (val: unknown): string | undefined => {
    if (val === undefined || val === '') return undefined;
    const cleaned = String(val)
      .split(',')
      .map((p) => p.trim())
      .filter((p) => Boolean(p) && /^[A-Za-z0-9_.\-%/]+$/.test(p))
      .slice(0, 64)
      .join(',');
    return cleaned || undefined;
  };

  const handleUtiMindrayRoute = (
    handler: (req: express.Request) => Promise<unknown>
  ): express.RequestHandler => {
    return async (req, res) => {
      const noCache = parseQueryBool(req.query.noCache) === true;
      res.setHeader('Cache-Control', noCache ? 'no-store' : 'private, max-age=5');
      try {
        const result = await handler(req);
        res.status(200).json(result);
      } catch (err: unknown) {
        if (err instanceof UtiMindrayApiError) {
          const httpCode = err.code >= 400 && err.code < 600 ? err.code : 502;
          res.status(httpCode).json({
            ok: false,
            status: 'error',
            code: httpCode,
            apiVersion: err.apiVersion || '1.0',
            readOnly: true,
            error: err.error,
            message: err.message,
          });
          return;
        }
        res.status(502).json({
          ok: false,
          status: 'error',
          code: 502,
          readOnly: true,
          error: 'PROXY_ERROR',
          message: 'Error inesperado al consultar Central UTI Mindray.',
        });
      }
    };
  };

  app.get(
    '/api/uti-mindray/catalog',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getCatalog({ noCache: parseQueryBool(req.query.noCache) })
    )
  );

  app.get(
    '/api/uti-mindray/health',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getHealth({ noCache: parseQueryBool(req.query.noCache) })
    )
  );

  app.get(
    '/api/uti-mindray/all',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getAll({
        includeNetwork: false,
        includeTvs: parseQueryBool(req.query.includeTvs),
        includeVitals: parseQueryBool(req.query.includeVitals),
        includeClinical: parseQueryBool(req.query.includeClinical),
        includeEcgWave: parseQueryBool(req.query.includeEcgWave),
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get(
    '/api/uti-mindray/beds',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getBeds({
        bed: parseQueryBed(req.query.bed),
        activeOnly: parseQueryBool(req.query.activeOnly),
        occupiedOnly: parseQueryBool(req.query.occupiedOnly),
        modeFilter: parseQueryMode(req.query.modeFilter),
        includeVitals: parseQueryBool(req.query.includeVitals),
        includeClinical: parseQueryBool(req.query.includeClinical),
        includeEcgWave: parseQueryBool(req.query.includeEcgWave),
        includeNetwork: false,
        params: parseQueryParamsList(req.query.params),
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get(
    '/api/uti-mindray/beds/:bedId',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getBed(parseQueryBed(req.params.bedId) || '', {
        includeVitals: parseQueryBool(req.query.includeVitals),
        includeClinical: parseQueryBool(req.query.includeClinical),
        includeEcgWave: parseQueryBool(req.query.includeEcgWave),
        includeNetwork: false,
        params: parseQueryParamsList(req.query.params),
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get(
    '/api/uti-mindray/vitals',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getVitals({
        bed: parseQueryBed(req.query.bed),
        activeOnly: parseQueryBool(req.query.activeOnly),
        occupiedOnly: parseQueryBool(req.query.occupiedOnly),
        modeFilter: parseQueryMode(req.query.modeFilter),
        params: parseQueryParamsList(req.query.params),
        includeEcgWave: parseQueryBool(req.query.includeEcgWave),
        includeNetwork: false,
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get(
    '/api/uti-mindray/clinical',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getClinical({
        bed: parseQueryBed(req.query.bed),
        section: parseQuerySection(req.query.section),
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get(
    '/api/uti-mindray/pending-adt',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getPendingAdt(parseQueryBed(req.query.bed), {
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get(
    '/api/uti-mindray/config',
    handleUtiMindrayRoute((req) =>
      utiMindrayClient.getConfig({
        includeNetwork: false,
        includeTvs: parseQueryBool(req.query.includeTvs),
        noCache: parseQueryBool(req.query.noCache),
      })
    )
  );

  app.get('/api/gas/preview', (req, res) => {
    const indexPath = path.resolve(gasDir, 'Index.html');
    if (!indexPath.startsWith(gasDir + path.sep) || !fs.existsSync(indexPath)) {
      res.status(404).send('Index.html no encontrado');
      return;
    }
    const stat = fs.statSync(indexPath);
    if (!gasPreviewCache || gasPreviewCache.mtimeMs !== stat.mtimeMs) {
      let html = fs.readFileSync(indexPath, 'utf-8');
      // Use local cached assets inside AI Studio preview while keeping Index.html pure for script.google.com
      html = html
        .replaceAll('https://hce.com.ve/wp-content/uploads/2026/04/IMG_1890.jpg', '/assets/aistudio/IMG_1890_49092bc7.jpg')
        .replaceAll('https://hce.com.ve/wp-content/uploads/2026/04/UTI-I--1024x682.png', '/assets/hce/uti-1.png')
        .replaceAll('https://hce.com.ve/wp-content/uploads/2026/04/UTI-II--1024x682.png', '/assets/hce/uti-2.png')
        .replaceAll('https://hce.com.ve/wp-content/uploads/2026/04/UTI-III-1024x682.png', '/assets/hce/uti-3.png')
        .replace('</head>', `${PREVIEW_SHIM}\n  </head>`);
      const raw = Buffer.from(html, 'utf-8');
      const gz = zlib.gzipSync(raw, { level: 6 });
      const etag = '"prev-' + crypto.createHash('sha1').update(`${stat.mtimeMs}:${raw.length}`).digest('hex').slice(0, 14) + '"';
      gasPreviewCache = { mtimeMs: stat.mtimeMs, etag, raw, gz };
    }
    sendCachedCompressed(req, res, 'text/html; charset=utf-8', gasPreviewCache);
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // In Vite 8 middleware mode with hmr:false & ws:false, @vite/client still calls
    // transport.connect() against port 24678. Neutralize that call while preserving
    // updateStyle/removeStyle/ErrorOverlay helpers.
    app.get('/@vite/client', async (req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result || !result.code) {
          next();
          return;
        }
        const patched = result.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR disabled: skip WebSocket connect */'
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`HCE Apps Script Workbench listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
