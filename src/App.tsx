import { useEffect, useState } from 'react';
import { BookOpen, Check, Code2, Copy, Download, ExternalLink, Eye, FileCode2, Smartphone } from 'lucide-react';
import { InstitutionalDocument } from './components/InstitutionalDocument';
import { MobileLauncherApp } from './components/launcher/MobileLauncherApp';

type GasFileName = 'Código.gs' | 'CroquisArea.gs' | 'AppMovilPuente.gs' | 'Index.html' | 'appsscript.json' | 'README.md';

const FILE_LIST: Array<{ name: GasFileName; desc: string }> = [
  { name: 'Código.gs', desc: 'Backend Sheets + CacheService 3s + Google Groups + Calendar + People API' },
  { name: 'CroquisArea.gs', desc: 'Módulo independiente (.gs) para croquis interactivo del área y persistencia' },
  { name: 'AppMovilPuente.gs', desc: 'Puente JSON para la App Móvil Android/iOS (Ejecutar como: Yo + Cualquier usuario)' },
  { name: 'Index.html', desc: 'Interfaz clínica UTI completa (sondeo cada 3s)' },
  { name: 'appsscript.json', desc: 'Manifiesto OAuth y servicio avanzado People API' },
  { name: 'README.md', desc: 'Guía rápida de implementación en script.google.com' },
];

const TARGET_EXEC_URL =
  'https://script.google.com/macros/s/AKfycbwAD-o41P-omlKFHjyuR9WzgDMP5AGkcck5ljNogV64SOrk6svavGqDbF539HL-UsIx/exec';

const BASE_ASSET =
  (typeof import.meta !== 'undefined' &&
    (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL) ||
  '/';

function isPreviewServerHost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.run.app');
}

