import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CheckList, Changes, ReviewDialog, type ReviewIntent } from './ReviewDialog';
import { useEcosystem, type ReviewRequest } from './provider';

export function Workspace() {
  const { provider, workspace, workspaceStatus, refreshWorkspace, source } = useEcosystem();
  const [intent, setIntent] = useState<ReviewIntent>();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const controller = useRef<AbortController | undefined>(undefined);
  const host = provider?.host;
  const currentHost = useRef(host);
  const currentProvider = useRef(provider);
  currentHost.current = host;
  currentProvider.current = provider;
  useEffect(() => {
    controller.current?.abort(); controller.current = undefined;
    setChecking(false); setMessage(''); setPicked([]);
    return () => { controller.current?.abort(); controller.current = undefined; };
  }, [provider, host]);
  const installedIds = new Set(workspace?.installed.map(pkg => pkg.id) ?? []);
  const selected = picked.filter(id => installedIds.has(id));
  useEffect(() => {
    if (workspaceStatus === 'available') setPicked(current => current.filter(id => workspace?.installed.some(pkg => pkg.id === id)));
  }, [workspace, workspaceStatus]);
  const supported = workspace?.supportedActions ?? [];
  const supportsInstalledChanges = supported.some(action => ['enable', 'disable', 'remove'].includes(action));
  const ready = workspaceStatus === 'available' && workspace?.readiness === 'ready' && !!workspace.checkedAt && workspace.checks.length > 0 && workspace.checks.every(c => c.status === 'available') && workspace.installed.every(p => p.enabled !== null) && workspace.installed.filter(p => p.enabled).every(p => p.runtime === 'available');
  const review = (action: ReviewRequest['action'], ids: string[]) => setIntent({ label: `Review ${action === 'remove' ? 'removal' : action === 'enable' ? 'enabling' : 'disabling'} packages`, request: { action, packages: ids.map(id => ({ id })), optional: [] } });
  const canReview = !!host && !!workspace && workspaceStatus === 'available' && source.status === 'available' && !source.catalog?.stale;
  const check = async () => {
    if (!host?.checkRuntime || controller.current || currentHost.current !== host || currentProvider.current !== provider) return;
    const active = new AbortController(); controller.current = active; setChecking(true); setMessage('Checking the game and runtime…');
    const isCurrent = () => !active.signal.aborted && controller.current === active && currentHost.current === host && currentProvider.current === provider;
    try { await host.checkRuntime({ signal: active.signal }); if (isCurrent()) { refreshWorkspace(); setMessage('Runtime checks updated.'); } }
    catch { if (isCurrent()) setMessage('Runtime checks could not finish. Try again after checking the workspace connection.'); }
    finally { if (isCurrent()) { controller.current = undefined; setChecking(false); } }
  };
  return <div className="eco">
    <section className="eco-panel" aria-labelledby="workspace-title"><h2 id="workspace-title">Your workspace</h2>
      {workspaceStatus === 'loading' && <p role="status">Reading workspace…</p>}
      {workspaceStatus === 'error' && <div role="alert"><p>The connected workspace could not be read. Retry to see its current state and make changes.</p>{workspace && <p>Saved workspace snapshot; installation paused.</p>}<button className="btn" type="button" onClick={refreshWorkspace}>Retry workspace</button></div>}
      {!workspace ? workspaceStatus === 'disconnected' ? <><p>Connect a workspace to see your game, installed extensions and runtime checks.</p><p>The player opens separately. Its availability does not confirm your game is ready.</p></> : null : <>
        <dl className="eco-meta"><div><dt>Profile</dt><dd>{workspace.profile || 'Unknown'}</dd></div><div><dt>Game / target</dt><dd>{workspace.target || 'Not checked'}</dd></div><div><dt>Readiness</dt><dd className={ready ? 'eco-success' : 'eco-warning'}>{ready ? 'Runtime ready' : workspace.readiness === 'not-ready' ? 'Runtime needs attention' : 'Runtime not verified'}</dd></div></dl>
        <p>{workspace.readinessDetail}</p>{workspace.checkedAt && <p>Last checked {new Date(workspace.checkedAt).toLocaleString()}</p>}
        {workspace.restartRequired && <p className="eco-warning">Restart the game to use the applied changes.</p>}
        <CheckList checks={workspace.checks} />
      </>}
      <div className="btn-row"><Link className="btn btn--primary" to="/extensions/">Browse extensions</Link>{host?.checkRuntime && <button className="btn" type="button" disabled={checking} onClick={() => void check()}>Check runtime</button>}</div>
      <p role="status" aria-live="polite">{message}</p>
    </section>
    {workspace && <>
      <section className="eco-workspace-section" aria-labelledby="installed-title"><h2 id="installed-title">Installed extensions ({workspace.installed.length})</h2>
        <p>Each package shows its installed version, enablement and runtime checks.</p>
        <label className="eco-search-label" htmlFor="installed-search">Find installed packages</label><input id="installed-search" type="search" value={query} onChange={e => setQuery(e.target.value)} />
        {selected.length > 0 && <div className="eco-selection"><p>{selected.length} selected</p><div className="btn-row">{supported.includes('enable') && <button className="btn" type="button" disabled={!canReview} onClick={() => review('enable', selected)}>Review enabling</button>}{supported.includes('disable') && <button className="btn" type="button" disabled={!canReview} onClick={() => review('disable', selected)}>Review disabling</button>}{supported.includes('remove') && <button className="btn" type="button" disabled={!canReview} onClick={() => review('remove', selected)}>Review removal</button>}<button className="btn" type="button" onClick={() => setPicked([])}>Clear selection</button></div></div>}
        <ul className="eco-results">{workspace.installed.filter(p => `${p.id} ${p.name}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(pkg => <li key={pkg.id}><article className="eco-card"><div className="eco-card__head"><h3>{pkg.name}</h3><span>{pkg.version}</span></div><p>{pkg.enabled === null ? 'Activation unknown' : pkg.enabled ? 'Enabled' : 'Disabled'} · Runtime {pkg.runtime}</p><p>{pkg.runtimeDetail}</p><div className="eco-card__actions"><label className="eco-check" hidden={!supportsInstalledChanges}><input type="checkbox" checked={picked.includes(pkg.id)} onChange={e => setPicked(current => e.target.checked ? [...current, pkg.id] : current.filter(id => id !== pkg.id))} />Select <span className="sr-only">{pkg.name}</span></label><Link to={`/extensions/?package=${encodeURIComponent(pkg.id)}`}>Details <span className="sr-only">for {pkg.name}</span></Link>{pkg.enabled !== null && supported.includes(pkg.enabled ? 'disable' : 'enable') && <button type="button" className="btn" disabled={!canReview} onClick={() => review(pkg.enabled ? 'disable' : 'enable', [pkg.id])}>Review {pkg.enabled ? 'disabling' : 'enabling'} <span className="sr-only">{pkg.name}</span></button>}{supported.includes('remove') && <button type="button" className="btn" disabled={!canReview} onClick={() => review('remove', [pkg.id])}>Review removal <span className="sr-only">of {pkg.name}</span></button>}</div></article></li>)}</ul>
        {!workspace.installed.length && <p>No extensions are installed in this profile.</p>}
        {workspace.installed.length > 0 && !workspace.installed.some(p => `${p.id} ${p.name}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())) && <p role="status">No installed packages match “{query}”.</p>}
        {!supportsInstalledChanges && <p>This workspace does not currently support enabling, disabling or removing installed packages.</p>}
        {!canReview && <p>A readable workspace and current catalog are required to review package changes.</p>}
      </section>
      <section className="eco-workspace-section" aria-labelledby="history-title"><h2 id="history-title">Installation history</h2>{!workspace.receipts.length && <p>No installation receipts have been recorded.</p>}<ol className="eco-history">{workspace.receipts.map(receipt => <li key={receipt.id}><details><summary>{new Date(receipt.createdAt).toLocaleString()} · {receipt.status.replaceAll('-', ' ')} · {receipt.summary}</summary><p>Receipt {receipt.id}</p><Changes changes={receipt.changes} />{receipt.status === 'recovery-required' || receipt.recovery?.length ? <section><h3>Recovery steps</h3>{receipt.status === 'recovery-required' && <p>Keep this receipt and have the connected workspace recover this installation before making more changes.</p>}<ol>{receipt.recovery?.map((step, i) => <li key={i}>{step}</li>)}</ol></section> : null}{receipt.restorable && supported.includes('restore') && host?.restorePlan ? <button type="button" className="btn" disabled={!canReview} onClick={() => setIntent({ label: 'Review restoring previous setup', restoreReceiptId: receipt.id })}>Review restore</button> : <p>A restore operation is not available for this receipt.</p>}</details></li>)}</ol></section>
    </>}
    {intent && <ReviewDialog intent={intent} onClose={() => setIntent(undefined)} />}
  </div>;
}
