/**
 * Cliente reutilizable (solo lectura, exclusivo de servidor) para el servicio
 * REST-like de Google Apps Script "Central UTI Mindray".
 *
 * Seguridad:
 * - Lee UTI_REST_API_URL y UTI_REST_API_KEY exclusivamente desde variables de entorno.
 * - Envia siempre POST JSON con { api: 1, token, resource, ... } sin headers Authorization/X-API-Key.
 * - Valida que el endpoint sea HTTPS sobre dominios de Google Apps Script.
 * - Nunca expone ni imprime UTI_REST_API_KEY en logs ni en mensajes de error.
 * - Respeta un cache en memoria con TTL de 5 s por defecto (omitible con noCache: true).
 */

export type UtiMode = 'NORMAL' | 'INESTABLE';

export type UtiClinicalSection =
  | 'all'
  | 'patient'
  | 'stats'
  | 'balance'
  | 'orders'
  | 'devices'
  | 'imaging';

export type UtiAdtEventType = 'A01' | 'A08' | 'A03' | string;

export type UtiResource =
  | 'catalog'
  | 'health'
  | 'all'
  | 'beds'
  | 'bed'
  | 'vitals'
  | 'clinical'
  | 'pending_adt'
  | 'config';

export interface UtiApiSuccessEnvelope<T> {
  ok: true;
  status: 'ok';
  code: number;
  apiVersion: string;
  readOnly: true;
  serverEpoch: number;
  serverTimeIso: string;
  resource: UtiResource | string;
  cached?: boolean;
  data: T;
}

export interface UtiApiErrorEnvelope {
  ok: false;
  status: 'error';
  code: number;
  apiVersion?: string;
  readOnly?: boolean;
  error: string;
  message?: string;
  serverEpoch?: number;
  serverTimeIso?: string;
}

export type UtiApiEnvelope<T> = UtiApiSuccessEnvelope<T> | UtiApiErrorEnvelope;

export interface UtiBaseOptions {
  /** Si es true, omite tanto el cache local del cliente como el cache del backend GAS. */
  noCache?: boolean;
}

export interface UtiNetworkOption {
  /** Por privacidad, IPs/puertos/MACs se omiten por defecto. */
  includeNetwork?: boolean;
}

export interface UtiAllOptions extends UtiBaseOptions, UtiNetworkOption {
  includeTvs?: boolean;
  includeVitals?: boolean;
  includeClinical?: boolean;
  includeEcgWave?: boolean;
}

export interface UtiBedsOptions extends UtiBaseOptions, UtiNetworkOption {
  bed?: string;
  activeOnly?: boolean;
  occupiedOnly?: boolean;
  modeFilter?: UtiMode;
  includeVitals?: boolean;
  includeClinical?: boolean;
  includeEcgWave?: boolean;
  params?: string | string[];
}

export interface UtiBedOptions extends UtiBaseOptions, UtiNetworkOption {
  includeVitals?: boolean;
  includeClinical?: boolean;
  includeEcgWave?: boolean;
  params?: string | string[];
}

export interface UtiVitalsOptions extends UtiBaseOptions, UtiNetworkOption {
  bed?: string;
  activeOnly?: boolean;
  occupiedOnly?: boolean;
  modeFilter?: UtiMode;
  params?: string | string[];
  includeEcgWave?: boolean;
}

export interface UtiClinicalOptions extends UtiBaseOptions {
  bed?: string;
  section?: UtiClinicalSection;
}

export interface UtiConfigOptions extends UtiBaseOptions, UtiNetworkOption {
  includeTvs?: boolean;
}

export interface UtiPatientInfo {
  name?: string;
  mrn?: string;
  bed?: string;
  sheetName?: string;
  [key: string]: unknown;
}

export interface UtiParamMeta {
  unit?: string;
  label?: string;
  alarm?: boolean | string;
  low?: number;
  high?: number;
  timestamp?: string;
  [key: string]: unknown;
}

export interface UtiVitalsPayload {
  timestamp?: string;
  modeTag?: string;
  intervalSeconds?: number;
  nibpTimestamp?: string;
  isMonitorActive?: boolean;
  params?: Record<string, unknown>;
  paramMeta?: Record<string, UtiParamMeta>;
  ecgDiagStatus?: string;
  ecgWave?: unknown;
  [key: string]: unknown;
}

