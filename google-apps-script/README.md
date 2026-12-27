# Portal UTI HCE sobre Google Apps Script + Google Sheets + Google Groups ($0/mes)

## Por qué Google Sheets en lugar de Firestore para sondeo cada 3 segundos
- Un sondeo cada 3 segundos equivale a **28,800 consultas/día por pantalla abierta**.
- Consultar Firestore cada 3 segundos supera rápidamente el límite gratuito diario (50,000 lecturas/día) y generaría costos en plan Blaze o errores de cuota (`Quota exceeded`), además de agotar la cuota diaria de `UrlFetchApp`.
- **Google Sheets + `CacheService`** opera a **$0/mes** sin cargos por lectura.

## Pasos de instalación en script.google.com
1. En el editor de Google Apps Script, habilita mostrar el manifiesto: **Configuración del proyecto → Mostrar el archivo de manifiesto "appsscript.json" en el editor**.
2. Reemplaza `appsscript.json` con el contenido de `/google-apps-script/appsscript.json`.
3. Copia `/google-apps-script/Código.gs` en tu archivo de script principal y agrega un nuevo archivo de secuencia de comandos llamado `CroquisArea` con el contenido de `/google-apps-script/CroquisArea.gs`.
4. Crea un archivo HTML llamado exactamente `Index` y pega `/google-apps-script/Index.html`.
5. En el panel izquierdo **Servicios (+)**, agrega **People API** (si deseas sincronizar contactos de Google; si no, el directorio base HCE funciona igual).
14. Selecciona la función `setupDatabase` arriba y haz clic en **Ejecutar** una sola vez para crear o actualizar la hoja de cálculo `HCE_UTI_Base_Datos` con todas sus pestañas (`Internal_Directory`, `Financial_Statements`, columnas de pacientes y configuración de identidad).
15. Haz clic en **Implementar → Gestionar implementaciones → Aplicación web** (autorizando los permisos de Sheets, Calendar, Groups, People API, **envío de correo Gmail (`script.send_mail`)** y Google Drive). Si ya existía una implementación previa, elige **Editar → Nueva versión** para que Google solicite el permiso de correo:
   - **Ejecutar como:** `Usuario que accede a la aplicación web` *(indispensable para que `Session.getActiveUser().getEmail()` y `GroupsApp.getGroups()` identifiquen a cada médico/enfermera).*
   - **Quién tiene acceso:** `Cualquier usuario` (o tu organización de Google Workspace).
16. **Conectar la App Móvil gratuita (Android y iOS en GitHub Pages):**
   - Abre la hoja de cálculo `HCE_UTI_Base_Datos` → **Extensiones → Apps Script**.
   - Pega el contenido de `/google-apps-script/AppMovilPuente.gs` e impleméntalo como Aplicación Web con **Ejecutar como: `Yo`** y **Quién tiene acceso: `Cualquier usuario`**.
   - Copia esa URL `/exec` y pégala en **Configuración → Verificación Móvil vía Google → URL Puente AppMovilPuente.gs** (junto con la URL pública de GitHub Pages en *URL App Móvil gratuita*).
17. Ingresa con `hceumc@gmail.com`, entra a **Configuración y RBAC** y personaliza el **nombre del centro, área, paleta de colores, logotipo/carrusel en Google Drive, calendarios de guardia y Google Groups**.

