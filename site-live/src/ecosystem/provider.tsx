import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

/** Presentation contract. A host adapter owns validation, resolution and every mutation. */
export type CheckStatus = 'available' | 'missing' | 'incompatible' | 'unknown';
export interface RuntimeCheck { name: string; status: CheckStatus; detail: string; checkedAt?: string }
export interface PackageSummary {
  id: string; name: string; description: string; kind: string; version: string;
  targets: string[]; platforms: string[]; tags: string[]; releaseState: string;
  compatibility: 'compatible' | 'incompatible' | 'unknown'; updatedAt?: string;
}
export interface PackageDetail extends PackageSummary {
  sourceUrl?: string; releaseUrl?: string; license?: string; releaseIdentity?: string; sizeBytes?: number;
  features?: string[]; releaseNotes?: string; documentation?: string;
  dependencies: { id: string; range: string; optional: boolean; reason?: string }[];
  conflicts: { id: string; reason: string }[];
  permissions: string[]; externalServices: string[]; dependents?: string[];
}
export interface CatalogSnapshot { schemaVersion: 1; revision: string; source: string; fetchedAt: string; stale: boolean; packages: PackageSummary[]; issues?: string[] }
export interface InstalledPackage { id: string; name: string; version: string; enabled: boolean | null; runtime: CheckStatus; runtimeDetail: string }
export interface Receipt { id: string; createdAt: string; status: 'succeeded' | 'failed' | 'cancelled' | 'recovery-required'; summary: string; changes: Change[]; recovery?: string[]; restorable: boolean }
export interface WorkspaceState {
  revision: string; profile: string; target: string; installed: InstalledPackage[]; checks: RuntimeCheck[];
  readiness: 'ready' | 'not-ready' | 'unknown'; readinessDetail: string; checkedAt?: string; restartRequired: boolean;
  receipts: Receipt[];
  supportedActions?: ('preview' | 'install' | 'update' | 'enable' | 'disable' | 'remove' | 'restore')[];
}
export interface Change { id: string; name: string; action: 'add' | 'update' | 'remove' | 'disable' | 'enable' | 'unchanged'; from?: string; to?: string; reason: string }
export interface ReviewRequest { action: 'install' | 'enable' | 'disable' | 'remove'; packages: { id: string; version?: string }[]; optional: string[] }
export interface InstallationReview {
  id: string; workspaceRevision: string; catalogRevision: string; profile: string; target: string;
  changes: Change[]; dependencies: { id: string; version: string; reason: string; optional: boolean }[];
  conflicts: { packages: string[]; reason: string }[]; permissions: string[]; externalServices: string[];
  checks: RuntimeCheck[]; blockers: string[]; warnings: string[]; restoreScope: string; restart: string;
  canApply: boolean; /** Opaque, immutable host plan. Never reconstructed by the UI. */ hostPlan: unknown;
}
export interface OperationProgress { label: string; completed?: number; total?: number; cancellation: string }
export interface EcosystemHost {
  getState(): WorkspaceState;
  subscribe?(listener: () => void): () => void;
  plan(request: ReviewRequest, options: { signal: AbortSignal }): Promise<InstallationReview>;
  apply(review: InstallationReview, options: { signal: AbortSignal; onProgress: (progress: OperationProgress) => void }): Promise<Receipt>;
  restorePlan?(receiptId: string, options: { signal: AbortSignal }): Promise<InstallationReview>;
  checkRuntime?(options: { signal: AbortSignal }): Promise<void>;
}
export interface EcosystemProvider {
  loadCatalog(options: { signal: AbortSignal }): Promise<CatalogSnapshot>;
  loadDetail(id: string, options: { signal: AbortSignal }): Promise<PackageDetail>;
  host?: EcosystemHost;
}

declare global { interface Window { koltoEcosystem?: EcosystemProvider } }
/** Call from the embedding application's startup; replacement invalidates pending UI work. */
export function connectEcosystem(provider: EcosystemProvider | undefined) {
  window.koltoEcosystem = provider;
  window.dispatchEvent(new Event('kolto:ecosystem'));
}

