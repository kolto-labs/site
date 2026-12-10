import { snapshot } from '../kernel/index.js';

function describeHostOperation(operation, order, packages) {
  const label = id => packages.find(pkg => pkg.id === id)?.meta?.name || id;
  if (operation.type === 'merge') return `Combine the selected extensions' changes to ${operation.resource}.`;
  if (operation.type === 'injection') return `Apply the game features requested by ${[...new Set(operation.grants.map(grant => label(grant.owner)))].join(', ')}.`;
  if (operation.type === 'load-order') return `Load the extensions in this order: ${order.map(label).join(', ')}.`;
  return 'Apply the additional game changes required by the selected extensions.';
}

/** Map the trusted in-process host into the website's provisional presentation API. */
export function createWorkspaceProvider({ host, source, now = () => new Date().toISOString() }) {
  if (!host || typeof host.plan !== 'function' || typeof host.apply !== 'function' || !source) throw new TypeError('Host and catalog source are required');
  const reviews = new WeakMap(), listeners = new Set(), receipts = [];
  const notify = () => { for (const listener of listeners) { try { listener(); } catch { /* UI observers cannot change transaction outcome. */ } } };
  const abort = signal => { if (signal?.aborted) throw new DOMException('Operation cancelled', 'AbortError'); };
  const name = pkg => pkg.meta?.name || pkg.id;
  function summary(pkg) {
    return { id: pkg.id, name: name(pkg), description: pkg.meta?.description || 'No description supplied.',
      kind: pkg.category?.[0] || 'extension', version: pkg.version,
      targets: [...new Set(pkg.targets.map(t => t.profile))], platforms: pkg.meta?.platforms || [], tags: pkg.meta?.tags || [],
      releaseState: pkg.assessment.revoked ? 'revoked' : pkg.assessment.trust,
      compatibility: pkg.assessment.compatibility === 'verified' && pkg.assessment.effectsComplete === true ? 'compatible'
        : pkg.assessment.compatibility === 'incompatible' ? 'incompatible' : 'unknown' };
  }
  function latest(state) {
    const entries = new Map();
    for (const pkg of state.catalog.packages) if (!entries.has(pkg.id)) entries.set(pkg.id, pkg);
    return [...entries.values()];
  }
  function stateView() {
    const state = host.getState();
    return snapshot({ revision: String(state.generation), profile: state.profile.id, target: state.target.build,
      supportedActions: state.supportedActions || host.supportedActions || [],
      installed: state.installed.map(pkg => ({ id: pkg.id, name: name(state.catalog.packages.find(p => p.id === pkg.id && p.version === pkg.version) || pkg),
        version: pkg.version, enabled: typeof pkg.enabled === 'boolean' ? pkg.enabled : null, runtime: 'unknown', runtimeDetail: typeof pkg.enabled === 'boolean' ? `The host reports this package ${pkg.enabled ? 'enabled' : 'disabled'}; runtime readiness has not been checked.` : 'Runtime activation has not been reported by this host.' })),
      checks: [{ name: 'Installation host', status: state.recoveryRequired ? 'incompatible' : 'available',
        detail: state.recoveryRequired ? 'A previous installation requires recovery.' : 'The installation coordinator is connected.' }],
      readiness: 'unknown', readinessDetail: 'Installation state does not establish that the game can run.',
      restartRequired: false, receipts });
  }
  const uiHost = {
    getState: stateView,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async plan(request, { signal } = {}) {
      abort(signal);
      const state = host.getState();
      if (!(state.supportedActions || host.supportedActions || []).includes(request.action)) throw new Error('This host does not support that action.');
      if (!Array.isArray(request.packages) || !Array.isArray(request.optional)) throw new TypeError('Invalid review request');
      const lifecycle = ['remove', 'enable', 'disable'].includes(request.action);
      if (lifecycle && (request.optional.length || request.packages.some(pkg => pkg.version !== undefined && !state.installed.some(record => record.id === pkg.id && record.version === pkg.version)))) throw new TypeError('Lifecycle reviews select installed IDs and exact installed versions, without optional packages');
      const plan = host.plan(lifecycle
        ? { action: request.action, packages: request.packages.map(pkg => pkg.id) }
        : { action: request.action, requested: request.packages.map(pkg => ({ id: pkg.id, range: pkg.version || '*' })), optional: request.optional });
      abort(signal);
      const packageActions = ['install', 'update', 'remove', 'enable', 'disable'];
      const changes = plan.operations.filter(op => packageActions.includes(op.type)).map(op => ({
        id: op.package, name: name(plan.packages.find(pkg => pkg.id === op.package) || plan.previousPackages?.find(pkg => pkg.id === op.package) || { id: op.package }), action: op.type === 'install' ? 'add' : op.type,
        ...(op.previous ? { from: op.previous.version } : {}), ...(op.type === 'remove' ? {} : { to: op.version }), reason: plan.effects?.find(effect => effect.package === op.package && effect.action === op.type)?.reason || (typeof op.reason === 'string' ? op.reason : 'Selected by the dependency planner.') }));
      // Preserve the exact host-issued plan reference; cloning it destroys issuer identity.
      const fields = snapshot({ id: plan.id, workspaceRevision: String(plan.context.generation), catalogRevision: plan.context.catalogRevision,
        profile: plan.context.profile.id, target: plan.context.target.build, changes, effects: plan.effects || [], operations: plan.operations, order: plan.order,
        dependencies: plan.packages.filter(pkg => !request.packages.some(item => item.id === pkg.id)).map(pkg => ({ id: pkg.id, version: pkg.version, reason: 'Required or already present in this setup.', optional: request.optional.includes(pkg.id) })),
        conflicts: plan.findings.filter(f => f.severity === 'block').map(f => ({ packages: f.packages, reason: f.explain })),
        permissions: [...new Set(plan.packages.flatMap(pkg => pkg.permissions || []))],
        externalServices: [...new Set(plan.packages.flatMap(pkg => pkg.externalServices || []))],
        checks: stateView().checks, blockers: [...plan.findings.filter(f => f.severity === 'block').map(f => f.explain),
          ...(state.recoveryRequired ? ['A previous installation needs recovery. Follow the recovery instructions in Play before applying more changes.'] : [])],
        warnings: [...plan.findings.filter(f => f.severity !== 'block').map(f => f.explain),
          ...(plan.effects || []).filter(effect => ['dependency-unavailable', 'optional-dependency-unavailable'].includes(effect.action)).map(effect => effect.reason),
          ...plan.operations.filter(op => !packageActions.includes(op.type)).map(op => describeHostOperation(op, plan.order, plan.packages))],
        restoreScope: 'Failures restore only resources whose bytes and ownership can be verified. Later manual changes are not overwritten.',
        restart: 'Runtime restart requirements are not reported by this installation host.', canApply: !plan.blocked && !state.recoveryRequired });
      const review = Object.freeze({ ...fields, hostPlan: plan });
      reviews.set(review, plan);
      return review;
    },
    async apply(review, { signal, onProgress } = {}) {
      abort(signal);
      const plan = reviews.get(review);
      if (!plan) throw new Error('Create a fresh review in this workspace before applying.');
      const progress = value => { try { onProgress?.(value); } catch { /* Presentation cannot abort commit bookkeeping. */ } };
      progress({ label: 'Applying reviewed changes', cancellation: 'Cancellation requests verified rollback after preparation.' });
      const result = await host.apply(plan, { signal });
      const status = result.ok ? 'succeeded' : result.status === 'recovery-required' ? 'recovery-required' : result.error?.code === 'cancelled' ? 'cancelled' : 'failed';
      const receipt = snapshot({ id: `${plan.id}:${receipts.length + 1}`, createdAt: now(), status,
        summary: result.ok ? result.status === 'unchanged' ? 'The selected setup is unchanged.' : 'The reviewed changes were applied.' : result.error?.message || 'Installation did not complete.',
        changes: review.changes, effects: review.effects, operations: review.operations, recovery: result.recovery?.unresolved || [], restorable: false });
      receipts.unshift(receipt);
      notify();
      progress({ label: receipt.summary, cancellation: 'This operation has finished.' });
      return receipt;
    },
  };
  return Object.freeze({ host: Object.freeze(uiHost),
    async loadCatalog({ signal } = {}) {
      abort(signal); const state = host.getState();
      return snapshot({ schemaVersion: 1, revision: state.catalog.revision, source, fetchedAt: now(), stale: false, packages: latest(state).map(summary) });
    },
    async loadDetail(id, { signal } = {}) {
      abort(signal); const state = host.getState(), pkg = latest(state).find(p => p.id === id);
      if (!pkg) throw new Error('This release is no longer in the catalog. Refresh the catalog.');
      return snapshot({ ...summary(pkg), ...(pkg.artifact ? { releaseIdentity: pkg.artifact.digest, sizeBytes: pkg.artifact.size } : {}),
        ...(pkg.meta?.license ? { license: pkg.meta.license } : {}),
        dependencies: (pkg.requires || []).flatMap(dep => (dep.anyOf || [dep]).map(choice => ({ id: choice.id || choice.capability, range: choice.range || '*', optional: dep.optional === true,
          reason: dep.anyOf ? 'One of these alternatives is required; the planner selects a compatible provider.' : choice.capability ? 'Requires a provider of this capability.' : 'Declared dependency.' }))),
        conflicts: (pkg.conflicts || []).map(c => ({ id: c.id, reason: c.reason || `Incompatible with ${c.range || '*'}.` })),
        permissions: pkg.permissions || [], externalServices: pkg.externalServices || [],
        dependents: state.installed.filter(installed => state.catalog.packages.find(p => p.id === installed.id && p.version === installed.version)?.requires?.some(dep => (dep.anyOf || [dep]).some(d => d.id === id))).map(p => p.id) });
    },
    refresh() { notify(); },
  });
}
