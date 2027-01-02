import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Home,
  Laptop,
  MessageSquare,
  Mic,
  Phone,
  Power,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  UserCheck,
  Users,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import {
  renderLauncherIconDataUrl,
  syncNativeAppBadge,
  updateDynamicHeadIcons,
  updateDynamicManifestLink,
} from '../../utils/launcherIconGenerator';
import {
  buildTelHref,
  buildWhatsAppHref,
  isIcqSoundMuted,
  makeSymmetricDmChannelId,
  playIcqSound,
  primeIcqAudio,
  setIcqSoundMuted,
} from '../../utils/icqSounds';
import { OfflineIndicator } from './OfflineIndicator';
import { PWAInstallButton } from './PWAInstallButton';
import {
  DEFAULT_LAUNCHER_CONFIG,
  UNIT_PRESETS,
  type DutyStaffMember,
  type LauncherConfig,
  type LauncherMessage,
  type LauncherPatientPreview,
  type LauncherSection,
  type LauncherSummaryResponse,
  type OnlinePresenceStatus,
} from './types';

const NOTIF_PREFS_PREFIX = 'hce_notif_prefs_v1:';
const DEFAULT_TELEMETRY_VIEWER_URL =
  'https://script.google.com/macros/s/AKfycbyuvcwYRFo-cV9dqm6VlBkuUo-HO2171qfEJnNOoMTXgKrrythJwz6jRVRNDNPq1Zo5/exec';

interface NotifPrefs {
  notifyOnAuthRequest: boolean;
  notifyOnNewPatient: boolean;
  notifyOnMessage: boolean;
}

function loadUserNotifPrefs(email: string, fallback: NotifPrefs): NotifPrefs {
  const key = `${NOTIF_PREFS_PREFIX}${String(email || '').trim().toLowerCase() || 'default'}`;
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) {
      const p = JSON.parse(raw) as Partial<NotifPrefs>;
      return {
        notifyOnAuthRequest: typeof p.notifyOnAuthRequest === 'boolean' ? p.notifyOnAuthRequest : fallback.notifyOnAuthRequest,
        notifyOnNewPatient: typeof p.notifyOnNewPatient === 'boolean' ? p.notifyOnNewPatient : fallback.notifyOnNewPatient,
        notifyOnMessage: typeof p.notifyOnMessage === 'boolean' ? p.notifyOnMessage : fallback.notifyOnMessage,
      };
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function saveUserNotifPrefs(email: string, prefs: NotifPrefs): void {
  const key = `${NOTIF_PREFS_PREFIX}${String(email || '').trim().toLowerCase() || 'default'}`;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

const READ_MSGS_PREFIX = 'hce_read_msgs_v1:';
const MAX_LOCAL_READ_IDS = 500;

function loadReadMessageIds(email: string): Set<string> {
  const key = `${READ_MSGS_PREFIX}${String(email || '').trim().toLowerCase() || 'default'}`;
  if (typeof window === 'undefined') return new Set<string>();
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return new Set<string>(arr.map((x) => String(x || '').trim()).filter(Boolean));
      }
    }
  } catch {
    // ignore storage errors
  }
  return new Set<string>();
}

function saveReadMessageIds(email: string, ids: Set<string>): void {
  const key = `${READ_MSGS_PREFIX}${String(email || '').trim().toLowerCase() || 'default'}`;
  if (typeof window === 'undefined') return;
  try {
    const list = Array.from(ids);
    const trimmed = list.length > MAX_LOCAL_READ_IDS ? list.slice(list.length - MAX_LOCAL_READ_IDS) : list;
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

function buildFreshTelemetryUrl(baseOrBedUrl: string, bedCode: string): string {
  const rawBase = String(baseOrBedUrl || DEFAULT_TELEMETRY_VIEWER_URL).trim() || DEFAULT_TELEMETRY_VIEWER_URL;
  const sepIdx = rawBase.indexOf('#');
  const hash = sepIdx !== -1 ? rawBase.slice(sepIdx) : '';
  const withoutHash = sepIdx !== -1 ? rawBase.slice(0, sepIdx) : rawBase;
  const qIdx = withoutHash.indexOf('?');
  const originPath = qIdx !== -1 ? withoutHash.slice(0, qIdx) : withoutHash;
  const params = new URLSearchParams(qIdx !== -1 ? withoutHash.slice(qIdx + 1) : '');
  const cleanBed = String(bedCode || '').trim();
  if (cleanBed) {
    params.set('mode', 'visor_por_cama');
    params.set('bed', cleanBed);
  } else if (!params.get('mode')) {
    params.set('mode', 'central');
  }
  // Cache-buster único en cada apertura para evitar redirecciones 302 vencidas en Apps Script
  params.set('_t', String(Date.now()));
  return `${originPath}?${params.toString()}${hash}`;
}

interface LiveTelemetryBedData {
  bed: string;
  signalActive: boolean;
  isMonitorActive: boolean;
  lastTimestamp?: string;
  modeTag?: string;
  patientName?: string;
  params: Record<string, string | number>;
  paramMeta?: Record<string, { unit?: string; label?: string; alarm?: boolean | string }>;
  ecgDiagStatus?: string;
  source?: string;
}

const PRESENCE_STORAGE_KEY = 'hce_chat_presence_override_v1';
const VOICE_MAX_SECONDS = 300;
const VOICE_MAX_DATA_URL_CHARS = 3000000;

const PRESENCE_META: Record<
  OnlinePresenceStatus,
  { label: string; dotClass: string }
> = {
  online: { label: 'En línea', dotClass: 'bg-[#22C55E]' },
  typing: { label: 'Escribiendo…', dotClass: 'bg-[#0EA5E9] animate-pulse' },
  busy: { label: 'Ocupado', dotClass: 'bg-[#F59E0B]' },
  dnd: { label: 'No molestar', dotClass: 'bg-[#DC2626]' },
  offline: { label: 'Desconectado', dotClass: 'bg-[#94A3B8]' },
};

function StatusDot({
  status = 'offline',
  className = 'w-2.5 h-2.5',
}: {
  status?: OnlinePresenceStatus;
  className?: string;
}) {
  const meta = PRESENCE_META[status] || PRESENCE_META.offline;
  return (
    <span
      role="img"
      aria-label={meta.label}
      title={meta.label}
      className={`inline-block rounded-full shrink-0 ring-2 ring-white/80 ${meta.dotClass} ${className}`}
    />
  );
}

function WhatsAppLogoSvg({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} shrink-0`} aria-hidden="true">
      <path
        fill="#25D366"
        d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.87 9.87 0 0 0 4.74 1.21h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Z"
      />
      <path
        fill="#FFFFFF"
        d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.47-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.21 3.07c.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.69.62.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35Z"
      />
    </svg>
  );
}

function slugPart(val: string): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32);
}

function normalizePersonText(val: string): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(dr|dra|lic|enf|mg|esp|prof)\.?/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isDmChannelId(channelId: string): boolean {
  return channelId.startsWith('dm2__') || channelId.startsWith('dm_');
}

function parseDm2Participants(channelId: string): [string, string] | null {
  if (!channelId.startsWith('dm2__')) return null;
  const parts = channelId.slice(5).split('__');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return [parts[0], parts[1]];
}

function isOwnMessage(m: LauncherMessage, myEmail: string, myName: string): boolean {
  const me = String(myEmail || '').trim().toLowerCase();
  const mePrefix = me.includes('@') ? me.split('@')[0] : me;
  const senderEm = String(m.senderEmail || '').trim().toLowerCase();
  const senderPrefix = senderEm.includes('@') ? senderEm.split('@')[0] : senderEm;
  if (me && senderEm && me === senderEm) return true;
  if (mePrefix && senderPrefix && slugPart(mePrefix) === slugPart(senderPrefix)) return true;

  const mn = normalizePersonText(myName);
  const sn = normalizePersonText(m.senderName || '');
  if (me && sn && slugPart(m.senderName || '') === slugPart(me)) return true;
  if (mePrefix && sn && slugPart(m.senderName || '') === slugPart(mePrefix)) return true;
  if (mn && sn && (mn === sn || mn.includes(sn) || sn.includes(mn))) return true;
  return false;
}

function loadSavedPresenceOverride(): 'busy' | 'dnd' | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PRESENCE_STORAGE_KEY);
    if (raw === 'busy' || raw === 'dnd') return raw;
  } catch {
    // ignore storage errors
  }
  return null;
}

function formatVoiceDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${mm}:${ss < 10 ? '0' : ''}${ss}`;
}

const STORAGE_KEY = 'hce_mobile_launcher_config_v1';
const TARGET_EXEC_URL =
  'https://script.google.com/macros/s/AKfycbwAD-o41P-omlKFHjyuR9WzgDMP5AGkcck5ljNogV64SOrk6svavGqDbF539HL-UsIx/exec';

const ENV_VARS =
  (import.meta as ImportMeta & { env?: Record<string, string> }).env || {};

function isExpressPreviewHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.run.app');
}

function safeHttpsUrl(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  return /^https:\/\//i.test(trimmed) ? trimmed : '';
}

function isEmailPrefixName(nameVal: string, emailVal: string): boolean {
  const n = String(nameVal || '').trim().toLowerCase();
  if (!n) return true;
  const em = String(emailVal || '').trim().toLowerCase();
  if (!em || !em.includes('@')) return false;
  const prefix = em.split('@')[0];
  return n === em || n === prefix || n.replace(/\./g, '') === prefix.replace(/\./g, '');
}

function makeDmChannelId(myEmail: string, member: DutyStaffMember): string {
  return makeSymmetricDmChannelId(myEmail, member.email || member.name || member.id || 'personal');
}

function canonicalBedKeyClient(rawBedCode: string, unitCode: string): string {
  const clean = String(rawBedCode || '').trim().toUpperCase();
  if (!clean) return '';
  const unit = String(unitCode || 'UTI').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'UTI';
  const m = clean.match(/^(?:([A-Z]{2,8})[-\s_]*)?0*(\d+)(?:[-\s_]*[A-Z])?$/);
  if (m) {
    const rawPrefix = m[1] || '';
    const num = String(parseInt(m[2], 10));
    if (!rawPrefix || rawPrefix === 'CAMA' || rawPrefix === 'BED' || rawPrefix === 'CUB' || rawPrefix === 'CUBICULO' || rawPrefix === 'BOX') {
      return `${unit}#${num}`;
    }
    return `${rawPrefix}#${num}`;
  }
  const c = clean.match(/(?:CAMA|BED|CUBICULO|CUBÍCULO|BOX)[-\s_]*0*(\d+)/);
  if (c) {
    return `${unit}#${String(parseInt(c[1], 10))}`;
  }
  const d = clean.match(/(\d+)/);
  if (d) {
    return `${unit}#${String(parseInt(d[1], 10))}`;
  }
  return clean.replace(/[^A-Z0-9]/g, '');
}

function deduplicateLauncherSummary(
  data: LauncherSummaryResponse,
  fallbackUnitCode: string
): LauncherSummaryResponse {
  const rawList = Array.isArray(data.patientsPreview) ? data.patientsPreview : [];
  if (rawList.length <= 1) return data;

  const unit = String(data.unit || fallbackUnitCode || 'UTI').toUpperCase();
  const seenBeds = new Set<string>();
  const seenIds = new Set<string>();
  const deduped = [];

  for (const p of rawList) {
    if (!p) continue;
    const idKey = String(p.id || '').trim();
    const bedKey = canonicalBedKeyClient(p.bedCode, unit);
    if (bedKey && seenBeds.has(bedKey)) continue;
    if (idKey && seenIds.has(idKey)) continue;
    if (bedKey) seenBeds.add(bedKey);
    if (idKey) seenIds.add(idKey);
    deduped.push(p);
  }

  if (deduped.length === rawList.length) {
    return data;
  }

  const removedCount = rawList.length - deduped.length;
  const isDoctorMode = data.mode === 'doctor';
  const nextTotal = isDoctorMode
    ? Math.max(deduped.length, (data.totalPatients || 0) - removedCount)
    : deduped.length;
  const nextDoctor = isDoctorMode
    ? deduped.length
    : Math.min(data.doctorPatients || 0, deduped.length);

  return {
    ...data,
    patientsPreview: deduped,
    totalPatients: nextTotal,
    doctorPatients: nextDoctor,
    activeBadgeCount: isDoctorMode ? nextDoctor : nextTotal,
    criticalCount: deduped.filter((p) => String(p.severity || '').toLowerCase().includes('cr')).length,
    ventilatedCount: deduped.filter((p) => Boolean(p.ventilated)).length,
  };
}

function parseInvitationLinkOrParams(rawUrl: string): Partial<LauncherConfig> | null {
  try {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return null;
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : trimmed.includes('?')
      ? `https://hce.local/${trimmed.slice(trimmed.indexOf('?'))}`
      : `https://hce.local/?${trimmed}`;
    const u = new URL(normalized);
    const p = u.searchParams;
    const patch: Partial<LauncherConfig> = {};
    const unit = p.get('unit');
    if (unit) {
      const cleanUnit = unit.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      if (cleanUnit) {
        patch.unitCode = cleanUnit;
        const matched = UNIT_PRESETS.find((pr) => pr.code === cleanUnit);
        if (matched) patch.unitName = matched.name;
      }
    }
    const mode = p.get('mode');
    if (mode === 'doctor' || mode === 'total') {
      patch.badgeMode = mode;
    }
    const email = p.get('email');
    if (email && email.trim()) {
      patch.userEmail = email.trim().toLowerCase();
    }
    const api = safeHttpsUrl(p.get('api') || p.get('bridge'));
    if (api) {
      patch.gasApiUrl = api;
    }
    return Object.keys(patch).length > 0 ? patch : null;
  } catch {
    return null;
  }
}

async function parseSafeJsonResponse<T>(res: Response, useGas: boolean): Promise<T> {
  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.startsWith('<')) {
    if (useGas) {
      throw new Error(
        'El enlace /exec de Apps Script devolvió una página HTML de Google (no JSON). Asegúrate de pegar la URL de AppMovilPuente.gs implementada con "Ejecutar como: Yo" y "Quién tiene acceso: Cualquier usuario".'
      );
    }
    throw new Error(
      'Este alojamiento estático no tiene servidor /api propio. Vincula la URL /exec de AppMovilPuente.gs para consultar pacientes y autorizaciones.'
    );
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new Error('La respuesta del servidor no tiene formato JSON válido.');
  }
}

function loadInitialConfig(): LauncherConfig {
  let saved: Partial<LauncherConfig> = {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      saved = JSON.parse(raw) as Partial<LauncherConfig>;
    }
  } catch {
    saved = {};
  }

  const params = new URLSearchParams(window.location.search);
  const urlUnit = params.get('unit');
  const urlMode = params.get('mode');
  const urlEmail = params.get('email');
  const urlApi = params.get('api') || params.get('bridge');
  const envApi = ENV_VARS.VITE_GAS_BRIDGE_URL || ENV_VARS.VITE_GAS_API_URL || '';
  const normalizedUnit = urlUnit
    ? urlUnit.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4)
    : undefined;
  const matchedPreset = normalizedUnit
    ? UNIT_PRESETS.find((p) => p.code === normalizedUnit)
    : undefined;

  const isPreview = isExpressPreviewHost();
  const cleanUrlEmail = (urlEmail || '').trim().toLowerCase();
  const savedEmail = String(saved.userEmail || '').trim().toLowerCase();
  const effectiveEmail =
    cleanUrlEmail ||
    savedEmail ||
    (isPreview ? 'hceumc@gmail.com' : '');

  const savedUserName =
    saved.userName && !isEmailPrefixName(saved.userName, effectiveEmail)
      ? saved.userName
      : '';

  const next: LauncherConfig = {
    ...DEFAULT_LAUNCHER_CONFIG,
    ...saved,
    unitCode: normalizedUnit || saved.unitCode || DEFAULT_LAUNCHER_CONFIG.unitCode,
    unitName:
      matchedPreset?.name || saved.unitName || DEFAULT_LAUNCHER_CONFIG.unitName,
    badgeMode:
      urlMode === 'doctor' || urlMode === 'total'
        ? urlMode
        : saved.badgeMode || DEFAULT_LAUNCHER_CONFIG.badgeMode,
    userEmail: effectiveEmail,
    userName:
      savedUserName ||
      (effectiveEmail === 'hceumc@gmail.com' ? 'Jefatura Medicina Crítica HCE' : ''),
    autoLaunchOnBoot: Boolean(saved.autoLaunchOnBoot),
    gasApiUrl: safeHttpsUrl(urlApi) || safeHttpsUrl(saved.gasApiUrl) || safeHttpsUrl(envApi),
  };

  if (cleanUrlEmail || urlApi || urlUnit || urlMode) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignorar errores de cuota de almacenamiento
    }
  }

  return next;
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return 'Hace un momento';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `Hace ${min} min`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `Hace ${hrs} h`;
  const days = Math.floor(hrs / 24);
  return `Hace ${days} d`;
}

