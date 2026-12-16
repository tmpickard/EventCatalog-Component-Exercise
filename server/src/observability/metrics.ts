const durationBuckets = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;
const sampleLimit = 2048;
const databaseOperations = [
  'event.findAll',
  'event.findById',
  'event.create',
  'event.update',
  'event.delete',
  'event.findByOrganizer',
  'session.findByTokenHash',
] as const;

interface Histogram {
  count: number;
  sum: number;
  bucketCounts: number[];
  samples: number[];
  nextSample: number;
}

function createHistogram(): Histogram {
  return {
    count: 0,
    sum: 0,
    bucketCounts: durationBuckets.map(() => 0),
    samples: [],
    nextSample: 0,
  };
}

const requestHistogram = createHistogram();
const databaseHistograms = new Map<string, Histogram>(
  databaseOperations.map((operation) => [operation, createHistogram()]),
);
const responseStatuses = new Map<number, number>();
let totalRequests = 0;
let activeRequests = 0;

function recordDuration(histogram: Histogram, durationMs: number): void {
  const duration = Math.max(0, durationMs);
  histogram.count += 1;
  histogram.sum += duration;
  const bucketIndex = durationBuckets.findIndex((bound) => duration <= bound);
  if (bucketIndex >= 0) {
    histogram.bucketCounts[bucketIndex] = (histogram.bucketCounts[bucketIndex] ?? 0) + 1;
  }

  if (histogram.samples.length < sampleLimit) {
    histogram.samples.push(duration);
  } else {
    histogram.samples[histogram.nextSample] = duration;
    histogram.nextSample = (histogram.nextSample + 1) % sampleLimit;
  }
}

function percentile(histogram: Histogram, fraction: number): number | null {
  if (histogram.samples.length === 0) return null;
  const sorted = [...histogram.samples].sort((left, right) => left - right);
  const index = Math.ceil(fraction * sorted.length) - 1;
  return sorted[Math.max(0, index)] ?? null;
}

export const applicationMetrics = {
  requestStarted(): void {
    totalRequests += 1;
    activeRequests += 1;
  },

  requestCompleted(statusCode: number, durationMs: number): void {
    activeRequests = Math.max(0, activeRequests - 1);
    responseStatuses.set(statusCode, (responseStatuses.get(statusCode) ?? 0) + 1);
    recordDuration(requestHistogram, durationMs);
  },

  databaseCompleted(operation: string, durationMs: number): void {
    const histogram = databaseHistograms.get(operation);
    if (histogram !== undefined) recordDuration(histogram, durationMs);
  },

  snapshot() {
    const summarize = (histogram: Histogram) => ({
      count: histogram.count,
      sumMs: histogram.sum,
      buckets: (() => {
        let cumulativeCount = 0;
        return Object.fromEntries(
          durationBuckets.map((bound, index) => {
            cumulativeCount += histogram.bucketCounts[index] ?? 0;
            return [`le_${bound}ms`, cumulativeCount];
          }),
        );
      })(),
      over_5000ms: Math.max(
        0,
        histogram.count - histogram.bucketCounts.reduce((sum, count) => sum + count, 0),
      ),
      p50Ms: percentile(histogram, 0.5),
      p95Ms: percentile(histogram, 0.95),
    });

    return {
      totalRequests,
      activeRequests,
      responseStatuses: Object.fromEntries(
        [...responseStatuses.entries()].map(([status, count]) => [String(status), count]),
      ),
      requestDuration: summarize(requestHistogram),
      databaseDuration: Object.fromEntries(
        [...databaseHistograms.entries()].map(([operation, histogram]) => [
          operation,
          summarize(histogram),
        ]),
      ),
    };
  },
};

export function getSlowRequestThresholdMs(): number {
  const configured = Number(process.env.SLOW_REQUEST_THRESHOLD_MS ?? '500');
  return Number.isSafeInteger(configured) && configured >= 0 ? configured : 500;
}