/** One public catalog URL; package details live beside it under packages/<encoded id>.json. */
export function createCatalogProvider(catalogUrl: string, host?: EcosystemHost): EcosystemProvider {
  const url = safeWebUrl(catalogUrl);
  if (!url) throw new Error('Catalog URL must be an HTTP or HTTPS URL without credentials.');
  const read = async (url: string, signal: AbortSignal) => {
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let aborted: (() => void) | undefined;
    const cancelled = new Promise<never>((_, reject) => {
      aborted = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', aborted, { once: true });
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      timer = setTimeout(() => controller.abort(new Error('The catalog request timed out. Try again.')), 15000);
    });
    try {
      return await Promise.race([cancelled, (async () => {
        const response = await fetch(url, { signal: controller.signal, credentials: 'omit', headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('Catalog request failed.');
        try { return await response.json(); }
        catch { if (controller.signal.aborted) throw controller.signal.reason; throw new InvalidCatalogError('The catalog response could not be read.'); }
      })()]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (aborted) controller.signal.removeEventListener('abort', aborted);
    }
  };
  return {
    loadCatalog: async ({ signal }) => read(url, signal),
    loadDetail: async (id, { signal }) => validateDetail(await read(new URL(`./packages/${encodeURIComponent(id)}.json`, url).href, signal), id),
    host,
  };
}
let configuredProvider: EcosystemProvider | undefined;
function defaultProvider() {
  if (configuredProvider) return configuredProvider;
  const url = import.meta.env.VITE_EXTENSION_CATALOG_URL?.trim();
  if (!url) return undefined;
  try { configuredProvider = createCatalogProvider(url); } catch { return undefined; }
  return configuredProvider;
}

export class InvalidCatalogError extends Error {}
const words = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(words);
function summaryValid(value: unknown): value is PackageSummary {
  if (!value || typeof value !== 'object') return false;
  const p = value as PackageSummary;
  return ['id', 'name', 'description', 'kind', 'version', 'releaseState'].every(k => words(p[k as keyof PackageSummary]))
    && strings(p.targets) && strings(p.platforms) && strings(p.tags)
    && ['compatible', 'incompatible', 'unknown'].includes(p.compatibility)
    && (p.updatedAt === undefined || (words(p.updatedAt) && Number.isFinite(Date.parse(p.updatedAt))));
}
export function validateCatalog(value: CatalogSnapshot): CatalogSnapshot {
  if (!value || value.schemaVersion !== 1 || !words(value.revision) || !words(value.source) || (!words(value.fetchedAt) || !Number.isFinite(Date.parse(value.fetchedAt)))
    || typeof value.stale !== 'boolean' || !Array.isArray(value.packages)
    || !value.packages.every(summaryValid) || new Set(value.packages.map(p => p.id)).size !== value.packages.length
    || (value.issues !== undefined && !strings(value.issues))) throw new InvalidCatalogError('The catalog contains invalid package information.');
  return value;
}
export function validateDetail(value: PackageDetail, id: string): PackageDetail {
  if (!summaryValid(value) || value.id !== id || !Array.isArray(value.dependencies)
    || !value.dependencies.every(d => !!d && words(d.id) && words(d.range) && typeof d.optional === 'boolean')
    || !Array.isArray(value.conflicts) || !value.conflicts.every(c => !!c && words(c.id) && words(c.reason))
    || !strings(value.permissions) || !strings(value.externalServices)
    || (value.dependents !== undefined && !strings(value.dependents))
    || (value.features !== undefined && !strings(value.features))
    || ['sourceUrl', 'releaseUrl', 'license', 'releaseIdentity', 'releaseNotes', 'documentation'].some(key => value[key as keyof PackageDetail] !== undefined && typeof value[key as keyof PackageDetail] !== 'string')
    || (value.sizeBytes !== undefined && (!Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 0))) throw new Error('Package details could not be read.');
  return value;
}

function checkValid(check: RuntimeCheck) {
  return !!check && words(check.name) && words(check.detail) && ['available', 'missing', 'incompatible', 'unknown'].includes(check.status)
    && (check.checkedAt === undefined || (words(check.checkedAt) && Number.isFinite(Date.parse(check.checkedAt))));
}
function changeValid(change: Change) {
  return !!change && words(change.id) && words(change.name) && words(change.reason)
    && ['add', 'update', 'enable', 'disable', 'remove', 'unchanged'].includes(change.action)
    && (change.from === undefined || words(change.from)) && (change.to === undefined || words(change.to));
}
export function validateReceipt(value: Receipt): Receipt {
  if (!value || !words(value.id) || !words(value.createdAt) || !Number.isFinite(Date.parse(value.createdAt)) || !words(value.summary)
    || !['succeeded', 'failed', 'cancelled', 'recovery-required'].includes(value.status)
    || !Array.isArray(value.changes) || !value.changes.every(changeValid)
    || typeof value.restorable !== 'boolean' || (value.recovery !== undefined && !strings(value.recovery))) throw new Error('The workspace returned an unreadable receipt.');
  return value;
}
export function validateReview(value: InstallationReview): InstallationReview {
  if (!value || !['id', 'workspaceRevision', 'catalogRevision', 'profile', 'target', 'restoreScope', 'restart'].every(key => words(value[key as keyof InstallationReview]))
    || !Array.isArray(value.changes) || !value.changes.every(changeValid)
    || !Array.isArray(value.dependencies) || !value.dependencies.every(d => !!d && words(d.id) && words(d.version) && words(d.reason) && typeof d.optional === 'boolean')
    || !Array.isArray(value.conflicts) || !value.conflicts.every(c => !!c && strings(c.packages) && words(c.reason))
    || !Array.isArray(value.checks) || !value.checks.every(checkValid)
    || !strings(value.permissions) || !strings(value.externalServices) || !strings(value.blockers) || !strings(value.warnings)
    || typeof value.canApply !== 'boolean' || !Object.prototype.hasOwnProperty.call(value, 'hostPlan')) throw new Error('The workspace returned an incomplete installation review.');
  return value;
}
export function validateWorkspace(value: WorkspaceState): WorkspaceState {
  if (!value || !words(value.revision) || !words(value.profile) || !words(value.target) || !words(value.readinessDetail)
    || !['ready', 'not-ready', 'unknown'].includes(value.readiness) || typeof value.restartRequired !== 'boolean'
    || !Array.isArray(value.checks) || !value.checks.every(checkValid)
    || (value.checkedAt !== undefined && (!words(value.checkedAt) || !Number.isFinite(Date.parse(value.checkedAt))))
    || !Array.isArray(value.installed) || !value.installed.every(p => !!p && words(p.id) && words(p.name) && words(p.version) && words(p.runtimeDetail) && (typeof p.enabled === 'boolean' || p.enabled === null) && ['available', 'missing', 'incompatible', 'unknown'].includes(p.runtime))
    || !Array.isArray(value.receipts)
    || (value.supportedActions !== undefined && (!Array.isArray(value.supportedActions) || !value.supportedActions.every(action => ['preview', 'install', 'update', 'enable', 'disable', 'remove', 'restore'].includes(action))))) throw new Error('Workspace state could not be read.');
  value.receipts.forEach(validateReceipt);
  return value;
}

export function safeWebUrl(raw?: string): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try { const url = new URL(raw); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined; } catch { return undefined; }
}
export function launchUrl(raw?: string): string | undefined {
  const valid = safeWebUrl(raw?.trim());
  if (!valid) return undefined;
  const url = new URL(valid);
  return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? valid : undefined;
}

export type SourceState = { status: 'loading' | 'unavailable' | 'invalid' | 'available'; catalog?: CatalogSnapshot; message?: string };
export type WorkspaceStatus = 'disconnected' | 'loading' | 'available' | 'error';
interface EcosystemContextValue { provider?: EcosystemProvider; source: SourceState; workspace?: WorkspaceState; workspaceStatus: WorkspaceStatus; retry: () => void; refreshWorkspace: () => void }
const EcosystemContext = createContext<EcosystemContextValue | null>(null);
export function EcosystemBoundary({ children }: { children: ReactNode }) {
  const [provider, setProvider] = useState<EcosystemProvider>();
  const [source, setSource] = useState<SourceState>({ status: 'loading' });
  const [workspaceRead, setWorkspaceRead] = useState<{ provider?: EcosystemProvider; status: WorkspaceStatus; snapshot?: WorkspaceState }>({ status: 'loading' });
  const workspace = workspaceRead.provider === provider ? workspaceRead.snapshot : undefined;
  const workspaceStatus = workspaceRead.provider === provider ? workspaceRead.status : provider?.host ? 'loading' : 'disconnected';
  const [attempt, setAttempt] = useState(0);
  const refreshWorkspace = useCallback(() => {
    if (!provider?.host) { setWorkspaceRead({ provider, status: 'disconnected' }); return; }
    setWorkspaceRead(previous => ({ provider, status: 'loading', snapshot: previous.provider === provider ? previous.snapshot : undefined }));
    try { setWorkspaceRead({ provider, status: 'available', snapshot: validateWorkspace(provider.host.getState()) }); }
    catch { setWorkspaceRead(previous => ({ provider, status: 'error', snapshot: previous.provider === provider ? previous.snapshot : undefined })); }
  }, [provider]);
  useEffect(() => {
    const sync = () => setProvider(window.koltoEcosystem ?? defaultProvider());
    sync(); window.addEventListener('kolto:ecosystem', sync);
    return () => window.removeEventListener('kolto:ecosystem', sync);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    if (!provider) {
      setSource(import.meta.env.VITE_EXTENSION_CATALOG_URL?.trim() ? { status: 'invalid', message: 'The catalog connection is not configured correctly.' } : { status: 'unavailable', message: 'The extension catalog is not connected.' });
      return;
    }
    setSource(previous => ({ status: 'loading', catalog: previous.catalog }));
    void Promise.resolve().then(() => provider.loadCatalog({ signal: controller.signal })).then(value => {
      if (controller.signal.aborted) return;
      try { setSource({ status: 'available', catalog: validateCatalog(value) }); }
      catch (error) { setSource({ status: 'invalid', message: error instanceof Error ? error.message : 'The catalog could not be read.' }); }
    }, error => {
      if (!controller.signal.aborted) setSource(previous => error instanceof InvalidCatalogError ? { status: 'invalid', message: error.message } : { status: 'unavailable', catalog: previous.catalog, message: 'The extension catalog could not be loaded.' });
    });
    return () => controller.abort();
  }, [provider, attempt]);
  useEffect(() => { refreshWorkspace(); return provider?.host?.subscribe?.(refreshWorkspace); }, [provider, refreshWorkspace]);
  const retry = useCallback(() => { setProvider(window.koltoEcosystem ?? defaultProvider()); setAttempt(a => a + 1); }, []);
  return <EcosystemContext.Provider value={{ provider, source, workspace, workspaceStatus, retry, refreshWorkspace }}>{children}</EcosystemContext.Provider>;
}
export function useEcosystem() { const value = useContext(EcosystemContext); if (!value) throw new Error('Missing ecosystem boundary'); return value; }