export interface UtiClinicalStats {
  netBalance?: number | string;
  diuresisKgH?: number | string;
  shiftTotals?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface UtiClinicalSnapshot {
  patientName?: string;
  mrn?: string;
  diagnosis?: string;
  stayDays?: number;
  updatedAt?: string;
  stats?: UtiClinicalStats;
  balance?: unknown;
  orders?: unknown[];
  devices?: unknown[];
  imagingStudies?: unknown[];
  [key: string]: unknown;
}

export interface UtiPendingAdtEvent {
  eventType?: UtiAdtEventType;
  patientName?: string;
  mrn?: string;
  targetBed?: string;
  raw?: string;
  timestamp?: string;
  [key: string]: unknown;
}

export interface UtiBed {
  id?: string;
  bed?: string;
  bedId?: string;
  status?: string;
  mode?: UtiMode | string;
  occupied?: boolean;
  patientInfo?: UtiPatientInfo | null;
  hasVitals?: boolean;
  lastTimestamp?: string | null;
  isMonitorActive?: boolean;
  hasClinicalSnapshot?: boolean;
  clinicalUpdatedAt?: string | null;
  pendingAdt?: UtiPendingAdtEvent | UtiPendingAdtEvent[] | null;
  lastData?: UtiVitalsPayload | null;
  clinicalSnapshot?: UtiClinicalSnapshot | null;
  [key: string]: unknown;
}

export interface UtiHealthSummary {
  totalBeds?: number;
  occupiedBeds?: number;
  unstableBeds?: number;
  bedsWithVitals?: number;
  bedsWithClinicalSnapshot?: number;
  pendingAdtCount?: number;
  [key: string]: unknown;
}

export interface UtiHealthData {
  service?: string;
  version?: string;
  serverEpoch?: number;
  cacheTtlSec?: number;
  summary?: UtiHealthSummary;
  [key: string]: unknown;
}

export interface UtiCatalogData {
  resources?: Record<string, unknown> | unknown[];
  apiVersion?: string;
  [key: string]: unknown;
}

export interface UtiConfigData {
  INTERVALO_NORMAL_MIN?: number;
  INTERVALO_INESTABLE_SEG?: number;
  shifts?: Record<string, unknown> | unknown[];
  MINDRAY_PORT?: number;
  LOCAL_TV_PORT?: number;
  tvs?: unknown[];
  [key: string]: unknown;
}

export interface UtiAllData {
  summary?: UtiHealthSummary;
  globalConfig?: UtiConfigData;
  shifts?: Record<string, unknown> | unknown[];
  beds?: UtiBed[];
  pendingAdtMap?: Record<string, UtiPendingAdtEvent | UtiPendingAdtEvent[]>;
  pendingAdtList?: UtiPendingAdtEvent[];
  clinicalSnapshots?: Record<string, UtiClinicalSnapshot>;
  clinicalMeta?: Record<string, unknown>;
  tvs?: unknown[];
  [key: string]: unknown;
}

export interface UtiBedsData {
  beds?: UtiBed[];
  count?: number;
  [key: string]: unknown;
}

export interface UtiVitalsEntry {
  bed?: string;
  bedId?: string;
  mode?: UtiMode | string;
  occupied?: boolean;
  isMonitorActive?: boolean;
  lastTimestamp?: string | null;
  lastData?: UtiVitalsPayload | null;
  [key: string]: unknown;
}

export interface UtiVitalsData {
  vitals?: UtiVitalsEntry[] | Record<string, UtiVitalsPayload>;
  beds?: UtiVitalsEntry[];
  count?: number;
  [key: string]: unknown;
}

export interface UtiClinicalData {
  snapshots?: Record<string, UtiClinicalSnapshot> | UtiClinicalSnapshot[];
  clinicalSnapshots?: Record<string, UtiClinicalSnapshot>;
  bed?: string;
  section?: UtiClinicalSection | string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface UtiPendingAdtData {
  pendingAdtList?: UtiPendingAdtEvent[];
  pendingAdtMap?: Record<string, UtiPendingAdtEvent | UtiPendingAdtEvent[]>;
  count?: number;
  [key: string]: unknown;
}

export interface UtiMindrayClientConfig {
  url?: string;
  apiKey?: string;
  /** Tiempo máximo de espera por petición en ms (por defecto 15000). */
  timeoutMs?: number;
  /** TTL del cache en memoria del cliente en ms (por defecto 5000, igual que GAS). */
  cacheTtlMs?: number;
  /** Implementación personalizada de fetch (útil para pruebas unitarias). */
  fetchImpl?: typeof fetch;
  /** Permite hosts adicionales solo en pruebas locales controladas. */
  allowedHosts?: string[];
}

interface CacheEntry<T> {
  expiresAt: number;
  envelope: UtiApiSuccessEnvelope<T>;
}

const DEFAULT_ALLOWED_GAS_HOSTS = new Set([
  'script.google.com',
  'script.googleusercontent.com',
]);

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_CACHE_TTL_MS = 5_000;

export class UtiMindrayApiError extends Error {
  public readonly code: number;
  public readonly error: string;
  public readonly resource?: string;
  public readonly apiVersion?: string;
  public readonly serverTimeIso?: string;