interface MobileLauncherAppProps {
  onExitToWorkbench?: () => void;
  standaloneMode?: boolean;
}

const BASE_ASSET =
  (typeof import.meta !== 'undefined' &&
    (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
  '/';

const DEFAULT_CLINIC_LOGO_URL = `${BASE_ASSET}assets/aistudio/IMG_1890_49092bc7.jpg`;

function resolveClinicLogoUrl(rawUrl?: string | null): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return DEFAULT_CLINIC_LOGO_URL;
  // La URL externa heredada de WordPress suele bloquear CORS/hotlinking; usar copia local oficial idéntica
  if (/^https?:\/\/hce\.com\.ve\/wp-content\/uploads\/2026\/04\/IMG_1890\.jpg$/i.test(trimmed)) {
    return DEFAULT_CLINIC_LOGO_URL;
  }
  return trimmed;
}

export function MobileLauncherApp({
  onExitToWorkbench,
  standaloneMode = false,
}: MobileLauncherAppProps) {
  const [config, setConfig] = useState<LauncherConfig>(() => loadInitialConfig());
  const [section, setSection] = useState<LauncherSection>('home');
  const [summary, setSummary] = useState<LauncherSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [headerLogoFailed, setHeaderLogoFailed] = useState<boolean>(false);
  const [iconPreviewUrl, setIconPreviewUrl] = useState<string>(`${BASE_ASSET}pwa-512x512.png`);
  const [badgeApiSupported, setBadgeApiSupported] = useState<boolean>(false);

  // Menú del personal interno de guardia encabezado por el ícono en Inicio
  const [staffMenuOpen, setStaffMenuOpen] = useState<boolean>(false);
  const [selectedStaffForDm, setSelectedStaffForDm] = useState<DutyStaffMember | null>(null);
  const [dmDraft, setDmDraft] = useState<string>('');
  const [dmPriority, setDmPriority] = useState<'normal' | 'urgent'>('normal');
  const [dmSending, setDmSending] = useState<boolean>(false);
  const [dmFeedback, setDmFeedback] = useState<string>('');

  // Estado de aprobación de sesiones de escritorio
  const [codeInputs, setCodeInputs] = useState<Record<string, string>>({});
  const [approvalFeedback, setApprovalFeedback] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [respondingId, setRespondingId] = useState<string | null>(null);

  // Estado del compositor y canal activo de mensajería (General + por Paciente + Directos)
  const [activeChatId, setActiveChatId] = useState<string>('general');
  const [draftMsg, setDraftMsg] = useState<string>('');
  const [draftPriority, setDraftPriority] = useState<'normal' | 'urgent'>('normal');
  const [sendingMsg, setSendingMsg] = useState<boolean>(false);
  const [msgFeedback, setMsgFeedback] = useState<string>('');

  // Presencia automatizada (En línea / Escribiendo / Desconectado) + selección manual solo Ocupado / No molestar
  const [manualPresence, setManualPresence] = useState<'busy' | 'dnd' | null>(() => loadSavedPresenceOverride());
  const [isTyping, setIsTyping] = useState<boolean>(false);
  const [pageVisible, setPageVisible] = useState<boolean>(() =>
    typeof document !== 'undefined' ? !document.hidden : true
  );
  const typingTimerRef = useRef<number | null>(null);
  const lastTypingPingRef = useRef<number>(0);
  const presenceStatus: OnlinePresenceStatus = useMemo(() => {
    if (!pageVisible) return 'offline';
    if (manualPresence === 'busy' || manualPresence === 'dnd') return manualPresence;
    if (isTyping) return 'typing';
    return 'online';
  }, [pageVisible, manualPresence, isTyping]);

  const [soundMuted, setSoundMuted] = useState<boolean>(() => isIcqSoundMuted());
  const [readMessageIds, setReadMessageIds] = useState<Set<string>>(() =>
    loadReadMessageIds(config.userEmail)
  );
  const ackInFlightRef = useRef<Set<string>>(new Set());
  const prevSeenMessageIdsRef = useRef<Set<string>>(new Set());
  const initializedMessagesRef = useRef<boolean>(false);
  const prevOnlineEmailsRef = useRef<Set<string>>(new Set());
  const initializedPresenceRef = useRef<boolean>(false);

  useEffect(() => {
    setReadMessageIds(loadReadMessageIds(config.userEmail));
  }, [config.userEmail]);

  // Grabación de mensajes de voz (hasta 5 minutos, almacenamiento por fragmentos en servidor)
  const [isRecordingVoice, setIsRecordingVoice] = useState<boolean>(false);
  const [voiceRecTarget, setVoiceRecTarget] = useState<'channel' | 'dm' | null>(null);
  const [voiceElapsedSec, setVoiceElapsedSec] = useState<number>(0);
  const [voiceDraftUrl, setVoiceDraftUrl] = useState<string>('');
  const [voiceDraftDuration, setVoiceDraftDuration] = useState<number>(0);
  const [voiceError, setVoiceError] = useState<string>('');
  const [loadedVoiceChunks, setLoadedVoiceChunks] = useState<Record<string, string>>({});
  const [loadingVoiceChunkId, setLoadingVoiceChunkId] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceTimerRef = useRef<number | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);

  // Notificaciones por tipo, arranque automático y seguimiento de novedades
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const [bootSyncStatus, setBootSyncStatus] = useState<string>('');
  const prevPendingIdsRef = useRef<Set<string>>(new Set());
  const initializedPendingRef = useRef<boolean>(false);
  const prevPatientIdsRef = useRef<Set<string>>(new Set());
  const initializedPatientsRef = useRef<boolean>(false);
  const forceDutyRefreshRef = useRef<boolean>(true);
  const [highlightedApprovalId, setHighlightedApprovalId] = useState<string>('');

  // Modal de telemetría real en vivo (reinicia estado en cada apertura)
  const [telModalPatient, setTelModalPatient] = useState<LauncherPatientPreview | null>(null);
  const [telModalLoading, setTelModalLoading] = useState<boolean>(false);
  const [telModalError, setTelModalError] = useState<string>('');
  const [telModalData, setTelModalData] = useState<LiveTelemetryBedData | null>(null);
  const [telModalOpenUrl, setTelModalOpenUrl] = useState<string>('');
  const telModalAbortRef = useRef<AbortController | null>(null);
  const telModalSeqRef = useRef<number>(0);

  // Estado de vinculación inicial para teléfonos instalados (Android/iOS PWA)
  const [linkPasteInput, setLinkPasteInput] = useState<string>('');
  const [linkEmailDraft, setLinkEmailDraft] = useState<string>(() => config.userEmail || '');
  const [linkApiDraft, setLinkApiDraft] = useState<string>(() => config.gasApiUrl || '');
  const [linkFeedback, setLinkFeedback] = useState<string>('');

  const saveConfig = useCallback((patch: Partial<LauncherConfig>) => {
    setConfig((prev) => {
      const next: LauncherConfig = { ...prev, ...patch };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignorar errores de cuota de almacenamiento
      }
      return next;
    });
  }, []);

  // Cargar preferencias de notificación específicas del usuario al cambiar correo
  useEffect(() => {
    if (!config.userEmail.trim()) return;
    const saved = loadUserNotifPrefs(config.userEmail, {
      notifyOnAuthRequest: config.notifyOnAuthRequest !== false,
      notifyOnNewPatient: config.notifyOnNewPatient !== false,
      notifyOnMessage: config.notifyOnMessage !== false,
    });
    if (
      saved.notifyOnAuthRequest !== config.notifyOnAuthRequest ||
      saved.notifyOnNewPatient !== config.notifyOnNewPatient ||
      saved.notifyOnMessage !== config.notifyOnMessage
    ) {
      saveConfig(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.userEmail]);

  const updateNotifPref = useCallback(
    async (key: keyof NotifPrefs, nextValue: boolean) => {
      const nextPrefs: NotifPrefs = {
        notifyOnAuthRequest: key === 'notifyOnAuthRequest' ? nextValue : config.notifyOnAuthRequest !== false,
        notifyOnNewPatient: key === 'notifyOnNewPatient' ? nextValue : config.notifyOnNewPatient !== false,
        notifyOnMessage: key === 'notifyOnMessage' ? nextValue : config.notifyOnMessage !== false,
      };
      saveConfig({ [key]: nextValue });
      saveUserNotifPrefs(config.userEmail, nextPrefs);
      if (nextValue && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try {
          const perm = await Notification.requestPermission();
          setNotifPerm(perm);
        } catch {
          setNotifPerm(Notification.permission);
        }
      }
    },
    [config.notifyOnAuthRequest, config.notifyOnNewPatient, config.notifyOnMessage, config.userEmail, saveConfig]
  );

  const showSystemNotification = useCallback(
    async (payload: {
      title: string;
      body: string;
      tag: string;
      kind: 'auth' | 'patient' | 'message';
      challengeId?: string;
      patientId?: string;
      channelId?: string;
      requireInteraction?: boolean;
      actions?: Array<{ action: string; title: string }>;
    }) => {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      const opts = {
        body: payload.body,
        icon: `${BASE_ASSET}pwa-192x192.png`,
        badge: `${BASE_ASSET}pwa-192x192.png`,
        tag: payload.tag,
        renotify: true,
        requireInteraction: Boolean(payload.requireInteraction),
        data: {
          kind: payload.kind,
          challengeId: payload.challengeId || '',
          patientId: payload.patientId || '',
          channelId: payload.channelId || '',
          openUrl: `${BASE_ASSET}?launcher=1`,
        },
        ...(payload.actions && payload.actions.length ? { actions: payload.actions } : {}),
      } as NotificationOptions;
      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.ready;
          if (reg && typeof reg.showNotification === 'function') {
            await reg.showNotification(payload.title, opts);
            return;
          }
        }
      } catch {
        // Fallback a Notification estándar
      }
      try {
        new Notification(payload.title, {
          body: payload.body,
          icon: `${BASE_ASSET}pwa-192x192.png`,
          tag: payload.tag,
        });
      } catch {
        // Navegador móvil restringe Notification fuera de SW
      }
    },
    []
  );

  const showPhonePopupNotification = useCallback(
    async (item: { challengeId: string; deviceInfo: string; networkLabel: string }) => {
      await showSystemNotification({
        title: `HCE ${config.unitCode} · Reactivación de acceso`,
        body: `${item.deviceInfo} · ${item.networkLabel}\nToca para autorizar o bloquear fuera de la aplicación.`,
        tag: `hce-auth-${item.challengeId}`,
        kind: 'auth',
        challengeId: item.challengeId,
        requireInteraction: true,
        actions: [
          { action: 'approve', title: 'Sí, soy yo' },
          { action: 'deny', title: 'No fui yo' },
        ],
      });
    },
    [config.unitCode, showSystemNotification]
  );

  const isStaticHost = !isExpressPreviewHost();
  const hasGasApi = /^https:\/\//i.test(config.gasApiUrl || '');
  const needsLinking = !config.userEmail.trim() || (isStaticHost && !hasGasApi);

  const fetchLiveTelemetryForPatient = useCallback(
    async (patient: LauncherPatientPreview) => {
      if (telModalAbortRef.current) {
        try {
          telModalAbortRef.current.abort();
        } catch {
          // ignore abort errors
        }
      }
      const seq = telModalSeqRef.current + 1;
      telModalSeqRef.current = seq;
      const ctrl = new AbortController();
      telModalAbortRef.current = ctrl;

      setTelModalLoading(true);
      setTelModalError('');
      setTelModalData(null);

      const baseTelUrl = patient.telemetryBedUrl || summary?.telemetryUrl || DEFAULT_TELEMETRY_VIEWER_URL;
      setTelModalOpenUrl(buildFreshTelemetryUrl(baseTelUrl, patient.bedCode));

      try {
        const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
        if (useGas) {
          const qs = new URLSearchParams({
            action: 'telemetryBed',
            bed: patient.bedCode,
            email: config.userEmail,
            _t: String(Date.now()),
          });
          const url = `${config.gasApiUrl}${config.gasApiUrl.includes('?') ? '&' : '?'}${qs.toString()}`;
          const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
          const raw = await parseSafeJsonResponse<{
            ok: boolean;
            error?: string;
            message?: string;
            telemetryUrl?: string;
            data?: LiveTelemetryBedData | null;
          }>(res, true);
          if (telModalSeqRef.current !== seq) return;
          if (raw.telemetryUrl) {
            setTelModalOpenUrl(buildFreshTelemetryUrl(raw.telemetryUrl, patient.bedCode));
          }
          if (!raw.ok) {
            setTelModalError(raw.message || raw.error || 'No hay señal en vivo disponible para esta cama.');
            return;
          }
          if (raw.data) {
            setTelModalData(raw.data);
          } else {
            setTelModalError('El monitor de esta cama no reporta datos activos en este momento.');
          }
          return;
        }

        const qs = new URLSearchParams({
          includeVitals: 'true',
          includeEcgWave: 'false',
          noCache: 'true',
          _t: String(Date.now()),
        });
        const res = await fetch(`/api/uti-mindray/beds/${encodeURIComponent(patient.bedCode)}?${qs.toString()}`, {
          signal: ctrl.signal,
          cache: 'no-store',
        });
        const json = (await res.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
          error?: string;
          data?: {
            bed?: string;
            isMonitorActive?: boolean;
            lastTimestamp?: string;
            mode?: string;
            patientInfo?: { name?: string };
            lastData?: {
              timestamp?: string;
              modeTag?: string;
              isMonitorActive?: boolean;
              ecgDiagStatus?: string;
              params?: Record<string, string | number>;
              paramMeta?: Record<string, { unit?: string; label?: string; alarm?: boolean | string }>;
            };
          };
        } | null;
        if (telModalSeqRef.current !== seq) return;
        if (!res.ok || !json || !json.ok || !json.data) {
          setTelModalError(
            (json && (json.message || json.error)) ||
              'Sin lectura en vivo del servicio REST para esta cama. Puedes abrir el visor web completo.'
          );
          return;
        }
        const d = json.data;
        const paramsObj = (d.lastData && d.lastData.params && typeof d.lastData.params === 'object')
          ? d.lastData.params
          : {};
        setTelModalData({
          bed: String(d.bed || patient.bedCode),
          signalActive: Boolean(d.isMonitorActive || (d.lastData && d.lastData.isMonitorActive)),
          isMonitorActive: Boolean(d.isMonitorActive || (d.lastData && d.lastData.isMonitorActive)),
          lastTimestamp: (d.lastData && d.lastData.timestamp) || d.lastTimestamp || '',
          modeTag: (d.lastData && d.lastData.modeTag) || d.mode || '',
          patientName: (d.patientInfo && d.patientInfo.name) || patient.fullName,
          params: paramsObj,
          paramMeta: (d.lastData && d.lastData.paramMeta) || {},
          ecgDiagStatus: (d.lastData && d.lastData.ecgDiagStatus) || '',
          source: 'Central UTI Mindray (REST)',
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (telModalSeqRef.current !== seq) return;
        setTelModalError(
          err instanceof Error
            ? err.message
            : 'No se pudo conectar con la telemetría de esta cama. Intenta nuevamente.'
        );
      } finally {
        if (telModalSeqRef.current === seq) {
          setTelModalLoading(false);
        }
      }
    },
    [config.gasApiUrl, config.userEmail, summary?.telemetryUrl]
  );

  const openTelemetryViewerForPatient = useCallback(
    (patient: LauncherPatientPreview) => {
      setTelModalPatient(patient);
      fetchLiveTelemetryForPatient(patient);
    },
    [fetchLiveTelemetryForPatient]
  );

  const closeTelemetryViewerModal = useCallback(() => {
    telModalSeqRef.current += 1;
    if (telModalAbortRef.current) {
      try {
        telModalAbortRef.current.abort();
      } catch {
        // ignore
      }
      telModalAbortRef.current = null;
    }
    setTelModalPatient(null);
    setTelModalLoading(false);
    setTelModalError('');
    setTelModalData(null);
    setTelModalOpenUrl('');
  }, []);

  const fetchSummary = useCallback(
    async (silent = false, options?: { refreshDuty?: boolean }) => {
      if (needsLinking) {
        setLoading(false);
        setRefreshing(false);
        setErrorMsg('');
        return;
      }
      const shouldRefreshDuty = Boolean(options?.refreshDuty || forceDutyRefreshRef.current);
      if (shouldRefreshDuty) {
        forceDutyRefreshRef.current = false;
      }
      if (!silent) setRefreshing(true);
      try {
        const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
        const qs = new URLSearchParams({
          ...(useGas ? { action: 'launcherSummary' } : {}),
          unit: config.unitCode,
          mode: config.badgeMode,
          email: config.userEmail,
          doctorName: isEmailPrefixName(config.userName, config.userEmail) ? '' : config.userName,
          presenceStatus,
          ...(shouldRefreshDuty ? { refreshDuty: '1' } : {}),
          _t: String(Date.now()),
        });
        const endpoint = useGas
          ? `${config.gasApiUrl}${config.gasApiUrl.includes('?') ? '&' : '?'}${qs.toString()}`
          : `/api/launcher/summary?${qs.toString()}`;
        const res = await fetch(endpoint, { cache: 'no-store' });
        const rawData = await parseSafeJsonResponse<LauncherSummaryResponse>(res, useGas);
        if (!res.ok || !rawData.ok) {
          throw new Error(rawData.error || 'No se pudo consultar el resumen de la unidad.');
        }
        const data = deduplicateLauncherSummary(rawData, config.unitCode);
        setSummary(data);
        setErrorMsg('');

        // Sincronizar automáticamente correo, nombre verdadero y branding definido por el administrador del portal
        const patch: Partial<LauncherConfig> = {};
        const nextEmail = data.resolvedEmail || config.userEmail;
        if (data.resolvedEmail && data.resolvedEmail !== config.userEmail) {
          patch.userEmail = data.resolvedEmail;
          setLinkEmailDraft(data.resolvedEmail);
        }
        if (data.resolvedName) {
          const resolvedIsPlaceholder = isEmailPrefixName(data.resolvedName, nextEmail);
          const currentIsPlaceholder = isEmailPrefixName(config.userName, nextEmail);
          if (!resolvedIsPlaceholder && data.resolvedName !== config.userName) {
            patch.userName = data.resolvedName;
          } else if (currentIsPlaceholder && !resolvedIsPlaceholder) {
            patch.userName = data.resolvedName;
          } else if (currentIsPlaceholder && resolvedIsPlaceholder && config.userName) {
            patch.userName = '';
          }
        }
        if (data.unit && data.unit !== config.unitCode) {
          patch.unitCode = data.unit;
        }
        if (data.unitName && data.unitName !== config.unitName) {
          patch.unitName = data.unitName;
        }
        if (data.logoUrl && /^(https:\/\/|data:image\/)/i.test(data.logoUrl)) {
          const usableLogo = resolveClinicLogoUrl(data.logoUrl);
          if (usableLogo !== config.logoUrl) {
            patch.logoUrl = usableLogo;
            setHeaderLogoFailed(false);
          }
        }
        if (data.primaryColor && /^#[0-9a-f]{6}$/i.test(data.primaryColor) && data.primaryColor !== config.primaryColor) {
          patch.primaryColor = data.primaryColor;
        }
        if (data.accentColor && /^#[0-9a-f]{6}$/i.test(data.accentColor) && data.accentColor !== config.accentColor) {
          patch.accentColor = data.accentColor;
        }
        if (Object.keys(patch).length > 0) {
          saveConfig(patch);
        }

        const isAppMinimized =
          typeof document !== 'undefined' && (document.hidden || document.visibilityState !== 'visible');

        // Detectar nuevos pacientes ingresados y emitir notificación en el teléfono si el usuario lo permite
        const curPatients = Array.isArray(data.patientsPreview) ? data.patientsPreview : [];
        const curPatientIds = new Set(curPatients.map((p) => p.id));
        if (initializedPatientsRef.current) {
          const newlyAdmitted = curPatients.filter((p) => p.id && !prevPatientIdsRef.current.has(p.id));
          if (newlyAdmitted.length > 0 && config.notifyOnNewPatient !== false) {
            const first = newlyAdmitted[0];
            playIcqSound('online');
            await showSystemNotification({
              title: newlyAdmitted.length === 1
                ? `Nuevo ingreso · ${first.bedCode}`
                : `${newlyAdmitted.length} nuevos ingresos en ${config.unitCode}`,
              body: newlyAdmitted.length === 1
                ? `${first.fullName} · Condición: ${first.severity}`
                : newlyAdmitted.map((x) => `${x.bedCode}: ${x.fullName}`).join(' · ').slice(0, 140),
              tag: `hce-patient-${first.id}`,
              kind: 'patient',
              patientId: first.id,
            });
          }
        } else {
          initializedPatientsRef.current = true;
        }
        prevPatientIdsRef.current = curPatientIds;

        // Detectar mensajes nuevos, reproducir tono y enviar notificación si está habilitada
        const incomingMsgs = Array.isArray(data.messages) ? data.messages : [];
        const currentMsgIds = new Set(incomingMsgs.map((m) => m.id));
        if (initializedMessagesRef.current) {
          let hasNewUrgent = false;
          let hasNewRegular = false;
          let latestNewIncoming: LauncherMessage | null = null;
          for (const m of incomingMsgs) {
            if (!prevSeenMessageIdsRef.current.has(m.id)) {
              if (!isOwnMessage(m, nextEmail, config.userName || data.resolvedName || '')) {
                if (m.priority === 'urgent') hasNewUrgent = true;
                else hasNewRegular = true;
                if (!latestNewIncoming) latestNewIncoming = m;
              }
            }
          }
          if (hasNewUrgent) playIcqSound('urgent');
          else if (hasNewRegular) playIcqSound('incoming');

          if (latestNewIncoming && config.notifyOnMessage !== false) {
            const viewingSameChat =
              !isAppMinimized &&
              section === 'messages' &&
              (latestNewIncoming.channelId || 'general') === activeChatId;
            if (!viewingSameChat) {
              const titlePrefix = latestNewIncoming.priority === 'urgent' ? 'Mensaje URGENTE' : 'Nuevo mensaje';
              await showSystemNotification({
                title: `${titlePrefix} · ${latestNewIncoming.senderName}`,
                body: (latestNewIncoming.body || 'Nota de voz').slice(0, 140),
                tag: `hce-msg-${latestNewIncoming.channelId || 'general'}`,
                kind: 'message',
                channelId: latestNewIncoming.channelId || 'general',
                requireInteraction: latestNewIncoming.priority === 'urgent',
              });
            }
          }
        } else {
          initializedMessagesRef.current = true;
        }
        prevSeenMessageIdsRef.current = currentMsgIds;

        const roster = [...(data.staffContacts || []), ...(data.dutyStaff || [])];
        const currentOnline = new Set<string>();
        const myLower = String(nextEmail || '').trim().toLowerCase();
        for (const member of roster) {
          const em = String(member.email || member.name || '').trim().toLowerCase();
          if (em && em !== myLower && member.onlineStatus === 'online') {
            currentOnline.add(em);
          }
        }
        if (initializedPresenceRef.current) {
          let someoneCameOnline = false;
          currentOnline.forEach((em) => {
            if (!prevOnlineEmailsRef.current.has(em)) {
              someoneCameOnline = true;
            }
          });
          if (someoneCameOnline) playIcqSound('online');
        } else {
          initializedPresenceRef.current = true;
        }
        prevOnlineEmailsRef.current = currentOnline;

        // Solicitudes de reactivación de acceso:
        // - App ABIERTA: NO popup ni notificación del sistema; SOLO sonido y atención en la sección Accesos.
        // - App MINIMIZADA: popup del sistema para autorizar fuera de la aplicación.
        const currentIds = new Set(data.pendingApprovals.map((p) => p.challengeId));
        if (initializedPendingRef.current) {
          for (const item of data.pendingApprovals) {
            if (!prevPendingIdsRef.current.has(item.challengeId)) {
              if (isAppMinimized) {
                if (config.notifyOnAuthRequest !== false) {
                  await showPhonePopupNotification(item);
                }
              } else {
                playIcqSound('urgent');
                setHighlightedApprovalId(item.challengeId);
              }
            }
          }
        } else {
          initializedPendingRef.current = true;
          if (data.pendingApprovals.length > 0 && !isAppMinimized) {
            setHighlightedApprovalId(data.pendingApprovals[0].challengeId);
          }
        }
        if (highlightedApprovalId && !currentIds.has(highlightedApprovalId)) {
          setHighlightedApprovalId('');
        }
        prevPendingIdsRef.current = currentIds;
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Sin conexión con el servidor de la unidad.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [
      needsLinking,
      config.gasApiUrl,
      config.unitCode,
      config.unitName,
      config.logoUrl,
      config.primaryColor,
      config.accentColor,
      config.badgeMode,
      config.userEmail,
      config.userName,
      config.notifyOnAuthRequest,
      config.notifyOnNewPatient,
      config.notifyOnMessage,
      presenceStatus,
      section,
      activeChatId,
      highlightedApprovalId,
      saveConfig,
      showPhonePopupNotification,
      showSystemNotification,
    ]
  );

  // Escuchar clics o ticks de sincronización desde el Service Worker
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (ev: MessageEvent) => {
      const msg = ev.data || {};
      if (msg.type === 'HCE_OPEN_APPROVALS' || msg.type === 'HCE_VERIFY_NOTIFICATION_ACTION') {
        setSection('approvals');
        if (msg.challengeId) {
          setHighlightedApprovalId(String(msg.challengeId));
        }
      } else if (msg.type === 'HCE_OPEN_MESSAGES') {
        if (msg.channelId) setActiveChatId(String(msg.channelId));
        setSection('messages');
      } else if (msg.type === 'HCE_OPEN_HOME') {
        setSection('home');
      } else if (msg.type === 'HCE_BACKGROUND_SYNC_TICK') {
        fetchSummary(true);
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, [fetchSummary]);

  useEffect(() => {
    fetchSummary(false);
    const id = window.setInterval(() => fetchSummary(true), 4000);
    return () => window.clearInterval(id);
  }, [fetchSummary]);

  const badgeCount = summary ? summary.activeBadgeCount : 0;
  const activeAlertsCount = summary?.activeAlertsCount || 0;
  const hasHomeActivity = badgeCount > 0 || activeAlertsCount > 0;

  // El icono dinámico PNG y el badge nativo se sincronizan más abajo usando unreadMessagesCount.

  const handleToggleAutoLaunch = async () => {
    const nextVal = !config.autoLaunchOnBoot;
    saveConfig({ autoLaunchOnBoot: nextVal });
    if (!nextVal) {
      setBootSyncStatus('Sincronización automática en segundo plano desactivada.');
      return;
    }
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        const perm = await Notification.requestPermission();
        setNotifPerm(perm);
      }
      if ('serviceWorker' in navigator) {
        const reg = (await navigator.serviceWorker.ready) as ServiceWorkerRegistration & {
          periodicSync?: {
            register: (tag: string, options: { minInterval: number }) => Promise<void>;
          };
        };
        if (reg && reg.periodicSync && typeof reg.periodicSync.register === 'function') {
          await reg.periodicSync.register('hce-launcher-sync', { minInterval: 15 * 60 * 1000 });
          setBootSyncStatus('Sincronización automática registrada en segundo plano.');
          return;
        }
      }
      setBootSyncStatus('Preferencia guardada. Sigue la guía inferior para habilitar el inicio automático en tu teléfono.');
    } catch {
      setBootSyncStatus('Preferencia guardada. Activa el permiso en los ajustes de batería/sistema de tu teléfono.');
    }
  };

  const handleDecision = async (challengeId: string, decision: 'approve' | 'deny') => {
    const code = (codeInputs[challengeId] || '').trim();
    if (code.length !== 6) {
      setApprovalFeedback((prev) => ({
        ...prev,
        [challengeId]: {
          ok: false,
          text: 'Ingresa los 6 dígitos mostrados en la computadora.',
        },
      }));
      return;
    }
    setRespondingId(challengeId);
    try {
      const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
      const res = useGas
        ? await fetch(config.gasApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'verifyRespond', challengeId, code, decision }),
          })
        : await fetch('/api/session/verify-respond', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ challengeId, code, decision }),
          });
      const data = await parseSafeJsonResponse<{ ok: boolean; error?: string }>(res, useGas);
      if (res.ok && data.ok) {
        setApprovalFeedback((prev) => ({
          ...prev,
          [challengeId]: {
            ok: decision === 'approve',
            text:
              decision === 'approve'
                ? 'Sesión de escritorio autorizada.'
                : 'Acceso bloqueado correctamente.',
          },
        }));
        if (highlightedApprovalId === challengeId) {
          setHighlightedApprovalId('');
        }
        window.setTimeout(() => fetchSummary(true), 500);
      } else {
        setApprovalFeedback((prev) => ({
          ...prev,
          [challengeId]: {
            ok: false,
            text: data.error || 'No se pudo validar el código.',
          },
        }));
      }
    } catch (err) {
      setApprovalFeedback((prev) => ({
        ...prev,
        [challengeId]: {
          ok: false,
          text: err instanceof Error ? err.message : 'Error de red al enviar la respuesta.',
        },
      }));
    } finally {
      setRespondingId(null);
    }
  };

  const persistAckMessages = useCallback(
    async (ids: string[]) => {
      const cleanIds = Array.from(new Set(ids.map((x) => String(x || '').trim()).filter(Boolean)));
      if (!cleanIds.length) return;
      setReadMessageIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const id of cleanIds) {
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
        if (!changed) return prev;
        saveReadMessageIds(config.userEmail, next);
        return next;
      });
      setSummary((prev) => {
        if (!prev) return prev;
        const idSet = new Set(cleanIds);
        const nextMsgs = prev.messages.map((m) => (idSet.has(m.id) ? { ...m, isRead: true } : m));
        return { ...prev, messages: nextMsgs };
      });
      const toSend = cleanIds.filter((id) => !ackInFlightRef.current.has(id));
      if (!toSend.length) return;
      toSend.forEach((id) => ackInFlightRef.current.add(id));
      try {
        const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
        if (useGas) {
          await fetch(config.gasApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'launcherAck',
              type: 'message',
              id: toSend[0],
              ids: toSend,
              email: config.userEmail,
            }),
          });
        } else {
          await fetch('/api/launcher/messages/ack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'message',
              id: toSend[0],
              ids: toSend,
              email: config.userEmail,
            }),
          });
        }
      } catch {
        // Silencioso; ya quedó marcado localmente como leído
      } finally {
        toSend.forEach((id) => ackInFlightRef.current.delete(id));
      }
    },
    [config.gasApiUrl, config.userEmail]
  );

  const handleAck = async (type: 'message' | 'alert', id: string) => {
    if (type === 'message') {
      await persistAckMessages([id]);
      return;
    }
    try {
      const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
      if (useGas) {
        await fetch(config.gasApiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'launcherAck', type, id, email: config.userEmail }),
        });
      } else {
        await fetch('/api/launcher/messages/ack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type, id, email: config.userEmail }),
        });
      }
      await fetchSummary(true);
    } catch {
      // Silencioso; el usuario puede reintentar en el siguiente toque
    }
  };

  const sendPresenceHeartbeat = useCallback(
    async (statusToSend: OnlinePresenceStatus, keepalive = false) => {
      if (!config.userEmail.trim()) return;
      try {
        const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
        if (useGas) {
          await fetch(config.gasApiUrl, {
            method: 'POST',
            keepalive,
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'presence',
              email: config.userEmail,
              status: statusToSend,
            }),
          });
        } else {
          await fetch('/api/launcher/presence', {
            method: 'POST',
            keepalive,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: config.userEmail,
              status: statusToSend,
            }),
          });
        }
      } catch {
        // se sincroniza en el próximo sondeo
      }
    },
    [config.gasApiUrl, config.userEmail]
  );

  // Automatizar estado En línea / Desconectado según visibilidad y cierre de pantalla
  useEffect(() => {
    const onVis = () => {
      const visible = !document.hidden;
      setPageVisible(visible);
      if (!visible) {
        sendPresenceHeartbeat('offline', true);
      } else {
        sendPresenceHeartbeat(manualPresence || 'online');
      }
    };
    const onPageHide = () => {
      sendPresenceHeartbeat('offline', true);
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [manualPresence, sendPresenceHeartbeat]);

  const notifyTypingActivity = useCallback(
    (textVal: string) => {
      if (!textVal.trim()) {
        if (typingTimerRef.current !== null) {
          window.clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        if (isTyping) {
          setIsTyping(false);
          if (!manualPresence) sendPresenceHeartbeat('online');
        }
        return;
      }
      if (!isTyping) {
        setIsTyping(true);
      }
      const now = Date.now();
      if (!manualPresence && now - lastTypingPingRef.current > 3500) {
        lastTypingPingRef.current = now;
        sendPresenceHeartbeat('typing');
      }
      if (typingTimerRef.current !== null) {
        window.clearTimeout(typingTimerRef.current);
      }
      typingTimerRef.current = window.setTimeout(() => {
        setIsTyping(false);
        if (!manualPresence) sendPresenceHeartbeat('online');
      }, 4000);
    },
    [isTyping, manualPresence, sendPresenceHeartbeat]
  );

  const handleToggleManualPresence = useCallback(
    async (target: 'busy' | 'dnd') => {
      primeIcqAudio();
      const next: 'busy' | 'dnd' | null = manualPresence === target ? null : target;
      setManualPresence(next);
      try {
        if (next) window.localStorage.setItem(PRESENCE_STORAGE_KEY, next);
        else window.localStorage.removeItem(PRESENCE_STORAGE_KEY);
      } catch {
        // ignore
      }
      const effective: OnlinePresenceStatus = next || (isTyping ? 'typing' : 'online');
      await sendPresenceHeartbeat(effective);
      window.setTimeout(() => fetchSummary(true), 250);
    },
    [manualPresence, isTyping, sendPresenceHeartbeat, fetchSummary]
  );

  const handleLoadVoiceChunk = useCallback(
    async (chunkRef: string) => {
      if (!chunkRef || !chunkRef.startsWith('voice_chunk:')) return;
      if (loadedVoiceChunks[chunkRef]) return;
      setLoadingVoiceChunkId(chunkRef);
      try {
        const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
        if (useGas) {
          const qs = new URLSearchParams({ action: 'getVoiceAudio', id: chunkRef });
          const res = await fetch(`${config.gasApiUrl}${config.gasApiUrl.includes('?') ? '&' : '?'}${qs.toString()}`);
          const data = await parseSafeJsonResponse<{ ok: boolean; audioUrl?: string }>(res, true);
          if (data.ok && data.audioUrl) {
            setLoadedVoiceChunks((prev) => ({ ...prev, [chunkRef]: data.audioUrl || '' }));
          }
        }
      } catch {
        // silencioso
      } finally {
        setLoadingVoiceChunkId(null);
      }
    },
    [config.gasApiUrl, loadedVoiceChunks]
  );

  const handleToggleSoundMuted = useCallback(() => {
    primeIcqAudio();
    setSoundMuted((prev) => {
      const next = !prev;
      setIcqSoundMuted(next);
      if (!next) {
        playIcqSound('online', true);
      }
      return next;
    });
  }, []);

  const postChatMessage = useCallback(
    async (payload: {
      channelId: string;
      patientName: string;
      body: string;
      priority: 'normal' | 'urgent';
      messageType?: 'text' | 'voice';
      audioUrl?: string;
      durationSec?: number;
    }) => {
      primeIcqAudio();
      const useGas = /^https:\/\//i.test(config.gasApiUrl || '');
      const senderDisplay =
        config.userName && !isEmailPrefixName(config.userName, config.userEmail)
          ? config.userName
          : config.userEmail;
      const bodyObj = {
        unit: config.unitCode,
        channelId: payload.channelId,
        patientName: payload.patientName,
        body: payload.body,
        priority: payload.priority,
        senderName: senderDisplay,
        email: config.userEmail,
        messageType: payload.messageType || 'text',
        audioUrl: payload.audioUrl || '',
        durationSec: payload.durationSec || 0,
      };
      const res = useGas
        ? await fetch(config.gasApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'sendMessage', ...bodyObj }),
          })
        : await fetch('/api/launcher/messages/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyObj),
          });
      const data = await parseSafeJsonResponse<{ ok: boolean; error?: string }>(res, useGas);
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo enviar el mensaje.');
      }
      setIsTyping(false);
      playIcqSound('outgoing');
      await fetchSummary(true);
    },
    [config.gasApiUrl, config.unitCode, config.userName, config.userEmail, fetchSummary]
  );

  const releaseVoiceStream = useCallback(() => {
    if (voiceTimerRef.current !== null) {
      window.clearInterval(voiceTimerRef.current);
      voiceTimerRef.current = null;
    }
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      releaseVoiceStream();
    };
  }, [releaseVoiceStream]);

  const stopVoiceRecording = useCallback(() => {
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    } catch {
      releaseVoiceStream();
      setIsRecordingVoice(false);
    }
  }, [releaseVoiceStream]);

  const cancelVoiceRecording = useCallback(() => {
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.ondataavailable = null;
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      }
    } catch {
      // ignore
    }
    voiceChunksRef.current = [];
    releaseVoiceStream();
    setIsRecordingVoice(false);
    setVoiceRecTarget(null);
    setVoiceElapsedSec(0);
    setVoiceDraftUrl('');
    setVoiceDraftDuration(0);
    setVoiceError('');
  }, [releaseVoiceStream]);

  const startVoiceRecording = useCallback(
    async (target: 'channel' | 'dm') => {
      primeIcqAudio();
      setVoiceError('');
      setVoiceDraftUrl('');
      setVoiceDraftDuration(0);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setVoiceError('Este navegador no admite grabación de audio.');
        return;
      }
      if (typeof MediaRecorder === 'undefined') {
        setVoiceError('MediaRecorder no está disponible en este dispositivo.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        voiceStreamRef.current = stream;
        const candidates = [
          'audio/webm;codecs=opus',
          'audio/webm',
          'audio/ogg;codecs=opus',
          'audio/mp4',
        ];
        const mimeType = candidates.find((c) => MediaRecorder.isTypeSupported(c)) || '';
        const options: MediaRecorderOptions = mimeType
          ? { mimeType, audioBitsPerSecond: 12000 }
          : { audioBitsPerSecond: 12000 };
        const recorder = new MediaRecorder(stream, options);
        mediaRecorderRef.current = recorder;
        voiceChunksRef.current = [];
        const startedAt = Date.now();

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) {
            voiceChunksRef.current.push(ev.data);
          }
        };
        recorder.onstop = () => {
          const duration = Math.max(1, Math.min(VOICE_MAX_SECONDS, Math.round((Date.now() - startedAt) / 1000)));
          const blob = new Blob(voiceChunksRef.current, {
            type: recorder.mimeType || mimeType || 'audio/webm',
          });
          voiceChunksRef.current = [];
          releaseVoiceStream();
          setIsRecordingVoice(false);

          const reader = new FileReader();
          reader.onloadend = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : '';
            if (!dataUrl) {
              setVoiceError('No se pudo procesar el audio grabado.');
              return;
            }
            if (dataUrl.length > VOICE_MAX_DATA_URL_CHARS) {
              setVoiceError('El audio supera el tamaño máximo permitido (3 MB).');
              return;
            }
            setVoiceDraftUrl(dataUrl);
            setVoiceDraftDuration(duration);
          };
          reader.readAsDataURL(blob);
        };

        recorder.start(500);
        setVoiceRecTarget(target);
        setVoiceElapsedSec(0);
        setIsRecordingVoice(true);
        voiceTimerRef.current = window.setInterval(() => {
          const elapsed = Math.floor((Date.now() - startedAt) / 1000);
          setVoiceElapsedSec(elapsed);
          if (elapsed >= VOICE_MAX_SECONDS) {
            stopVoiceRecording();
          }
        }, 250);
      } catch {
        releaseVoiceStream();
        setIsRecordingVoice(false);
        setVoiceError('Permite el acceso al micrófono para enviar mensajes de voz.');
      }
    },
    [releaseVoiceStream, stopVoiceRecording]
  );

  // Directorio unificado de personal (guardia de hoy + equipo registrado) con estado de presencia
  const allTeamContacts = useMemo(() => {
    const map = new Map<string, DutyStaffMember>();
    const combined = [...(summary?.dutyStaff || []), ...(summary?.staffContacts || [])];
    const myEmailLower = String(config.userEmail || '').trim().toLowerCase();
    for (const member of combined) {
      if (!member) continue;
      const memberEmailLower = String(member.email || '').trim().toLowerCase();
      // Excluir al propio usuario de la lista de destinatarios
      if (myEmailLower && memberEmailLower && memberEmailLower === myEmailLower) continue;
      const key = String(member.email || member.name || member.id).trim().toLowerCase();
      if (!key) continue;
      const prev = map.get(key);
      if (!prev) {
        map.set(key, member);
      } else {
        map.set(key, {
          ...prev,
          phone: prev.phone || member.phone || '',
          email: prev.email || member.email || '',
          isOnDutyToday: prev.isOnDutyToday || member.isOnDutyToday,
          onlineStatus:
            prev.onlineStatus === 'typing' || member.onlineStatus === 'typing'
              ? 'typing'
              : prev.onlineStatus === 'online' || member.onlineStatus === 'online'
              ? 'online'
              : prev.onlineStatus || member.onlineStatus || 'offline',
        });
      }
    }
    return Array.from(map.values());
  }, [summary, config.userEmail]);

  // Lista de canales activos: General + 1 chat ESTRICTO por cama + solo Directos del usuario actual (mostrando DESTINATARIO)
  const chatChannels = useMemo(() => {
    const rawPatients = summary?.patientsPreview || [];
    const unit = String(summary?.unit || config.unitCode || 'UTI').toUpperCase();
    const seenBedKeys = new Set<string>();
    const patients = rawPatients.filter((p) => {
      if (!p) return false;
      const bKey = canonicalBedKeyClient(p.bedCode, unit);
      if (bKey && seenBedKeys.has(bKey)) return false;
      if (bKey) seenBedKeys.add(bKey);
      return true;
    });
    const msgs = summary?.messages || [];
    const myEmailLower = String(config.userEmail || '').trim().toLowerCase();
    const mySlug = slugPart(myEmailLower);
    const myNameDisplay =
      config.userName && !isEmailPrefixName(config.userName, config.userEmail)
        ? config.userName
        : summary?.resolvedName || '';

    const isMsgUnreadForMe = (m: LauncherMessage): boolean => {
      if (!m || !m.id) return false;
      if (isOwnMessage(m, myEmailLower, myNameDisplay)) return false;
      if (m.isRead) return false;
      if (readMessageIds.has(m.id)) return false;
      return true;
    };

    const list: Array<{
      id: string;
      kind: 'general' | 'patient' | 'dm';
      title: string;
      subtitle: string;
      count: number;
      phone?: string;
      secondaryPhone?: string;
      onlineStatus?: OnlinePresenceStatus;
    }> = [
      {
        id: 'general',
        kind: 'general',
        title: `Chat General ${config.unitCode}`,
        subtitle: 'Equipo completo de la unidad',
        count: msgs.filter((m) => (m.channelId || 'general') === 'general' && isMsgUnreadForMe(m)).length,
      },
    ];

    patients.forEach((p) => {
      list.push({
        id: p.id,
        kind: 'patient',
        title: p.fullName || 'Paciente',
        subtitle: p.bedCode,
        count: msgs.filter((m) => m.channelId === p.id && isMsgUnreadForMe(m)).length,
        phone: p.doctorPhone || p.companionPhone || '',
        secondaryPhone: p.doctorPhone && p.companionPhone ? p.companionPhone : '',
      });
    });

    const belongsToCurrentUser = (chId: string, chMsgs: LauncherMessage[]): boolean => {
      const pair = parseDm2Participants(chId);
      if (pair) {
        if (!mySlug) return false;
        return pair[0] === mySlug || pair[1] === mySlug;
      }
      // Legacy dm_<destinatario>: solo mostrar si el usuario envió algún mensaje allí o si su slug coincide
      if (mySlug && chId === `dm_${mySlug}`) return true;
      return chMsgs.some((m) => isOwnMessage(m, myEmailLower, myNameDisplay));
    };

    const resolveDmRecipient = (chId: string, chMsgs: LauncherMessage[]) => {
      const pair = parseDm2Participants(chId);
      const otherSlug = pair
        ? pair[0] === mySlug
          ? pair[1]
          : pair[0]
        : chId.replace(/^dm_/, '');

      const matchedContact = allTeamContacts.find((c) => {
        const cSlug = slugPart(c.email || c.name || c.id || '');
        return cSlug && otherSlug && cSlug === otherSlug;
      });
      if (matchedContact) {
        return { contact: matchedContact, title: matchedContact.name };
      }

      // Buscar primero en patientName de mensajes propios (porque guarda el DESTINATARIO)
      const ownMsg = chMsgs.find((m) => isOwnMessage(m, myEmailLower, myNameDisplay));
      if (ownMsg && ownMsg.patientName) {
        const cleaned = ownMsg.patientName.replace(/^Mensaje directo\s*·\s*/i, '').trim();
        if (cleaned && normalizePersonText(cleaned) !== normalizePersonText(myNameDisplay)) {
          return { contact: undefined, title: cleaned };
        }
      }

      // Si todos son entrantes, el remitente es la otra persona (destinatario del hilo para mí)
      const otherMsg = chMsgs.find((m) => !isOwnMessage(m, myEmailLower, myNameDisplay));
      if (otherMsg && otherMsg.senderName) {
        return { contact: undefined, title: otherMsg.senderName };
      }

      return { contact: undefined, title: otherSlug.replace(/_/g, ' ') || 'Mensaje directo' };
    };

    const dmGroups = new Map<string, LauncherMessage[]>();
    msgs.forEach((m) => {
      if (m.channelId && isDmChannelId(m.channelId)) {
        const arr = dmGroups.get(m.channelId) || [];
        arr.push(m);
        dmGroups.set(m.channelId, arr);
      }
    });

    const seenDm = new Set<string>();
    dmGroups.forEach((chMsgs, chId) => {
      if (!belongsToCurrentUser(chId, chMsgs)) return;
      seenDm.add(chId);
      const { contact, title } = resolveDmRecipient(chId, chMsgs);
      list.push({
        id: chId,
        kind: 'dm',
        title,
        subtitle: contact?.role || 'Mensaje directo',
        count: chMsgs.filter(isMsgUnreadForMe).length,
        phone: contact?.phone || '',
        onlineStatus: contact?.onlineStatus || 'offline',
      });
    });

    if (selectedStaffForDm) {
      const dmId = makeDmChannelId(myEmailLower, selectedStaffForDm);
      if (!seenDm.has(dmId)) {
        seenDm.add(dmId);
        list.push({
          id: dmId,
          kind: 'dm',
          title: selectedStaffForDm.name,
          subtitle: selectedStaffForDm.role || 'Mensaje directo',
          count: msgs.filter((x) => x.channelId === dmId && isMsgUnreadForMe(x)).length,
          phone: selectedStaffForDm.phone || '',
          onlineStatus: selectedStaffForDm.onlineStatus || 'offline',
        });
      }
    }

    return list;
  }, [summary, config.unitCode, config.userEmail, config.userName, selectedStaffForDm, allTeamContacts, readMessageIds]);

  const unreadMessagesCount = useMemo(
    () => chatChannels.reduce((acc, ch) => acc + (ch.count || 0), 0),
    [chatChannels]
  );
  const unreadAllIds = useMemo(() => {
    const channelIdSet = new Set(chatChannels.map((c) => c.id));
    const myEmailLower = String(config.userEmail || '').trim().toLowerCase();
    const myNameDisplay =
      config.userName && !isEmailPrefixName(config.userName, config.userEmail)
        ? config.userName
        : summary?.resolvedName || '';
    return (summary?.messages || [])
      .filter((m) => {
        if (!m || !m.id) return false;
        const chId = m.channelId || 'general';
        if (!channelIdSet.has(chId)) return false;
        if (isOwnMessage(m, myEmailLower, myNameDisplay)) return false;
        if (m.isRead || readMessageIds.has(m.id)) return false;
        return true;
      })
      .map((m) => m.id);
  }, [summary, chatChannels, config.userEmail, config.userName, readMessageIds]);
  const msgAlertCount = unreadMessagesCount;

  // Regenerar icono PNG dinámico (con punto rojo cuando hay mensajes nuevos o alertas) y sincronizar Badging API + manifest
  useEffect(() => {
    let active = true;
    const effectiveLogo = resolveClinicLogoUrl(config.logoUrl);
    const hasUnreadDot = unreadMessagesCount > 0 || activeAlertsCount > 0;
    renderLauncherIconDataUrl({
      logoUrl: effectiveLogo,
      fallbackLogoUrl: DEFAULT_CLINIC_LOGO_URL,
      unitCode: config.unitCode,
      badgeCount,
      hasDot: hasUnreadDot,
      showBadge: config.showBadge,
      size: 512,
      primaryColor: config.primaryColor,
      accentColor: config.accentColor,
    })
      .then((url) => {
        if (!active) return;
        setIconPreviewUrl(url);
        updateDynamicHeadIcons(
          url,
          config.unitCode,
          config.showBadge ? (badgeCount > 0 ? badgeCount : hasUnreadDot ? 1 : 0) : 0
        );
      })
      .catch(() => {
        if (active) setIconPreviewUrl(`${BASE_ASSET}pwa-512x512.png`);
      });

    updateDynamicManifestLink(config.unitCode, config.unitName, config.badgeMode, isStaticHost || hasGasApi);
    syncNativeAppBadge(badgeCount > 0 ? badgeCount : (hasUnreadDot ? 1 : 0), config.showBadge).then((ok) => {
      if (active) setBadgeApiSupported(ok);
    });

    return () => {
      active = false;
    };
  }, [
    config.logoUrl,
    config.unitCode,
    config.unitName,
    config.badgeMode,
    config.showBadge,
    config.primaryColor,
    config.accentColor,
    badgeCount,
    unreadMessagesCount,
    activeAlertsCount,
    isStaticHost,
    hasGasApi,
  ]);

  // Si un paciente egresa, volver automáticamente al Chat General
  useEffect(() => {
    if (!chatChannels.some((c) => c.id === activeChatId)) {
      setActiveChatId('general');
    }
  }, [chatChannels, activeChatId]);

  const activeChatObj = useMemo(
    () => chatChannels.find((c) => c.id === activeChatId) || chatChannels[0],
    [chatChannels, activeChatId]
  );

  const visibleChannelMessages = useMemo(() => {
    const msgs = summary?.messages || [];
    return msgs.filter((m) => (m.channelId || 'general') === activeChatId);
  }, [summary, activeChatId]);

  // Al abrir un canal con la app visible, marcar automáticamente los mensajes nuevos entrantes como leídos
  useEffect(() => {
    if (section !== 'messages' || !pageVisible) return;
    if (!visibleChannelMessages.length) return;
    const myEmailLower = String(config.userEmail || '').trim().toLowerCase();
    const myNameDisplay =
      config.userName && !isEmailPrefixName(config.userName, config.userEmail)
        ? config.userName
        : summary?.resolvedName || '';
    const unreadInOpenChannel = visibleChannelMessages
      .filter((m) => {
        if (!m || !m.id) return false;
        if (isOwnMessage(m, myEmailLower, myNameDisplay)) return false;
        if (m.isRead || readMessageIds.has(m.id)) return false;
        return true;
      })
      .map((m) => m.id);
    if (unreadInOpenChannel.length > 0) {
      void persistAckMessages(unreadInOpenChannel);
    }
  }, [
    section,
    pageVisible,
    activeChatId,
    visibleChannelMessages,
    config.userEmail,
    config.userName,
    summary?.resolvedName,
    readMessageIds,
    persistAckMessages,
  ]);

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftMsg.trim();
    if (!clean) return;
    setSendingMsg(true);
    setMsgFeedback('');
    try {
      const targetName =
        activeChatObj.kind === 'patient'
          ? `${activeChatObj.subtitle} · ${activeChatObj.title}`
          : activeChatObj.kind === 'dm'
          ? `Mensaje directo · ${activeChatObj.title}`
          : `Canal General ${config.unitCode}`;
      await postChatMessage({
        channelId: activeChatId,
        patientName: targetName,
        body: clean,
        priority: draftPriority,
        messageType: 'text',
      });
      setDraftMsg('');
      setDraftPriority('normal');
      setMsgFeedback(`Mensaje enviado a ${activeChatObj.title}.`);
    } catch (err) {
      setMsgFeedback(
        err instanceof Error ? err.message : 'Error de conexión al enviar el mensaje.'
      );
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSendVoiceMessage = async (target: 'channel' | 'dm') => {
    if (!voiceDraftUrl) return;
    const isDm = target === 'dm';
    if (isDm && !selectedStaffForDm) return;
    if (isDm) setDmSending(true);
    else setSendingMsg(true);
    try {
      const dmChannel = isDm && selectedStaffForDm ? makeDmChannelId(config.userEmail, selectedStaffForDm) : activeChatId;
      const targetName =
        isDm && selectedStaffForDm
          ? `Mensaje directo · ${selectedStaffForDm.name}`
          : activeChatObj.kind === 'patient'
          ? `${activeChatObj.subtitle} · ${activeChatObj.title}`
          : activeChatObj.kind === 'dm'
          ? `Mensaje directo · ${activeChatObj.title}`
          : `Canal General ${config.unitCode}`;
      const label = `Nota de voz (${formatVoiceDuration(voiceDraftDuration)})`;
      await postChatMessage({
        channelId: dmChannel,
        patientName: targetName,
        body: label,
        priority: isDm ? dmPriority : draftPriority,
        messageType: 'voice',
        audioUrl: voiceDraftUrl,
        durationSec: voiceDraftDuration,
      });
      setVoiceDraftUrl('');
      setVoiceDraftDuration(0);
      setVoiceRecTarget(null);
      setVoiceError('');
      if (isDm && selectedStaffForDm) {
        setDmFeedback(`Nota de voz enviada a ${selectedStaffForDm.name}.`);
        setActiveChatId(dmChannel);
      } else {
        setMsgFeedback(`Nota de voz enviada a ${activeChatObj.title}.`);
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : 'No se pudo enviar la nota de voz.';
      if (isDm) setDmFeedback(text);
      else setMsgFeedback(text);
    } finally {
      if (isDm) setDmSending(false);
      else setSendingMsg(false);
    }
  };

  const handleSendDirectToDutyStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStaffForDm) return;
    const clean = dmDraft.trim();
    if (!clean) return;
    setDmSending(true);
    setDmFeedback('');
    try {
      const dmChannel = makeDmChannelId(config.userEmail, selectedStaffForDm);
      await postChatMessage({
        channelId: dmChannel,
        patientName: `Mensaje directo · ${selectedStaffForDm.name}`,
        body: clean,
        priority: dmPriority,
        messageType: 'text',
      });
      setDmDraft('');
      setDmPriority('normal');
      setDmFeedback(`Mensaje directo enviado a ${selectedStaffForDm.name}.`);
      setActiveChatId(dmChannel);
    } catch (err) {
      setDmFeedback(
        err instanceof Error ? err.message : 'No se pudo enviar el mensaje directo.'
      );
    } finally {
      setDmSending(false);
    }
  };

  const handleApplyPastedLink = () => {
    const parsed = parseInvitationLinkOrParams(linkPasteInput);
    if (!parsed) {
      setLinkFeedback('No se detectaron datos en el enlace pegado. Ingresa tu correo y URL abajo.');
      return;
    }
    const nextEmail = parsed.userEmail ?? linkEmailDraft.trim().toLowerCase();
    const nextApi = parsed.gasApiUrl ?? safeHttpsUrl(linkApiDraft);
    setLinkEmailDraft(nextEmail);
    setLinkApiDraft(nextApi);
    saveConfig({ ...parsed, userEmail: nextEmail, gasApiUrl: nextApi });
    setLinkPasteInput('');
    setLinkFeedback(
      nextApi
        ? 'Enlace aplicado. Conectando con tu unidad...'
        : 'Correo detectado. Ahora pega también tu URL Puente (/exec) de AppMovilPuente.gs.'
    );
  };

  const handleSaveManualLink = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = linkEmailDraft.trim().toLowerCase();
    const cleanApi = linkApiDraft.trim();
    if (!cleanEmail) {
      setLinkFeedback('Escribe tu correo autorizado (ej. greymolinaro@gmail.com).');
      return;
    }
    if (isStaticHost && !/^https:\/\/script\.google\.com\//i.test(cleanApi) && !/^https:\/\//i.test(cleanApi)) {
      setLinkFeedback('Pega la URL HTTPS /exec generada por AppMovilPuente.gs.');
      return;
    }
    saveConfig({
      userEmail: cleanEmail,
      userName: '',
      gasApiUrl: cleanApi ? safeHttpsUrl(cleanApi) : config.gasApiUrl,
    });
    setLinkFeedback('Vinculación guardada. Consultando datos de la unidad...');
  };

  const handleRequestNotifications = async () => {
    if (typeof Notification === 'undefined') {
      setNotifPerm('unsupported');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotifPerm(perm);
    } catch {
      setNotifPerm(Notification.permission);
    }
  };

  const navItems = useMemo(
    () => [
      {
        key: 'home' as LauncherSection,
        label: 'Inicio',
        icon: Home,
        count: 0,
        hasDot: hasHomeActivity || unreadMessagesCount > 0,
      },
      {
        key: 'approvals' as LauncherSection,
        label: 'Accesos',
        icon: ShieldCheck,
        count: summary?.pendingApprovalsCount || 0,
        hasDot: false,
      },
      {
        key: 'messages' as LauncherSection,
        label: 'Mensajes',
        icon: MessageSquare,
        count: unreadMessagesCount,
        hasDot: unreadMessagesCount === 0 && activeAlertsCount > 0,
      },
      { key: 'settings' as LauncherSection, label: 'Ajustes', icon: Settings, count: 0, hasDot: false },
    ],
    [summary, hasHomeActivity, unreadMessagesCount, activeAlertsCount]
  );

  const dutyStaffList = summary?.dutyStaff || [];
  const displayedTrueName =
    config.userName && !isEmailPrefixName(config.userName, config.userEmail)
      ? config.userName
      : summary?.resolvedName && !isEmailPrefixName(summary.resolvedName, config.userEmail)
      ? summary.resolvedName
      : '';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <OfflineIndicator />

      {/* Top App Bar (54px sticky — compact mobile cap) */}
      <header className="sticky top-0 z-30 h-[54px] bg-[#0B2D52] text-white border-b border-white/10">
        <div className="max-w-6xl mx-auto h-full px-3 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {onExitToWorkbench && !standaloneMode && (
              <button
                type="button"
                onClick={onExitToWorkbench}
                aria-label="Volver al documento"
                className="min-h-[44px] min-w-[44px] -ml-2 rounded-full hover:bg-white/10 flex items-center justify-center shrink-0"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <img
              src={headerLogoFailed ? DEFAULT_CLINIC_LOGO_URL : resolveClinicLogoUrl(config.logoUrl)}
              alt="HCE"
              draggable={false}
              onError={() => setHeaderLogoFailed(true)}
              onContextMenu={(e) => e.preventDefault()}
              className="w-8 h-8 rounded-lg bg-white p-0.5 object-contain shrink-0 pointer-events-none select-none no-img-callout"
            />
            <div className="min-w-0">
              <div className="font-display text-sm sm:text-base font-bold leading-tight truncate">
                HCE · {config.unitCode}
              </div>
              <div className="text-[11px] text-sky-200 leading-tight truncate">
                {config.unitName}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <div className="hidden md:flex items-center gap-1 mr-2">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = section === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setSection(item.key)}
                    className={`min-h-[40px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#0D9488] text-white'
                        : 'text-sky-100 hover:bg-white/10'
                    }`}
                  >
                    <div className="relative">
                      <Icon className="w-4 h-4" />
                      {item.count === 0 && item.hasDot && (
                        <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#DC2626] ring-2 ring-[#0B2D52]" />
                      )}
                    </div>
                    <span>{item.label}</span>
                    {item.count > 0 && (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                        {item.count > 99 ? '99+' : item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => fetchSummary(false, { refreshDuty: true })}
              aria-label="Actualizar datos y guardia del día"
              className="min-h-[44px] min-w-[44px] rounded-full hover:bg-white/10 flex items-center justify-center"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 pt-5 pb-24 md:pb-10">
        {needsLinking && (
          <section className="mb-5 bg-white border-2 border-[#0D9488] rounded-3xl p-5 shadow-sm space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[#0D9488]/10 text-[#0D9488] flex items-center justify-center shrink-0">
                <UserCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Vincular tu correo autorizado en este teléfono
                </h2>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  Al instalar en pantalla de inicio (especialmente en iPhone), el ícono inicia con
                  almacenamiento independiente. Vincula tu cuenta una sola vez para ver tus pacientes
                  y autorizaciones.
                </p>
              </div>
            </div>

            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
              <label className="block text-xs font-bold text-slate-800">
                Opción rápida: pega aquí el enlace de invitación recibido en tu correo
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={linkPasteInput}
                  onChange={(e) => setLinkPasteInput(e.target.value)}
                  placeholder="https://.../?launcher=1&unit=UTI&email=..."
                  className="flex-1 min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={handleApplyPastedLink}
                  className="min-h-[44px] px-4 rounded-xl bg-[#0B2D52] hover:bg-[#071F3A] text-white text-xs font-bold shrink-0"
                >
                  Aplicar enlace
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveManualLink} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Tu correo o usuario autorizado (RBAC)
                  </label>
                  <input
                    type="text"
                    value={linkEmailDraft}
                    onChange={(e) => setLinkEmailDraft(e.target.value)}
                    placeholder="ej. greymolinaro@gmail.com"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-slate-50 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    URL Puente de Apps Script (AppMovilPuente.gs /exec)
                  </label>
                  <input
                    type="url"
                    value={linkApiDraft}
                    onChange={(e) => setLinkApiDraft(e.target.value)}
                    placeholder="https://script.google.com/macros/s/.../exec"
                    className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-slate-50 font-mono text-xs"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  Recuerda: el puente <code>AppMovilPuente.gs</code> debe publicarse como{' '}
                  <strong>Ejecutar como: Yo</strong> y <strong>Cualquier usuario</strong>.
                </span>
                <button
                  type="submit"
                  className="min-h-[44px] px-5 rounded-xl bg-[#0D9488] hover:bg-[#0F766E] text-white text-xs font-bold"
                >
                  Guardar y conectar
                </button>
              </div>
              {linkFeedback && (
                <p className="text-xs font-semibold text-[#0B2D52]">{linkFeedback}</p>
              )}
            </form>
          </section>
        )}

        {errorMsg && (
          <div className="mb-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs font-medium text-amber-950 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
              <span className="leading-relaxed">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setSection('settings')}
              className="min-h-[36px] px-3 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold shrink-0"
            >
              Revisar conexión
            </button>
          </div>
        )}

        {/* INICIO */}
        {section === 'home' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Tarjeta del ícono encabezando el menú del personal interno según guardia del día */}
            <section className="lg:col-span-5 bg-white border border-slate-200 rounded-3xl p-5 sm:p-6 flex flex-col items-center text-center shadow-sm">
              <div className="w-full flex items-center justify-end text-xs text-slate-500 mb-2">
                <span className="tabular-nums font-medium">
                  {config.badgeMode === 'doctor' ? 'Mis pacientes' : `Total ${config.unitCode}`}
                </span>
              </div>

              <div className="bg-slate-100 rounded-3xl p-5 w-full flex flex-col items-center justify-center border border-slate-200/80">
                <button
                  type="button"
                  onClick={() => setStaffMenuOpen((prev) => !prev)}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-expanded={staffMenuOpen}
                  aria-label="Abrir menú de personal de guardia del día"
                  className="no-img-callout relative rounded-[26px] focus:outline-none focus:ring-4 focus:ring-[#0D9488]/30 active:scale-[0.98] transition-transform"
                >
                  <img
                    src={iconPreviewUrl}
                    alt="HCE"
                    draggable={false}
                    onContextMenu={(e) => e.preventDefault()}
                    className="w-28 h-28 sm:w-32 sm:h-32 rounded-[26px] shadow-xl object-cover pointer-events-none select-none no-img-callout"
                  />
                </button>
                <span className="mt-3 text-sm font-display font-bold text-slate-900">HCE</span>
                <button
                  type="button"
                  onClick={() => setStaffMenuOpen((prev) => !prev)}
                  className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-[#0B2D52] hover:text-[#0D9488]"
                >
                  <span>Personal de guardia hoy ({dutyStaffList.length})</span>
                  {staffMenuOpen ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </button>

                {/* Menú del personal interno según esquema de guardia del día actual */}
                {staffMenuOpen && (
                  <div className="mt-4 w-full text-left border-t border-slate-200 pt-3 space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                      <span>Guardia de hoy · {config.unitCode}</span>
                      <span>Toca para mensaje directo</span>
                    </div>

                    {dutyStaffList.length > 0 ? (
                      <ul className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
                        {dutyStaffList.map((member) => {
                          const selected = selectedStaffForDm?.id === member.id;
                          return (
                            <li key={member.id}>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedStaffForDm(selected ? null : member);
                                  setDmFeedback('');
                                }}
                                className={`w-full min-h-[48px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2 ${
                                  selected
                                    ? 'bg-[#0B2D52] border-[#0B2D52] text-white'
                                    : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-900'
                                }`}
                              >
                                <div className="min-w-0 flex items-center gap-2">
                                  <StatusDot
                                    status={member.onlineStatus || 'offline'}
                                    className="w-2.5 h-2.5"
                                  />
                                  <div className="min-w-0">
                                    <div className="text-xs font-bold truncate">{member.name}</div>
                                    <div
                                      className={`text-[11px] truncate flex items-center gap-1.5 ${
                                        selected ? 'text-sky-200' : 'text-slate-500'
                                      }`}
                                    >
                                      <span>{member.role}</span>
                                      <span>·</span>
                                      <Clock className="w-3 h-3 shrink-0" />
                                      <span>{member.timeRange}</span>
                                    </div>
                                  </div>
                                </div>
                                <span
                                  className={`text-[10px] font-bold shrink-0 px-2 py-0.5 rounded-md ${
                                    selected
                                      ? 'bg-[#0D9488] text-white'
                                      : member.isOnDutyToday
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {member.onlineStatus === 'online'
                                    ? 'Online'
                                    : member.isOnDutyToday
                                    ? 'Guardia'
                                    : 'Interno'}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <div className="rounded-xl bg-white border border-slate-200 p-3 text-xs text-slate-500 text-center">
                        Sin personal registrado en la guardia de hoy.
                      </div>
                    )}

                    {/* Compositor de mensaje directo (texto, voz, llamada, WhatsApp) */}
                    {selectedStaffForDm && (() => {
                      const telHref = buildTelHref(selectedStaffForDm.phone || '');
                      const waHref = buildWhatsAppHref(
                        selectedStaffForDm.phone || '',
                        `Hola ${selectedStaffForDm.name}, te contacto desde HCE ${config.unitCode}.`
                      );
                      return (
                        <form
                          onSubmit={handleSendDirectToDutyStaff}
                          className="mt-2 rounded-2xl bg-white border border-[#0D9488] p-3 space-y-2.5 shadow-sm"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#0B2D52] truncate flex items-center gap-1.5">
                              <StatusDot
                                status={selectedStaffForDm.onlineStatus || 'offline'}
                                className="w-2.5 h-2.5"
                              />
                              <span className="truncate">{selectedStaffForDm.name}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setSelectedStaffForDm(null)}
                              className="text-[11px] font-semibold text-slate-400 hover:text-slate-700"
                            >
                              Cerrar
                            </button>
                          </div>

                          {(telHref || waHref) && (
                            <div className="grid grid-cols-2 gap-2">
                              {telHref && (
                                <a
                                  href={telHref}
                                  className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0B2D52] text-[11px] font-bold flex items-center justify-center gap-1.5"
                                >
                                  <Phone className="w-3.5 h-3.5" />
                                  <span>Llamar</span>
                                </a>
                              )}
                              {waHref && (
                                <a
                                  href={waHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-[38px] px-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-bold flex items-center justify-center gap-1.5"
                                >
                                  <WhatsAppLogoSvg className="w-4 h-4" />
                                  <span>WhatsApp</span>
                                </a>
                              )}
                            </div>
                          )}

                          <textarea
                            rows={2}
                            maxLength={600}
                            value={dmDraft}
                            onChange={(e) => {
                              setDmDraft(e.target.value);
                              notifyTypingActivity(e.target.value);
                            }}
                            placeholder={`Escribe para ${selectedStaffForDm.name}...`}
                            className="w-full rounded-xl border border-slate-300 bg-slate-50 p-2.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                          />

                          {isRecordingVoice && voiceRecTarget === 'dm' && (
                            <div className="flex items-center justify-between gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs">
                              <span className="font-bold text-red-700 tabular-nums">
                                Grabando {formatVoiceDuration(voiceElapsedSec)} / {formatVoiceDuration(VOICE_MAX_SECONDS)}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={stopVoiceRecording}
                                  className="min-h-[32px] px-2.5 rounded-lg bg-[#DC2626] text-white font-bold flex items-center gap-1"
                                >
                                  <Square className="w-3 h-3" />
                                  <span>Listo</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={cancelVoiceRecording}
                                  aria-label="Cancelar grabación"
                                  className="min-h-[32px] w-[32px] rounded-lg bg-white border border-red-200 text-red-700 flex items-center justify-center"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )}

                          {voiceDraftUrl && voiceRecTarget === 'dm' && (
                            <div className="rounded-xl bg-slate-50 border border-slate-200 p-2 space-y-2">
                              <audio controls src={voiceDraftUrl} className="w-full h-9" />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={dmSending}
                                  onClick={() => handleSendVoiceMessage('dm')}
                                  className="flex-1 min-h-[36px] rounded-lg bg-[#0D9488] text-white text-[11px] font-bold"
                                >
                                  Enviar voz ({formatVoiceDuration(voiceDraftDuration)})
                                </button>
                                <button
                                  type="button"
                                  onClick={cancelVoiceRecording}
                                  className="min-h-[36px] px-2.5 rounded-lg bg-white border border-slate-200 text-slate-600 text-[11px] font-semibold"
                                >
                                  Descartar
                                </button>
                              </div>
                            </div>
                          )}

                          {voiceError && voiceRecTarget === 'dm' && (
                            <p className="text-[11px] font-semibold text-red-700">{voiceError}</p>
                          )}

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              aria-pressed={dmPriority === 'urgent'}
                              onClick={() =>
                                setDmPriority((prev) => (prev === 'normal' ? 'urgent' : 'normal'))
                              }
                              className={`min-h-[38px] px-2.5 rounded-xl text-[11px] font-bold border flex items-center gap-1 transition-colors ${
                                dmPriority === 'urgent'
                                  ? 'bg-[#DC2626] text-white border-[#DC2626]'
                                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Urgente</span>
                            </button>
                            <button
                              type="button"
                              disabled={isRecordingVoice}
                              onClick={() => startVoiceRecording('dm')}
                              className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0B2D52] border border-slate-200 text-[11px] font-bold flex items-center gap-1"
                            >
                              <Mic className="w-3.5 h-3.5" />
                              <span>Voz</span>
                            </button>
                            <button
                              type="submit"
                              disabled={dmSending || !dmDraft.trim()}
                              className="flex-1 min-h-[38px] px-3 rounded-xl bg-[#0D9488] hover:bg-[#0F766E] disabled:opacity-60 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>{dmSending ? 'Enviando...' : 'Enviar'}</span>
                            </button>
                          </div>
                          {dmFeedback && (
                            <p className="text-[11px] font-semibold text-[#0D9488]">{dmFeedback}</p>
                          )}
                        </form>
                      );
                    })()}
                  </div>
                )}
              </div>

              <div className="w-full mt-5 space-y-2.5">
                <PWAInstallButton unitCode={config.unitCode} />
                <a
                  href={TARGET_EXEC_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[44px] w-full px-4 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-semibold flex items-center justify-center gap-2"
                >
                  <span>Abrir portal</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              <p className="mt-4 text-[11px] text-slate-500 leading-relaxed text-left w-full">
                {badgeApiSupported
                  ? 'Tu dispositivo admite el indicador rojo nativo sobre el ícono instalado.'
                  : 'El punto o círculo rojo aparece en el ícono cuando hay pacientes activos, alertas o mensajes nuevos.'}
              </p>
            </section>

            {/* Resumen clínico y lista de pacientes sin duplicados */}
            <div className="lg:col-span-7 space-y-5">
              {summary && summary.pendingApprovalsCount > 0 && (
                <button
                  type="button"
                  onClick={() => setSection('approvals')}
                  className="w-full text-left rounded-2xl bg-red-50 border border-red-200 p-4 flex items-center justify-between gap-3 hover:bg-red-100/70 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-[#DC2626] text-white flex items-center justify-center shrink-0">
                      <ShieldAlert className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-red-950">
                        {summary.pendingApprovalsCount === 1
                          ? '1 solicitud de escritorio pendiente'
                          : `${summary.pendingApprovalsCount} solicitudes de escritorio pendientes`}
                      </div>
                      <div className="text-xs text-red-800 truncate">
                        Toca para aprobar o bloquear el acceso a tu sesión
                      </div>
                    </div>
                  </div>
                  <span className="text-xs font-bold text-red-700 shrink-0">Revisar →</span>
                </button>
              )}

              <div className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Contador de la unidad
                  </h2>
                  <span className="text-xs text-slate-500 truncate max-w-[200px]">
                    {displayedTrueName || config.userEmail || 'Sin vincular'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 mb-4">
                  <button
                    type="button"
                    onClick={() => saveConfig({ badgeMode: 'total' })}
                    className={`min-h-[76px] p-3.5 rounded-2xl border text-left transition-colors ${
                      config.badgeMode === 'total'
                        ? 'bg-[#0B2D52] border-[#0B2D52] text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <Users className="w-4 h-4 opacity-80" />
                      <span className="text-2xl font-display font-extrabold tabular-nums">
                        {loading ? '—' : summary?.totalPatients ?? 0}
                      </span>
                    </div>
                    <div className="text-xs font-semibold mt-1.5">Total en {config.unitCode}</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => saveConfig({ badgeMode: 'doctor' })}
                    className={`min-h-[76px] p-3.5 rounded-2xl border text-left transition-colors ${
                      config.badgeMode === 'doctor'
                        ? 'bg-[#0D9488] border-[#0D9488] text-white'
                        : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <UserCheck className="w-4 h-4 opacity-80" />
                      <span className="text-2xl font-display font-extrabold tabular-nums">
                        {loading ? '—' : summary?.doctorPatients ?? 0}
                      </span>
                    </div>
                    <div className="text-xs font-semibold mt-1.5">Mis pacientes</div>
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-3 border-t border-slate-100 pt-3 text-center">
                  <div>
                    <div className="text-lg font-display font-bold text-red-700 tabular-nums">
                      {summary?.criticalCount ?? 0}
                    </div>
                    <div className="text-[11px] text-slate-500">Críticos</div>
                  </div>
                  <div>
                    <div className="text-lg font-display font-bold text-[#0B2D52] tabular-nums">
                      {summary?.ventilatedCount ?? 0}
                    </div>
                    <div className="text-[11px] text-slate-500">Ventilados</div>
                  </div>
                  <div>
                    <div className="text-lg font-display font-bold text-[#0D9488] tabular-nums">
                      {msgAlertCount}
                    </div>
                    <div className="text-[11px] text-slate-500">Mensajes nuevos</div>
                  </div>
                </div>
              </div>

              {/* Pacientes ingresados en la unidad (sincronizado 1:1 con Icu_Beds del portal) */}
              <div className="bg-white border border-slate-200 rounded-3xl overflow-hidden shadow-sm">
                <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                  <h3 className="font-display text-sm font-bold text-slate-900">
                    {config.badgeMode === 'doctor'
                      ? 'Pacientes asignados como tratante'
                      : `Pacientes ingresados en ${config.unitCode}`}
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {summary?.patientsPreview.length ?? 0}
                  </span>
                </div>
                {summary && summary.patientsPreview.length > 0 ? (
                  <ul className="divide-y divide-slate-100">
                    {summary.patientsPreview.map((p) => {
                      const condColor =
                        p.severity === 'Crítico'
                          ? 'text-red-700 bg-red-50 border-red-200'
                          : p.severity === 'Vigilancia'
                          ? 'text-amber-700 bg-amber-50 border-amber-200'
                          : 'text-emerald-700 bg-emerald-50 border-emerald-200';
                      const vigilanciaLabel = p.careLevel
                        ? `${p.careLevel}${p.ventilated ? ' · Ventilado' : ' · Espontáneo'}`
                        : p.ventilated
                        ? 'Vigilancia estrecha · Ventilado (VM)'
                        : 'Vigilancia clínica · Sin VM';
                      return (
                        <li
                          key={p.id}
                          className="px-5 py-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-xs font-mono font-bold text-[#0B2D52] shrink-0">
                                {p.bedCode}
                              </span>
                              <span className="text-sm font-bold text-slate-900 break-words">
                                {p.fullName}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                              <span className="text-slate-600">{vigilanciaLabel}</span>
                              <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${condColor}`}>
                                {p.severity}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => openTelemetryViewerForPatient(p)}
                              title={`Ver telemetría EKG de ${p.bedCode}`}
                              aria-label={`Ver telemetría de ${p.fullName} (${p.bedCode})`}
                              className="min-h-[40px] min-w-[40px] rounded-xl bg-teal-50 hover:bg-teal-100 border border-teal-200 text-[#0F766E] flex items-center justify-center"
                            >
                              <Activity className="w-4 h-4" strokeWidth={2.2} />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActiveChatId(p.id);
                                setSection('messages');
                              }}
                              title={`Mensaje interno al chat de ${p.fullName}`}
                              aria-label={`Abrir chat de ${p.fullName}`}
                              className="min-h-[40px] min-w-[40px] rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0B2D52] flex items-center justify-center"
                            >
                              <MessageSquare className="w-4 h-4" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="p-6 text-center text-xs text-slate-500">
                    {config.badgeMode === 'doctor'
                      ? 'No tienes pacientes asignados con este perfil en la unidad seleccionada.'
                      : 'Sin pacientes activos registrados en esta unidad.'}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ACCESOS DE ESCRITORIO (Sin sección de prueba/simulación) */}
        {section === 'approvals' && (
          <div className="max-w-3xl mx-auto space-y-4">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                Autenticación de computadoras de escritorio
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Aprueba o bloquea sesiones abiertas dentro o fuera de la red hospitalaria para
                evitar exposición de datos clínicos.
              </p>
            </div>

            {summary && summary.pendingApprovals.length > 0 ? (
              <div className="space-y-4">
                {summary.pendingApprovals.map((item) => {
                  const feedback = approvalFeedback[item.challengeId];
                  const busy = respondingId === item.challengeId;
                  const isExternal = item.networkLabel.toLowerCase().includes('externa');
                  return (
                    <article
                      key={item.challengeId}
                      className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm space-y-4"
                    >
                      <div className="flex items-start gap-3">
                        <div className="w-11 h-11 rounded-2xl bg-slate-100 text-[#0B2D52] flex items-center justify-center shrink-0">
                          <Laptop className="w-5 h-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="text-sm font-bold text-slate-900">
                            {item.deviceInfo}
                          </h3>
                          <p className="text-xs text-slate-600 mt-0.5 truncate">
                            {item.userEmail}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs">
                            <span
                              className={`font-semibold ${
                                isExternal ? 'text-amber-700' : 'text-emerald-700'
                              }`}
                            >
                              {item.networkLabel}
                            </span>
                            <span className="text-slate-400">•</span>
                            <span className="text-slate-500 tabular-nums">
                              Expira en {item.remainingSec} s
                            </span>
                          </div>
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor={`code-${item.challengeId}`}
                          className="block text-xs font-semibold text-slate-700 mb-1.5"
                        >
                          Código de 6 dígitos mostrado en el escritorio
                        </label>
                        <input
                          id={`code-${item.challengeId}`}
                          type="text"
                          inputMode="numeric"
                          maxLength={7}
                          placeholder="000000"
                          value={codeInputs[item.challengeId] || ''}
                          onChange={(e) => {
                            const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                            setCodeInputs((prev) => ({
                              ...prev,
                              [item.challengeId]: digits,
                            }));
                          }}
                          className="w-full min-h-[48px] px-4 rounded-xl border border-slate-300 bg-slate-50 font-mono text-lg font-bold tracking-[0.25em] text-center text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDecision(item.challengeId, 'approve')}
                          className="min-h-[48px] rounded-xl bg-[#0D9488] hover:bg-[#0F766E] disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Sí, soy yo</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDecision(item.challengeId, 'deny')}
                          className="min-h-[48px] rounded-xl bg-red-50 hover:bg-red-100 disabled:opacity-60 text-red-700 border border-red-200 text-sm font-bold flex items-center justify-center gap-2"
                        >
                          <XCircle className="w-4 h-4" />
                          <span>No fui yo</span>
                        </button>
                      </div>

                      {feedback && (
                        <div
                          className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold ${
                            feedback.ok
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              : 'bg-red-50 text-red-800 border border-red-200'
                          }`}
                        >
                          {feedback.text}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-3xl p-8 text-center space-y-2 shadow-sm">
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto">
                  <ShieldCheck className="w-6 h-6" />
                </div>
                <h3 className="font-display text-sm font-bold text-slate-900">
                  Sin solicitudes pendientes
                </h3>
                <p className="text-xs text-slate-500 max-w-sm mx-auto">
                  Cuando una computadora de escritorio intente reabrir tu sesión después de un
                  cierre por inactividad, aparecerá aquí para que la autorices.
                </p>
              </div>
            )}
          </div>
        )}

        {/* MENSAJERÍA CLÍNICA: TEXTO, VOZ (5 MIN), LLAMADA, WHATSAPP Y SINCRONÍA MÓVIL↔WEB */}
        {section === 'messages' && (
          <div className="space-y-4">
            {/* Barra de presencia automatizada (En línea / Escribiendo / Desconectado) + selección manual solo Ocupado / No molestar */}
            <div className="bg-white border border-slate-200 rounded-2xl px-4 py-2.5 shadow-sm flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <div className="flex items-center gap-2 mr-1">
                  <StatusDot status={presenceStatus} className="w-3 h-3" />
                  <span className="text-xs font-bold text-slate-800">
                    {PRESENCE_META[presenceStatus].label}
                  </span>
                </div>
                <button
                  type="button"
                  aria-pressed={manualPresence === 'busy'}
                  onClick={() => handleToggleManualPresence('busy')}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    manualPresence === 'busy'
                      ? 'bg-[#F59E0B] border-[#D97706] text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-current" />
                  <span>Ocupado</span>
                </button>
                <button
                  type="button"
                  aria-pressed={manualPresence === 'dnd'}
                  onClick={() => handleToggleManualPresence('dnd')}
                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                    manualPresence === 'dnd'
                      ? 'bg-[#DC2626] border-[#B91C1C] text-white'
                      : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-current" />
                  <span>No molestar</span>
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleSoundMuted}
                  className={`min-h-[34px] px-3 rounded-lg border text-xs font-bold flex items-center gap-1.5 ${
                    soundMuted
                      ? 'bg-slate-100 border-slate-200 text-slate-500'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  }`}
                >
                  {soundMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  <span>{soundMuted ? 'Tonos silenciados' : 'Tonos activos'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-8 space-y-4">
                {/* Alertas activas */}
                {summary && summary.alerts.length > 0 && (
                  <div className="space-y-2.5">
                    <h2 className="font-display text-sm font-bold text-slate-900">
                      Alertas clínicas de {config.unitCode}
                    </h2>
                    {summary.alerts.map((alert) => (
                      <div
                        key={alert.id}
                        className={`rounded-2xl border p-4 flex items-start justify-between gap-3 ${
                          alert.status === 'active'
                            ? 'bg-red-50 border-red-200'
                            : 'bg-white border-slate-200 opacity-70'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-red-900">
                            {alert.bedCode} · {alert.alertType}
                          </div>
                          <p className="text-sm text-slate-800 mt-1">{alert.message}</p>
                          <div className="text-[11px] text-slate-500 mt-1">
                            {formatRelativeTime(alert.createdAt)}
                          </div>
                        </div>
                        {alert.status === 'active' ? (
                          <button
                            type="button"
                            onClick={() => handleAck('alert', alert.id)}
                            className="min-h-[44px] px-3 rounded-xl bg-white border border-red-200 text-red-800 text-xs font-bold shrink-0"
                          >
                            Enterado
                          </button>
                        ) : (
                          <span className="text-xs font-semibold text-emerald-700 shrink-0 pt-2">
                            Atendida
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Selector de salas: General + 1 chat único por cama ocupada + Directos */}
                <div className="bg-white border border-slate-200 rounded-3xl p-4 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-display text-sm font-bold text-slate-900">
                        Canales clínicos ({config.unitCode})
                      </h2>
                      <div className="text-[11px] text-slate-500">
                        1 chat por cama ocupada · {unreadMessagesCount > 0 ? `${unreadMessagesCount} mensaje(s) nuevo(s)` : 'Sin mensajes nuevos'}
                      </div>
                    </div>
                    {unreadAllIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void persistAckMessages(unreadAllIds)}
                        className="min-h-[34px] px-3 rounded-xl bg-teal-50 hover:bg-teal-100 border border-teal-200 text-[#0D9488] text-xs font-bold flex items-center gap-1 shrink-0"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Marcar leídos</span>
                      </button>
                    )}
                  </div>
                  <div className="flex flex-col gap-2 w-full">
                    {chatChannels.map((ch) => {
                      const isSelected = ch.id === activeChatId;
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => {
                            setActiveChatId(ch.id);
                            setMsgFeedback('');
                          }}
                          className={`w-full min-h-[48px] px-3.5 py-2 rounded-2xl border text-left transition-colors flex items-center justify-between gap-2 ${
                            isSelected
                              ? 'bg-[#0B2D52] border-[#0B2D52] text-white'
                              : 'bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            {ch.kind === 'dm' && (
                              <StatusDot status={ch.onlineStatus || 'offline'} className="w-2.5 h-2.5" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold leading-tight truncate">
                                {ch.kind === 'patient'
                                  ? `${ch.subtitle} · ${ch.title}`
                                  : ch.kind === 'dm'
                                  ? `Directo · ${ch.title}`
                                  : ch.title}
                              </div>
                              <div
                                className={`text-[10px] leading-tight truncate mt-0.5 ${
                                  isSelected ? 'text-sky-200' : 'text-slate-500'
                                }`}
                              >
                                {ch.kind === 'patient'
                                  ? 'Chat clínico del paciente'
                                  : ch.subtitle}
                              </div>
                            </div>
                          </div>
                          {ch.count > 0 && (
                            <span
                              className="min-w-[22px] h-[22px] px-1.5 rounded-full bg-[#DC2626] text-white text-[10px] font-bold flex items-center justify-center tabular-nums shrink-0"
                            >
                              {ch.count > 99 ? '99+' : ch.count}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Personal del equipo (ancho uniforme completo) con viñeta circular de estado e íconos sin texto para teléfono y WhatsApp */}
                  {allTeamContacts.length > 0 && (
                    <div className="border-t border-slate-100 pt-3 space-y-2">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Personal del equipo
                      </div>
                      <div className="flex flex-col gap-2 w-full">
                        {allTeamContacts.map((member) => {
                          const symId = makeDmChannelId(config.userEmail, member);
                          const memberTel = buildTelHref(member.phone || '');
                          const memberWa = buildWhatsAppHref(
                            member.phone || '',
                            `Hola ${member.name}, te escribo desde HCE ${config.unitCode}.`
                          );
                          return (
                            <div
                              key={member.id || member.email || member.name}
                              className="w-full min-h-[46px] flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedStaffForDm(member);
                                  setActiveChatId(symId);
                                  setMsgFeedback('');
                                }}
                                className="flex items-center gap-2 text-left text-xs font-semibold text-slate-800 hover:text-[#0B2D52] min-w-0 flex-1"
                              >
                                <StatusDot
                                  status={member.onlineStatus || 'offline'}
                                  className="w-2.5 h-2.5"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-bold">{member.name}</div>
                                  <div className="truncate text-[10px] font-normal text-slate-500">
                                    {member.role}{member.isOnDutyToday ? ' · Guardia hoy' : ''}
                                  </div>
                                </div>
                              </button>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {memberTel && (
                                  <a
                                    href={memberTel}
                                    title={`Llamar a ${member.name}`}
                                    aria-label={`Llamar a ${member.name}`}
                                    className="w-8 h-8 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-[#0B2D52] flex items-center justify-center"
                                  >
                                    <Phone className="w-3.5 h-3.5" />
                                  </a>
                                )}
                                {memberWa && (
                                  <a
                                    href={memberWa}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={`WhatsApp a ${member.name}`}
                                    aria-label={`WhatsApp a ${member.name}`}
                                    className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 flex items-center justify-center"
                                  >
                                    <WhatsAppLogoSvg className="w-4 h-4" />
                                  </a>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Conversación del canal seleccionado (◄ entrante / ► saliente) */}
                <div className="bg-white border border-slate-200 rounded-3xl overflow-hidden shadow-sm">
                  <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
                    <div className="min-w-0 flex items-center gap-2.5">
                      {activeChatObj.kind === 'dm' && (
                        <StatusDot
                          status={activeChatObj.onlineStatus || 'offline'}
                          className="w-3 h-3"
                        />
                      )}
                      <div className="min-w-0">
                        <h2 className="font-display text-sm font-bold text-slate-900 truncate">
                          {activeChatObj.kind === 'patient'
                            ? `${activeChatObj.subtitle} · ${activeChatObj.title}`
                            : activeChatObj.title}
                        </h2>
                        <div className="text-[11px] text-slate-500">
                          {activeChatObj.kind === 'patient'
                            ? 'Historial clínico de este paciente mientras permanece en la unidad'
                            : activeChatObj.kind === 'dm'
                            ? PRESENCE_META[activeChatObj.onlineStatus || 'offline'].label
                            : activeChatObj.subtitle}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {activeChatObj.phone && (
                        <>
                          <a
                            href={buildTelHref(activeChatObj.phone)}
                            className="min-h-[36px] px-3 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-[#0B2D52] text-xs font-bold flex items-center gap-1.5"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            <span>Llamar</span>
                          </a>
                          <a
                            href={buildWhatsAppHref(
                              activeChatObj.phone,
                              `Hola, te contacto sobre ${activeChatObj.title} (HCE ${config.unitCode}).`
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[36px] px-3 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center gap-1.5"
                          >
                            <WhatsAppLogoSvg className="w-4 h-4" />
                            <span>WhatsApp</span>
                          </a>
                        </>
                      )}
                      <span className="text-xs text-slate-500 tabular-nums">
                        {visibleChannelMessages.length} msg
                      </span>
                    </div>
                  </div>
                  {visibleChannelMessages.length > 0 ? (
                    <ul className="divide-y divide-slate-100">
                      {visibleChannelMessages.map((m) => {
                        const outgoing = isOwnMessage(m, config.userEmail, displayedTrueName);
                        const isVoice = m.messageType === 'voice' && Boolean(m.audioUrl);
                        return (
                          <li
                            key={m.id}
                            className={`p-4 sm:px-5 space-y-2 border-l-4 ${
                              outgoing
                                ? 'border-l-[#DC2626] bg-rose-50/35'
                                : 'border-l-[#1D4ED8] bg-sky-50/40'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span
                                  className={`text-[11px] font-bold tracking-tight ${
                                    outgoing ? 'text-[#DC2626]' : 'text-[#1D4ED8]'
                                  }`}
                                >
                                  {outgoing ? '► Saliente' : '◄ Entrante'}
                                </span>
                                {!outgoing && (
                                  <StatusDot status="online" className="w-2 h-2" />
                                )}
                                <span className="text-xs font-bold text-slate-900">
                                  {m.senderName}
                                </span>
                                <span className="text-[11px] text-slate-500 tabular-nums">
                                  {formatRelativeTime(m.createdAt)}
                                </span>
                                {m.priority === 'urgent' && (
                                  <span className="text-[11px] font-bold text-red-700">
                                    · Urgente
                                  </span>
                                )}
                              </div>
                              {!m.isRead && !outgoing && !readMessageIds.has(m.id) && (
                                <button
                                  type="button"
                                  onClick={() => handleAck('message', m.id)}
                                  className="min-h-[32px] px-2.5 rounded-lg text-xs font-semibold text-[#0D9488] hover:bg-teal-50 flex items-center gap-1 shrink-0"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Leído</span>
                                </button>
                              )}
                            </div>
                            {isVoice ? (() => {
                              const rawUrl = String(m.audioUrl || '');
                              const isChunk = rawUrl.startsWith('voice_chunk:');
                              const playableUrl = isChunk ? loadedVoiceChunks[rawUrl] || '' : rawUrl;
                              return (
                                <div className="space-y-1.5 max-w-sm">
                                  <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                                    <Mic className="w-3.5 h-3.5 text-[#0D9488]" />
                                    <span>
                                      Nota de voz ({formatVoiceDuration(m.durationSec || 0)})
                                    </span>
                                  </div>
                                  {playableUrl ? (
                                    <audio controls src={playableUrl} className="w-full h-9" />
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={loadingVoiceChunkId === rawUrl}
                                      onClick={() => handleLoadVoiceChunk(rawUrl)}
                                      className="min-h-[36px] px-3 rounded-lg bg-white border border-slate-300 text-xs font-bold text-[#0B2D52] hover:bg-slate-50"
                                    >
                                      {loadingVoiceChunkId === rawUrl ? 'Cargando audio...' : 'Reproducir nota de voz'}
                                    </button>
                                  )}
                                </div>
                              );
                            })() : (
                              <p className="text-sm text-slate-800 leading-relaxed">{m.body}</p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="p-6 text-center text-xs text-slate-500">
                      Sin mensajes registrados aún en este chat.
                    </div>
                  )}
                </div>
              </div>

              {/* Enviar mensaje de texto o voz al canal seleccionado */}
              <form
                onSubmit={handleSendMessage}
                className="lg:col-span-4 bg-white border border-slate-200 rounded-3xl p-5 shadow-sm space-y-3 h-fit"
              >
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900">
                    Escribir en:{' '}
                    {activeChatObj.kind === 'patient'
                      ? `${activeChatObj.subtitle} · ${activeChatObj.title}`
                      : activeChatObj.title}
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {activeChatObj.kind === 'patient'
                      ? 'Se guarda vinculado al ingreso del paciente.'
                      : 'Sincronizado en tiempo real con el visor web.'}
                  </p>
                </div>
                <textarea
                  rows={4}
                  maxLength={600}
                  value={draftMsg}
                  onChange={(e) => {
                    setDraftMsg(e.target.value);
                    notifyTypingActivity(e.target.value);
                  }}
                  placeholder="Escribe una novedad clínica o indicación breve..."
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#0D9488]"
                />

                {/* Grabadora de nota de voz (hasta 5 min) */}
                {isRecordingVoice && voiceRecTarget === 'channel' ? (
                  <div className="rounded-xl bg-red-50 border border-red-200 p-3 flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-red-700 tabular-nums">
                      Grabando {formatVoiceDuration(voiceElapsedSec)} / {formatVoiceDuration(VOICE_MAX_SECONDS)}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={stopVoiceRecording}
                        className="min-h-[36px] px-3 rounded-lg bg-[#DC2626] text-white text-xs font-bold flex items-center gap-1"
                      >
                        <Square className="w-3 h-3" />
                        <span>Detener</span>
                      </button>
                      <button
                        type="button"
                        onClick={cancelVoiceRecording}
                        aria-label="Cancelar grabación"
                        className="min-h-[36px] w-[36px] rounded-lg bg-white border border-red-200 text-red-700 flex items-center justify-center"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ) : voiceDraftUrl && voiceRecTarget === 'channel' ? (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-2">
                    <audio controls src={voiceDraftUrl} className="w-full h-9" />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={sendingMsg}
                        onClick={() => handleSendVoiceMessage('channel')}
                        className="flex-1 min-h-[40px] rounded-lg bg-[#0D9488] hover:bg-[#0F766E] text-white text-xs font-bold flex items-center justify-center gap-1.5"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Enviar voz ({formatVoiceDuration(voiceDraftDuration)})</span>
                      </button>
                      <button
                        type="button"
                        onClick={cancelVoiceRecording}
                        className="min-h-[40px] px-3 rounded-lg bg-white border border-slate-200 text-slate-600 text-xs font-semibold"
                      >
                        Borrar
                      </button>
                    </div>
                  </div>
                ) : null}

                {voiceError && voiceRecTarget === 'channel' && (
                  <p className="text-xs font-semibold text-red-700">{voiceError}</p>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-pressed={draftPriority === 'urgent'}
                    onClick={() =>
                      setDraftPriority((prev) => (prev === 'normal' ? 'urgent' : 'normal'))
                    }
                    className={`min-h-[44px] rounded-xl text-xs font-bold border flex items-center justify-center gap-1.5 transition-colors ${
                      draftPriority === 'urgent'
                        ? 'bg-[#DC2626] text-white border-[#DC2626]'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <AlertTriangle className="w-4 h-4" />
                    <span>Urgente</span>
                  </button>
                  <button
                    type="button"
                    disabled={isRecordingVoice}
                    onClick={() => startVoiceRecording('channel')}
                    className="min-h-[44px] rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-200 text-[#0B2D52] text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <Mic className="w-4 h-4" />
                    <span>Voz</span>
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={sendingMsg || !draftMsg.trim()}
                  className="min-h-[48px] w-full rounded-xl bg-[#0D9488] hover:bg-[#0F766E] disabled:opacity-60 text-white text-sm font-bold flex items-center justify-center gap-2"
                >
                  <Send className="w-4 h-4" />
                  <span>{sendingMsg ? 'Enviando...' : 'Enviar'}</span>
                </button>
                {msgFeedback && (
                  <p className="text-xs font-medium text-slate-600">{msgFeedback}</p>
                )}
              </form>
            </div>
          </div>
        )}

        {/* AJUSTES (Solo perfil del médico autorizado + arranque automático + notificaciones + puente) */}
        {section === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 space-y-5">
              {/* Perfil del médico autorizado (sin presets externos, sin config de unidad) */}
              <section className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm space-y-4">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Perfil del médico autorizado
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sincronizado automáticamente con tu cuenta autorizada en el portal. La unidad y
                    su logotipo solo los configura el administrador desde el portal web.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Correo electrónico autorizado
                    </label>
                    <input
                      type="email"
                      value={config.userEmail}
                      placeholder="tu.correo@gmail.com"
                      onChange={(e) => {
                        const val = e.target.value.trim().toLowerCase();
                        setLinkEmailDraft(val);
                        saveConfig({ userEmail: val, userName: '' });
                      }}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-slate-50 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Nombre completo del médico
                    </label>
                    <input
                      type="text"
                      value={displayedTrueName}
                      placeholder="Nombre verdadero del profesional"
                      onChange={(e) => saveConfig({ userName: e.target.value })}
                      className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-slate-50 text-sm"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-slate-100 pt-3 gap-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900">
                      Mostrar indicador rojo en el ícono
                    </div>
                    <div className="text-xs text-slate-500">
                      Muestra el punto rojo o número cuando hay pacientes activos, alertas o mensajes
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.showBadge}
                    onClick={() => saveConfig({ showBadge: !config.showBadge })}
                    className={`min-h-[32px] w-12 rounded-full p-0.5 transition-colors shrink-0 ${
                      config.showBadge ? 'bg-[#DC2626]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`block w-7 h-7 rounded-full bg-white shadow transition-transform ${
                        config.showBadge ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </section>

              {/* Arranque automático al iniciar el teléfono */}
              <section className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[#0B2D52]/10 text-[#0B2D52] flex items-center justify-center shrink-0">
                      <Power className="w-4 h-4" />
                    </div>
                    <div>
                      <h2 className="font-display text-base font-bold text-slate-900">
                        Arranque automático al iniciar el teléfono
                      </h2>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Mantiene la sincronización periódica en segundo plano y alertas activas al
                        encender el equipo.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.autoLaunchOnBoot}
                    onClick={handleToggleAutoLaunch}
                    className={`min-h-[32px] w-12 rounded-full p-0.5 transition-colors shrink-0 ${
                      config.autoLaunchOnBoot ? 'bg-[#0D9488]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`block w-7 h-7 rounded-full bg-white shadow transition-transform ${
                        config.autoLaunchOnBoot ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {bootSyncStatus && (
                  <p className="text-xs font-semibold text-[#0B2D52]">{bootSyncStatus}</p>
                )}

                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 text-xs text-slate-700 space-y-1.5 leading-relaxed">
                  <div>
                    <strong>Android:</strong> Ve a <em>Ajustes → Aplicaciones → HCE (o Chrome)</em>{' '}
                    y habilita <strong>Batería: Sin restricciones</strong> +{' '}
                    <strong>Inicio automático / Segundo plano</strong>.
                  </div>
                  <div>
                    <strong>iPhone (iOS):</strong> Activa <em>Actualización en segundo plano</em> y
                    en la app <strong>Atajos (Shortcuts) → Automatización</strong> agrega abrir{' '}
                    <strong>HCE</strong> automáticamente.
                  </div>
                </div>
              </section>
            </div>

            <aside className="lg:col-span-5 space-y-5">
              {/* Notificaciones con permiso del teléfono y preferencias individuales por tipo */}
              <section className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm space-y-4">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#0B2D52]" />
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Alertas en este teléfono
                  </h2>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Elige qué notificaciones quieres recibir en tu equipo. Las solicitudes de
                  reactivación de acceso solo muestran popup del sistema cuando la app está
                  minimizada; si está abierta solo reproducen sonido.
                </p>
                <button
                  type="button"
                  onClick={handleRequestNotifications}
                  className="min-h-[44px] w-full rounded-xl bg-[#0B2D52] hover:bg-[#071F3A] text-white text-xs font-bold"
                >
                  {notifPerm === 'granted'
                    ? 'Permiso de notificaciones activo'
                    : notifPerm === 'denied'
                    ? 'Permiso bloqueado en el navegador'
                    : 'Activar permisos de notificación'}
                </button>

                <div className="divide-y divide-slate-100 border-t border-slate-100 pt-1">
                  {[
                    {
                      key: 'notifyOnNewPatient' as const,
                      title: 'Nuevo ingreso de paciente',
                      desc: 'Avisa en el teléfono cuando se ingresa un paciente en la unidad.',
                      enabled: config.notifyOnNewPatient !== false,
                    },
                    {
                      key: 'notifyOnMessage' as const,
                      title: 'Mensajes recibidos',
                      desc: 'Avisa al llegar mensajes nuevos o urgentes del equipo clínico.',
                      enabled: config.notifyOnMessage !== false,
                    },
                    {
                      key: 'notifyOnAuthRequest' as const,
                      title: 'Reactivación de acceso',
                      desc: 'Popup del sistema solo si la app está minimizada; sonido si está abierta.',
                      enabled: config.notifyOnAuthRequest !== false,
                    },
                  ].map((item) => (
                    <div key={item.key} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900">{item.title}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">{item.desc}</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.enabled}
                        onClick={() => updateNotifPref(item.key, !item.enabled)}
                        className={`min-h-[30px] w-11 rounded-full p-0.5 transition-colors shrink-0 ${
                          item.enabled ? 'bg-[#0D9488]' : 'bg-slate-300'
                        }`}
                      >
                        <span
                          className={`block w-6 h-6 rounded-full bg-white shadow transition-transform ${
                            item.enabled ? 'translate-x-4' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* Conexión gratuita directa a AppMovilPuente.gs /exec */}
              <section className="bg-white border border-slate-200 rounded-3xl p-5 shadow-sm space-y-3">
                <h2 className="font-display text-base font-bold text-slate-900">
                  Puente Apps Script (/exec)
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Al usar GitHub Pages, pega aquí el enlace <code>/exec</code> de{' '}
                  <strong>AppMovilPuente.gs</strong> (implementado como{' '}
                  <em>Ejecutar como: Yo</em> y <em>Cualquier usuario</em>). Si usas el enlace
                  principal de <em>Usuario que accede</em>, Google devolverá HTML y fallará la lectura.
                </p>
                <input
                  type="url"
                  value={config.gasApiUrl}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    setLinkApiDraft(val);
                    saveConfig({ gasApiUrl: val });
                  }}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full min-h-[44px] px-3 rounded-xl border border-slate-300 bg-slate-50 font-mono text-[11px]"
                />
                {config.gasApiUrl && !isStaticHost && (
                  <button
                    type="button"
                    onClick={() => {
                      setLinkApiDraft('');
                      saveConfig({ gasApiUrl: '' });
                    }}
                    className="min-h-[36px] text-xs font-semibold text-slate-600 hover:text-slate-900"
                  >
                    Usar servidor local de vista previa
                  </button>
                )}
              </section>
            </aside>
          </div>
        )}
      </main>

      {/* Modal de Telemetría Real en Vivo (reinicio limpio en cada apertura, sin datos ficticios) */}
      {telModalPatient && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Telemetría de ${telModalPatient.bedCode}`}
          className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 space-y-4 shadow-2xl border border-slate-200 max-h-[88vh] overflow-y-auto">
            <div className="sm:hidden w-10 h-1.5 bg-slate-300 rounded-full mx-auto" />
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-teal-50 border border-teal-200 text-[#0F766E] flex items-center justify-center shrink-0">
                  <Activity className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-slate-900 truncate">
                    Telemetría · {telModalPatient.bedCode}
                  </h2>
                  <p className="text-xs text-slate-600 truncate">{telModalPatient.fullName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeTelemetryViewerModal}
                className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-slate-500 hover:bg-slate-100"
              >
                Cerrar
              </button>
            </div>

            {telModalLoading ? (
              <div className="rounded-2xl bg-slate-50 border border-slate-200 p-6 text-center space-y-2">
                <RefreshCw className="w-5 h-5 text-[#0D9488] animate-spin mx-auto" />
                <p className="text-xs font-semibold text-slate-700">
                  Consultando lectura en vivo del monitor...
                </p>
              </div>
            ) : telModalData ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs px-1">
                  <span
                    className={`font-bold flex items-center gap-1.5 ${
                      telModalData.signalActive ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        telModalData.signalActive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                      }`}
                    />
                    {telModalData.signalActive ? 'Monitor en línea' : 'Sin señal activa reciente'}
                  </span>
                  {telModalData.lastTimestamp && (
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      {formatRelativeTime(telModalData.lastTimestamp)}
                    </span>
                  )}
                </div>
                {Object.keys(telModalData.params || {}).length > 0 ? (
                  <div className="grid grid-cols-2 gap-2.5">
                    {Object.entries(telModalData.params).map(([k, v]) => {
                      const meta = telModalData.paramMeta?.[k];
                      return (
                        <div
                          key={k}
                          className="rounded-2xl bg-slate-900 text-white p-3 flex flex-col justify-between"
                        >
                          <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
                            {meta?.label || k}
                          </span>
                          <div className="mt-1 flex items-baseline gap-1">
                            <span className="text-xl font-mono font-extrabold tabular-nums">
                              {String(v)}
                            </span>
                            {meta?.unit && (
                              <span className="text-[10px] text-slate-300">{meta.unit}</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-900">
                    El monitor no reporta parámetros numéricos activos en este instante.
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-950 leading-relaxed">
                {telModalError || 'Telemetría en vivo no disponible en este momento.'}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => fetchLiveTelemetryForPatient(telModalPatient)}
                className="min-h-[44px] rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0B2D52] text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${telModalLoading ? 'animate-spin' : ''}`} />
                <span>Reintentar</span>
              </button>
              <a
                href={buildFreshTelemetryUrl(
                  telModalOpenUrl || telModalPatient.telemetryBedUrl || summary?.telemetryUrl || DEFAULT_TELEMETRY_VIEWER_URL,
                  telModalPatient.bedCode
                )}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(ev) => {
                  const fresh = buildFreshTelemetryUrl(
                    telModalPatient.telemetryBedUrl || summary?.telemetryUrl || DEFAULT_TELEMETRY_VIEWER_URL,
                    telModalPatient.bedCode
                  );
                  ev.currentTarget.href = fresh;
                  setTelModalOpenUrl(fresh);
                }}
                className="min-h-[44px] rounded-xl bg-[#0D9488] hover:bg-[#0F766E] text-white text-xs font-bold flex items-center justify-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Abrir Visor Web</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Tab Bar (Mobile Only — 64px fixed) */}
      <nav
        aria-label="Navegación principal móvil"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200"
      >
        <div className="grid grid-cols-4 h-16">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSection(item.key)}
                className={`relative min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  active ? 'text-[#0B2D52]' : 'text-slate-500'
                }`}
              >
                <div className="relative">
                  <Icon className="w-[22px] h-[22px]" strokeWidth={active ? 2.4 : 1.9} />
                  {item.count > 0 ? (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                      {item.count > 99 ? '99+' : item.count}
                    </span>
                  ) : item.hasDot ? (
                    <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#DC2626] ring-2 ring-white" />
                  ) : null}
                </div>
                <span className={`text-[10px] tracking-tight ${active ? 'font-bold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
