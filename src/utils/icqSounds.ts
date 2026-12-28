export type IcqSoundKind = 'incoming' | 'outgoing' | 'online' | 'urgent';

const MUTE_KEY = 'hce_icq_sounds_muted_v1';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function isIcqSoundMuted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setIcqSoundMuted(muted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function primeIcqAudio(): void {
  getAudioContext();
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  volume: number,
  type: OscillatorType = 'triangle',
  freqEnd?: number
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (freqEnd && freqEnd !== freq) {
    osc.frequency.exponentialRampToValueAtTime(freqEnd, now + duration);
  }
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(volume, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

/**
 * Síntesis ligera vía Web Audio API inspirada en los tonos clásicos de ICQ
 * sin requerir archivos externos.
 */
export function playIcqSound(kind: IcqSoundKind, force = false): void {
  if (!force && isIcqSoundMuted()) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    if (kind === 'incoming') {
      // Doble tono ascendente característico estilo "uh-oh"
      playTone(ctx, 560, 0.0, 0.11, 0.16, 'triangle', 690);
      playTone(ctx, 880, 0.13, 0.18, 0.18, 'triangle', 1020);
    } else if (kind === 'outgoing') {
      // Clic/pop sutil de mensaje enviado
      playTone(ctx, 520, 0.0, 0.06, 0.09, 'sine', 740);
    } else if (kind === 'online') {
      // Triple toque suave estilo flor ICQ conectada
      playTone(ctx, 660, 0.0, 0.08, 0.1, 'sine');
      playTone(ctx, 880, 0.09, 0.08, 0.1, 'sine');
      playTone(ctx, 1175, 0.18, 0.14, 0.11, 'sine');
    } else if (kind === 'urgent') {
      // Triple alerta clínica urgente
      playTone(ctx, 980, 0.0, 0.12, 0.2, 'square', 840);
      playTone(ctx, 980, 0.18, 0.12, 0.2, 'square', 840);
      playTone(ctx, 1180, 0.36, 0.22, 0.2, 'square', 960);
    }
  } catch {
    // ignore Web Audio failures on restricted browsers
  }
}

export function normalizeWhatsAppDigits(rawPhone: string): string {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  // Normalización local Venezuela (0412/0414/0424/0416/0426) si falta código país
  if (digits.length === 11 && digits.startsWith('0')) {
    return `58${digits.slice(1)}`;
  }
  if (digits.length === 10 && digits.startsWith('4')) {
    return `58${digits}`;
  }
  return digits;
}

export function buildTelHref(rawPhone: string): string {
  const clean = String(rawPhone || '').replace(/[^\d+]/g, '');
  return clean ? `tel:${clean}` : '';
}

export function buildWhatsAppHref(rawPhone: string, prefillText?: string): string {
  const digits = normalizeWhatsAppDigits(rawPhone);
  if (!digits) return '';
  const q = prefillText ? `?text=${encodeURIComponent(prefillText)}` : '';
  return `https://wa.me/${digits}${q}`;
}

export function makeSymmetricDmChannelId(emailA: string, emailBOrFallback: string): string {
  const slug = (s: string) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 32);
  const a = slug(emailA);
  const b = slug(emailBOrFallback);
  if (!a || !b) return `dm_${(b || a || 'equipo').slice(0, 60)}`;
  const pair = [a, b].sort();
  return `dm2__${pair[0]}__${pair[1]}`;
}