  constructor(params: {
    code: number;
    error: string;
    message: string;
    resource?: string;
    apiVersion?: string;
    serverTimeIso?: string;
  }) {
    super(params.message);
    this.name = 'UtiMindrayApiError';
    this.code = params.code;
    this.error = params.error;
    this.resource = params.resource;
    this.apiVersion = params.apiVersion;
    this.serverTimeIso = params.serverTimeIso;
  }
}

function normalizeParamsList(params?: string | string[]): string | undefined {
  if (!params) return undefined;
  const raw = Array.isArray(params) ? params.join(',') : params;
  const cleaned = raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => Boolean(p) && /^[A-Za-z0-9_.\-%/]+$/.test(p))
    .slice(0, 64)
    .join(',');
  return cleaned || undefined;
}

function stableCacheKey(resource: string, payload: Record<string, unknown>): string {
  const keys = Object.keys(payload)
    .filter((k) => k !== 'token' && k !== 'api' && payload[k] !== undefined)
    .sort();
  const normalized: Record<string, unknown> = {};
  for (const k of keys) {
    normalized[k] = payload[k];
  }
  return `${resource}:${JSON.stringify(normalized)}`;
}

function redactSecret(text: string, secret: string): string {
  if (!secret || !text) return text;
  return text.split(secret).join('[REDACTED]');
}

function validateEndpointUrl(rawUrl: string, allowedHosts: Set<string>): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UtiMindrayApiError({
      code: 503,
      error: 'INVALID_ENDPOINT_URL',
      message: 'UTI_REST_API_URL no es una URL válida.',
    });
  }
  if (parsed.protocol !== 'https:') {
    throw new UtiMindrayApiError({
      code: 503,
      error: 'INSECURE_ENDPOINT_URL',
      message: 'UTI_REST_API_URL debe utilizar HTTPS.',
    });
  }
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw new UtiMindrayApiError({
      code: 503,
      error: 'DISALLOWED_ENDPOINT_HOST',
      message: `Host no permitido en UTI_REST_API_URL (${parsed.hostname}). Use un despliegue de script.google.com.`,
    });
  }
  return parsed;
}

export class UtiMindrayClient {
  private readonly url: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly allowedHosts: Set<string>;
  private readonly cache = new Map<string, CacheEntry<unknown>>();

