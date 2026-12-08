declare const __YUQUE_STAGING_PERF__: boolean;

export const stagingMetrics =
  typeof __YUQUE_STAGING_PERF__ !== 'undefined' && __YUQUE_STAGING_PERF__;

export function metric(event: string, fields: Record<string, string | number | boolean | null>) {
  if (stagingMetrics) console.info(JSON.stringify({ source: 'yuque-staging', event, ...fields }));
}

export function measure<T>(event: string, operation: string, work: () => Promise<T>): Promise<T> {
  if (!stagingMetrics) return work();
  const started = performance.now();
  const startedAt = Date.now();
  return work().then(
    (result) => {
      metric(event, { operation, startedAt, wallMs: performance.now() - started, ok: true });
      return result;
    },
    (error: unknown) => {
      metric(event, { operation, startedAt, wallMs: performance.now() - started, ok: false });
      throw error;
    },
  );
}
