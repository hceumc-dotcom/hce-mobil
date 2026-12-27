import { useEffect, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';

interface RealScreenFrameProps {
  figureNumber: string;
  title: string;
  caption: string;
  previewSrc: string;
  virtualWidth?: number;
  virtualHeight?: number;
  onExpand?: (src: string, title: string, caption: string) => void;
}

export function RealScreenFrame({
  figureNumber,
  title,
  caption,
  previewSrc,
  virtualWidth = 1280,
  virtualHeight = 760,
  onExpand,
}: RealScreenFrameProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState<number>(0.65);
  const [shouldLoad, setShouldLoad] = useState<boolean>(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateScale = () => {
      const width = el.clientWidth;
      if (width > 0) {
        setScale(width / virtualWidth);
      }
    };

    updateScale();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateScale);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, [virtualWidth]);

  useEffect(() => {
    if (shouldLoad) return;
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setShouldLoad(true);
          io.disconnect();
        }
      },
      { rootMargin: '350px 0px' }
    );
    io.observe(el);
    const onBeforePrint = () => setShouldLoad(true);
    window.addEventListener('beforeprint', onBeforePrint);
    return () => {
      io.disconnect();
      window.removeEventListener('beforeprint', onBeforePrint);
    };
  }, [shouldLoad]);

  const scaledHeight = Math.round(virtualHeight * scale);

  return (
    <figure className="print-break-inside-avoid border border-slate-200 bg-white">
      {/* Archival figure header bar */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-3.5 py-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-mono text-[11px] font-semibold tracking-wider text-[#0B2D52] tabular-nums shrink-0">
            FIG. {figureNumber}
          </span>
          <span className="h-3 w-px bg-slate-300 shrink-0" />
          <span className="text-xs font-medium text-slate-700 truncate">{title}</span>
        </div>

        {onExpand && (
          <button
            type="button"
            onClick={() => onExpand(previewSrc, title, caption)}
            className="no-print inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#0B2D52] hover:text-[#0D9488] transition-colors whitespace-nowrap shrink-0"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Ampliar pantalla real</span>
          </button>
        )}
      </div>

      {/* Scaled real desktop viewport */}
      <div
        ref={containerRef}
        className="relative w-full overflow-hidden bg-slate-100"
        style={{ height: `${scaledHeight}px` }}
      >
        {shouldLoad ? (
          <iframe
            src={previewSrc}
            title={`Pantalla real: ${title}`}
            data-doc-fig={figureNumber}
            loading="lazy"
            style={{
              width: `${virtualWidth}px`,
              height: `${virtualHeight}px`,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
            className="border-0 bg-white block"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
            <span className="font-mono text-[11px] font-semibold text-[#0B2D52]">FIG. {figureNumber}</span>
            <span>Vista interactiva lista para cargar al desplazarte</span>
            <button
              type="button"
              onClick={() => setShouldLoad(true)}
              className="no-print px-3 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-[#0B2D52] text-[11px] font-semibold cursor-pointer"
            >
              Cargar ahora
            </button>
          </div>
        )}
      </div>

      {/* Editorial figure caption */}
      <figcaption className="border-t border-slate-200 bg-white px-4 py-2.5 text-xs leading-relaxed text-slate-600">
        {caption}
      </figcaption>
    </figure>
  );
}
