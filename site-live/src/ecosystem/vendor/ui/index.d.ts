import type { EcosystemProvider } from '../../provider';
export function createWorkspaceProvider(options: { host: unknown; source: string; now?: () => string }): EcosystemProvider & { refresh(): void };
