import {
    ALL_PACKAGE_NAMES,
    getSitePackageMeta,
    isExcludedPackage,
    isSitePackage,
    PEACE2074_PACKAGE_NAME,
    PINNED_PACKAGE_NAMES,
} from "../package-marketing.ts";

export type NpmRepository = { url?: string } | null;

export interface PackageStatsItem {
    name: string;
    description: string;
    version: string;
    homepage: string;
    repository: NpmRepository;
    downloadsWeek: number;
    downloadsTotal: number;
    keywords: string[];
    license: string;
    hasTypes: boolean;
    created?: string;
    readme?: string;
}

export interface Peace2074AppStats {
    downloadsWeek: number;
    downloadsTotal: number;
    offlineDownloadsWeek: number;
    quranReadsWeek: number;
    activeUsersWeek: number;
}

export interface StatsSummaryResponse {
    ok: true;
    updatedAt: string;
    weekRange: {
        start: string;
        end: string;
    };
    totalDownloadsWeek: number;
    totalDownloadsAllTime: number;
    npmDownloadsWeek: number;
    npmDownloadsAllTime: number;
    peace2074DownloadsWeek: number;
    peace2074DownloadsAllTime: number;
    npmPackageCount: number;
    packages: PackageStatsItem[];
}

export type HistoricalYearCache = Record<string, Record<string, number>>;

export interface BuildStatsOptions {
    previousSummary?: StatsSummaryResponse | null;
    historicalYears?: HistoricalYearCache | null;
    pacingMs?: number;
}

export interface BuildStatsResult {
    summary: StatsSummaryResponse;
    historicalYears: HistoricalYearCache;
    historicalYearsChanged: boolean;
}

const NPM_MAINTAINER = "waelio";
const PEACE2074_STATS_URL = "https://peace2074.com/api/stats/offline-recitation";

/**
 * Verified all-time page views baseline for peace2074.com from Google Analytics
 * (PeaceSite / G-XN9FGVQBKX, Property 409321858, through 2026-12-27: 13,865 views across 14 countries).
 * Live activity reported by peace2074.com adds on top of this immutable historical floor.
 */
export const PEACE2074_VERIFIED_VIEWS_BASELINE = 13865;
export const PEACE2074_VERIFIED_COUNTRIES = 14;

/**
 * Immutable npm download totals for completed calendar years through 2025.
 * Historical years never change on npm, so seeding these avoids dozens of
 * redundant API calls on cold caches and prevents npm 429 rate-limiting.
 * Any completed calendar year >= 2026 is fetched once and persisted in KV.
 */
const HISTORICAL_NPM_YEAR_DOWNLOADS: HistoricalYearCache = {
    "waelio-utils": {
        "2020": 945,
        "2021": 5470,
        "2022": 6959,
        "2023": 3740,
        "2024": 3873,
        "2025": 4657,
    },
    "quasar-app-extension-waelio": {
        "2021": 9835,
        "2022": 2401,
        "2023": 2305,
        "2024": 1206,
        "2025": 3067,
    },
    "@waelio/utils": {
        "2021": 3626,
        "2022": 1649,
        "2023": 1444,
        "2024": 506,
        "2025": 1664,
    },
    "@waelio/ustore": {
        "2022": 4594,
        "2023": 7877,
        "2024": 2110,
        "2025": 3358,
    },
    "@waelio/messaging": {
        "2025": 889,
    },
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
    const value = record[key];
    return typeof value === "string" ? value : undefined;
}

function readRecord(record: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
    const value = record[key];
    return isRecord(value) ? value : undefined;
}

function readStringArray(record: Record<string, unknown>, key: string): string[] | undefined {
    const value = record[key];
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        return undefined;
    }
    return value;
}

export function normalizeRepository(value: unknown): NpmRepository {
    if (typeof value === "string") {
        return { url: value };
    }
    if (isRecord(value)) {
        const url = readString(value, "url");
        return url ? { url } : {};
    }
    return null;
}

export function formatUtcDate(date: Date): string {
    return date.toISOString().slice(0, 10);
}

/**
 * Rolling 7-day UTC window ending yesterday UTC (inclusive).
 * npm publishes daily download counts in UTC, so using UTC avoids
 * local-timezone drift across reloads and devices.
 */
