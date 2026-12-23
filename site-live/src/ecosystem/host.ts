import { createWorkspaceProvider } from './vendor/ui/index.js';
import { connectEcosystem } from './provider';

/** Embedding code supplies a trusted, in-process coordinator with a platform adapter. */
export function connectWorkspaceHost(host: unknown, catalogSource: string) {
  const provider = createWorkspaceProvider({ host, source: catalogSource });
  connectEcosystem(provider);
  return provider;
}

declare global {
  interface Window { koltoConnectWorkspace?: typeof connectWorkspaceHost }
}
// This is a UI integration hook, not an authentication or native-code boundary.
if (typeof window !== 'undefined') window.koltoConnectWorkspace = connectWorkspaceHost;
