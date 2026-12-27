import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';

export interface PdfFigureMeta {
  figureNumber: string;
  title: string;
  caption: string;
}

export interface PdfExportPayload {
  figures: Record<string, PdfFigureMeta>;
  telemetrySpec: Array<{ scenario: string; url: string; rule: string }>;
  codeModules: Array<{ file: string; role: string; details: string }>;
  sheetTabs: Array<{ tab: string; constant: string; purpose: string }>;
  onProgress?: (label: string) => void;
}

interface CapturedFigureImage {
  dataUrl: string;
  width: number;
  height: number;
}

function sanitizePdfText(text: string): string {
  return String(text || '')
    .replaceAll('\u2265', '>=')
    .replaceAll('\u2264', '<=')
    .replaceAll('\u2192', '->')
    .replaceAll('\u2014', '-')
    .replaceAll('\u2013', '-');
}

async function loadImageAsDataUrl(url: string): Promise<string | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || 160;
    canvas.height = img.naturalHeight || 160;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.9);
  } catch {
    return null;
  }
}

async function captureIframeScreen(figNum: string): Promise<CapturedFigureImage | null> {
  try {
    const iframe = document.querySelector(`iframe[data-doc-fig="${figNum}"]`) as HTMLIFrameElement | null;
    if (!iframe) return null;
    const win = iframe.contentWindow as (Window & { STATE?: { bootCompleted?: boolean } }) | null;
    const doc = iframe.contentDocument;
    if (!win || !doc || !doc.documentElement) return null;

    // Wait up to 3.5s for preview shim boot completion inside iframe
    for (let i = 0; i < 35; i++) {
      if (win.STATE?.bootCompleted) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 260));

    const vw = Number(iframe.style.width?.replace('px', '')) || 1280;
    const vh = Number(iframe.style.height?.replace('px', '')) || 760;
    const scrollY = win.scrollY || doc.documentElement.scrollTop || 0;

    const canvas = await html2canvas(doc.documentElement, {
      windowWidth: vw,
      windowHeight: vh,
      width: vw,
      height: vh,
      x: 0,
      y: scrollY,
      scrollX: 0,
      scrollY: -scrollY,
      scale: 1.25,
      useCORS: true,
      backgroundColor: '#F8FAFC',
      logging: false,
    });

    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.86),
      width: canvas.width,
      height: canvas.height,
    };
  } catch {
    return null;
  }
}