export function getUtcWeekWindow(now = new Date()): {
    start: string;
    end: string;
    endYear: number;
    yearStart: string;
    recentStart: string;
} {
    const yesterday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
    const weekStart = new Date(Date.UTC(yesterday.getUTCFullYear(), yesterday.getUTCMonth(), yesterday.getUTCDate() - 6));
    const end = formatUtcDate(yesterday);
    const start = formatUtcDate(weekStart);
    const endYear = yesterday.getUTCFullYear();
    const yearStart = `${endYear}-01-01`;
    // Covers both the full current calendar year and the full 7-day window in a single request (<= 371 days, well below npm's 18-month cap).
    const recentStart = start < yearStart ? start : yearStart;
    return { start, end, endYear, yearStart, recentStart };
}

function delay(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchJsonWithRetry(
    url: string,
    options: { retries?: number; baseDelayMs?: number; timeoutMs?: number } = {},
): Promise<{ status: number; data: unknown } | null> {
    const retries = options.retries ?? 3;
    const baseDelayMs = options.baseDelayMs ?? 400;
    const timeoutMs = options.timeoutMs ?? 8000;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, {
                cache: "no-store",
                signal: controller.signal,
                headers: { Accept: "application/json" },
            });
            clearTimeout(timer);

            if (response.status === 404) {
                return { status: 404, data: null };
            }

            const contentType = response.headers.get("content-type") ?? "";
            if (response.ok && contentType.includes("application/json")) {
                const data = (await response.json()) as unknown;
                return { status: response.status, data };
            }

            // npm / Cloudflare rate-limits (429) or transient HTML error pages.
            if (attempt < retries) {
                const retryAfterSeconds = Number(response.headers.get("retry-after") ?? 0);
                const waitMs = Math.max(
                    Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1000 : 0,
                    baseDelayMs * (attempt + 1),
                );
                await delay(Math.min(waitMs, 4000));
            }
        } catch {
            clearTimeout(timer);
            if (attempt < retries) {
                await delay(baseDelayMs * (attempt + 1));
            }
        }
    }

    return null;
}

export async function fetchPeace2074AppStatsOnly(timeoutMs = 4000): Promise<Peace2074AppStats | null> {
    const result = await fetchJsonWithRetry(PEACE2074_STATS_URL, {
        retries: 1,
        baseDelayMs: 300,
        timeoutMs,
    });
    if (!result || result.status !== 200 || !isRecord(result.data)) {
        return null;
    }

    return {
        downloadsWeek: Math.max(0, Number(result.data.downloadsWeek ?? 0) || 0),
        downloadsTotal: Math.max(0, Number(result.data.downloadsTotal ?? 0) || 0),
        offlineDownloadsWeek: Math.max(0, Number(result.data.offlineDownloadsWeek ?? 0) || 0),
        quranReadsWeek: Math.max(0, Number(result.data.quranReadsWeek ?? 0) || 0),
        activeUsersWeek: Math.max(0, Number(result.data.activeUsersWeek ?? 0) || 0),
    };
}

export async function fetchMaintainerNpmPackageNames(maintainer = NPM_MAINTAINER): Promise<string[]> {
    const fallbackNpmNames = ALL_PACKAGE_NAMES.filter((name) => !isSitePackage(name) && !isExcludedPackage(name));
    const result = await fetchJsonWithRetry(
        `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(`maintainer:${maintainer}`)}&size=250`,
        { retries: 2, baseDelayMs: 300, timeoutMs: 8000 },
    );

    if (!result || result.status !== 200 || !isRecord(result.data)) {
        return [...fallbackNpmNames];
    }

    const objects = Array.isArray(result.data.objects) ? result.data.objects : [];
    const discovered = objects
        .map((entry) => {
            if (!isRecord(entry)) return undefined;
            const pkg = readRecord(entry, "package");
            return pkg ? readString(pkg, "name") : undefined;
        })
        .filter((name): name is string =>
            typeof name === "string"
            && name.length > 0
            && !isSitePackage(name)
            && !isExcludedPackage(name)
        );

    const merged = new Set<string>([...fallbackNpmNames, ...discovered]);
    return [...merged];
}

