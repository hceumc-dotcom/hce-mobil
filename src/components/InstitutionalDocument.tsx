import { useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Cpu,
  Database,
  Download,
  FileText,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  MessageSquareText,
  Printer,
  ShieldCheck,
  Stethoscope,
  X,
} from 'lucide-react';
import { RealScreenFrame } from './RealScreenFrame';
import { exportInstitutionalDocumentPdf } from '../utils/exportDocumentPdf';

interface ExpandedModalState {
  src: string;
  title: string;
  caption: string;
}

const CHAPTERS = [
  { id: 'cap-01', num: '01', title: 'Propósito Institucional y Secreto Médico' },
  { id: 'cap-02', num: '02', title: 'Arquitectura Global HCE Digital' },
  { id: 'cap-03', num: '03', title: 'Ocupación y Croquis Clínico' },
  { id: 'cap-04', num: '04', title: 'Control de Calidad y Estratificación Etaria' },
  { id: 'cap-05', num: '05', title: 'Acceso Clínico, SOAP y Telemetría' },
  { id: 'cap-06', num: '06', title: 'Chat Institucional y Junta Médica Virtual' },
  { id: 'cap-07', num: '07', title: 'Sistema Local Python + HTML y Visor Web' },
  { id: 'cap-08', num: '08', title: 'Guardias y Directorios Operativos' },
  { id: 'cap-09', num: '09', title: 'Gobernanza RBAC y Matriz del Código' },
];

const TELEMETRY_SPEC_ROWS = [
  {
    scenario: 'Grilla general de camas (Central)',
    url: '<URL_BASE>/?mode=central',
    rule: 'Vista panorámica multipaciente; también activa por defecto en ausencia de parámetros.',
  },
  {
    scenario: 'Modo Visor rotativo (TV / Pantalla completa)',
    url: '<URL_BASE>/?mode=visor&rot=45',
    rule: 'Rotación automática; rot entero entre 5 y 300 s (predeterminado 30 s). Equivale a wall=1.',
  },
  {
    scenario: 'Visor individual por etiqueta de cama',
    url: '<URL_BASE>/?mode=visor_por_cama&bed=UTI-02',
    rule: 'Parámetro bed obligatorio y codificado con encodeURIComponent. Nunca enviar sin bed.',
  },
  {
    scenario: 'Visor individual por número o IP de monitor',
    url: '<URL_BASE>/?mode=visor_por_cama&bed=172.17.4.101',
    rule: 'Acepta número de cubículo (1, 01) o IP directa del monitor en la red LAN clínica.',
  },
];

const SHEET_TABS_MATRIX = [
  { tab: 'Config', constant: 'TABS.CONFIG', purpose: 'Branding, grupos RBAC, croquis JSON, reglas etarias, calendarios y config de telemetría.' },
  { tab: 'Staff_Users', constant: 'TABS.STAFF', purpose: 'Registro de usuarios autenticados, rol resuelto, origen de grupo y último acceso.' },
  { tab: 'Beds', constant: 'TABS.BEDS', purpose: 'Estado de cubículos (available, occupied, cleaning), severidad, ventilación, aislamiento y cama.' },
  { tab: 'Patients', constant: 'TABS.PATIENTS', purpose: 'Datos demográficos, cédula/historia, APACHE II, SOFA, edad gestacional/etaria y tratantes.' },
  { tab: 'Flowsheets', constant: 'TABS.FLOWSHEETS', purpose: 'Controles horarios de enfermería: FC, PA/PAM, SpO2, Temp, vasopresores y notas clínicas.' },
  { tab: 'Clinical_Records', constant: 'TABS.RECORDS', purpose: 'Notas médicas estructuradas SOAP (historia de ingreso, evolución diaria, interconsultas).' },
  { tab: 'Messages', constant: 'TABS.MESSAGES', purpose: 'Canal institucional encriptado por sesión Google: canal general y canales por paciente.' },
  { tab: 'Alerts', constant: 'TABS.ALERTS', purpose: 'Alertas clínicas prioritarias (desaturación, código crítico) con confirmación nominal.' },
  { tab: 'Telemetry_Live', constant: 'TABS.TELEMETRY', purpose: 'Instantánea numérica por cama (FC, PA, PAM, SpO2, FR, Temp, FiO2, PEEP, ritmo).' },
  { tab: 'Internal_Phones', constant: 'TABS.INTERNAL_PHONES', purpose: 'Directorio de extensiones hospitalarias internas (Laboratorio, Rx, Banco de Sangre, Hall).' },
  { tab: 'Financial_Records', constant: 'TABS.FINANCIAL', purpose: 'Control privado de honorarios médicos, retenciones, montos netos y estado de liquidación.' },
  { tab: 'Audit_Log', constant: 'TABS.AUDIT', purpose: 'Bitácora inmutable de ingresos, egresos, cambios RBAC, sincronizaciones Drive/Calendar y alertas.' },
];

const CODE_MODULES_MATRIX = [
  {
    file: 'appsscript.json',
    role: 'Manifiesto OAuth y Ejecución',
    details:
      'Configura zona horaria America/Caracas, runtime V8, servicios avanzados (People v1, Calendar v3), ejecución estricta USER_ACCESSING y alcances mínimos necesarios (Sheets, Groups, Calendar, Contacts, Drive, External Request).',
  },
  {
    file: 'Código.gs',
    role: 'Motor Servidor, Seguridad RBAC y Persistencia (~4.879 líneas)',
    details:
      'Gestiona doGet(), recuperación automática de Google Sheets en Drive, control de identidad por Google Groups/Staff_Users, CacheService de 3 s, admisión/egreso, clasificación etaria automática, SOAP/Flowsheets, Google Calendar Batch v3, People API, auditoría y sincronización Drive/Calendar/Telemetría.',
  },
  {
    file: 'CroquisArea.gs',
    role: 'Módulo Vectorial de Planta Física (316 líneas)',
    details:
      'Define tipos espaciales (cubículo, cama, pasillo, acceso, estación, configurable), catálogo de dependencias (descanso, sanitarios, farmacia, depósito), normalización geométrica, auto-organización inteligente y persistencia en Config.',
  },
  {
    file: 'Index.html',
    role: 'Aplicación Clínica SPA ES5 (~5.671 líneas)',
    details:
      'Cargador progresivo en 7 etapas compatible con el sandbox de Apps Script, sondeo continuo cada 3 s, renderizado de camas y croquis escalado con tooltip, editor arrastrable con redimensionamiento proporcional, gráfica multiparámetro Canvas, directorio con autocompletado etario y consola RBAC.',
  },
  {
    file: 'Sistema Local Python + HTML (LAN)',
    role: 'Adquisición Directa y Análisis de Telemetría',
    details:
      'Componente externo desplegado en la red clínica local. Captura tramas de signos vitales directamente desde monitores multiparámetro por IP, almacena series temporales y evalúa alarmas/tendencias localmente, alimentando las vistas HTML de sala y el Visor Web enlazado desde el portal.',
  },
];

