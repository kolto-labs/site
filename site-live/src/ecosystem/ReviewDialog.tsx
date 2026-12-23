import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useEcosystem, validateReview, validateReceipt, type InstallationReview, type OperationProgress, type Receipt, type ReviewRequest } from './provider';

export interface ReviewIntent { request?: ReviewRequest; restoreReceiptId?: string; label: string }
export function CheckList({ checks }: { checks: InstallationReview['checks'] }) {
  return <ul className="eco-checks">{checks.length ? checks.map((check, index) => <li key={`${check.name}-${index}`}><strong>{check.name}: {check.status}</strong><span>{check.detail}</span>{check.checkedAt && <small>Checked {new Date(check.checkedAt).toLocaleString()}</small>}</li>) : <li>Runtime requirements have not been checked.</li>}</ul>;
}
export function Changes({ changes }: { changes: InstallationReview['changes'] }) {
  const actions = ['add', 'update', 'enable', 'disable', 'remove', 'unchanged'] as const;
  return <div className="eco-changes">{actions.filter(action => changes.some(c => c.action === action)).map(action => <section key={action}><h4>{action === 'unchanged' ? 'Keep unchanged' : action.charAt(0).toUpperCase() + action.slice(1)}</h4><ul>{changes.filter(c => c.action === action).map((change, index) => <li key={`${change.id}-${index}`}><strong>{change.name}</strong><span>{change.from ?? 'Not installed'} → {change.to ?? (action === 'remove' ? 'Removed' : change.from ?? 'Unchanged')}</span><span>{change.reason}</span></li>)}</ul></section>)}</div>;
}
export function ReviewDialog({ intent, onClose }: { intent: ReviewIntent; onClose: () => void }) {
  const { provider, source, workspace, workspaceStatus, refreshWorkspace } = useEcosystem();
  const { key: locationKey } = useLocation();
  const openedAt = useRef(locationKey);
  const currentLocation = useRef(locationKey);
  currentLocation.current = locationKey;
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | undefined>(undefined);
  const scope = useRef<object | undefined>(undefined);
  const applying = useRef(false);
  const interrupted = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [review, setReview] = useState<InstallationReview>();
  const [phase, setPhase] = useState<'planning' | 'review' | 'applying' | 'receipt' | 'error'>('planning');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState<OperationProgress>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [attempt, setAttempt] = useState(0);
  const [approved, setApproved] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const host = provider?.host;
  const currentHost = useRef(host);
  const currentProvider = useRef(provider);
  currentHost.current = host;
  currentProvider.current = provider;
  const stale = workspaceStatus !== 'available' || source.status !== 'available' || source.catalog?.stale;
  const changed = Boolean(review && (review.workspaceRevision !== workspace?.revision || review.catalogRevision !== source.catalog?.revision));
  useEffect(() => {
    returnFocus.current = document.activeElement as HTMLElement;
    dialog.current?.showModal();
    const element = dialog.current;
    return () => {
      scope.current = undefined; active.current?.abort(); applying.current = false;
      // Release modal inertness before returning keyboard focus to the opener.
      element?.close();
      if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
      else document.getElementById('main')?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (locationKey !== openedAt.current) {
      scope.current = undefined; active.current?.abort(); applying.current = false;
      onClose();
    }
  }, [locationKey, onClose]);
  useEffect(() => {
    const identity = {}; scope.current = identity;
    const controller = new AbortController(); active.current = controller;
    applying.current = false;
    const isCurrent = () => scope.current === identity && currentHost.current === host && currentProvider.current === provider && currentLocation.current === openedAt.current && !controller.signal.aborted;
    setPhase('planning'); setReview(undefined); setApproved(false);
    setMessage(interrupted.current ? 'The previous workspace was asked to cancel its installation. Check its installation history for the outcome.' : '');
    interrupted.current = false;
    setProgress(undefined); setReceipt(undefined); setCancelRequested(false);
    if (!host || (intent.restoreReceiptId ? !host.restorePlan : !intent.request)) { setPhase('error'); setMessage('Installation review is unavailable for this workspace.'); }
    else void Promise.resolve().then(() => {
      if (!isCurrent()) throw new DOMException('Review superseded', 'AbortError');
      return intent.restoreReceiptId ? host.restorePlan!(intent.restoreReceiptId, { signal: controller.signal }) : host.plan(intent.request!, { signal: controller.signal });
    }).then(result => {
      if (isCurrent()) {
        try { setReview(validateReview(result)); setPhase('review'); }
        catch { setPhase('error'); setMessage('The workspace returned an incomplete review. Changes cannot be applied.'); }
      }
    }, () => { if (isCurrent()) { setPhase('error'); setMessage('The change could not be reviewed. Try again after checking the workspace connection.'); } });
    return () => {
      controller.abort();
      if (scope.current === identity) {
        interrupted.current = applying.current;
        scope.current = undefined; active.current?.abort(); active.current = undefined; applying.current = false;
      }
    };
  }, [provider, host, intent, attempt]);
  const apply = async () => {
    if (!host || !review || !approved || !review.canApply || changed || stale || review.blockers.length || review.conflicts.length || applying.current || !scope.current || currentHost.current !== host || currentProvider.current !== provider || currentLocation.current !== openedAt.current) return;
    // The host must atomically revalidate the plan's catalog and installed revisions before mutation.
    const identity = scope.current;
    const controller = new AbortController(); active.current = controller; applying.current = true; setPhase('applying'); setCancelRequested(false);
    // Cancellation may still return a meaningful receipt; scope identity, not the
    // aborted signal, decides whether it belongs to this dialog and workspace.
    const isCurrent = () => scope.current === identity && currentHost.current === host && currentProvider.current === provider && currentLocation.current === openedAt.current && active.current === controller;
    setProgress({ label: 'Preparing changes', cancellation: 'Waiting for the workspace to report whether cancellation can stop these changes.' });
    try {
      const result = await host.apply(review, { signal: controller.signal, onProgress: value => { if (isCurrent()) setProgress(value); } });
      if (!isCurrent()) return;
      setReceipt(validateReceipt(result)); setPhase('receipt'); refreshWorkspace();
    } catch {
      if (!isCurrent()) return;
      setPhase('error'); setMessage('The workspace did not return a completion receipt. Check installation history and recovery instructions before retrying.'); refreshWorkspace();
    } finally {
      if (isCurrent()) applying.current = false;
    }
  };
  return <dialog ref={dialog} className="eco-dialog" aria-labelledby="eco-review-title" onCancel={event => { event.preventDefault(); if (phase === 'applying') { setMessage('Use Request cancellation to ask the workspace to stop.'); } else onClose(); }}>
    <div className="eco-dialog__body">
      <h2 id="eco-review-title" tabIndex={-1} autoFocus>{intent.label}</h2>
      <div role="status" aria-live="polite">{phase === 'planning' && <p>Checking changes…</p>}{message && <p>{message}</p>}{phase === 'applying' && <><p>{progress?.label}</p><p>{progress?.cancellation}</p>{progress?.total !== undefined && progress.total > 0 && <progress aria-label="Installation progress" max={progress.total} value={progress.completed ?? 0} />}{cancelRequested && <p>Cancellation requested. Waiting for the workspace receipt.</p>}</>}</div>
      {phase === 'review' && review && <>
        <dl className="eco-meta"><div><dt>Profile</dt><dd>{review.profile || 'Unknown'}</dd></div><div><dt>Target</dt><dd>{review.target || 'Not checked'}</dd></div></dl>
        {changed && <p className="eco-warning" role="alert">The catalog or workspace changed. Refresh this review before continuing.</p>}
        {stale && <p className="eco-warning">A readable workspace and current catalog are required before applying changes.{workspaceStatus === 'error' && <button type="button" className="btn" onClick={refreshWorkspace}>Retry workspace</button>}</p>}
        <h3>Changes</h3><Changes changes={review.changes} />
        {!review.changes.length && <p>No package changes were proposed.</p>}
        <h3>Dependencies</h3><ul>{review.dependencies.length ? review.dependencies.map((d, index) => <li key={`${d.id}-${index}`}><strong>{d.id} {d.version}</strong> ({d.optional ? 'optional' : 'required'}) — {d.reason}</li>) : <li>No dependencies were listed in this plan.</li>}</ul>
        <h3>Conflicts and checks</h3>
        <ul className="eco-warning">{review.conflicts.map((c, i) => <li key={i}>{c.packages.join(' / ')}: {c.reason}</li>)}{review.blockers.map((reason, i) => <li key={`b${i}`}>{reason}</li>)}</ul>
        <CheckList checks={review.checks} />
        {review.warnings.length > 0 && <ul>{review.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}
        <h3>Permissions and connections</h3>
        <p>{review.permissions.length ? review.permissions.join('; ') : 'No permissions are declared in this plan.'}</p>
        <p>{review.externalServices.length ? `External services: ${review.externalServices.join('; ')}` : 'No external services are declared in this plan.'}</p>
        <h3>Restore and restart</h3><p>{review.restoreScope || 'Restore scope has not been reported.'}</p><p>{review.restart || 'Restart requirements have not been reported.'}</p>
        <label className="eco-check"><input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} />I reviewed the changes, permissions and restore scope.</label>
        {!review.canApply && <p className="eco-warning">The workspace cannot apply this plan. Review the checks above.</p>}
        <div className="btn-row"><button type="button" className="btn btn--primary" onClick={() => void apply()} disabled={!approved || !review.canApply || changed || stale || !!review.blockers.length || !!review.conflicts.length || !review.restoreScope || !review.restart}>{intent.restoreReceiptId ? 'Restore reviewed setup' : 'Apply selected changes'}</button><button type="button" className="btn" onClick={() => setAttempt(a => a + 1)}>Refresh review</button></div>
      </>}
      {phase === 'receipt' && receipt && <><p className={receipt.status === 'succeeded' ? 'eco-success' : 'eco-warning'}>{receipt.status.replaceAll('-', ' ')}: {receipt.summary}</p><p>Receipt {receipt.id} · {new Date(receipt.createdAt).toLocaleString()}</p><Changes changes={receipt.changes} />{receipt.status === 'recovery-required' || receipt.recovery?.length ? <section><h3>Recovery</h3>{receipt.status === 'recovery-required' && <p>Keep this receipt and have the connected workspace recover this installation before making more changes.</p>}<ol>{receipt.recovery?.map((step, i) => <li key={i}>{step}</li>)}</ol></section> : null}<p>Installation history is available in Play.</p></>}
      <div className="btn-row">{phase === 'applying' ? <button type="button" className="btn" disabled={cancelRequested} onClick={() => { active.current?.abort(); setCancelRequested(true); }}>Request cancellation</button> : <button type="button" className="btn" onClick={onClose}>{phase === 'receipt' ? 'Close receipt' : 'Cancel'}</button>}{phase === 'error' && <button type="button" className="btn" onClick={() => setAttempt(a => a + 1)}>Review again</button>}</div>
    </div>
  </dialog>;
}
