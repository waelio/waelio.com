import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
import { disableWaelioRuntimeCaching } from "./shared/browser-runtime.ts";
import { useThemeMode } from "./shared/theme.ts";
import {
    ALL_PACKAGE_NAMES,
    getSitePackageMeta,
    isExcludedPackage,
    isSitePackage,
    PEACE2074_PACKAGE_NAME,
} from "./package-marketing.ts";
import { fetchPeace2074DownloadStats } from "./peace2074-stats.ts";
import {
    buildPackageStatsSummary,
    fetchNpmPackageDownloads,
    fetchNpmRegistryMeta,
    sanitizeStatsSummary,
    type NpmRepository,
    type PackageStatsItem,
    type StatsSummaryResponse,
} from "./shared/package-stats.ts";
import { PackageGridCard } from "./package-grid-card.tsx";
import {
    PackageLandingError,
    PackageLandingLoading,
    PackageLandingPage,
} from "./package-landing-page.tsx";

interface NpmMeta {
    name: string;
    description?: string;
    version?: string;
    homepage?: string;
    repository?: NpmRepository;
    downloadsWeek?: number;
    downloadsTotal?: number;
    keywords?: string[];
    license?: string;
    hasTypes?: boolean;
    readme?: string;
}

type PackageState =
    | { status: "loading" }
    | { status: "loaded"; meta: NpmMeta }
    | { status: "error"; error: string };

interface PackageDefinition {
    key: string;
    title: string;
}

const LOADING_PACKAGE_STATE: PackageState = { status: "loading" };
const STATS_STORAGE_KEY = "waelio-stats-summary-v4";

function buildPackageDefinitions(names: string[]): PackageDefinition[] {
    const seen = new Set<string>();

    return names.flatMap((name) => {
        const normalizedName = name.trim();
        if (!normalizedName || seen.has(normalizedName)) {
            return [];
        }

        seen.add(normalizedName);
        return [{ key: normalizedName, title: normalizedName }];
    });
}

const FALLBACK_PACKAGE_DEFINITIONS = buildPackageDefinitions([...ALL_PACKAGE_NAMES]);

function buildInitialPackageState(definitions: PackageDefinition[]): Record<string, PackageState> {
    return Object.fromEntries(
        definitions.map(({ key }) => [key, LOADING_PACKAGE_STATE]),
    ) as Record<string, PackageState>;
}

