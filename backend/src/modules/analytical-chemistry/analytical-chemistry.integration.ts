import { registerProvenanceContributor } from '../platform/discipline-integration.js';

let registered = false;

export function registerAnalyticalChemistryIntegration(): void {
  if (registered) {
    return;
  }

  registerProvenanceContributor({
    contributorKey: 'analytical_chemistry',
    moduleKey: 'analytical_chemistry',
    collect: async ({ client, labId, sampleIds }) => {
      if (sampleIds.length === 0) {
        return {
          moduleKey: 'analytical_chemistry',
          key: 'analyticalRuns',
          data: [],
        };
      }
      const res = await client.query(
        `SELECT ar.id, ar.run_code AS "runCode", ar.sample_id AS "sampleId",
                am.method_code AS "methodCode", am.technique, ar.method_version AS "methodVersion",
                ar.calibration_id AS "calibrationId", ar.calibration_version AS "calibrationVersion",
                ar.signal_ratio::float8 AS "signalRatio",
                ar.internal_standard_signal::float8 AS "internalStandardSignal",
                ar.internal_standard_concentration::float8 AS "internalStandardConcentration",
                ar.equipment_id AS "equipmentId", ar.acquired_at::text AS "acquiredAt"
         FROM public.analytical_runs ar
         JOIN public.analytical_methods am ON am.id = ar.analytical_method_id
         WHERE ar.lab_id = $1 AND ar.sample_id = ANY($2::uuid[])`,
        [labId, sampleIds]
      );
      return {
        moduleKey: 'analytical_chemistry',
        key: 'analyticalRuns',
        data: res.rows,
      };
    },
  });

  registered = true;
}

registerAnalyticalChemistryIntegration();