export async function exportInstitutionalDocumentPdf(payload: PdfExportPayload): Promise<void> {
  const { figures, telemetrySpec, codeModules, sheetTabs, onProgress } = payload;
  const figOrder = ['01', '02', '03', '04', '05', '06', '07', '08', '09'];
  const captures: Record<string, CapturedFigureImage | null> = {};

  onProgress?.('Preparando logotipo institucional...');
  const logoDataUrl = await loadImageAsDataUrl('/assets/aistudio/IMG_1890_49092bc7.jpg');

  for (let i = 0; i < figOrder.length; i++) {
    const figNum = figOrder[i];
    onProgress?.(`Capturando pantalla real (${i + 1}/${figOrder.length})...`);
    captures[figNum] = await captureIframeScreen(figNum);
  }

  onProgress?.('Maquetando documento PDF...');

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'letter' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 16;
  let y = 16;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > bottomLimit) {
      pdf.addPage();
      y = 16;
    }
  };

  const drawParagraph = (text: string, fontSize = 9.5, lineHeight = 4.5, color: [number, number, number] = [51, 65, 85]) => {
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(fontSize);
    pdf.setTextColor(color[0], color[1], color[2]);
    const lines = pdf.splitTextToSize(sanitizePdfText(text), contentWidth) as string[];
    for (const line of lines) {
      ensureSpace(lineHeight + 1);
      pdf.text(line, margin, y);
      y += lineHeight;
    }
    y += 2;
  };

  const drawBullet = (title: string, body: string) => {
    pdf.setFontSize(9.2);
    const full = `${sanitizePdfText(title)}: ${sanitizePdfText(body)}`;
    const lines = pdf.splitTextToSize(full, contentWidth - 5) as string[];
    ensureSpace(lines.length * 4.3 + 2);
    pdf.setFillColor(13, 148, 136);
    pdf.circle(margin + 1.5, y - 1.1, 0.8, 'F');
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(51, 65, 85);
    lines.forEach((line, idx) => {
      pdf.text(line, margin + 5, y + idx * 4.3);
    });
    y += lines.length * 4.3 + 1.8;
  };

  const drawSectionHeader = (num: string, title: string) => {
    ensureSpace(16);
    y += 3;
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.35);
    pdf.line(margin, y, margin + contentWidth, y);
    y += 6;
    pdf.setFont('courier', 'bold');
    pdf.setFontSize(10);
    pdf.setTextColor(13, 148, 136);
    pdf.text(num, margin, y);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12.5);
    pdf.setTextColor(11, 45, 82);
    const titleLines = pdf.splitTextToSize(sanitizePdfText(title), contentWidth - 10) as string[];
    titleLines.forEach((line, idx) => {
      pdf.text(line, margin + 9, y + idx * 5.2);
    });
    y += titleLines.length * 5.2 + 3;
  };

  const drawFigure = (figNum: string) => {
    const meta = figures[figNum];
    if (!meta) return;
    const img = captures[figNum];
    const headerH = 7;
    const imgRatio = img && img.width > 0 ? img.height / img.width : 760 / 1280;
    const imgDrawW = contentWidth - 4;
    const imgDrawH = Math.min(110, imgDrawW * imgRatio);
    const captionLines = pdf.splitTextToSize(sanitizePdfText(meta.caption), contentWidth - 6) as string[];
    const captionH = Math.max(8, captionLines.length * 3.8 + 4);
    const boxH = headerH + (img ? imgDrawH + 3 : 20) + captionH;

    ensureSpace(boxH + 4);

    // Outer border
    pdf.setDrawColor(203, 213, 225);
    pdf.setLineWidth(0.3);
    pdf.setFillColor(255, 255, 255);
    pdf.rect(margin, y, contentWidth, boxH, 'FD');

    // Header bar
    pdf.setFillColor(248, 250, 252);
    pdf.rect(margin, y, contentWidth, headerH, 'F');
    pdf.line(margin, y + headerH, margin + contentWidth, y + headerH);

    pdf.setFont('courier', 'bold');
    pdf.setFontSize(8.2);
    pdf.setTextColor(11, 45, 82);
    pdf.text(`FIG. ${figNum}`, margin + 3, y + 4.7);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(51, 65, 85);
    const truncTitle = sanitizePdfText(meta.title).slice(0, 86);
    pdf.text(truncTitle, margin + 19, y + 4.7);

    const imgTop = y + headerH + 1.5;
    if (img) {
      pdf.addImage(img.dataUrl, 'JPEG', margin + 2, imgTop, imgDrawW, imgDrawH);
    } else {
      pdf.setFont('helvetica', 'italic');
      pdf.setFontSize(8.5);
      pdf.setTextColor(100, 116, 139);
      pdf.text('Vista disponible de forma interactiva en la aplicacion web HCE Digital.', margin + 4, imgTop + 10);
    }

    const capTop = y + headerH + (img ? imgDrawH + 3 : 20);
    pdf.setDrawColor(226, 232, 240);
    pdf.line(margin, capTop, margin + contentWidth, capTop);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(71, 85, 105);
    captionLines.forEach((line, idx) => {
      pdf.text(line, margin + 3, capTop + 4.2 + idx * 3.8);
    });

    y += boxH + 5;
  };

  // --- PORTADA ---
  pdf.setFillColor(11, 45, 82);
  pdf.rect(margin, y, contentWidth, 26, 'F');

  if (logoDataUrl) {
    pdf.setFillColor(255, 255, 255);
    pdf.rect(margin + 3, y + 3, 20, 20, 'F');
    pdf.addImage(logoDataUrl, 'JPEG', margin + 4, y + 4, 18, 18);
  }

  const textStartX = logoDataUrl ? margin + 27 : margin + 5;
  pdf.setFont('courier', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(94, 234, 212);
  pdf.text('HOSPITAL DE CLINICAS DEL ESTE · PORLAMAR', textStartX, y + 8);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(13);
  pdf.setTextColor(255, 255, 255);
  pdf.text('PROYECTO GLOBAL HCE DIGITAL · TERAPIA INTENSIVA', textStartX, y + 14.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.setTextColor(224, 242, 254);
  pdf.text('Documento Explicativo Institucional, Arquitectura Tecnica y Soporte Visual', textStartX, y + 20.5);

  y += 32;

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(15);
  pdf.setTextColor(11, 45, 82);
  const heroTitleLines = pdf.splitTextToSize(
    'Sistema Institucional de Historia Clinica Electronica, Control de Calidad y Telemetria en Tiempo Real',
    contentWidth
  ) as string[];
  heroTitleLines.forEach((line, idx) => {
    pdf.text(line, margin, y + idx * 6.2);
  });
  y += heroTitleLines.length * 6.2 + 3;

  drawParagraph(
    'Este dossier documenta el proposito medico-legal, la arquitectura tecnologica y la funcion de cada modulo generado dentro del proyecto global HCE Digital para Terapia Intensiva: el portal clinico sobre Google Apps Script y Google Sheets, el Visor Web de central de monitoreo y su integracion con el sistema local en Python y HTML para captura, registro y analisis directo de signos vitales en red hospitalaria.'
  );

  // --- 01 ---
  drawSectionHeader('01', 'Proposito Institucional, Secreto Medico y Control de Identidad');
  drawParagraph(
    'El intercambio de fotografias de monitores, resultados de laboratorio o evoluciones clinicas en aplicaciones de mensajeria publica expone informacion medica confidencial fuera de la custodia institucional, comprometiendo la proteccion legal del secreto medico.'
  );
  drawParagraph(
    'Este sistema reemplaza esos canales informales mediante una aplicacion web institucional ejecutada bajo la infraestructura de Google con control estricto de acceso (executeAs: USER_ACCESSING). Cada integrante accede desde su dispositivo personal autenticando su cuenta nominal Google, validada contra Google Groups y Staff_Users, con registro auditable en Audit_Log.'
  );
  drawBullet('Resguardo nominal', 'doGet() y resolveCurrentUser_() bloquean cuentas externas no autorizadas (estado pending).');
  drawBullet('Propiedad clinica', 'Los datos residen en un unico Google Sheet institucional sin copias dispersas en chats.');
  drawBullet('Propagacion ACL', 'Jefatura sincroniza permisos automaticos hacia Drive, Google Calendar y Visor Web de Telemetria.');

  // --- 02 ---
  drawSectionHeader('02', 'Arquitectura Global del Proyecto HCE Digital (3 Capas)');
  drawBullet(
    'Capa 01 - Sistema Local Python + HTML (Red LAN Hospitalaria)',
    'Ejecuta en la subred clinica consultando monitores multiparametro por IP (ej. 172.17.4.101), registra series temporales y curvas, evalua alarmas/tendencias localmente y sirve vistas HTML de baja latencia.'
  );
  drawBullet(
    'Capa 02 - Visor Web Central de Telemetria (Apps Script)',
    'WebApp dedicada invocada mediante ?mode=central, ?mode=visor[&rot=N] o ?mode=visor_por_cama&bed=<CAMA|IP>, restringida a usuarios con Acceso Clinico y Telemetria (TELEMETRY_AUTHORIZED_USERS + Drive ACL).'
  );
  drawBullet(
    'Capa 03 - Portal Intranet Clinica UTI (Apps Script + Google Sheets $0/mes)',
    'Coordina ocupacion de camas, croquis vectorial, historias SOAP, controles horarios, estadisticas de calidad, guardias en Calendar, directorio People API, mensajeria interna y honorarios.'
  );

  // --- 03 ---
  drawSectionHeader('03', 'Control de Camas, Ocupacion y Croquis Vectorial del Area');
  drawParagraph(
    'Pacientes y Ocupacion (renderOccupancy()) agrupa los cubiculos por alas (Polivalente, Pediatrica, Coronaria, Neonatal, Aislamiento) mediante sondeo cada 3 segundos respaldado por CacheService. Debajo de la barra separadora, escala el croquis completo definido en CroquisArea.gs sin cuadricula ni marco, rellenando las camas ocupadas y mostrando tooltip clinico al pasar el puntero.'
  );
  drawFigure('01');
  drawFigure('02');
  drawFigure('03');

  // --- 04 ---
  drawSectionHeader('04', 'Control de Calidad Asistencial, Complejidad y Estratificacion Etaria');
  drawParagraph(
    'renderStats() consolida ocupacion, escalas de gravedad APACHE II y SOFA, soporte ventilatorio, aislamientos y distribucion etaria para medir tiempos de estancia y capacidad resolutiva. El motor classifyPatientAgeServer_() clasifica automaticamente Neonato (termino <= 28 d o pretermino < 37 s con edad corregida <= 28 d), Pediatrico (<= 17 a 11 m) y Adulto (>= 18 a).'
  );
  drawFigure('04');

  // --- 05 ---
  drawSectionHeader('05', 'Acceso Individual en Tiempo Real: SOAP, Controles y Telemetria');
  drawParagraph(
    'Acceso Clinico y Telemetria (renderClinical()) integra el monitor local multiparametro en Canvas, tabla horaria de enfermeria (saveFlowsheet()), notas medicas SOAP (saveMedicalRecord()) y asignacion de medicos tratantes filtrada por edad con autocompletado desde Google Contacts o ingreso manual libre.'
  );
  drawFigure('05');
  drawFigure('06');

  // --- 06 ---
  drawSectionHeader('06', 'Chat Institucional por Ingreso y Sala Virtual de Junta Medica');
  drawParagraph(
    'El Chat Institucional (renderChat() / sendCaseMessage()) es el canal oficial para tratar todos los aspectos medicos de cada paciente. Por cada ingreso registrado (admitPatient()), abre automaticamente un canal nominal aislado (channelId = pat.id) vinculado y restringido exclusivamente al personal autorizado mediante requireClinicalUser_("chat"), Google Groups y firma nominal.'
  );
  drawParagraph(
    'Al integrarse con los datos clinicos en vivo del expediente (Telemetry_Live, Flowsheets, Clinical_Records SOAP, escalas APACHE II/SOFA y broadcastUrgentAlert()), opera como una sala virtual de junta medica para que todo el staff delibere con evidencia objetiva y acuerde un manejo clinico consensuado.'
  );
  drawFigure('07');

  // --- 07 ---
  drawSectionHeader('07', 'Sistema Local Python + HTML y Estandar de Enlaces del Visor Web');
  drawParagraph(
    'El modulo local Python + HTML captura tramas continuas directamente de los monitores clinicos en la LAN hospitalaria, almacena registros historicos para analisis de tendencias/desaturaciones y publica la visualizacion remota hacia el Visor Web de Apps Script respetando estrictamente estas reglas de consulta URL:'
  );

  for (const row of telemetrySpec) {
    ensureSpace(13);
    pdf.setFillColor(248, 250, 252);
    pdf.setDrawColor(226, 232, 240);
    pdf.rect(margin, y, contentWidth, 11.5, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.2);
    pdf.setTextColor(15, 23, 42);
    pdf.text(sanitizePdfText(row.scenario), margin + 3, y + 4.3);
    pdf.setFont('courier', 'bold');
    pdf.setFontSize(7.8);
    pdf.setTextColor(11, 45, 82);
    pdf.text(sanitizePdfText(row.url), margin + 3, y + 8.8);
    y += 13;
  }

  // --- 08 ---
  drawSectionHeader('08', 'Automatizacion de Roles de Guardia y Directorios Operativos');
  drawParagraph(
    'fetchCalendarBundleFast_() consulta los calendarios de Intensivistas, Residentes, Enfermeria y Otras Especialidades via Google Calendar Batch API v3 y sincroniza lectura automatica mediante syncGuardiasCalendarPermissions_(). El directorio medico (People API) y el directorio interno de extensiones agilizan el contacto inmediato en guardia.'
  );
  drawFigure('08');

  // --- 09 ---
  drawSectionHeader('09', 'Gobernanza RBAC, Autorizaciones y Matriz Tecnica del Codigo');
  drawParagraph(
    'La consola administrativa gestiona rubros RBAC (updateGroupConfig()), recuperacion automatica de la base de datos en Drive (recoverBestDatabaseSpreadsheetForOwner_()), canales privados de comunicacion (Messages / Alerts), honorarios medicos (Financial_Records) y sincronizacion de autorizaciones del Visor Web (syncTelemetryAccessPermissions_()).'
  );
  drawFigure('09');

  // Matriz de archivos
  ensureSpace(24);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10.5);
  pdf.setTextColor(11, 45, 82);
  pdf.text('Matriz de Archivos y Funcion en el Ecosistema HCE Digital', margin, y + 4);
  y += 8;

  for (const mod of codeModules) {
    const detLines = pdf.splitTextToSize(sanitizePdfText(mod.details), contentWidth - 6) as string[];
    const cardH = 8 + detLines.length * 3.8 + 3;
    ensureSpace(cardH + 2);
    pdf.setDrawColor(226, 232, 240);
    pdf.setFillColor(255, 255, 255);
    pdf.rect(margin, y, contentWidth, cardH, 'FD');

    pdf.setFont('courier', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(11, 45, 82);
    pdf.text(sanitizePdfText(mod.file), margin + 3, y + 4.8);

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.2);
    pdf.setTextColor(13, 148, 136);
    pdf.text(sanitizePdfText(mod.role), margin + 52, y + 4.8);

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(71, 85, 105);
    detLines.forEach((line, idx) => {
      pdf.text(line, margin + 3, y + 9.2 + idx * 3.8);
    });
    y += cardH + 2.5;
  }

  // Matriz de 12 pestañas
  ensureSpace(22);
  y += 2;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10.5);
  pdf.setTextColor(11, 45, 82);
  pdf.text('Modelo de Datos Persistente en Google Sheets (12 Pestanas)', margin, y + 4);
  y += 8;

  for (const row of sheetTabs) {
    const purLines = pdf.splitTextToSize(sanitizePdfText(row.purpose), contentWidth - 64) as string[];
    const rowH = Math.max(7.5, purLines.length * 3.7 + 3);
    ensureSpace(rowH + 1);
    pdf.setDrawColor(226, 232, 240);
    pdf.line(margin, y + rowH, margin + contentWidth, y + rowH);

    pdf.setFont('courier', 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(11, 45, 82);
    pdf.text(sanitizePdfText(row.tab), margin + 2, y + 4.5);

    pdf.setFont('courier', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(13, 148, 136);
    pdf.text(sanitizePdfText(row.constant), margin + 34, y + 4.5);

    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.9);
    pdf.setTextColor(71, 85, 105);
    purLines.forEach((line, idx) => {
      pdf.text(line, margin + 62, y + 4.5 + idx * 3.7);
    });
    y += rowH;
  }

  // Numeración de pie de página en todas las páginas
  const totalPages = pdf.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setDrawColor(226, 232, 240);
    pdf.setLineWidth(0.25);
    pdf.line(margin, pageHeight - 12, margin + contentWidth, pageHeight - 12);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.8);
    pdf.setTextColor(100, 116, 139);
    pdf.text('Hospital de Clinicas del Este · Proyecto Global HCE Digital (Terapia Intensiva)', margin, pageHeight - 7.5);
    pdf.text(`Pagina ${p} de ${totalPages}`, margin + contentWidth, pageHeight - 7.5, { align: 'right' });
  }

  onProgress?.('Descargando archivo PDF...');
  pdf.save('HCE-UTI-Documento-Explicativo.pdf');
}
