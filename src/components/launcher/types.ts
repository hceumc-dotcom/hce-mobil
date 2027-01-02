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
  notifyOnNewPatient: boolean;
  notifyOnMessage: boolean;
  autoLaunchOnBoot: boolean;
  gasApiUrl: string;
}

export type OnlinePresenceStatus = 'online' | 'typing' | 'busy' | 'dnd' | 'offline';

export interface LauncherPatientPreview {
  id: string;
  bedCode: string;
  fullName: string;
  initials: string;
  severity: 'Crítico' | 'Vigilancia' | 'Estable';
  ventilated: boolean;
  attendingDoctor?: string;
  doctorPhone?: string;
  companionPhone?: string;
  careLevel?: string;
  telemetryBedUrl?: string;
}

export interface DutyStaffMember {
  id: string;
  name: string;
  role: string;
  shiftLabel: string;
  timeRange: string;
  email: string;
  phone: string;
  isOnDutyToday: boolean;
  onlineStatus?: OnlinePresenceStatus;
  lastSeenAt?: string;
}

export interface LauncherMessage {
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
  isRead: boolean;
  messageType?: 'text' | 'voice';
  audioUrl?: string;
  durationSec?: number;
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
  unitName?: string;
  centerName?: string;
  logoUrl?: string;
  primaryColor?: string;
  accentColor?: string;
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
  dutyStaff?: DutyStaffMember[];
  staffContacts?: DutyStaffMember[];
  patientsPreview: LauncherPatientPreview[];
  telemetryUrl?: string;
  dutyRefreshedAt?: string;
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
  notifyOnNewPatient: true,
  notifyOnMessage: true,
  autoLaunchOnBoot: false,
  gasApiUrl: '',
};