export function sanitizeStatsSummary(summary: StatsSummaryResponse): StatsSummaryResponse {
    const packages = summary.packages
        .filter((pkg) => !isExcludedPackage(pkg.name))
        .map((pkg) =>
            pkg.name === PEACE2074_PACKAGE_NAME
                ? {
                    ...pkg,
                    downloadsTotal: Math.max(pkg.downloadsTotal, PEACE2074_VERIFIED_VIEWS_BASELINE),
                }
                : pkg
        );

    let npmDownloadsWeek = 0;
    let npmDownloadsAllTime = 0;
    let peace2074DownloadsWeek = 0;
    let peace2074DownloadsAllTime = 0;
    let npmPackageCount = 0;

    for (const pkg of packages) {
        if (pkg.name === PEACE2074_PACKAGE_NAME) {
            peace2074DownloadsWeek += pkg.downloadsWeek;
            peace2074DownloadsAllTime += pkg.downloadsTotal;
        } else if (!isSitePackage(pkg.name)) {
            npmDownloadsWeek += pkg.downloadsWeek;
            npmDownloadsAllTime += pkg.downloadsTotal;
            npmPackageCount += 1;
        }
    }

    return {
        ...summary,
        totalDownloadsWeek: npmDownloadsWeek + peace2074DownloadsWeek,
        totalDownloadsAllTime: npmDownloadsAllTime + peace2074DownloadsAllTime,
        npmDownloadsWeek,
        npmDownloadsAllTime,
        peace2074DownloadsWeek,
        peace2074DownloadsAllTime,
        npmPackageCount,
        packages,
    };
}

function mergeHistoricalYearCaches(extra: HistoricalYearCache | null | undefined): HistoricalYearCache {
    const merged: HistoricalYearCache = {};
    for (const [pkg, years] of Object.entries(HISTORICAL_NPM_YEAR_DOWNLOADS)) {
        merged[pkg] = { ...years };
    }
    if (extra) {
        for (const [pkg, years] of Object.entries(extra)) {
            merged[pkg] = { ...(merged[pkg] ?? {}), ...years };
        }
    }
    return merged;
}

interface ParsedRegistryMeta {
    name: string;
    description: string;
    version: string;
    homepage: string;
    repository: NpmRepository;
    keywords: string[];
    license: string;
    hasTypes: boolean;
    created?: string;
    readme?: string;
}

type RegistryLookupResult =
    | { status: "ok"; meta: ParsedRegistryMeta }
    | { status: "not_found" }
    | { status: "error" };

export async function fetchNpmRegistryLookup(
    name: string,
    includeReadme = false,
): Promise<RegistryLookupResult> {
    const result = await fetchJsonWithRetry(
        `https://registry.npmjs.org/${encodeURIComponent(name)}`,
        { retries: 2, baseDelayMs: 300, timeoutMs: 8000 },
    );
    if (!result) {
        return { status: "error" };
    }
    if (result.status === 404) {
        return { status: "not_found" };
    }
    if (result.status !== 200 || !isRecord(result.data)) {
        return { status: "error" };
    }

    const metaRecord = result.data;
    const distTags = readRecord(metaRecord, "dist-tags") ?? {};
    const versions = readRecord(metaRecord, "versions") ?? {};
    const timeRecord = readRecord(metaRecord, "time") ?? {};
    const latest = readString(distTags, "latest") || Object.keys(versions).pop() || "";

    // Unpublished npm packages either return 404 or a tombstone with no versions / time.unpublished.
    if (!latest || (Object.keys(versions).length === 0 && timeRecord.unpublished !== undefined)) {
        return { status: "not_found" };
    }

    const versionMeta = readRecord(versions, latest) ?? {};
    const createdRaw = readString(timeRecord, "created");
    const created = createdRaw ? createdRaw.slice(0, 10) : undefined;
    const readme = includeReadme
        ? (readString(metaRecord, "readme") || readString(versionMeta, "readme") || "")
        : undefined;

    const parsed: ParsedRegistryMeta = {
        name: readString(metaRecord, "name") || name,
        description: readString(versionMeta, "description") || readString(metaRecord, "description") || "",
        version: latest,
        homepage: readString(versionMeta, "homepage") || readString(metaRecord, "homepage") || "",
        repository: normalizeRepository(versionMeta.repository ?? metaRecord.repository ?? null),
        keywords: readStringArray(versionMeta, "keywords") ?? readStringArray(metaRecord, "keywords") ?? [],
        license: readString(versionMeta, "license") || readString(metaRecord, "license") || "",
        hasTypes: Boolean(versionMeta.types || versionMeta.typings),
    };

    if (created) {
        parsed.created = created;
    }
    if (readme !== undefined) {
        parsed.readme = readme;
    }

    return { status: "ok", meta: parsed };
}

