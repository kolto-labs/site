/** Browser presentation only. Every protected effect still needs server authorization. */
export interface IdentityClient {
  getSnapshot(): unknown;
  getSessionView(): Promise<unknown>;
  beginSignIn(input: { providerId: string; returnTarget: string }): Promise<unknown>;
  signOut(input: { mode: 'here' | 'everywhere' }): Promise<unknown>;
}
export interface IdentityPermission {
  audience: string; actions: string[]; resource?: string; expiresAt: number;
}
export interface IdentityView {
  state: 'account' | 'guest' | 'expired' | 'unconfigured' | 'error';
  providers: { id: string; label: string }[];
  permissions: IdentityPermission[];
  displayName?: string; expiresAt?: number;
}
export interface IdentityPolicy {
  /** Opaque ID registered by the trusted server, never a browser-supplied URL. */
  returnTarget: string;
  signOutModes: readonly ('here' | 'everywhere')[];
  /** Optional product copy for exact permission matches. Unlabelled grants stay private. */
  capabilities?: readonly { audience: string; action: string; resource?: string; label: string }[];
}
export interface IdentityConnection { readonly client: IdentityClient; readonly policy: IdentityPolicy }
let connection: IdentityConnection | undefined;
const listeners = new Set<() => void>();
const word = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const time = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
export const emptyIdentity = (state: IdentityView['state']): IdentityView => ({ state, providers: [], permissions: [] });

/** Inject an already configured, trusted client. Creates no transport, provider or authority. */
export function connectIdentity(client: IdentityClient | undefined, policy?: IdentityPolicy): () => void {
  if (client && (!policy || !word(policy.returnTarget) || !Array.isArray(policy.signOutModes)
    || policy.signOutModes.some(mode => !['here', 'everywhere'].includes(mode))
    || ['getSnapshot', 'getSessionView', 'beginSignIn', 'signOut'].some(method => typeof client[method as keyof IdentityClient] !== 'function')
    || (policy.capabilities !== undefined && (!Array.isArray(policy.capabilities) || policy.capabilities.some(capability => !capability
      || !word(capability.audience) || !word(capability.action) || !word(capability.label)
      || (capability.resource !== undefined && !word(capability.resource))))))) throw new TypeError('Invalid identity connection policy');
  const next = client && policy ? Object.freeze({ client, policy: Object.freeze({
    returnTarget: policy.returnTarget,
    signOutModes: Object.freeze([...new Set(policy.signOutModes)]),
    capabilities: Object.freeze((policy.capabilities ?? []).map(capability => Object.freeze({ ...capability }))),
  }) }) : undefined;
  connection = next;
  listeners.forEach(listener => listener());
  return () => {
    if (connection !== next) return;
    connection = undefined;
    listeners.forEach(listener => listener());
  };
}
export function getIdentityConnection() { return connection; }
export function subscribeIdentity(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function serverIdentityConnection() { return undefined; }

/** Re-project only display fields; never retain an injected credential or principal. */
export function readIdentity(client: IdentityClient): IdentityView {
  try {
    const input = client.getSnapshot();
    if (!record(input) || !['account', 'guest', 'expired', 'unconfigured', 'error'].includes(String(input.state))
      || !Array.isArray(input.providers) || !Array.isArray(input.permissions)) return emptyIdentity('error');
    const providers: IdentityView['providers'] = [];
    for (const provider of input.providers) {
      if (!record(provider) || !word(provider.id) || !word(provider.label) || providers.some(item => item.id === provider.id)) return emptyIdentity('error');
      providers.push({ id: provider.id, label: provider.label });
    }
    const state = input.state as IdentityView['state'];
    if (state !== 'account') return { state, providers, permissions: [] };
    if (!time(input.expiresAt)) return emptyIdentity('error');
    const now = Date.now();
    if (input.expiresAt <= now) return { state: 'expired', providers, permissions: [] };
    const permissions: IdentityPermission[] = [];
    for (const permission of input.permissions) {
      if (!record(permission) || !word(permission.audience) || !Array.isArray(permission.actions) || !permission.actions.every(word)
        || !time(permission.expiresAt) || permission.expiresAt > input.expiresAt
        || (permission.resource !== undefined && !word(permission.resource))) return emptyIdentity('error');
      if (permission.expiresAt > now) permissions.push({ audience: permission.audience, actions: [...permission.actions], expiresAt: permission.expiresAt,
        ...(permission.resource !== undefined ? { resource: permission.resource as string } : {}) });
    }
    return { state, providers, permissions, expiresAt: input.expiresAt,
      ...(typeof input.displayName === 'string' && input.displayName.length <= 200 ? { displayName: input.displayName } : {}) };
  } catch { return emptyIdentity('error'); }
}

/** Server must additionally validate the exact configured authorization origin. */
export function identityRedirect(result: unknown): string | undefined {
  if (!record(result) || result.ok !== true || !word(result.redirectUrl)) return undefined;
  try {
    const url = new URL(result.redirectUrl);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
export function identitySucceeded(result: unknown) { return record(result) && result.ok === true; }
