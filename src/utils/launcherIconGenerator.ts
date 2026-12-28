export interface LauncherIconOptions {
  logoUrl: string;
  fallbackLogoUrl?: string;
  unitCode: string;
  badgeCount: number;
  hasDot?: boolean;
  showBadge: boolean;
  size?: number;
  primaryColor?: string;
  accentColor?: string;
  maskable?: boolean;
}

function drawRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function isSameOriginOrData(src: string): boolean {
  const s = String(src || '').trim();
  if (!s) return false;
  if (s.startsWith('data:') || s.startsWith('/')) return true;
  if (typeof window !== 'undefined' && s.startsWith(window.location.origin)) return true;
  return false;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const clean = String(src || '').trim();
    if (!clean) {
      reject(new Error('URL de logo vacía.'));
      return;
    }
    const img = new Image();
    if (!isSameOriginOrData(clean)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo cargar el logo.'));
    img.src = clean;
  });
}

async function loadImageWithFallback(primary: string, fallback?: string): Promise<HTMLImageElement> {
  try {
    return await loadImage(primary);
  } catch {
    if (fallback && fallback !== primary) {
      return await loadImage(fallback);
    }
    throw new Error('No se pudo cargar ningún logo.');
  }
}

export async function renderLauncherIconDataUrl(opts: LauncherIconOptions): Promise<string> {
  const size = opts.size || 512;
  const primary = opts.primaryColor || '#0B2D52';
  const accent = opts.accentColor || '#0D9488';
  const unit = (opts.unitCode || 'UTI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'UTI';
  const maskable = Boolean(opts.maskable);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar el lienzo de icono.');
  }

  // Fondo institucional completo
  ctx.fillStyle = primary;
  ctx.fillRect(0, 0, size, size);

  // Franja inferior de acento clínico (solo en icono normal)
  if (!maskable) {
    ctx.fillStyle = accent;
    ctx.fillRect(0, Math.round(size * 0.968), size, Math.ceil(size * 0.032));
  }

  // Tarjeta blanca redondeada para el logo
  const cardSize = Math.round(size * (maskable ? 0.50 : 0.60));
  const cardX = Math.round((size - cardSize) / 2);
  const cardY = Math.round(size * (maskable ? 0.17 : 0.11));
  const cardRadius = Math.round(cardSize * 0.16);

  ctx.fillStyle = '#FFFFFF';
  drawRoundRect(ctx, cardX, cardY, cardSize, cardSize, cardRadius);
  ctx.fill();

  // Dibujar logo de la clínica dentro de la tarjeta blanca
  const pad = Math.round(cardSize * 0.075);
  try {
    const img = await loadImageWithFallback(opts.logoUrl, opts.fallbackLogoUrl);
    const maxW = cardSize - pad * 2;
    const maxH = cardSize - pad * 2;
    const ratio = Math.min(maxW / img.width, maxH / img.height);
    const drawW = Math.round(img.width * ratio);
    const drawH = Math.round(img.height * ratio);
    const drawX = Math.round(cardX + (cardSize - drawW) / 2);
    const drawY = Math.round(cardY + (cardSize - drawH) / 2);
    ctx.drawImage(img, drawX, drawY, drawW, drawH);
  } catch {
    // Respaldo tipográfico limpio si falla la carga de la imagen
    ctx.fillStyle = primary;
    ctx.font = `800 ${Math.round(cardSize * 0.34)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('HCE', size / 2, cardY + cardSize / 2);
  }

  // Abreviatura de la unidad (UTI, HOS, EME, etc.)
  const fontSize = Math.round(size * (unit.length >= 4 ? (maskable ? 0.10 : 0.125) : (maskable ? 0.115 : 0.148)));
  ctx.fillStyle = maskable ? '#5EEAD4' : '#FFFFFF';
  ctx.font = `800 ${fontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(unit, size / 2, Math.round(size * (maskable ? 0.77 : 0.835)));

  // Punto rojo o círculo rojo estilo WhatsApp cuando hay pacientes o mensajes/avisos
  if (opts.showBadge && !maskable && (opts.badgeCount > 0 || opts.hasDot)) {
    const badgeR = Math.round(size * (opts.badgeCount > 0 ? 0.145 : 0.095));
    const label = opts.badgeCount > 99 ? '99+' : (opts.badgeCount > 0 ? String(opts.badgeCount) : '');
    const pillW = label.length >= 3 ? Math.round(badgeR * 2.55) : badgeR * 2;
    const badgeX = Math.round(size - badgeR - size * 0.04);
    const badgeY = Math.round(badgeR + size * 0.04);

    // Halo de contraste blanco para máxima legibilidad sobre el fondo marino
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.32)';
    ctx.shadowBlur = Math.round(size * 0.03);
    ctx.shadowOffsetY = Math.round(size * 0.01);
    ctx.fillStyle = '#FFFFFF';
    drawRoundRect(ctx, badgeX - pillW / 2 - 4, badgeY - badgeR - 4, pillW + 8, badgeR * 2 + 8, badgeR + 4);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#DC2626';
    drawRoundRect(ctx, badgeX - pillW / 2, badgeY - badgeR, pillW, badgeR * 2, badgeR);
    ctx.fill();

    if (label) {
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `800 ${Math.round(size * (label.length >= 3 ? 0.115 : 0.155))}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, badgeX, badgeY + Math.round(size * 0.008));
    }
  }

  return canvas.toDataURL('image/png');
}

export async function syncNativeAppBadge(count: number, enabled: boolean): Promise<boolean> {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    setAppBadge?: (contents?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (!enabled || count <= 0) {
      if (typeof nav.clearAppBadge === 'function') {
        await nav.clearAppBadge();
        return true;
      }
      return false;
    }
    if (typeof nav.setAppBadge === 'function') {
      await nav.setAppBadge(Math.max(0, Math.round(count)));
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function updateDynamicHeadIcons(dataUrl: string, unitCode: string, badgeCount: number) {
  if (typeof document === 'undefined') return;
  const cleanUnit = (unitCode || 'UTI').toUpperCase().slice(0, 4);
  const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (favicon) {
    favicon.href = dataUrl;
  }
  const appleIcon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (appleIcon) {
    appleIcon.href = dataUrl;
  }
  const appleTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  if (appleTitle) {
    appleTitle.content = 'HCE';
  }
  document.title = badgeCount > 0 ? `(${badgeCount}) HCE · ${cleanUnit}` : `HCE · ${cleanUnit}`;
}

export function updateDynamicManifestLink(
  unitCode: string,
  unitName: string,
  mode: 'total' | 'doctor',
  isStaticMode = false
) {
  if (typeof document === 'undefined' || typeof window === 'undefined' || isStaticMode) return;
  const host = window.location.hostname.toLowerCase();
  const isPreview =
    host === 'localhost' || host === '127.0.0.1' || host.endsWith('.run.app');
  if (!isPreview) return;
  const href = `/api/launcher/manifest.webmanifest?unit=${encodeURIComponent(unitCode)}&name=${encodeURIComponent(unitName)}&mode=${encodeURIComponent(mode)}`;
  let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'manifest';
    document.head.appendChild(link);
  }
  link.href = href;
}