export async function fetchNpmRegistryMeta(
    name: string,
    includeReadme = false,
): Promise<ParsedRegistryMeta | null> {
    const lookup = await fetchNpmRegistryLookup(name, includeReadme);
    return lookup.status === "ok" ? lookup.meta : null;
}

export async function fetchNpmPackageDownloads(
    name: string,
    createdDate: string | undefined,
    historicalYears: HistoricalYearCache,
    now = new Date(),
): Promise<{
    downloadsWeek: number;
    downloadsTotal: number;
    historicalYearsChanged: boolean;
} | null> {
    const window = getUtcWeekWindow(now);
    const rangeResult = await fetchJsonWithRetry(
        `https://api.npmjs.org/downloads/range/${window.recentStart}:${window.end}/${encodeURIComponent(name)}`,
        { retries: 3, baseDelayMs: 450, timeoutMs: 8000 },
    );

    if (!rangeResult) {
        return null;
    }

    let downloadsWeek = 0;
    let currentYearDownloads = 0;

    if (rangeResult.status === 200 && isRecord(rangeResult.data) && Array.isArray(rangeResult.data.downloads)) {
        for (const entry of rangeResult.data.downloads) {
            if (!isRecord(entry)) continue;
            const day = readString(entry, "day") ?? "";
            const count = Math.max(0, Number(entry.downloads ?? 0) || 0);
            if (day >= window.start && day <= window.end) {
                downloadsWeek += count;
            }
            if (day >= window.yearStart && day <= window.end) {
                currentYearDownloads += count;
            }
        }
    }

    const pkgYears = historicalYears[name] ?? {};
    let historicalSum = 0;
    let historicalYearsChanged = false;

    const createdYear = createdDate ? Number(createdDate.slice(0, 4)) : window.endYear;
    const validStartYear = Number.isFinite(createdYear) && createdYear >= 2015 && createdYear <= window.endYear
        ? createdYear
        : window.endYear;

    for (let year = validStartYear; year < window.endYear; year += 1) {
        const yearKey = String(year);
        const cachedCount = pkgYears[yearKey];
        if (typeof cachedCount === "number" && Number.isFinite(cachedCount)) {
            historicalSum += cachedCount;
            continue;
        }

        const pointResult = await fetchJsonWithRetry(
            `https://api.npmjs.org/downloads/point/${year}-01-01:${year}-12-31/${encodeURIComponent(name)}`,
            { retries: 3, baseDelayMs: 450, timeoutMs: 8000 },
        );
        if (!pointResult) {
            return null;
        }

        const yearDownloads = pointResult.status === 200 && isRecord(pointResult.data)
            ? Math.max(0, Number(pointResult.data.downloads ?? 0) || 0)
            : 0;

        pkgYears[yearKey] = yearDownloads;
        historicalYears[name] = pkgYears;
        historicalYearsChanged = true;
        historicalSum += yearDownloads;
    }

    return {
        downloadsWeek,
        downloadsTotal: historicalSum + currentYearDownloads,
        historicalYearsChanged,
    };
}