export default function App() {
  const [isLauncherUrl] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('workbench') === '1') return false;
    return (
      params.get('launcher') === '1' ||
      window.location.pathname.endsWith('/launcher') ||
      window.location.pathname.endsWith('/app') ||
      !isPreviewServerHost()
    );
  });
  const [activeTab, setActiveTab] = useState<'doc' | 'preview' | 'code' | 'launcher'>('doc');
  const [selectedFile, setSelectedFile] = useState<GasFileName>('Código.gs');
  const [files, setFiles] = useState<Record<string, string>>({});
  const [copiedFile, setCopiedFile] = useState<string | null>(null);
  const [filesLoaded, setFilesLoaded] = useState<boolean>(false);

  useEffect(() => {
    if (activeTab !== 'code' || filesLoaded) return;
    fetch('/api/gas/files')
      .then((res) => res.json())
      .then((data) => {
        if (data && data.files) {
          setFiles(data.files);
          setFilesLoaded(true);
        }
      })
      .catch(() => {});
  }, [activeTab, filesLoaded]);

  const handleCopy = (fileName: string) => {
    const content = files[fileName] || '';
    if (!content) return;
    navigator.clipboard.writeText(content).catch(() => {});
    setCopiedFile(fileName);
    window.setTimeout(() => setCopiedFile(null), 2000);
  };

  if (isLauncherUrl || activeTab === 'launcher') {
    return (
      <MobileLauncherApp
        standaloneMode={isLauncherUrl}
        onExitToWorkbench={() => setActiveTab('doc')}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Header Institucional HCE */}
      <header className="no-print bg-[#0B2D52] text-white border-b border-white/15 px-4 lg:px-6 py-3">
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="bg-white rounded-lg p-1 shrink-0 shadow-sm">
              <img
                src={`${BASE_ASSET}assets/aistudio/IMG_1890_49092bc7.jpg`}
                alt="Hospital de Clínicas del Este"
                className="w-9 h-9 object-contain"
              />
            </div>
            <div>
              <span className="block font-display text-sm lg:text-base font-bold text-white">
                Hospital de Clínicas del Este · Terapia Intensiva
              </span>
              <span className="block text-[11px] text-sky-200">
                Proyecto Global HCE Digital · Google Apps Script + Telemetría ($0/mes)
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('doc')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'doc'
                  ? 'bg-[#0D9488] text-white'
                  : 'bg-white/15 text-sky-100 hover:bg-white/25'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Documento Explicativo</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'preview'
                  ? 'bg-[#0D9488] text-white'
                  : 'bg-white/15 text-sky-100 hover:bg-white/25'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Vista Previa Interactiva</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('code')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'code'
                  ? 'bg-[#0D9488] text-white'
                  : 'bg-white/15 text-sky-100 hover:bg-white/25'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>Código para Apps Script</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('launcher')}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 bg-[#0D9488] hover:bg-[#0F766E] text-white"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>App Móvil (Android/iOS)</span>
            </button>

            <a
              href="/api/gas/download"
              download="HCE-UTI-GoogleAppsScript.zip"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 text-white border border-white/20 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Descargar .zip</span>
            </a>

            <a
              href={TARGET_EXEC_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white text-[#0B2D52] hover:bg-sky-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <span>Abrir Web App /exec</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      </header>

      {/* Main Content */}
      {activeTab === 'doc' ? (
        <main className="flex-1">
          <InstitutionalDocument />
        </main>
      ) : activeTab === 'preview' ? (
        <main className="flex-1 flex flex-col">
          <div className="bg-sky-50 border-b border-sky-200 px-4 lg:px-6 py-2 text-xs text-[#0B2D52] flex flex-wrap items-center justify-between gap-2">
            <span>
              Simulación local de <strong>/google-apps-script/Index.html</strong> con sondeo cada 3s. Para desplegar en tu enlace de Google, cambia a la pestaña <strong>Código para Apps Script</strong>.
            </span>
            <span className="font-mono text-[11px] text-slate-600">
              Admin inicial: hceumc@gmail.com
            </span>
          </div>
          <iframe
            src="/api/gas/preview"
            title="Vista previa Google Apps Script HCE UTI"
            className="flex-1 w-full min-h-[calc(100vh-105px)] border-0 bg-white"
          />
        </main>
      ) : (
        <main className="max-w-[1600px] w-full mx-auto flex-1 p-4 lg:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          <aside className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
              <h2 className="font-display text-sm font-bold text-slate-900">
                Archivos del Proyecto Apps Script
              </h2>
              <p className="text-xs text-slate-500">
                Copia cada archivo en tu editor de <strong>script.google.com</strong>. La versión previa de Firebase/React Native fue eliminada.
              </p>
              <div className="space-y-1.5 pt-2">
                {FILE_LIST.map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    onClick={() => setSelectedFile(item.name)}
                    className={`w-full text-left p-3 rounded-lg border transition-colors ${
                      selectedFile === item.name
                        ? 'bg-[#0B2D52] text-white border-[#0B2D52]'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-mono text-xs font-bold">
                      <FileCode2 className="w-4 h-4 shrink-0" />
                      <span>{item.name}</span>
                    </div>
                    <div
                      className={`text-[11px] mt-1 ${
                        selectedFile === item.name ? 'text-sky-200' : 'text-slate-500'
                      }`}
                    >
                      {item.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs text-slate-600 space-y-2">
              <h3 className="font-display text-sm font-bold text-slate-900">
                Pasos en script.google.com
              </h3>
              <ol className="list-decimal list-inside space-y-1.5 leading-relaxed">
                <li>Habilita mostrar <code>appsscript.json</code> en Configuración y pega su contenido.</li>
                <li>Pega <code>Código.gs</code> y crea el archivo HTML llamado <code>Index</code>.</li>
                <li>Agrega el servicio <strong>People API</strong> en el menú lateral.</li>
                <li>Ejecuta la función <code>setupDatabase</code> una vez para crear el Google Sheet.</li>
                <li>
                  Implementa como Aplicación web con{' '}
                  <strong>Ejecutar como: Usuario que accede a la aplicación web</strong>.
                </li>
              </ol>
            </div>
          </aside>

          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <span className="font-mono text-xs font-bold text-slate-800">{selectedFile}</span>
              <button
                type="button"
                onClick={() => handleCopy(selectedFile)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#0B2D52] hover:bg-[#071F3A] text-white flex items-center gap-1.5"
              >
                {copiedFile === selectedFile ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-teal-300" />
                    <span>Copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copiar {selectedFile}</span>
                  </>
                )}
              </button>
            </div>
            <pre className="flex-1 p-4 bg-slate-950 text-sky-100 font-mono text-xs overflow-auto max-h-[75vh] leading-relaxed">
              {files[selectedFile] || 'Cargando archivo...'}
            </pre>
          </section>
        </main>
      )}
    </div>
  );
}
