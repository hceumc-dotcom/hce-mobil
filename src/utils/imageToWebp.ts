export interface WebPConversionOptions {
  /** Calidad entre 0.1 y 1.0 (por defecto 0.9 para excelente equilibrio calidad/peso). */
  quality?: number;
  /** Dimensión máxima (ancho o alto) en píxeles. Usa 0 para mantener resolución original. */
  maxDimension?: number;
  /** Límite máximo de archivo de entrada en bytes (por defecto 15 MB). */
  maxInputBytes?: number;
  /** Si es true, conserva el archivo original sin convertir cuando el GIF es animado. */
  preserveAnimatedGif?: boolean;
}

export interface WebPConversionResult {
  blob: Blob;
  file: File;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  base64: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  convertedBytes: number;
  savedPercent: number;
  converted: boolean;
  reason?: string;
}

const SUPPORTED_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|avif|tiff?|ico|heic|heif)$/i;

export function isSupportedImageFile(file: File): boolean {
  if (!file) return false;
  const mime = String(file.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return SUPPORTED_EXT_RE.test(file.name || '');
}

export function toWebpFileName(name: string): string {
  const cleaned = String(name || 'imagen')
    .replace(/[^\w.\-\s()áéíóúÁÉÍÓÚñÑ]/g, '_')
    .trim();
  const dot = cleaned.lastIndexOf('.');
  const base = (dot > 0 ? cleaned.slice(0, dot) : cleaned)
    .replace(/\s+/g, '_')
    .slice(0, 100);
  return `${base || 'imagen'}.webp`;
}

async function isAnimatedGif(file: File): Promise<boolean> {
  const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name || '');
  if (!isGif) return false;
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 14 || bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) {
    return false;
  }
  let frames = 0;
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) {
      frames++;
      if (frames > 1) return true;
    }
  }
  return false;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo decodificar la imagen en este navegador.'));
    img.src = src;
  });
}

function canvasToWebpBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/webp', quality);
  });
}

function extractBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

/**
 * Convierte cualquier imagen en formato común (JPEG, PNG, GIF estático, BMP, SVG,
 * AVIF, TIFF, ICO, WebP, HEIC según soporte del navegador) a formato WebP,
 * preservando transparencia (canal alfa).
 */
export async function convertImageToWebP(
  file: File,
  options: WebPConversionOptions = {}
): Promise<WebPConversionResult> {
  const {
    quality = 0.9,
    maxDimension = 2048,
    maxInputBytes = 15 * 1024 * 1024,
    preserveAnimatedGif = true,
  } = options;

  if (!isSupportedImageFile(file)) {
    throw new Error('Formato no soportado. Usa PNG, JPG, WebP, GIF, BMP, SVG, AVIF, TIFF o ICO.');
  }
  if (file.size > maxInputBytes) {
    throw new Error(`La imagen supera el límite de ${Math.round(maxInputBytes / 1048576)} MB.`);
  }

  const originalDataUrl = await readAsDataUrl(file);
  const keepOriginal = (reason: string): WebPConversionResult => ({
    blob: file,
    file,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    dataUrl: originalDataUrl,
    base64: extractBase64(originalDataUrl),
    width: 0,
    height: 0,
    originalWidth: 0,
    originalHeight: 0,
    originalBytes: file.size,
    convertedBytes: file.size,
    savedPercent: 0,
    converted: false,
    reason,
  });

  if (preserveAnimatedGif && (await isAnimatedGif(file))) {
    return keepOriginal('GIF animado conservado para no perder la animación.');
  }

  let img: HTMLImageElement;
  try {
    img = await loadImage(originalDataUrl);
  } catch {
    return keepOriginal('El navegador no pudo decodificar este formato para convertirlo.');
  }

  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) {
    return keepOriginal('Dimensiones de imagen no válidas.');
  }

  let outW = natW;
  let outH = natH;
  if (maxDimension > 0 && (natW > maxDimension || natH > maxDimension)) {
    const scale = maxDimension / Math.max(natW, natH);
    outW = Math.max(1, Math.round(natW * scale));
    outH = Math.max(1, Math.round(natH * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return keepOriginal('Canvas 2D no disponible en este navegador.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, outW, outH);
  ctx.drawImage(img, 0, 0, outW, outH);

  const clampedQuality = Math.max(0.1, Math.min(1, quality));
  const webpBlob = await canvasToWebpBlob(canvas, clampedQuality);
  if (!webpBlob || webpBlob.type !== 'image/webp') {
    return keepOriginal('Este navegador no admite codificación WebP.');
  }

  const fileName = toWebpFileName(file.name);
  const webpFile = new File([webpBlob], fileName, {
    type: 'image/webp',
    lastModified: Date.now(),
  });
  const dataUrl = await readAsDataUrl(webpBlob);
  const savedPercent = file.size > 0 ? Math.round((1 - webpBlob.size / file.size) * 100) : 0;

  return {
    blob: webpBlob,
    file: webpFile,
    fileName,
    mimeType: 'image/webp',
    dataUrl,
    base64: extractBase64(dataUrl),
    width: outW,
    height: outH,
    originalWidth: natW,
    originalHeight: natH,
    originalBytes: file.size,
    convertedBytes: webpBlob.size,
    savedPercent,
    converted: true,
  };
}

/**
 * Descarga localmente el archivo WebP convertido en el navegador del usuario.
 */
export function downloadWebPResult(result: WebPConversionResult): void {
  const url = URL.createObjectURL(result.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