export async function buildPackageStatsSummary(options: BuildStatsOptions = {}): Promise<BuildStatsResult> {
    const now = new Date();
    const window = getUtcWeekWindow(now);
    const pacingMs = options.pacingMs ?? 120;
    const historicalYears = mergeHistoricalYearCaches(options.historicalYears);
    let historicalYearsChanged = false;

    const previousByName = new Map<string, PackageStatsItem>();
    for (const item of options.previousSummary?.packages ?? []) {
        if (!isExcludedPackage(item.name)) {
            previousByName.set(item.name, item);
        }
    }

    const [npmNames, peace2074AppStats] = await Promise.all([
        fetchMaintainerNpmPackageNames(NPM_MAINTAINER),
        fetchPeace2074AppStatsOnly(4000),
    ]);

    const packages: PackageStatsItem[] = [];

    // 1. Pinned site packages (counted accurately, no npm package re-summing).
    for (const pinnedName of PINNED_PACKAGE_NAMES) {
        const siteMeta = getSitePackageMeta(pinnedName);
        if (!siteMeta) continue;
        const previous = previousByName.get(pinnedName);

        let downloadsWeek = 0;
        let downloadsTotal = 0;

        if (pinnedName === PEACE2074_PACKAGE_NAME) {
            if (peace2074AppStats) {
                const liveTotal = Math.max(peace2074AppStats.downloadsTotal, peace2074AppStats.downloadsWeek);
                downloadsWeek = peace2074AppStats.downloadsWeek;
                downloadsTotal = Math.max(
                    PEACE2074_VERIFIED_VIEWS_BASELINE + liveTotal,
                    previous?.downloadsTotal ?? 0,
                );
            } else {
                downloadsWeek = previous?.downloadsWeek ?? 0;
                downloadsTotal = Math.max(
                    PEACE2074_VERIFIED_VIEWS_BASELINE,
                    previous?.downloadsTotal ?? 0,
                );
            }
        }

        packages.push({
            name: siteMeta.name,
            description: siteMeta.description ?? "",
            version: siteMeta.version ?? "published",
            homepage: siteMeta.homepage ?? "",
            repository: siteMeta.repository ?? null,
            downloadsWeek,
            downloadsTotal,
            keywords: siteMeta.keywords ?? [],
            license: siteMeta.license ?? "",
            hasTypes: Boolean(siteMeta.hasTypes),
        });
    }

    // 2. npm packages fetched with gentle pacing so api.npmjs.org never rate-limits us.
    for (const name of npmNames) {
        const previous = previousByName.get(name);
        const registryLookup = await fetchNpmRegistryLookup(name, false);
        if (registryLookup.status === "not_found") {
            continue;
        }
        const registryMeta = registryLookup.status === "ok" ? registryLookup.meta : null;
        const created = registryMeta?.created ?? previous?.created;
        const downloads = await fetchNpmPackageDownloads(name, created, historicalYears, now);
        if (downloads?.historicalYearsChanged) {
            historicalYearsChanged = true;
        }

        const item: PackageStatsItem = {
            name: registryMeta?.name ?? previous?.name ?? name,
            description: registryMeta?.description ?? previous?.description ?? "",
            version: registryMeta?.version ?? previous?.version ?? "",
            homepage: registryMeta?.homepage ?? previous?.homepage ?? "",
            repository: registryMeta?.repository ?? previous?.repository ?? null,
            // Never overwrite a valid cached count with 0 when npm rate-limits or times out.
            downloadsWeek: downloads ? downloads.downloadsWeek : (previous?.downloadsWeek ?? 0),
            downloadsTotal: downloads
                ? Math.max(downloads.downloadsTotal, previous?.downloadsTotal ?? 0)
                : (previous?.downloadsTotal ?? 0),
            keywords: registryMeta?.keywords ?? previous?.keywords ?? [],
            license: registryMeta?.license ?? previous?.license ?? "",
            hasTypes: registryMeta?.hasTypes ?? previous?.hasTypes ?? false,
        };
        if (created) {
            item.created = created;
        }
        packages.push(item);

        if (pacingMs > 0) {
            await delay(pacingMs);
        }
    }

    // 3. Reconciled totals: every card counted exactly once.
    let npmDownloadsWeek = 0;
    let npmDownloadsAllTime = 0;
    let peace2074DownloadsWeek = 0;
    let peace2074DownloadsAllTime = 0;
    let npmPackageCount = 0;

    for (const pkg of packages) {
        if (pkg.name === PEACE2074_PACKAGE_NAME) {
            peace2074DownloadsWeek += pkg.downloadsWeek;
            peace2074DownloadsAllTime += pkg.downloadsTotal;
        } else if (!isSitePackage(pkg.name)) {
            npmDownloadsWeek += pkg.downloadsWeek;
            npmDownloadsAllTime += pkg.downloadsTotal;
            npmPackageCount += 1;
        }
    }

    const summary: StatsSummaryResponse = {
        ok: true,
        updatedAt: now.toISOString(),
        weekRange: {
            start: window.start,
            end: window.end,
        },
        totalDownloadsWeek: npmDownloadsWeek + peace2074DownloadsWeek,
        totalDownloadsAllTime: npmDownloadsAllTime + peace2074DownloadsAllTime,
        npmDownloadsWeek,
        npmDownloadsAllTime,
        peace2074DownloadsWeek,
        peace2074DownloadsAllTime,
        npmPackageCount,
        packages,
    };

    return { summary, historicalYears, historicalYearsChanged };
}
