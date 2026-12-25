/**
 * GET /api/stats
 * Returns accurate, deduplicated weekly (UTC) + all-time download stats
 * across all @waelio npm packages and peace2074.com, cached in Cloudflare KV
 * so clients never hit npm 429 rate-limits or silent 0 counts.
 */
import { json, methodNotAllowed } from "../_helpers.ts";
import type { CFContext } from "../env.ts";
import { isExcludedPackage } from "../../src/package-marketing.ts";
import {
    buildPackageStatsSummary,
    getUtcWeekWindow,
    sanitizeStatsSummary,
    type HistoricalYearCache,
    type StatsSummaryResponse,
} from "../../src/shared/package-stats.ts";

const KV_SUMMARY_KEY = "stats:v2:summary";
const KV_YEARS_KEY = "stats:v2:years";
const FRESH_TTL_MS = 60 * 60 * 1000; // 1 hour fresh window
const STALE_REVALIDATE_MAX_MS = 6 * 60 * 60 * 1000; // Serve stale immediately + background refresh up to 6 hours
const KV_SUMMARY_TTL_SECONDS = 30 * 24 * 60 * 60; // Keep last-known-good snapshot 30 days

async function readKvJson<T>(kv: KVNamespace | undefined, key: string): Promise<T | null> {
    if (!kv) return null;
    try {
        const raw = await kv.get(key);
        if (!raw) return null;
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

async function refreshAndPersist(
    kv: KVNamespace | undefined,
    previousSummary: StatsSummaryResponse | null,
    historicalYears: HistoricalYearCache | null,
): Promise<StatsSummaryResponse> {
    const result = await buildPackageStatsSummary({
        previousSummary,
        historicalYears,
        pacingMs: 80,
    });

    if (kv) {
        const writes: Promise<void>[] = [
            kv.put(KV_SUMMARY_KEY, JSON.stringify(result.summary), {
                expirationTtl: KV_SUMMARY_TTL_SECONDS,
            }),
        ];
        if (result.historicalYearsChanged) {
            writes.push(kv.put(KV_YEARS_KEY, JSON.stringify(result.historicalYears)));
        }
        await Promise.allSettled(writes);
    }

    return result.summary;
}

export const onRequest: PagesFunction<CFContext["env"]> = async (context) => {
    if (context.request.method !== "GET") {
        return methodNotAllowed("GET");
    }

    const url = new URL(context.request.url);
    const forceRefresh = url.searchParams.get("refresh") === "1";
    const kv = context.env.WAELIO_PRIVATE;

    const [cachedSummary, historicalYears] = await Promise.all([
        readKvJson<StatsSummaryResponse>(kv, KV_SUMMARY_KEY),
        readKvJson<HistoricalYearCache>(kv, KV_YEARS_KEY),
    ]);

    const cachedHasExcluded = Boolean(
        cachedSummary?.packages.some((pkg) => isExcludedPackage(pkg.name)),
    );
    const sanitizedCachedSummary = cachedSummary ? sanitizeStatsSummary(cachedSummary) : null;

    const currentUtcEnd = getUtcWeekWindow().end;
    const nowMs = Date.now();
    const cachedAgeMs = cachedSummary?.updatedAt
        ? Math.max(0, nowMs - Date.parse(cachedSummary.updatedAt))
        : Number.POSITIVE_INFINITY;
    const sameUtcDay = cachedSummary?.weekRange?.end === currentUtcEnd;

    const responseHeaders = {
        "Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
    };

    if (!forceRefresh && !cachedHasExcluded && sanitizedCachedSummary && sameUtcDay && cachedAgeMs < FRESH_TTL_MS) {
        return json(200, sanitizedCachedSummary, {
            ...responseHeaders,
            "X-Stats-Cache": "HIT",
        });
    }

    if (!forceRefresh && !cachedHasExcluded && sanitizedCachedSummary && cachedAgeMs < STALE_REVALIDATE_MAX_MS) {
        context.waitUntil(
            refreshAndPersist(kv, sanitizedCachedSummary, historicalYears).catch(() => undefined),
        );
        return json(200, sanitizedCachedSummary, {
            ...responseHeaders,
            "X-Stats-Cache": "STALE",
        });
    }

    try {
        const fresh = await refreshAndPersist(kv, sanitizedCachedSummary, historicalYears);
        return json(200, fresh, {
            ...responseHeaders,
            "X-Stats-Cache": "MISS",
        });
    } catch (error) {
        if (sanitizedCachedSummary) {
            return json(200, sanitizedCachedSummary, {
                ...responseHeaders,
                "X-Stats-Cache": "FALLBACK",
            });
        }
        const message = error instanceof Error ? error.message : String(error);
        return json(502, { error: `Failed to load stats: ${message}` });
    }
};