function readCachedSummary(): StatsSummaryResponse | null {
    try {
        const raw = localStorage.getItem(STATS_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StatsSummaryResponse>;
        if (parsed && parsed.ok === true && Array.isArray(parsed.packages) && parsed.packages.length > 0) {
            return sanitizeStatsSummary(parsed as StatsSummaryResponse);
        }
        return null;
    } catch {
        return null;
    }
}

function writeCachedSummary(summary: StatsSummaryResponse): void {
    try {
        localStorage.setItem(STATS_STORAGE_KEY, JSON.stringify(summary));
    } catch {
        // Ignore storage quota or private browsing errors.
    }
}

function summaryToStates(summary: StatsSummaryResponse): {
    definitions: PackageDefinition[];
    packages: Record<string, PackageState>;
} {
    const cleanSummary = sanitizeStatsSummary(summary);
    const definitions = buildPackageDefinitions(cleanSummary.packages.map((pkg) => pkg.name));
    const packages: Record<string, PackageState> = {};

    for (const item of cleanSummary.packages) {
        const meta: NpmMeta = {
            name: item.name,
            description: item.description,
            version: item.version,
            homepage: item.homepage,
            repository: item.repository,
            downloadsWeek: item.downloadsWeek,
            downloadsTotal: item.downloadsTotal,
            keywords: item.keywords,
            license: item.license,
            hasTypes: item.hasTypes,
        };
        if (item.readme !== undefined) {
            meta.readme = item.readme;
        }
        packages[item.name] = { status: "loaded", meta };
    }

    return { definitions, packages };
}

async function fetchStatsSummaryFromApi(): Promise<StatsSummaryResponse | null> {
    try {
        const response = await fetch("/api/stats", {
            cache: "no-cache",
            headers: { Accept: "application/json" },
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (!response.ok || !contentType.includes("application/json")) {
            return null;
        }
        const payload = (await response.json()) as Partial<StatsSummaryResponse>;
        if (payload && payload.ok === true && Array.isArray(payload.packages) && payload.packages.length > 0) {
            return sanitizeStatsSummary(payload as StatsSummaryResponse);
        }
        return null;
    } catch {
        return null;
    }
}

async function loadSinglePackage(name: string, cachedItem?: PackageStatsItem): Promise<NpmMeta> {
    const siteMeta = getSitePackageMeta(name);
    if (siteMeta) {
        if (name === PEACE2074_PACKAGE_NAME) {
            const stats = await fetchPeace2074DownloadStats();
            return {
                ...siteMeta,
                downloadsWeek: stats.downloadsWeek || cachedItem?.downloadsWeek || 0,
                downloadsTotal: Math.max(stats.downloadsTotal, stats.downloadsWeek, cachedItem?.downloadsTotal ?? 0),
            };
        }
        return { ...siteMeta, downloadsWeek: 0, downloadsTotal: 0 };
    }

    const registryMeta = await fetchNpmRegistryMeta(name, true);
    if (!registryMeta) {
        throw new Error(`Could not load npm metadata for ${name}`);
    }

    let downloadsWeek = cachedItem?.downloadsWeek;
    let downloadsTotal = cachedItem?.downloadsTotal;

    if (downloadsWeek === undefined || downloadsTotal === undefined) {
        const downloads = await fetchNpmPackageDownloads(name, registryMeta.created, {});
        if (downloads) {
            downloadsWeek = downloads.downloadsWeek;
            downloadsTotal = downloads.downloadsTotal;
        }
    }

    const meta: NpmMeta = {
        name: registryMeta.name,
        description: registryMeta.description,
        version: registryMeta.version,
        homepage: registryMeta.homepage,
        repository: registryMeta.repository,
        downloadsWeek: downloadsWeek ?? 0,
        downloadsTotal: downloadsTotal ?? 0,
        keywords: registryMeta.keywords,
        license: registryMeta.license,
        hasTypes: registryMeta.hasTypes,
    };
    if (registryMeta.readme !== undefined) {
        meta.readme = registryMeta.readme;
    }
    return meta;
}

function formatDownloads(count: number | undefined): string {
    return new Intl.NumberFormat().format(count ?? 0);
}

function isLoadedPackageState(state: PackageState): state is Extract<PackageState, { status: "loaded" }> {
    return state.status === "loaded";
}

function isErrorPackageState(state: PackageState): state is Extract<PackageState, { status: "error" }> {
    return state.status === "error";
}

function weeklyDownloads(packages: Record<string, PackageState>, key: string): number {
    const state = packages[key];
    if (state?.status === "loaded") {
        return state.meta.downloadsWeek ?? 0;
    }
    return -1;
}

function totalDownloads(packages: Record<string, PackageState>, key: string): number {
    const state = packages[key];
    if (state?.status === "loaded") {
        return state.meta.downloadsTotal ?? 0;
    }
    return -1;
}

type PackageSortMode = "downloads" | "all-time" | "name";

/** One list for every package — sorted by weekly downloads, all-time downloads, or name. */
function orderPackageDefinitions(
    definitions: PackageDefinition[],
    packages: Record<string, PackageState>,
    sortMode: PackageSortMode,
): PackageDefinition[] {
    if (sortMode === "name") {
        return [...definitions].sort((a, b) => a.key.localeCompare(b.key));
    }

    if (sortMode === "all-time") {
        return [...definitions].sort(
            (a, b) => totalDownloads(packages, b.key) - totalDownloads(packages, a.key),
        );
    }

    return [...definitions].sort(
        (a, b) => weeklyDownloads(packages, b.key) - weeklyDownloads(packages, a.key),
    );
}

function filterPackageDefinitions(
    definitions: PackageDefinition[],
    packages: Record<string, PackageState>,
    filterQuery: string,
): PackageDefinition[] {
    const query = filterQuery.trim().toLowerCase();
    if (!query) {
        return definitions;
    }

    return definitions.filter((definition) => {
        if (definition.key.toLowerCase().includes(query)) {
            return true;
        }

        const state = packages[definition.key];
        if (state?.status === "loaded") {
            return (state.meta.description ?? "").toLowerCase().includes(query);
        }

        return false;
    });
}

/** Rank all packages by weekly downloads (#1 = highest). */
function computeDownloadRanks(
    definitions: PackageDefinition[],
    packages: Record<string, PackageState>,
): Map<string, number> {
    const ranked = definitions
        .map((definition) => ({
            key: definition.key,
            downloads: weeklyDownloads(packages, definition.key),
        }))
        .filter((entry) => entry.downloads > 0)
        .sort((a, b) => b.downloads - a.downloads);

    const ranks = new Map<string, number>();
    ranked.forEach((entry, index) => {
        ranks.set(entry.key, index + 1);
    });
    return ranks;
}

function DownloadsSummary(props: {
    packageDefinitions: PackageDefinition[];
    packages: Record<string, PackageState>;
    weekRange: { start: string; end: string } | null;
}): ReactNode {
    const states = props.packageDefinitions.map((definition) => props.packages[definition.key] ?? LOADING_PACKAGE_STATE);
    const loadedStates = states.filter(isLoadedPackageState);
    const errorCount = states.filter(isErrorPackageState).length;
    const npmStates = loadedStates.filter((state) => !isSitePackage(state.meta.name));
    const peace2074State = loadedStates.find((state) => state.meta.name === PEACE2074_PACKAGE_NAME);
    const npmAllTime = npmStates.reduce(
        (sum, state) => sum + (state.meta.downloadsTotal ?? 0),
        0,
    );
    const peace2074AllTime = peace2074State?.meta.downloadsTotal ?? 0;
    const totalWeeklyDownloads = loadedStates.reduce(
        (sum, state) => sum + (state.meta.downloadsWeek ?? 0),
        0,
    );
    const totalAllTimeDownloads = npmAllTime + peace2074AllTime;
    const npmPackageCount = props.packageDefinitions.filter((d) => !isSitePackage(d.key)).length;
    const allLoaded = loadedStates.length === props.packageDefinitions.length;

    const rangeLabel = props.weekRange
        ? `${props.weekRange.start} to ${props.weekRange.end} UTC`
        : "rolling 7-day UTC window";

    const caption = allLoaded
        ? `${npmPackageCount} npm packages (${formatDownloads(npmAllTime)}) + peace2074.com (${formatDownloads(peace2074AllTime)}+ views)`
        : `${loadedStates.length}/${props.packageDefinitions.length} packages loaded`;
    const meta = errorCount > 0
        ? `${errorCount} package${errorCount === 1 ? "" : "s"} could not be loaded right now.`
        : `Weekly window: ${rangeLabel}.`;

    return (
        <section className="summary-card" aria-label="Total downloads summary">
            <div className="summary-eyebrow">Combined downloads</div>
            <div className="summary-metrics">
                <div className="summary-metric">
                    <div className="summary-metric-label">All-time total</div>
                    <div className="summary-value">
                        {loadedStates.length > 0 ? formatDownloads(totalAllTimeDownloads) : "Loading…"}
                    </div>
                </div>
                <div className="summary-metric">
                    <div className="summary-metric-label">Last 7 days (UTC)</div>
                    <div className="summary-value summary-value-secondary">
                        {loadedStates.length > 0 ? formatDownloads(totalWeeklyDownloads) : "Loading…"}
                    </div>
                </div>
            </div>
            <div className="summary-caption">Verified npm downloads plus peace2074.com app activity</div>
            <div className="summary-meta">{caption} · {meta}</div>
        </section>
    );
}

function HeroIntro(): ReactNode {
    return (
        <section className="hero-card" aria-label="Homepage introduction">
            <div className="hero-eyebrow">Open source · npm · TypeScript</div>
            <h2 className="hero-title">Small packages. Real production use. Built by a developer, for developers.</h2>
            <p className="hero-description">
                The <strong>@waelio</strong> ecosystem — focused npm packages for local state, sync, messaging, and tooling.
                No bloat, no lock-in. Install what you need, ship faster.
            </p>
            <div className="hero-note">Published on npm · sorted by downloads · filter or sort below.</div>
        </section>
    );
}

function parsePackageNameFromPath(pathname: string): string | null {
    if (!pathname.startsWith("/packages/")) {
        return null;
    }
    const raw = pathname.replace(/^\/packages\/?/, "").replace(/\/$/, "");
    if (!raw) {
        return null;
    }
    return decodeURIComponent(raw);
}

function App(): ReactNode {
    const path = window.location.pathname;
    const specificPackageName = parsePackageNameFromPath(path);
    const isPackageRoute = specificPackageName !== null;

    const cachedInitialSummary = useMemo(
        () => (isPackageRoute ? null : readCachedSummary()),
        [isPackageRoute],
    );

    const initialDefinitions = useMemo(() => {
        if (specificPackageName) {
            return buildPackageDefinitions([specificPackageName]);
        }
        if (cachedInitialSummary) {
            return summaryToStates(cachedInitialSummary).definitions;
        }
        return FALLBACK_PACKAGE_DEFINITIONS;
    }, [specificPackageName, cachedInitialSummary]);

    const [packageDefinitions, setPackageDefinitions] = useState<PackageDefinition[]>(initialDefinitions);
    const [packages, setPackages] = useState<Record<string, PackageState>>(() => {
        if (cachedInitialSummary && !isPackageRoute) {
            return summaryToStates(cachedInitialSummary).packages;
        }
        return buildInitialPackageState(initialDefinitions);
    });
    const [weekRange, setWeekRange] = useState<{ start: string; end: string } | null>(
        () => cachedInitialSummary?.weekRange ?? null,
    );

    const { theme, setTheme, themeOptions } = useThemeMode();
    const [filterQuery, setFilterQuery] = useState("");
    const [sortMode, setSortMode] = useState<PackageSortMode>("downloads");

    const downloadRanks = useMemo(
        () => computeDownloadRanks(packageDefinitions, packages),
        [packageDefinitions, packages],
    );

    const visibleDefinitions = useMemo(() => {
        if (isPackageRoute) {
            return packageDefinitions;
        }

        const ordered = orderPackageDefinitions(packageDefinitions, packages, sortMode);
        return filterPackageDefinitions(ordered, packages, filterQuery);
    }, [isPackageRoute, packageDefinitions, packages, sortMode, filterQuery]);

    useEffect(() => {
        let cancelled = false;

        const loadAll = async () => {
            if (specificPackageName) {
                const defs = buildPackageDefinitions([specificPackageName]);
                setPackageDefinitions(defs);
                setPackages(buildInitialPackageState(defs));

                if (isExcludedPackage(specificPackageName)) {
                    setPackages({
                        [specificPackageName]: {
                            status: "error",
                            error: `${specificPackageName} has been removed from waelio.com.`,
                        },
                    });
                    return;
                }

                try {
                    const cachedSummary = readCachedSummary() ?? (await fetchStatsSummaryFromApi());
                    if (cachedSummary) {
                        writeCachedSummary(cachedSummary);
                    }
                    const cachedItem = cachedSummary?.packages.find((item) => item.name === specificPackageName);
                    const meta = await loadSinglePackage(specificPackageName, cachedItem);
                    if (cancelled) return;
                    setPackages({ [specificPackageName]: { status: "loaded", meta } });
                } catch (error) {
                    if (cancelled) return;
                    setPackages({
                        [specificPackageName]: {
                            status: "error",
                            error: error instanceof Error ? error.message : String(error),
                        },
                    });
                }
                return;
            }

            // Homepage: prefer server-cached /api/stats (1 fast request, no npm 429s).
            const apiSummary = await fetchStatsSummaryFromApi();
            if (cancelled) return;

            if (apiSummary) {
                writeCachedSummary(apiSummary);
                const next = summaryToStates(apiSummary);
                setPackageDefinitions(next.definitions);
                setPackages(next.packages);
                setWeekRange(apiSummary.weekRange);
                return;
            }

            // Fallback when /api/stats is unavailable (e.g. static file preview).
            try {
                const previousSummary = readCachedSummary();
                const built = await buildPackageStatsSummary({
                    previousSummary,
                    pacingMs: 120,
                });
                if (cancelled) return;
                writeCachedSummary(built.summary);
                const next = summaryToStates(built.summary);
                setPackageDefinitions(next.definitions);
                setPackages(next.packages);
                setWeekRange(built.summary.weekRange);
            } catch (error) {
                if (cancelled) return;
                const message = error instanceof Error ? error.message : String(error);
                setPackages((current) => {
                    const hasAnyLoaded = Object.values(current).some(isLoadedPackageState);
                    if (hasAnyLoaded) return current;
                    return Object.fromEntries(
                        FALLBACK_PACKAGE_DEFINITIONS.map(({ key }) => [
                            key,
                            { status: "error", error: message } satisfies PackageState,
                        ]),
                    );
                });
            }
        };

        void disableWaelioRuntimeCaching();
        void loadAll();

        return () => {
            cancelled = true;
        };
    }, [specificPackageName]);

    useEffect(() => {
        if (isPackageRoute && specificPackageName) {
            document.title = `${specificPackageName} – waelio.com`;
            return;
        }
        document.title = "waelio.com – Open Source npm Package Stats";
    }, [isPackageRoute, specificPackageName]);

    const packageState = specificPackageName
        ? packages[specificPackageName] ?? LOADING_PACKAGE_STATE
        : null;

    const npmPackageCount = packageDefinitions.filter((d) => !isSitePackage(d.key)).length;

    return (
        <>
            <header>
                <div className="site-branding">
                    <a href="/" style={{ display: "flex", alignItems: "center", textDecoration: "none", color: "inherit" }}>
                        <img
                            src="/logo.png?v=20260502"
                            alt="waelio logo"
                            className="brand-lockup brand-lockup-header"
                        />
                        <h1 className="site-title">{isPackageRoute ? "Package" : "Package stats"}</h1>
                    </a>
                </div>
                <div className="header-nav">
                    <span className="muted">
                        {isPackageRoute ? (
                            <a href="/" className="nav-link">← All packages</a>
                        ) : (
                            `${npmPackageCount} npm packages · click to open`
                        )}
                    </span>
                    <div className="theme-switcher" role="group" aria-label="Choose theme">
                        {themeOptions.map((option) => (
                            <button
                                key={option.value}
                                type="button"
                                className={theme === option.value ? "theme-option theme-option-active" : "theme-option"}
                                aria-pressed={theme === option.value}
                                onClick={() => {
                                    setTheme(option.value);
                                }}
                            >
                                <span className="theme-option-icon" aria-hidden="true">{option.icon}</span>
                                <span>{option.label}</span>
                            </button>
                        ))}
                    </div>
                    <a href="/chat" className="nav-link">💬 Chat</a>
                    <a href="/private" className="nav-link" title="You and your partner only">🔒 Private</a>
                </div>
            </header>

            {!isPackageRoute && (
                <div className="page-shell">
                    <HeroIntro />
                    <DownloadsSummary
                        packageDefinitions={packageDefinitions}
                        packages={packages}
                        weekRange={weekRange}
                    />
                </div>
            )}

            {isPackageRoute && specificPackageName && packageState ? (
                <div className="package-landing-shell">
                    {packageState.status === "loading" && (
                        <PackageLandingLoading name={specificPackageName} />
                    )}
                    {packageState.status === "error" && (
                        <PackageLandingError name={specificPackageName} error={packageState.error} />
                    )}
                    {packageState.status === "loaded" && (
                        <PackageLandingPage meta={packageState.meta} />
                    )}
                </div>
            ) : !isPackageRoute ? (
                <>
                    <div className="container package-grid-toolbar" aria-label="Package filters">
                        <label className="package-grid-filter">
                            <span className="package-grid-toolbar-label">Filter</span>
                            <input
                                type="search"
                                value={filterQuery}
                                onChange={(event) => setFilterQuery(event.target.value)}
                                placeholder="Name or description…"
                                aria-label="Filter packages"
                            />
                        </label>
                        <label className="package-grid-sort">
                            <span className="package-grid-toolbar-label">Sort</span>
                            <select
                                value={sortMode}
                                onChange={(event) => setSortMode(event.target.value as PackageSortMode)}
                                aria-label="Sort packages"
                            >
                                <option value="downloads">Weekly downloads</option>
                                <option value="all-time">All-time downloads</option>
                                <option value="name">Name (A–Z)</option>
                            </select>
                        </label>
                        <span className="package-grid-count muted">
                            {visibleDefinitions.length} package{visibleDefinitions.length === 1 ? "" : "s"}
                        </span>
                    </div>
                    <div className="container package-grid">
                        {visibleDefinitions.map((definition) => (
                            <PackageGridCard
                                key={definition.key}
                                title={definition.title}
                                state={packages[definition.key] ?? LOADING_PACKAGE_STATE}
                                downloadRank={downloadRanks.get(definition.key)}
                            />
                        ))}
                    </div>
                </>
            ) : null}

            <footer className="site-footer">
                <span className="muted">© 2026 waelio.com</span>
                <div className="footer-links">
                    <a href="/advertise.html">📣 Advertise</a>
                    <a href="/privacy.html">Privacy Policy</a>
                    <a href="/terms.html">Terms of Service</a>
                </div>
            </footer>
        </>
    );
}

const container = document.getElementById("app");
if (!container) {
    throw new Error("Missing app root");
}

createRoot(container).render(<App />);