  constructor(config: UtiMindrayClientConfig = {}) {
    this.url = String(config.url ?? process.env.UTI_REST_API_URL ?? '').trim();
    this.apiKey = String(config.apiKey ?? process.env.UTI_REST_API_KEY ?? '').trim();
    this.timeoutMs =
      typeof config.timeoutMs === 'number' && config.timeoutMs > 0
        ? Math.min(config.timeoutMs, 60_000)
        : DEFAULT_TIMEOUT_MS;
    this.cacheTtlMs =
      typeof config.cacheTtlMs === 'number' && config.cacheTtlMs >= 0
        ? config.cacheTtlMs
        : DEFAULT_CACHE_TTL_MS;
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.allowedHosts = config.allowedHosts
      ? new Set(config.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean))
      : DEFAULT_ALLOWED_GAS_HOSTS;
  }

  public isConfigured(): boolean {
    return Boolean(this.url && this.apiKey);
  }

  public clearCache(): void {
    this.cache.clear();
  }

  private assertConfigured(): URL {
    if (!this.url) {
      throw new UtiMindrayApiError({
        code: 503,
        error: 'UTI_REST_API_URL_NOT_CONFIGURED',
        message: 'Falta la variable de entorno UTI_REST_API_URL en el servidor.',
      });
    }
    if (!this.apiKey) {
      throw new UtiMindrayApiError({
        code: 503,
        error: 'REST_API_KEY_NOT_CONFIGURED',
        message: 'Falta la variable de entorno UTI_REST_API_KEY en el servidor.',
      });
    }
    return validateEndpointUrl(this.url, this.allowedHosts);
  }

  private pruneCache(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now >= entry.expiresAt) {
        this.cache.delete(key);
      }
    }
  }

  private async request<T>(
    resource: UtiResource,
    options: Record<string, unknown> = {}
  ): Promise<UtiApiSuccessEnvelope<T>> {
    const endpoint = this.assertConfigured();
    const noCache = options.noCache === true;

    const cleanOpts: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(options)) {
      if (v !== undefined) cleanOpts[k] = v;
    }

    const cacheKey = stableCacheKey(resource, cleanOpts);
    if (!noCache && this.cacheTtlMs > 0) {
      const hit = this.cache.get(cacheKey);
      if (hit && Date.now() < hit.expiresAt) {
        return { ...(hit.envelope as UtiApiSuccessEnvelope<T>), cached: true };
      }
    }

    const payload: Record<string, unknown> = {
      api: 1,
      token: this.apiKey,
      resource,
      ...cleanOpts,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      // Apps Script no expone headers HTTP entrantes y responde con HTTP 302 hacia script.googleusercontent.com.
      response = await this.fetchImpl(endpoint.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        redirect: 'follow',
        signal: controller.signal,
      });
    } catch (err: unknown) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new UtiMindrayApiError({
        code: isAbort ? 504 : 502,
        error: isAbort ? 'TIMEOUT_ERROR' : 'NETWORK_ERROR',
        message: isAbort
          ? `Tiempo de espera agotado (${this.timeoutMs} ms) al consultar Central UTI Mindray (${resource}).`
          : `Error de red al consultar Central UTI Mindray (${resource}): ${redactSecret(rawMsg, this.apiKey)}`,
        resource,
      });
    } finally {
      clearTimeout(timer);
    }

    let rawText = '';
    try {
      rawText = await response.text();
    } catch (err: unknown) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      throw new UtiMindrayApiError({
        code: 502,
        error: 'RESPONSE_READ_ERROR',
        message: `No se pudo leer la respuesta de Central UTI Mindray (${resource}): ${redactSecret(rawMsg, this.apiKey)}`,
        resource,
      });
    }

    if (!response.ok) {
      throw new UtiMindrayApiError({
        code: response.status >= 400 && response.status < 600 ? response.status : 502,
        error: 'HTTP_ERROR',
        message: `Central UTI Mindray respondió con HTTP ${response.status} al consultar "${resource}".`,
        resource,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      const looksHtml = /^\s*</.test(rawText);
      throw new UtiMindrayApiError({
        code: 502,
        error: 'INVALID_JSON_RESPONSE',
        message: looksHtml
          ? 'Central UTI Mindray devolvió HTML en lugar de JSON. Verifica que el despliegue sea público/accesible y que la URL termine en /exec.'
          : 'Central UTI Mindray devolvió una respuesta JSON inválida.',
        resource,
      });
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new UtiMindrayApiError({
        code: 502,
        error: 'INVALID_JSON_RESPONSE',
        message: 'La respuesta de Central UTI Mindray no es un objeto JSON válido.',
        resource,
      });
    }

    const envelope = parsed as UtiApiEnvelope<T>;
    if (envelope.ok !== true || (typeof envelope.code === 'number' && envelope.code >= 400)) {
      const errEnv = envelope as UtiApiErrorEnvelope;
      const errCode = typeof errEnv.code === 'number' ? errEnv.code : 502;
      const errKey = typeof errEnv.error === 'string' && errEnv.error.trim() ? errEnv.error.trim() : 'API_ERROR';
      const errMsg =
        typeof errEnv.message === 'string' && errEnv.message.trim()
          ? redactSecret(errEnv.message.trim(), this.apiKey)
          : `Error ${errCode} (${errKey}) al consultar "${resource}".`;
      throw new UtiMindrayApiError({
        code: errCode,
        error: errKey,
        message: errMsg,
        resource,
        apiVersion: errEnv.apiVersion,
        serverTimeIso: errEnv.serverTimeIso,
      });
    }

    const success = envelope as UtiApiSuccessEnvelope<T>;
    if (!noCache && this.cacheTtlMs > 0) {
      if (this.cache.size > 128) this.pruneCache();
      this.cache.set(cacheKey, {
        expiresAt: Date.now() + this.cacheTtlMs,
        envelope: success,
      });
    }

    return success;
  }

  public getCatalog(opts: UtiBaseOptions = {}): Promise<UtiApiSuccessEnvelope<UtiCatalogData>> {
    return this.request<UtiCatalogData>('catalog', {
      noCache: opts.noCache,
    });
  }

  public getHealth(opts: UtiBaseOptions = {}): Promise<UtiApiSuccessEnvelope<UtiHealthData>> {
    return this.request<UtiHealthData>('health', {
      noCache: opts.noCache,
    });
  }

  public getAll(opts: UtiAllOptions = {}): Promise<UtiApiSuccessEnvelope<UtiAllData>> {
    return this.request<UtiAllData>('all', {
      includeNetwork: opts.includeNetwork,
      includeTvs: opts.includeTvs,
      includeVitals: opts.includeVitals,
      includeClinical: opts.includeClinical,
      includeEcgWave: opts.includeEcgWave,
      noCache: opts.noCache,
    });
  }

  public getBeds(opts: UtiBedsOptions = {}): Promise<UtiApiSuccessEnvelope<UtiBedsData>> {
    return this.request<UtiBedsData>('beds', {
      bed: opts.bed ? String(opts.bed).trim() : undefined,
      activeOnly: opts.activeOnly,
      occupiedOnly: opts.occupiedOnly,
      modeFilter: opts.modeFilter,
      includeVitals: opts.includeVitals,
      includeClinical: opts.includeClinical,
      includeEcgWave: opts.includeEcgWave,
      includeNetwork: opts.includeNetwork,
      params: normalizeParamsList(opts.params),
      noCache: opts.noCache,
    });
  }

  public getBed(bedId: string, opts: UtiBedOptions = {}): Promise<UtiApiSuccessEnvelope<UtiBed>> {
    const cleanBed = String(bedId || '').trim();
    if (!cleanBed) {
      return Promise.reject(
        new UtiMindrayApiError({
          code: 400,
          error: 'MISSING_BED_PARAM',
          message: 'Debes indicar el identificador de la cama (por ejemplo "CAMA-01" o "1").',
          resource: 'bed',
        })
      );
    }
    return this.request<UtiBed>('bed', {
      bed: cleanBed,
      includeVitals: opts.includeVitals,
      includeClinical: opts.includeClinical,
      includeEcgWave: opts.includeEcgWave,
      includeNetwork: opts.includeNetwork,
      params: normalizeParamsList(opts.params),
      noCache: opts.noCache,
    });
  }

  public getVitals(opts: UtiVitalsOptions = {}): Promise<UtiApiSuccessEnvelope<UtiVitalsData>> {
    return this.request<UtiVitalsData>('vitals', {
      bed: opts.bed ? String(opts.bed).trim() : undefined,
      activeOnly: opts.activeOnly,
      occupiedOnly: opts.occupiedOnly,
      modeFilter: opts.modeFilter,
      params: normalizeParamsList(opts.params),
      includeEcgWave: opts.includeEcgWave,
      includeNetwork: opts.includeNetwork,
      noCache: opts.noCache,
    });
  }

  public getClinical(opts: UtiClinicalOptions = {}): Promise<UtiApiSuccessEnvelope<UtiClinicalData>> {
    return this.request<UtiClinicalData>('clinical', {
      bed: opts.bed ? String(opts.bed).trim() : undefined,
      section: opts.section,
      noCache: opts.noCache,
    });
  }

  public getPendingAdt(
    bedId?: string,
    opts: UtiBaseOptions = {}
  ): Promise<UtiApiSuccessEnvelope<UtiPendingAdtData>> {
    const cleanBed = bedId ? String(bedId).trim() : undefined;
    return this.request<UtiPendingAdtData>('pending_adt', {
      bed: cleanBed || undefined,
      noCache: opts.noCache,
    });
  }

  public getConfig(opts: UtiConfigOptions = {}): Promise<UtiApiSuccessEnvelope<UtiConfigData>> {
    return this.request<UtiConfigData>('config', {
      includeNetwork: opts.includeNetwork,
      includeTvs: opts.includeTvs,
      noCache: opts.noCache,
    });
  }
}

export function createUtiMindrayClientFromEnv(
  overrides: Omit<UtiMindrayClientConfig, 'url' | 'apiKey'> = {}
): UtiMindrayClient {
  return new UtiMindrayClient({
    ...overrides,
    url: process.env.UTI_REST_API_URL,
    apiKey: process.env.UTI_REST_API_KEY,
  });
}
