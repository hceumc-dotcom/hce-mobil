import { useState } from 'react';
import { Download, PlusSquare, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  unitCode: string;
  compact?: boolean;
}

export function PWAInstallButton({ unitCode, compact = false }: PWAInstallButtonProps) {
  const { canInstallNative, isInstalled, isIOS, isInstalling, promptInstall } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (canInstallNative) {
      const outcome = await promptInstall();
      if (outcome === 'unavailable') {
        setShowGuide(true);
      }
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        disabled={isInstalling}
        className={
          compact
            ? 'min-h-[44px] px-3.5 rounded-xl bg-[#0D9488] hover:bg-[#0F766E] text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0'
            : 'min-h-[48px] w-full px-4 rounded-xl bg-[#0B2D52] hover:bg-[#071F3A] text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors active:scale-[0.99]'
        }
      >
        <Download className={compact ? 'w-4 h-4' : 'w-4 h-4'} />
        <span>{compact ? 'Instalar' : `Instalar HCE ${unitCode} en inicio`}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Cómo instalar la aplicación en tu teléfono"
        >
          <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200 overflow-hidden">
            <div className="sm:hidden w-10 h-1.5 bg-slate-300 rounded-full mx-auto mt-3" />
            <div className="px-5 pt-4 pb-3 flex items-center justify-between border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#0B2D52] text-white flex items-center justify-center">
                  <Smartphone className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Agregar HCE {unitCode} a tu inicio
                  </h3>
                  <p className="text-xs text-slate-500">Funciona en Android y iPhone sin tiendas</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Cerrar instrucciones"
                className="min-h-[44px] min-w-[44px] rounded-full hover:bg-slate-100 flex items-center justify-center text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-sm text-slate-700">
              {isIOS ? (
                <ol className="space-y-3">
                  <li className="flex items-start gap-3">
                    <span className="w-7 h-7 rounded-full bg-slate-100 text-[#0B2D52] font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Abre esta página en <strong>Safari</strong> y pulsa el botón{' '}
                      <Share className="inline w-4 h-4 text-[#0B2D52] mx-0.5 -mt-0.5" />{' '}
                      <strong>Compartir</strong> en la barra inferior.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-7 h-7 rounded-full bg-slate-100 text-[#0B2D52] font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Desliza hacia abajo y selecciona{' '}
                      <PlusSquare className="inline w-4 h-4 text-[#0B2D52] mx-0.5 -mt-0.5" />{' '}
                      <strong>Agregar a pantalla de inicio</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="w-7 h-7 rounded-full bg-slate-100 text-[#0B2D52] font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Confirma con <strong>Agregar</strong>. El ícono aparecerá con el logo de la
                      clínica y la sigla <strong>{unitCode}</strong>.
                    </span>
                  </li>
                </ol>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-[#0B2D52]">
                      En Android (Chrome o Edge)
                    </p>
                    <ol className="list-decimal list-inside space-y-1.5 text-sm">
                      <li>Toca el menú de tres puntos en la esquina superior derecha.</li>
                      <li>
                        Elige <strong>Instalar aplicación</strong> o{' '}
                        <strong>Agregar a la pantalla principal</strong>.
                      </li>
                      <li>Confirma para crear el acceso directo independiente.</li>
                    </ol>
                  </div>
                  <div className="border-t border-slate-100 pt-3 space-y-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
                      En iPhone / iPad (Safari)
                    </p>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Pulsa <strong>Compartir</strong> y luego{' '}
                      <strong>Agregar a pantalla de inicio</strong>. En iOS 16.4 o superior el
                      círculo rojo con el conteo se muestra de forma nativa sobre el ícono.
                    </p>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="min-h-[48px] w-full rounded-xl bg-slate-900 text-white text-sm font-bold"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
