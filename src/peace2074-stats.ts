import {
    fetchPeace2074AppStatsOnly,
    PEACE2074_VERIFIED_VIEWS_BASELINE,
    type Peace2074AppStats,
} from "./shared/package-stats.ts";

export interface Peace2074DownloadStats {
    downloadsWeek: number;
    downloadsTotal: number;
    offlineDownloadsWeek?: number;
    quranReadsWeek?: number;
    activeUsersWeek?: number;
}

let cachedStatsPromise: Promise<Peace2074DownloadStats> | null = null;

async function loadPeace2074DownloadStats(): Promise<Peace2074DownloadStats> {
    const appStats: Peace2074AppStats | null = await fetchPeace2074AppStatsOnly(4000);
    if (!appStats) {
        return { downloadsWeek: 0, downloadsTotal: PEACE2074_VERIFIED_VIEWS_BASELINE };
    }

    const liveTotal = Math.max(appStats.downloadsTotal, appStats.downloadsWeek);
    return {
        downloadsWeek: appStats.downloadsWeek,
        downloadsTotal: PEACE2074_VERIFIED_VIEWS_BASELINE + liveTotal,
        offlineDownloadsWeek: appStats.offlineDownloadsWeek,
        quranReadsWeek: appStats.quranReadsWeek,
        activeUsersWeek: appStats.activeUsersWeek,
    };
}

/**
 * Cached — one fetch for peace2074.com app activity only (offline recitations + Quran reads).
 * Does NOT re-sum @waelio npm packages so combined totals are never double- or triple-counted.
 */
export function fetchPeace2074DownloadStats(): Promise<Peace2074DownloadStats> {
    if (!cachedStatsPromise) {
        cachedStatsPromise = loadPeace2074DownloadStats();
    }
    return cachedStatsPromise;
}
