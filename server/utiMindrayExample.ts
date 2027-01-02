/**
 * Ejemplo corto de uso del cliente Central UTI Mindray (solo servidor).
 *
 * Ejecución:
 *   UTI_REST_API_URL="https://script.google.com/macros/s/TU_DEPLOYMENT_ID/exec" \
 *   UTI_REST_API_KEY="<tu_clave>" \
 *   npx tsx server/utiMindrayExample.ts
 */
import dotenv from 'dotenv';
import {
  UtiMindrayApiError,
  createUtiMindrayClientFromEnv,
} from './utiMindrayClient.ts';

dotenv.config();

async function main(): Promise<void> {
  const client = createUtiMindrayClientFromEnv({ cacheTtlMs: 5_000 });

  try {
    // 1. Camas ocupadas con signos vitales (sin datos de red ni onda ECG pesada)
    const bedsRes = await client.getBeds({
      occupiedOnly: true,
      includeVitals: true,
      includeClinical: false,
      includeEcgWave: false,
    });
    console.log(
      `[beds] cached=${Boolean(bedsRes.cached)} serverTime=${bedsRes.serverTimeIso}`,
      bedsRes.data
    );

    // 2. Telemetría HL7 filtrando únicamente parámetros clave
    const vitalsRes = await client.getVitals({
      activeOnly: true,
      params: ['HR', 'SPO2', 'RR', 'TEMP'],
      includeEcgWave: false,
    });
    console.log(
      `[vitals] cached=${Boolean(vitalsRes.cached)}`,
      vitalsRes.data
    );

    // 3. Resumen clínico por sección (ej. balance/estadísticas de una cama específica)
    const clinicalStatsRes = await client.getClinical({
      bed: 'CAMA-01',
      section: 'stats',
    });
    console.log(
      `[clinical:stats] cached=${Boolean(clinicalStatsRes.cached)}`,
      clinicalStatsRes.data
    );

    // 4. Segunda lectura inmediata respetando el TTL de caché de 5 s
    const bedsCachedRes = await client.getBeds({
      occupiedOnly: true,
      includeVitals: true,
      includeClinical: false,
      includeEcgWave: false,
    });
    console.log(`[beds segunda lectura] cached=${Boolean(bedsCachedRes.cached)}`);
  } catch (err: unknown) {
    if (err instanceof UtiMindrayApiError) {
      console.error(
        `[UTI Mindray Error] code=${err.code} error=${err.error} resource=${err.resource ?? '-'} message=${err.message}`
      );
      process.exitCode = 1;
      return;
    }
    console.error('[Error inesperado]', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

main();