export function InstitutionalDocument() {
  const [expanded, setExpanded] = useState<ExpandedModalState | null>(null);
  const [opsScreen, setOpsScreen] = useState<'guardias' | 'directorio' | 'directorio_interno'>('guardias');
  const [govScreen, setGovScreen] = useState<'admin_tel' | 'financiero'>('admin_tel');
  const [pdfProgress, setPdfProgress] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState<string | null>(null);

  const scrollToChapter = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const opsScreenConfig = {
    guardias: {
      src: '/api/gas/preview?docSection=guardias&embed=1',
      title: 'Roles de Guardia Automatizados (Google Calendar v3)',
      caption:
        'Vista diaria de guardias sincronizada con los calendarios de Intensivistas, Residentes, Enfermería y Otras Especialidades, con permisos de lectura asignados automáticamente a cada cuenta autorizada.',
    },
    directorio: {
      src: '/api/gas/preview?docSection=directorio&embed=1',
      title: 'Directorio Médico Integrado (Google Contacts / People API)',
      caption:
        'Consulta unificada de médicos tratantes e interconsultantes enriquecida con Google Contacts y la nómina de la unidad, con contacto telefónico o WhatsApp directo.',
    },
    directorio_interno: {
      src: '/api/gas/preview?docSection=directorio_interno&embed=1',
      title: 'Directorio Interno y Extensiones Clínicas Hospitalarias',
      caption:
        'Índice operativo de extensiones prioritarias (Laboratorio STAT, Imagenología, Hemoterapia, Emergencia, Estación de Enfermería) para escalamiento inmediato durante la guardia.',
    },
  }[opsScreen];

  const govScreenConfig = {
    admin_tel: {
      src: '/api/gas/preview?docSection=admin&docFocus=telemetry&embed=1',
      title: 'Gobernanza RBAC y Autorizaciones del Visor Web de Telemetría',
      caption:
        'Panel de Configuración donde Jefatura define la URL base del Visor Web, el intervalo de rotación y sincroniza TELEMETRY_AUTHORIZED_USERS + permisos Drive para usuarios con Acceso Clínico y Telemetría.',
    },
    financiero: {
      src: '/api/gas/preview?docSection=financiero&embed=1',
      title: 'Gestión de Honorarios Clínicos y Control por Especialista',
      caption:
        'Registro auditable de honorarios, retenciones y liquidaciones vinculadas a camas y períodos de guardia, accesible de forma privada según rol y correo autenticado.',
    },
  }[govScreen];

  const handleExportPdf = async () => {
    if (pdfProgress) return;
    setPrintNotice(null);
    setPdfProgress('Iniciando generación de PDF...');
    try {
      await exportInstitutionalDocumentPdf({
        figures: {
          '01': {
            figureNumber: '01',
            title: 'Registro de Pacientes, Indicadores en Tiempo Real y Tarjetas de Camas por Ala',
            caption:
              'Pantalla real de Pacientes y Ocupación. Cada tarjeta muestra severidad clínica, soporte ventilatorio, aislamiento, médico tratante y enlace directo al visor de telemetría de la cama.',
          },
          '02': {
            figureNumber: '02',
            title: 'Croquis Escalado en Ocupación (Sin Cuadrícula ni Marco)',
            caption:
              'Visualización completa bajo la barra separadora: relleno interior exclusivo en camas ocupadas, dependencias asociadas y tooltip informativo por cama.',
          },
          '03': {
            figureNumber: '03',
            title: 'Editor Vectorial del Croquis (CroquisArea.gs)',
            caption:
              'Modal administrativo con cuadrícula magnética, arrastre, redimensionamiento proporcional (Shift), auto-alineación en servidor y cubículos configurables.',
          },
          '04': {
            figureNumber: '04',
            title: 'Tablero de Estadísticas Clínicas, Gravedad APACHE II / SOFA y Distribución Etaria',
            caption:
              'Vista en tiempo real de indicadores de calidad y complejidad diagnóstica calculados directamente desde las tablas Beds y Patients.',
          },
          '05': {
            figureNumber: '05',
            title: 'Acceso Clínico · Monitor Local y Botón a Visor Web por Cama',
            caption:
              'Sub-vista de Monitor Local con trazado multiparámetro, parámetros hemodinámicos sincronizados cada 3 s y acceso directo al Visor Web externo con ?mode=visor_por_cama&bed=UTI-02.',
          },
          '06': {
            figureNumber: '06',
            title: 'Historia Clínica Electrónica (SOAP) y Médicos Tratantes por Edad',
            caption:
              'Registro estructurado Subjetivo/Objetivo/Análisis/Plan y asignación nominal de tratantes filtrada por perfil etario.',
          },
          '07': {
            figureNumber: '07',
            title: 'Chat Institucional por Ingreso y Sala Virtual de Junta Médica (UTI-02)',
            caption:
              'Canal clínico oficial abierto automáticamente por cada ingreso hospitalario, con acceso restringido al personal médico autorizado y respaldo de alertas urgentes para decisiones consensuadas.',
          },
          '08': {
            figureNumber: '08',
            title: opsScreenConfig.title,
            caption: opsScreenConfig.caption,
          },
          '09': {
            figureNumber: '09',
            title: govScreenConfig.title,
            caption: govScreenConfig.caption,
          },
        },
        telemetrySpec: TELEMETRY_SPEC_ROWS,
        codeModules: CODE_MODULES_MATRIX,
        sheetTabs: SHEET_TABS_MATRIX,
        onProgress: (label) => setPdfProgress(label),
      });
    } catch {
      setPrintNotice('No se pudo completar la descarga del PDF en este navegador.');
    } finally {
      setPdfProgress(null);
    }
  };

  const handleNativePrint = () => {
    setPrintNotice(null);
    try {
      window.print();
      if (window.self !== window.top) {
        setPrintNotice('Si la vista previa restringe la ventana de impresión del navegador, utiliza el botón Descargar PDF.');
      }
    } catch {
      setPrintNotice('La impresión directa está restringida en este marco; utiliza el botón Descargar PDF.');
    }
  };

  return (
    <div className="bg-[#F8FAFC] text-slate-900 min-h-screen">
      {/* Sub-barra editorial del documento */}
      <div className="no-print bg-white border-b border-slate-200 px-4 lg:px-8 py-3">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <FileText className="w-4 h-4 text-[#0B2D52] shrink-0" />
            <div className="text-xs text-slate-600 truncate">
              <span className="font-semibold text-[#0B2D52]">Documento Técnico e Institucional</span>
              <span className="mx-2 text-slate-300">|</span>
              <span>Proyecto Global HCE Digital · Unidad de Terapia Intensiva</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportPdf}
              disabled={Boolean(pdfProgress)}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-md bg-[#0B2D52] hover:bg-[#071F3A] disabled:opacity-70 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {pdfProgress ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{pdfProgress}</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar PDF</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleNativePrint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir</span>
            </button>
          </div>
        </div>
        {printNotice && (
          <div className="max-w-[1440px] mx-auto mt-2 text-[11px] text-[#0B2D52] bg-sky-50 border border-sky-200 px-3 py-1.5 rounded">
            {printNotice}
          </div>
        )}
      </div>

      {/* Cuerpo Editorial: Índice fijo lateral + Dossier */}
      <div className="max-w-[1440px] mx-auto px-4 lg:px-8 py-8 lg:py-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10">
        {/* Índice lateral de navegación */}
        <aside className="no-print lg:col-span-3">
          <div className="lg:sticky lg:top-6 bg-white border border-slate-200 p-5 space-y-5">
            <div>
              <div className="text-[11px] font-mono uppercase tracking-[0.14em] text-slate-500">
                Tabla de Contenido
              </div>
              <div className="text-sm font-display font-bold text-[#0B2D52] mt-1">
                Arquitectura y Operación HCE Digital
              </div>
            </div>

            <nav className="space-y-1 border-t border-slate-100 pt-3">
              {CHAPTERS.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => scrollToChapter(ch.id)}
                  className="w-full text-left px-2.5 py-2 rounded hover:bg-slate-50 transition-colors flex items-baseline gap-2.5 group"
                >
                  <span className="font-mono text-[11px] font-semibold text-[#0D9488] tabular-nums shrink-0">
                    {ch.num}
                  </span>
                  <span className="text-xs font-medium text-slate-700 group-hover:text-[#0B2D52] leading-snug">
                    {ch.title}
                  </span>
                </button>
              ))}
            </nav>

            <div className="border-t border-slate-100 pt-4 space-y-2 text-[11px] text-slate-500 leading-relaxed">
              <div className="font-semibold text-slate-700">Pantallas Reales Integradas</div>
              <p>
                Cada figura incrusta la interfaz viva del módulo correspondiente desde el entorno{' '}
                <span className="font-mono text-slate-700">Index.html</span>. Usa{' '}
                <strong className="text-slate-700">Ampliar pantalla real</strong> para interactuar a tamaño completo.
              </p>
            </div>
          </div>
        </aside>

        {/* Columna principal del documento */}
        <article className="lg:col-span-9 space-y-12">
          {/* Portada Institucional */}
          <header className="bg-white border border-slate-200 p-7 lg:p-10 space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-6 border-b border-slate-200 pb-6">
              <div className="flex items-center gap-4">
                <img
                  src="/assets/aistudio/IMG_1890_49092bc7.jpg"
                  alt="Hospital de Clínicas del Este"
                  className="w-14 h-14 object-contain border border-slate-200 bg-white p-1 shrink-0"
                />
                <div>
                  <div className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#0D9488] font-semibold">
                    Hospital de Clínicas del Este · Porlamar
                  </div>
                  <div className="text-sm font-medium text-slate-600 mt-0.5">
                    Unidad de Medicina Crítica y Terapia Intensiva · Proyecto Global HCE Digital
                  </div>
                </div>
              </div>

              <div className="text-left sm:text-right font-mono text-[11px] text-slate-500 space-y-0.5 tabular-nums">
                <div>REFERENCIA: HCE-UTI-DOC-2026</div>
                <div>PLATAFORMA: APPS SCRIPT + PYTHON/HTML LAN</div>
                <div>COSTO INFRAESTRUCTURA CLOUD: $0 / MES</div>
              </div>
            </div>

            <div className="max-w-3xl space-y-4">
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-[#0B2D52] leading-tight">
                Sistema Institucional de Historia Clínica Electrónica, Control de Calidad y Telemetría en Tiempo Real
              </h1>
              <p className="text-sm sm:text-base text-slate-700 leading-relaxed">
                Este documento describe el propósito médico-legal, la arquitectura tecnológica y la función específica de
                cada componente de código del ecosistema <strong>HCE Digital</strong> para Terapia Intensiva: el portal
                clínico sobre infraestructura Google Apps Script, el Visor Web centralizado de monitores y su articulación
                con el sistema local basado en <strong>Python y HTML</strong> para la adquisición, registro y análisis
                directo de signos vitales en red clínica.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-slate-100">
              <div className="pt-3">
                <div className="font-mono text-[11px] uppercase tracking-wider text-slate-500">Resguardo Legal</div>
                <div className="text-sm font-bold text-[#0B2D52] mt-1">Secreto Médico y Custodia</div>
                <div className="text-xs text-slate-600 mt-1">
                  Sustituye chats comerciales por canales auditados con identidad Google nominal.
                </div>
              </div>
              <div className="pt-3">
                <div className="font-mono text-[11px] uppercase tracking-wider text-slate-500">Calidad Asistencial</div>
                <div className="text-sm font-bold text-[#0B2D52] mt-1">Indicadores y Complejidad</div>
                <div className="text-xs text-slate-600 mt-1">
                  Supervisión de ocupación, APACHE II, SOFA, ventilación y capacidad resolutiva.
                </div>
              </div>
              <div className="pt-3">
                <div className="font-mono text-[11px] uppercase tracking-wider text-slate-500">Coordinación 24/7</div>
                <div className="text-sm font-bold text-[#0B2D52] mt-1">Guardias y Directorios</div>
                <div className="text-xs text-slate-600 mt-1">
                  Calendarios sincronizados, permisos automáticos y contacto directo por especialidad.
                </div>
              </div>
              <div className="pt-3">
                <div className="font-mono text-[11px] uppercase tracking-wider text-slate-500">Tiempo Real</div>
                <div className="text-sm font-bold text-[#0B2D52] mt-1">Telemetría Híbrida</div>
                <div className="text-xs text-slate-600 mt-1">
                  Adquisición LAN en Python/HTML vinculada por cubículo e IP al visor autorizado.
                </div>
              </div>
            </div>
          </header>

          {/* 01. Propósito Institucional y Secreto Médico */}
          <section id="cap-01" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-6">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">01</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Propósito Institucional, Secreto Médico y Control de Identidad
                </h2>
              </div>
              <Lock className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              <div className="lg:col-span-7 space-y-4 text-sm text-slate-700 leading-relaxed">
                <p>
                  En la práctica clínica contemporánea, el intercambio de evoluciones, resultados críticos y fotografías
                  de monitores a través de plataformas de mensajería pública expone datos sensibles fuera del perímetro
                  institucional, vulnerando la confidencialidad protegida por ley como <strong>secreto médico</strong>.
                </p>
                <p>
                  La presente adecuación tecnológica establece un <strong>canal institucional exclusivo</strong> sobre la
                  infraestructura de Google Workspace y Google Apps Script. Cada médico, residente o enfermero accede desde
                  su dispositivo personal utilizando su propia cuenta Google verificada; el sistema no almacena contraseñas
                  locales ni depende de enlaces anónimos.
                </p>
                <p>
                  En <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 text-[#0B2D52]">appsscript.json</span>,
                  la aplicación se declara con <span className="font-mono text-xs">executeAs: USER_ACCESSING</span>. Al
                  abrir el portal, <span className="font-mono text-xs">doGet()</span> y{' '}
                  <span className="font-mono text-xs">resolveCurrentUser_()</span> en{' '}
                  <span className="font-mono text-xs">Código.gs</span> verifican la sesión activa contra{' '}
                  <strong>Google Groups</strong> y la tabla{' '}
                  <span className="font-mono text-xs">Staff_Users</span>, habilitando únicamente las secciones del menú
                  autorizadas para su perfil y dejando rastro nominal de toda lectura o registro clínico en{' '}
                  <span className="font-mono text-xs">Audit_Log</span>.
                </p>
              </div>

              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 p-5 space-y-4">
                <div className="text-xs font-mono uppercase tracking-wider text-[#0B2D52] font-semibold">
                  Controles de Resguardo en Código
                </div>
                <ul className="space-y-3 text-xs text-slate-700 leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0 mt-0.5" />
                    <div>
                      <strong>Bloqueo de cuentas externas:</strong> cuentas no registradas en Google Groups ni{' '}
                      <span className="font-mono">Staff_Users</span> reciben el estado{' '}
                      <span className="font-mono">pending</span> y no acceden al snapshot clínico.
                    </div>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0 mt-0.5" />
                    <div>
                      <strong>Propiedad institucional de los datos:</strong> toda la información reside en un único
                      Google Sheet custodiado por la clínica, sin copias locales persistentes en mensajería de terceros.
                    </div>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <ShieldCheck className="w-4 h-4 text-[#0D9488] shrink-0 mt-0.5" />
                    <div>
                      <strong>Sincronización automática de ACL:</strong> al modificar permisos RBAC, el servidor propaga
                      autorizaciones hacia Drive, Google Calendar y el Visor Web de Telemetría.
                    </div>
                  </li>
                </ul>
              </div>
            </div>
          </section>

          {/* 02. Arquitectura Global HCE Digital */}
          <section id="cap-02" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-6">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">02</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Arquitectura Global del Proyecto HCE Digital (Ecosistema Integrado)
                </h2>
              </div>
              <Layers className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <p className="text-sm text-slate-700 leading-relaxed max-w-4xl">
              El proyecto global <strong>HCE Digital</strong> integra tres capas especializadas que separan la captura
              de señales biomédicas de alta frecuencia en la red hospitalaria, la visualización multiparámetro y la
              gestión clínica-administrativa segura en la nube institucional.
            </p>

            {/* Diagrama de arquitectura limpio SVG */}
            <div className="print-break-inside-avoid border border-slate-200 bg-slate-50/70 p-5">
              <div className="font-mono text-[11px] uppercase tracking-wider text-slate-500 mb-4">
                Esquema de Flujo de Datos e Identidad · Capas 1, 2 y 3
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
                {/* Capa 1 */}
                <div className="bg-white border border-slate-200 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] font-bold text-[#0D9488]">CAPA 01 · LAN HOSPITALARIA</span>
                      <Cpu className="w-4 h-4 text-[#0B2D52]" />
                    </div>
                    <h3 className="font-display text-sm font-bold text-[#0B2D52] mt-1.5">
                      Sistema Local Python + HTML
                    </h3>
                    <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                      Ejecuta en servidor o estación dentro de la subred clínica (ej. monitores{' '}
                      <span className="font-mono text-slate-800">172.17.4.101</span>). Recolecta signos vitales y curvas
                      directamente de cada equipo, procesa tendencias/alarmas y despliega vistas HTML locales de baja latencia.
                    </p>
                  </div>
                  <div className="border-t border-slate-100 pt-2.5 font-mono text-[11px] text-slate-500">
                    Salida: Series vitales + IP/Cama → Visor Central
                  </div>
                </div>

                {/* Capa 2 */}
                <div className="bg-white border border-slate-200 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] font-bold text-[#0D9488]">CAPA 02 · VISOR TELEMETRÍA</span>
                      <Activity className="w-4 h-4 text-[#0B2D52]" />
                    </div>
                    <h3 className="font-display text-sm font-bold text-[#0B2D52] mt-1.5">
                      Visor Web Central (Apps Script)
                    </h3>
                    <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                      Aplicación Web independiente (<span className="font-mono">?mode=central</span>,{' '}
                      <span className="font-mono">?mode=visor</span>,{' '}
                      <span className="font-mono">?mode=visor_por_cama&amp;bed=</span>) que presenta la grilla completa,
                      rotación en pantalla TV o el monitor individual de un paciente para médicos autorizados.
                    </p>
                  </div>
                  <div className="border-t border-slate-100 pt-2.5 font-mono text-[11px] text-slate-500">
                    Control: TELEMETRY_AUTHORIZED_USERS + Drive ACL
                  </div>
                </div>

                {/* Capa 3 */}
                <div className="bg-white border border-slate-200 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] font-bold text-[#0D9488]">CAPA 03 · PORTAL CLÍNICO</span>
                      <Database className="w-4 h-4 text-[#0B2D52]" />
                    </div>
                    <h3 className="font-display text-sm font-bold text-[#0B2D52] mt-1.5">
                      Intranet UTI (Apps Script + Sheets)
                    </h3>
                    <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
                      Coordina ocupación, croquis vectorial, historias SOAP, controles horarios, estadísticas de
                      calidad, roles de guardia en Google Calendar, directorio People API, mensajería interna y honorarios.
                    </p>
                  </div>
                  <div className="border-t border-slate-100 pt-2.5 font-mono text-[11px] text-slate-500">
                    Núcleo: Código.gs + CroquisArea.gs + Index.html
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* 03. Ocupación y Croquis Clínico */}
          <section id="cap-03" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-7">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">03</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Control de Camas, Ocupación y Croquis Vectorial del Área
                </h2>
              </div>
              <LayoutGrid className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="space-y-3 text-sm text-slate-700 leading-relaxed max-w-4xl">
              <p>
                La pantalla principal <strong>Pacientes y Ocupación</strong> (<span className="font-mono text-xs">renderOccupancy()</span>)
                agrupa las camas configuradas por alas clínicas (<em>Polivalente, Pediátrica, Coronaria, Neonatal,
                Aislamiento</em>) y mantiene un sondeo automático cada 3 segundos respaldado por{' '}
                <span className="font-mono text-xs">CacheService</span> en el servidor para responder con latencia
                mínima sin agotar cuotas de lectura de Google Sheets.
              </p>
              <p>
                Desde cada tarjeta de cama ocupada el equipo clínico ejecuta tres acciones críticas: consultar el{' '}
                <strong>Acceso Clínico</strong> del paciente, abrir directamente su{' '}
                <strong>Visor de Telemetría</strong> en hoja completa (construyendo el parámetro{' '}
                <span className="font-mono text-xs">?mode=visor_por_cama&amp;bed=&lt;CAMA&gt;</span>), o tramitar el
                egreso y liberar/higienizar el cubículo (<span className="font-mono text-xs">admitPatient()</span>,{' '}
                <span className="font-mono text-xs">dischargePatient()</span>,{' '}
                <span className="font-mono text-xs">markBedReady()</span>).
              </p>
            </div>

            <RealScreenFrame
              figureNumber="01"
              title="Registro de Pacientes, Indicadores en Tiempo Real y Tarjetas de Camas por Ala"
              caption="Pantalla real de Pacientes y Ocupación. Cada tarjeta muestra severidad clínica, soporte ventilatorio, aislamiento, médico tratante y enlace directo al visor de telemetría de la cama."
              previewSrc="/api/gas/preview?docSection=ocupacion&embed=1"
              onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
            />

            <div className="space-y-3 text-sm text-slate-700 leading-relaxed max-w-4xl pt-2">
              <p>
                Debajo de la barra separadora en <strong>Pacientes y Ocupación</strong>, el sistema escala la planta física
                completa definida en el módulo independiente <span className="font-mono text-xs">CroquisArea.gs</span>.
                Para lectura clínica inmediata sin ruido visual, la vista asistencial retira la cuadrícula de edición y el
                marco exterior: las camas clínicas ocupadas se muestran con relleno de su color de estado, mientras que las
                disponibles permanecen en blanco conservando únicamente la línea de borde. Al pasar el puntero sobre un
                cubículo ocupado (<span className="font-mono text-xs">showOccSketchTooltip()</span>), se despliega la ficha
                rápida con nombre del paciente, severidad y condición ventilatoria.
              </p>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <RealScreenFrame
                figureNumber="02"
                title="Croquis Escalado en Ocupación (Sin Cuadrícula ni Marco)"
                caption="Visualización completa bajo la barra separadora: relleno interior exclusivo en camas ocupadas, dependencias asociadas y tooltip informativo por cama."
                previewSrc="/api/gas/preview?docSection=ocupacion&docFocus=croquis&embed=1"
                virtualHeight={680}
                onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
              />

              <RealScreenFrame
                figureNumber="03"
                title="Editor Vectorial del Croquis (CroquisArea.gs)"
                caption="Modal administrativo con cuadrícula magnética, arrastre, redimensionamiento proporcional (Shift), auto-alineación en servidor y cubículos configurables (descanso, sanitarios, farmacia)."
                previewSrc="/api/gas/preview?docSection=admin&docModal=sketch&embed=1"
                virtualHeight={680}
                onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
              />
            </div>
          </section>

          {/* 04. Control de Calidad y Estratificación Etaria */}
          <section id="cap-04" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-7">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">04</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Control de Calidad Asistencial, Complejidad y Estratificación Etaria
                </h2>
              </div>
              <Stethoscope className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              <div className="lg:col-span-7 space-y-3 text-sm text-slate-700 leading-relaxed">
                <p>
                  El módulo de <strong>Estadísticas y Control de Calidad</strong> (<span className="font-mono text-xs">renderStats()</span>)
                  transforma los registros asistenciales diarios en indicadores objetivos de desempeño clínico: porcentaje
                  de ocupación, promedio de escalas de gravedad <strong>APACHE II</strong> y <strong>SOFA</strong>, carga
                  de ventilación mecánica invasiva, aislamientos y distribución etaria activa.
                </p>
                <p>
                  Estos datos permiten a la Coordinación auditar los tiempos de estancia, la complejidad diagnóstica
                  atendida y la tasa de éxito resolutivo del equipo médico y de enfermería sin procesar planillas manuales.
                </p>
              </div>
              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 p-4 text-xs text-slate-700 space-y-2 leading-relaxed">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#0B2D52] font-semibold">
                  Motor Etario (classifyPatientAgeServer_)
                </div>
                <p>
                  Clasifica automáticamente a cada paciente según{' '}
                  <span className="font-mono">AGE_CONFIG_JSON</span>: <strong>Neonato</strong> (a término hasta 28 días o
                  pretérmino &lt; 37 semanas hasta 28 días de edad corregida), <strong>Pediátrico</strong> (hasta 17 años
                  y 11 meses) y <strong>Adulto</strong> (&ge; 18 años), habilitando ajuste manual solo en edades límite.
                </p>
              </div>
            </div>

            <RealScreenFrame
              figureNumber="04"
              title="Tablero de Estadísticas Clínicas, Gravedad APACHE II / SOFA y Distribución Etaria"
              caption="Vista en tiempo real de indicadores de calidad y complejidad diagnóstica calculados directamente desde las tablas Beds y Patients."
              previewSrc="/api/gas/preview?docSection=estadisticas&embed=1"
              onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
            />
          </section>

          {/* 05. Acceso Clínico, SOAP y Telemetría */}
          <section id="cap-05" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-7">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">05</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Acceso Individual en Tiempo Real: Historia Clínica (SOAP) y Telemetría
                </h2>
              </div>
              <Activity className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="space-y-3 text-sm text-slate-700 leading-relaxed max-w-4xl">
              <p>
                La sección <strong>Acceso Clínico y Telemetría</strong> (<span className="font-mono text-xs">renderClinical()</span>)
                centraliza la atención nominal de cada paciente ingresado en tres sub-pestañas: <em>Monitor Local</em>{' '}
                (trazado ECG/SpO2 en elemento <span className="font-mono text-xs">&lt;canvas&gt;</span> + enlace al Visor
                Web externo), <em>Registros Horarios</em> (<span className="font-mono text-xs">saveFlowsheet()</span>) y{' '}
                <em>Historia Clínica / SOAP</em> (<span className="font-mono text-xs">saveMedicalRecord()</span>).
              </p>
              <p>
                Además, el bloque de <strong>Médicos Tratantes</strong> consulta el directorio institucional según la
                clasificación etaria del paciente (Neonato, Pediátrico o Adulto) ofreciendo autocompletado inteligente
                desde Google Contacts / Staff y permitiendo igualmente incorporar especialistas externos fuera de lista
                mediante <span className="font-mono text-xs">assignPatientTreatingDoctors()</span>.
              </p>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
              <RealScreenFrame
                figureNumber="05"
                title="Acceso Clínico · Monitor Local y Botón a Visor Web por Cama"
                caption="Sub-vista de Monitor Local con trazado multiparámetro, parámetros hemodinámicos sincronizados cada 3 s y acceso directo al Visor Web externo con ?mode=visor_por_cama&bed=UTI-02."
                previewSrc="/api/gas/preview?docSection=clinico&docTab=telemetria&embed=1"
                virtualHeight={720}
                onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
              />

              <RealScreenFrame
                figureNumber="06"
                title="Historia Clínica Electrónica (SOAP) y Médicos Tratantes por Edad"
                caption="Registro estructurado Subjetivo/Objetivo/Análisis/Plan y asignación nominal de tratantes filtrada por perfil etario."
                previewSrc="/api/gas/preview?docSection=clinico&docTab=historia&embed=1"
                virtualHeight={720}
                onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
              />
            </div>
          </section>

          {/* 06. Chat Institucional por Ingreso y Junta Médica Virtual */}
          <section id="cap-06" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-7">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">06</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Chat Institucional por Ingreso y Sala Virtual de Junta Médica
                </h2>
              </div>
              <MessageSquareText className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              <div className="lg:col-span-7 space-y-3 text-sm text-slate-700 leading-relaxed">
                <p>
                  El módulo de <strong>Chat Institucional</strong> (<span className="font-mono text-xs">renderChat()</span>{' '}
                  y <span className="font-mono text-xs">sendCaseMessage()</span>) constituye el{' '}
                  <strong>canal de comunicación oficial exclusivo</strong> para deliberar y documentar todos los aspectos
                  médicos de cada paciente, erradicando el uso de mensajería informal externa.
                </p>
                <p>
                  Al registrar un nuevo ingreso (<span className="font-mono text-xs">admitPatient()</span>), la plataforma
                  habilita automáticamente un <strong>canal nominal dedicado para ese paciente</strong> (vinculado por su
                  identificador de ingreso <span className="font-mono text-xs">channelId = pat.id</span> y etiqueta de
                  cama), junto al canal general del área. El acceso se encuentra{' '}
                  <strong>limitado exclusivamente al personal autorizado</strong> para el manejo médico mediante{' '}
                  <span className="font-mono text-xs">requireClinicalUser_(&#39;chat&#39;)</span>, identidad Google
                  verificada y reglas RBAC.
                </p>
                <p>
                  Al operar integrado sobre la misma sesión clínica que custodia signos vitales en tiempo real (
                  <span className="font-mono text-xs">Telemetry_Live</span>), controles horarios (
                  <span className="font-mono text-xs">Flowsheets</span>), evoluciones SOAP (
                  <span className="font-mono text-xs">Clinical_Records</span>) y alertas prioritarias (
                  <span className="font-mono text-xs">broadcastUrgentAlert()</span>), el chat funciona como una{' '}
                  <strong>sala virtual de junta médica</strong> que permite a intensivistas, interconsultantes,
                  residentes y enfermería evaluar datos objetivos y acordar un <strong>manejo médico consensuado</strong>{' '}
                  con trazabilidad nominal en <span className="font-mono text-xs">Messages</span>.
                </p>
              </div>

              <div className="lg:col-span-5 bg-slate-50 border border-slate-200 p-5 space-y-3 text-xs text-slate-700 leading-relaxed">
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#0B2D52] font-semibold">
                  Mecanismos de Junta Médica y Resguardo
                </div>
                <ul className="space-y-2.5 list-disc list-inside">
                  <li>
                    <strong>Hilo automático por ingreso:</strong> cada paciente activo despliega su propio canal
                    aislado (<span className="font-mono">UTI-02 · Nombre</span>) durante toda su estancia.
                  </li>
                  <li>
                    <strong>Identidad verificada y límite RBAC:</strong> solo cuentas habilitadas en el rubro{' '}
                    <span className="font-mono">chat</span> leen, opinan o emiten alertas urgentes con firma nominal.
                  </li>
                  <li>
                    <strong>Soporte de datos clínicos:</strong> los criterios emitidos en la junta se apoyan
                    directamente en la telemetría, escalas APACHE II/SOFA y balances horarios del mismo expediente.
                  </li>
                  <li>
                    <strong>Escalamiento urgente auditable:</strong> el panel lateral de alertas difunde avisos de
                    prioridad crítica con acuse de recibo nominal (<span className="font-mono">acknowledgeAlert()</span>).
                  </li>
                </ul>
              </div>
            </div>

            <RealScreenFrame
              figureNumber="07"
              title="Chat Institucional por Ingreso y Sala Virtual de Junta Médica (UTI-02)"
              caption="Pantalla real del Chat Clínico abierto en el canal dedicado del ingreso UTI-02: discusión interdisciplinaria entre Intensivista, Cardiología, Enfermería y Jefatura junto al sistema de Alertas Urgentes."
              previewSrc="/api/gas/preview?docSection=chat&docChannel=pat_02&embed=1"
              onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
            />
          </section>

          {/* 07. Sistema Local Python + HTML y Visor Web */}
          <section id="cap-07" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-6">
            <div className="flex items-baseline justify-between border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">07</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Sistema Local Python + HTML y Protocolo del Visor Web de Telemetría
                </h2>
              </div>
              <Cpu className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              <div className="lg:col-span-6 space-y-3 text-sm text-slate-700 leading-relaxed">
                <h3 className="font-display text-base font-bold text-[#0B2D52]">
                  Rol del Sistema Local Basado en Python + HTML
                </h3>
                <p>
                  Debido a que los equipos de monitorización multiparámetro transmiten tramas continuas de red (HL7 /
                  paquetes propietarios TCP/UDP sobre subredes clínicas locales como{' '}
                  <span className="font-mono text-xs">172.17.4.x</span>) inaccesibles desde la nube pública, el proyecto
                  global <strong>HCE Digital</strong> incorpora un servidor local escrito en <strong>Python</strong> con
                  interfaz <strong>HTML</strong> dentro de la red hospitalaria:
                </p>
                <ul className="space-y-2 text-xs text-slate-700 list-disc list-inside leading-relaxed">
                  <li>
                    <strong>Adquisición directa por IP de monitor:</strong> consulta de manera continua cada monitor
                    vinculado a su cubículo, extrayendo curvas ECG/pletismografía y parámetros numéricos en tiempo real.
                  </li>
                  <li>
                    <strong>Registro continuo y análisis local:</strong> almacena series históricas de signos vitales,
                    detecta desaturaciones, episodios de hipotensión o variaciones sostenidas de frecuencia y calcula
                    tendencias para evaluación clínica y auditoría.
                  </li>
                  <li>
                    <strong>Central local HTML e integración WebApp:</strong> proyecta la estación central en monitores de
                    enfermería de la unidad y publica el estado normalizado hacia el Visor Web en Apps Script.
                  </li>
                </ul>
                <p className="text-xs text-slate-500 border-t border-slate-100 pt-2.5">
                  Nota técnica: el demonio Python + HTML reside en el servidor LAN del hospital (fuera de este paquete de
                  Apps Script) y se articula con el portal mediante la configuración{' '}
                  <span className="font-mono">TELEMETRY_CONFIG_JSON</span> y el estándar estricto de URLs del visor.
                </p>
              </div>

              <div className="lg:col-span-6 space-y-3">
                <h3 className="font-display text-base font-bold text-[#0B2D52]">
                  Estándar de Enlaces al Visor Web (buildTelemetryViewerUrl_)
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Tanto el servidor (<span className="font-mono">Código.gs</span>) como el cliente (
                  <span className="font-mono">Index.html</span>) generan enlaces hacia el Visor Web respetando el orden de
                  precedencia (<span className="font-mono">wall=1 / visor</span> &rarr;{' '}
                  <span className="font-mono">visor_por_cama</span> &rarr; <span className="font-mono">central</span>) y
                  codificando cada parámetro con <span className="font-mono">encodeURIComponent()</span> sin parámetros
                  inventados:
                </p>
                <div className="border border-slate-200 overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2 px-3 font-semibold">Escenario</th>
                        <th className="py-2 px-3 font-semibold">Formato Estándar</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {TELEMETRY_SPEC_ROWS.map((row) => (
                        <tr key={row.scenario}>
                          <td className="py-2.5 px-3 align-top">
                            <div className="font-medium text-slate-800">{row.scenario}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{row.rule}</div>
                          </td>
                          <td className="py-2.5 px-3 align-top font-mono text-[11px] text-[#0B2D52] break-all">
                            {row.url}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </section>

          {/* 08. Guardias y Directorios Operativos */}
          <section id="cap-08" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">08</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Automatización de Roles de Guardia y Directorios Operativos
                </h2>
              </div>
              <Calendar className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="space-y-3 text-sm text-slate-700 leading-relaxed max-w-4xl">
              <p>
                El módulo <span className="font-mono text-xs">fetchCalendarBundleFast_()</span> consulta en paralelo todos
                los calendarios de guardia (Intensivistas, Residentes, Enfermería y Otras Especialidades) mediante la
                API Batch de Google Calendar v3, manteniendo visible al equipo activo del día o semana y permitiendo crear
                turnos directamente (<span className="font-mono text-xs">createCalendarShift()</span>). Al guardar accesos,{' '}
                <span className="font-mono text-xs">syncGuardiasCalendarPermissions_()</span> otorga permisos de lectura
                automáticos en esos calendarios a todo usuario habilitado en Roles de Guardia.
              </p>
              <p>
                En paralelo, <span className="font-mono text-xs">getDirectoryContacts()</span> consulta{' '}
                <strong>Google People API</strong> y la tabla de extensiones internas para localizar de inmediato a
                especialistas, laboratorio o banco de sangre sin buscar números en chats personales.
              </p>
            </div>

            <div className="no-print flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs font-medium text-slate-500 mr-1">Explorar pantalla real:</span>
              <button
                type="button"
                onClick={() => setOpsScreen('guardias')}
                className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
                  opsScreen === 'guardias'
                    ? 'bg-[#0B2D52] text-white border-[#0B2D52]'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Roles de Guardia
              </button>
              <button
                type="button"
                onClick={() => setOpsScreen('directorio')}
                className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
                  opsScreen === 'directorio'
                    ? 'bg-[#0B2D52] text-white border-[#0B2D52]'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Directorio Médico (People API)
              </button>
              <button
                type="button"
                onClick={() => setOpsScreen('directorio_interno')}
                className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
                  opsScreen === 'directorio_interno'
                    ? 'bg-[#0B2D52] text-white border-[#0B2D52]'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Directorio Interno / Extensiones
              </button>
            </div>

            <RealScreenFrame
              figureNumber="08"
              title={opsScreenConfig.title}
              caption={opsScreenConfig.caption}
              previewSrc={opsScreenConfig.src}
              onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
            />
          </section>

          {/* 09. Gobernanza RBAC, Control Financiero y Matriz Completa */}
          <section id="cap-09" className="bg-white border border-slate-200 p-7 lg:p-9 space-y-7">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-sm font-bold text-[#0D9488] tabular-nums">09</span>
                <h2 className="font-display text-xl font-bold text-[#0B2D52]">
                  Gobernanza RBAC, Autorización de Telemetría y Matriz Técnica
                </h2>
              </div>
              <CheckCircle2 className="w-4 h-4 text-slate-400 shrink-0" />
            </div>

            <div className="space-y-3 text-sm text-slate-700 leading-relaxed max-w-4xl">
              <p>
                La consola administrativa (<strong>Configuración y Gobernanza</strong>) resuelve la operación integral sin
                intervención de código: define rubros RBAC y sus secciones permitidas (<span className="font-mono text-xs">updateGroupConfig()</span>),
                recupera automáticamente la hoja de cálculo maestra en Google Drive ante cambios de cuenta (
                <span className="font-mono text-xs">recoverBestDatabaseSpreadsheetForOwner_()</span>), gestiona la URL
                predeterminada del Visor Web de Telemetría y sincroniza mediante{' '}
                <span className="font-mono text-xs">syncTelemetryAccessPermissions_()</span> la lista blanca{' '}
                <span className="font-mono text-xs">TELEMETRY_AUTHORIZED_USERS</span> para todos los usuarios con acceso
                a <em>Acceso Clínico y Telemetría</em>.
              </p>
            </div>

            <div className="no-print flex flex-wrap items-center gap-2 pt-1">
              <span className="text-xs font-medium text-slate-500 mr-1">Explorar pantalla real:</span>
              <button
                type="button"
                onClick={() => setGovScreen('admin_tel')}
                className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
                  govScreen === 'admin_tel'
                    ? 'bg-[#0B2D52] text-white border-[#0B2D52]'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Configuración y Telemetría
              </button>
              <button
                type="button"
                onClick={() => setGovScreen('financiero')}
                className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors ${
                  govScreen === 'financiero'
                    ? 'bg-[#0B2D52] text-white border-[#0B2D52]'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Control Financiero
              </button>
            </div>

            <RealScreenFrame
              figureNumber="09"
              title={govScreenConfig.title}
              caption={govScreenConfig.caption}
              previewSrc={govScreenConfig.src}
              onExpand={(src, title, caption) => setExpanded({ src, title, caption })}
            />

            {/* Matriz de Archivos del Proyecto */}
            <div className="space-y-3 pt-4">
              <h3 className="font-display text-base font-bold text-[#0B2D52]">
                Matriz de Archivos y Función en el Ecosistema HCE Digital
              </h3>
              <div className="border border-slate-200 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2.5 px-4 font-semibold w-48">Componente / Archivo</th>
                      <th className="py-2.5 px-4 font-semibold w-56">Responsabilidad</th>
                      <th className="py-2.5 px-4 font-semibold">Funciones Clave y Alcance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {CODE_MODULES_MATRIX.map((mod) => (
                      <tr key={mod.file} className="align-top">
                        <td className="py-3 px-4 font-mono font-semibold text-[#0B2D52]">{mod.file}</td>
                        <td className="py-3 px-4 font-medium text-slate-800">{mod.role}</td>
                        <td className="py-3 px-4 text-slate-600 leading-relaxed">{mod.details}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Matriz de las 12 Pestañas de Google Sheets */}
            <div className="space-y-3 pt-2">
              <h3 className="font-display text-base font-bold text-[#0B2D52]">
                Modelo Relacional sobre Google Sheets (12 Tablas Persistentes)
              </h3>
              <div className="border border-slate-200 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2.5 px-4 font-semibold w-40">Pestaña Sheet</th>
                      <th className="py-2.5 px-4 font-semibold w-44">Constante Código.gs</th>
                      <th className="py-2.5 px-4 font-semibold">Datos Custodiados y Uso Clínico</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {SHEET_TABS_MATRIX.map((row) => (
                      <tr key={row.tab} className="align-top">
                        <td className="py-2.5 px-4 font-mono font-semibold text-[#0B2D52]">{row.tab}</td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-[#0D9488]">{row.constant}</td>
                        <td className="py-2.5 px-4 text-slate-600 leading-relaxed">{row.purpose}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </article>
      </div>

      {/* Modal interactivo a tamaño completo para cualquier pantalla real */}
      {expanded && (
        <div
          className="no-print fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={expanded.title}
        >
          <div className="bg-white border border-slate-300 w-full max-w-[1440px] h-[90vh] flex flex-col shadow-2xl">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm font-display font-bold text-[#0B2D52] truncate">
                  {expanded.title}
                </div>
                <div className="text-xs text-slate-500 truncate">{expanded.caption}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={expanded.src}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 whitespace-nowrap"
                >
                  <span>Abrir pestaña</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => setExpanded(null)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0B2D52] hover:bg-[#071F3A] text-white text-xs font-semibold whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cerrar</span>
                </button>
              </div>
            </div>
            <iframe
              src={expanded.src}
              title={expanded.title}
              className="flex-1 w-full border-0 bg-white"
            />
          </div>
        </div>
      )}
    </div>
  );
}
