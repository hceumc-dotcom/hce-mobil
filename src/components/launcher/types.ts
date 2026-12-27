export type BadgeCountMode = 'total' | 'doctor';

export type LauncherSection = 'home' | 'approvals' | 'messages' | 'settings';

export interface LauncherConfig {
  unitCode: string;
  unitName: string;
  badgeMode: BadgeCountMode;
  showBadge: boolean;
  userEmail: string;
  userName: string;
  logoUrl: string;
  primaryColor: string;
  accentColor: string;
  notifyOnAuthRequest: boolean;
  gasApiUrl: string;
}

export interface LauncherPatientPreview {
  id: string;
  bedCode: string;
  initials: string;
  severity: 'Crítico' | 'Vigilancia' | 'Estable';
  ventilated: boolean;
}

export interface LauncherMessage {
  id: string;
  unit: string;
  channelId: string;
  senderName: string;
  senderRole: string;
  body: string;
  priority: 'normal' | 'urgent';
  createdAt: string;
  isRead: boolean;
}

export interface LauncherAlert {
  id: string;
  unit: string;
  alertType: string;
  bedCode: string;
  message: string;
  status: 'active' | 'acknowledged';
  createdAt: string;
}

export interface PendingDesktopApproval {
  challengeId: string;
  userEmail: string;
  deviceInfo: string;
  networkLabel: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  createdAt: string;
  expiresAt: string;
  remainingSec: number;
}

export interface LauncherSummaryResponse {
  ok: boolean;
  authorized?: boolean;
  code?: string;
  error?: string;
  unit: string;
  mode: BadgeCountMode;
  email: string;
  resolvedEmail?: string;
  resolvedName?: string;
  resolvedRole?: string;
  totalPatients: number;
  doctorPatients: number;
  activeBadgeCount: number;
  criticalCount: number;
  ventilatedCount: number;
  unreadMessages: number;
  activeAlertsCount: number;
  pendingApprovalsCount: number;
  messages: LauncherMessage[];
  alerts: LauncherAlert[];
  pendingApprovals: PendingDesktopApproval[];
  patientsPreview: LauncherPatientPreview[];
  serverTime: string;
}

export const UNIT_PRESETS: Array<{ code: string; name: string }> = [
  { code: 'UTI', name: 'Unidad de Terapia Intensiva' },
  { code: 'HOS', name: 'Hospitalización General' },
  { code: 'EME', name: 'Emergencia y Triaje' },
  { code: 'NEO', name: 'Neonatología' },
  { code: 'PED', name: 'Pediatría' },
  { code: 'COR', name: 'Unidad Coronaria' },
];

export const STAFF_PRESETS: Array<{ email: string; name: string; role: string }> = [
  { email: 'hceumc@gmail.com', name: 'Jefatura Medicina Crítica HCE', role: 'admin' },
  { email: 'avargas@hce.com.ve', name: 'Dr. Alejandro Vargas', role: 'doctor' },
  { email: 'smendoza@hce.com.ve', name: 'Dra. Sofía Mendoza', role: 'doctor' },
  { email: 'rquintero@hce.com.ve', name: 'Dr. Ricardo Quintero', role: 'doctor' },
];

const BASE_ASSET =
  (typeof import.meta !== 'undefined' &&
    (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
  '/';

export const DEFAULT_LAUNCHER_CONFIG: LauncherConfig = {
  unitCode: 'UTI',
  unitName: 'Unidad de Terapia Intensiva',
  badgeMode: 'total',
  showBadge: true,
  userEmail: '',
  userName: '',
  logoUrl: `${BASE_ASSET}assets/aistudio/IMG_1890_49092bc7.jpg`,
  primaryColor: '#0B2D52',
  accentColor: '#0D9488',
  notifyOnAuthRequest: true,
  gasApiUrl: '',
};
