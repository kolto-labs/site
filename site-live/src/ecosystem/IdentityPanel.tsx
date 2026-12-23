import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { emptyIdentity, getIdentityConnection, identityRedirect, identitySucceeded, readIdentity,
  serverIdentityConnection, subscribeIdentity, type IdentityConnection, type IdentityView } from './identity';

type Busy = 'read' | 'signIn' | 'signOut';
interface PanelState {
  connection?: IdentityConnection; view: IdentityView; busy?: Busy; message?: string;
  redirect?: { url: string; provider: string; providerId: string };
}

function IdentityStatus({ view, busy }: { view: IdentityView; busy?: Busy }) {
  if (busy === 'signOut') return <p>Signing out…</p>;
  if (view.state === 'account') return <>
    <p>Signed in{view.displayName ? <> as <strong>{view.displayName}</strong></> : ''}.</p>
    {view.expiresAt && <p>Session expires <time dateTime={new Date(view.expiresAt).toISOString()}>{new Date(view.expiresAt).toLocaleString()}</time>.</p>}
  </>;
  if (view.state === 'expired') return <p>Your session has expired. Sign in again to use account features. Your workspace selection is still here.</p>;
  if (view.state === 'error') return <p>Your account could not be checked. You can keep reviewing your game setup below.</p>;
  if (view.state === 'unconfigured') return <p>You are browsing as a local guest. Browse extensions and review your game setup below.</p>;
  return <p>You are browsing as a guest. Your game setup is available below.</p>;
}

export function IdentityPanel() {
  const connection = useSyncExternalStore(subscribeIdentity, getIdentityConnection, serverIdentityConnection);
  const [state, setState] = useState<PanelState>({ view: emptyIdentity('unconfigured') });
  const sequence = useRef(0);
  const continueLink = useRef<HTMLAnchorElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const providerButtons = useRef(new Map<string, HTMLButtonElement>());
  const restoreFocus = useRef<{ connection: IdentityConnection; providerId: string } | undefined>(undefined);
  const busy = useRef<Busy | undefined>(undefined);
  const refresh = useRef<() => void>(() => {});
  const publishSnapshot = useRef<(view: IdentityView) => void>(() => {});
  const displayed = state.connection === connection ? state : { connection, view: emptyIdentity(connection ? 'guest' : 'unconfigured') };

  useEffect(() => {
    let alive = true;
    let refreshQueued = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    ++sequence.current;
    busy.current = undefined;
    if (!connection) { setState({ view: emptyIdentity('unconfigured') }); refresh.current = () => {}; publishSnapshot.current = () => {}; return; }
    const current = () => alive && getIdentityConnection() === connection;
    const publish = (view: IdentityView) => {
      if (!current()) return;
      clearTimeout(timer);
      setState(previous => ({ ...previous, connection, view }));
      const expiries = [view.expiresAt, ...view.permissions.map(permission => permission.expiresAt)].filter((value): value is number => value !== undefined);
      if (expiries.length) {
        const expiresAt = Math.min(...expiries);
        timer = setTimeout(() => {
          if (!current()) return;
          publish(readIdentity(connection.client));
          if (Date.now() >= expiresAt) refresh.current();
        }, Math.min(2_147_483_647, Math.max(1, expiresAt - Date.now() + 1)));
      }
    };
    publishSnapshot.current = publish;
    const read = async () => {
      if (!current()) return;
      if (busy.current) {
        if (busy.current === 'read') refreshQueued = true;
        return;
      }
      const order = ++sequence.current;
      busy.current = 'read';
      publish(readIdentity(connection.client));
      setState(previous => ({ ...previous, connection, busy: 'read', redirect: undefined, message: undefined }));
      try {
        await connection.client.getSessionView();
        if (current() && sequence.current === order) publish(readIdentity(connection.client));
      } catch {
        if (current() && sequence.current === order) publish(emptyIdentity('error'));
      } finally {
        if (current() && sequence.current === order) {
          busy.current = undefined;
          setState(previous => ({ ...previous, busy: undefined }));
          if (refreshQueued) { refreshQueued = false; void read(); }
        }
      }
    };
    refresh.current = () => { void read(); };
    setState({ connection, view: readIdentity(connection.client) });
    void read();
    const resume = () => { if (document.visibilityState === 'visible') { publish(readIdentity(connection.client)); void read(); } };
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    return () => {
      alive = false; ++sequence.current; clearTimeout(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
    };
  }, [connection]);

  useEffect(() => {
    if (displayed.redirect) continueLink.current?.focus();
    else if (restoreFocus.current) {
      const pending = restoreFocus.current;
      restoreFocus.current = undefined;
      if (pending.connection === connection) (providerButtons.current.get(pending.providerId) ?? checkButton.current)?.focus();
    }
  }, [displayed.redirect, connection]);

  const act = async (operation: 'signIn' | 'signOut', value: string) => {
    if (!connection || getIdentityConnection() !== connection || busy.current) return;
    const snapshot = readIdentity(connection.client);
    const provider = snapshot.providers.find(candidate => candidate.id === value);
    if (operation === 'signIn' && !provider) return;
    if (operation === 'signOut' && !connection.policy.signOutModes.includes(value as 'here' | 'everywhere')) return;
    const order = ++sequence.current;
    busy.current = operation;
    const current = () => getIdentityConnection() === connection && sequence.current === order;
    publishSnapshot.current(operation === 'signOut' ? emptyIdentity('guest') : snapshot);
    setState({ connection, view: operation === 'signOut' ? emptyIdentity('guest') : snapshot, busy: operation });
    try {
      const result = operation === 'signIn'
        ? await connection.client.beginSignIn({ providerId: value, returnTarget: connection.policy.returnTarget })
        : await connection.client.signOut({ mode: value as 'here' | 'everywhere' });
      if (!current()) return;
      const view = readIdentity(connection.client);
      const url = operation === 'signIn' ? identityRedirect(result) : undefined;
      publishSnapshot.current(view);
      setState({ connection, view, ...(url && provider ? { redirect: { url, provider: provider.label, providerId: provider.id } } : {}),
        message: operation === 'signOut'
          ? identitySucceeded(result) && view.state === 'guest' ? 'You have signed out.' : 'Sign-out could not be confirmed. Check your account and try again.'
          : url ? undefined : 'Sign-in could not start. Check your account and try again.' });
    } catch {
      if (current()) {
        publishSnapshot.current(emptyIdentity('error'));
        setState({ connection, view: emptyIdentity('error'), message: operation === 'signOut'
          ? 'Sign-out could not be confirmed. Check your account and try again.' : 'Sign-in could not start. Check your account and try again.' });
      }
    } finally { if (current()) busy.current = undefined; }
  };
  const { view } = displayed;
  const capabilities = connection?.policy.capabilities?.filter(capability => view.state === 'account' && view.permissions.some(permission =>
    permission.audience === capability.audience && permission.actions.includes(capability.action)
      && (permission.resource === undefined || permission.resource === capability.resource))) ?? [];

  return <section className="eco eco-panel" aria-labelledby="account-title" aria-busy={!!displayed.busy}>
    <h2 id="account-title">Your account</h2>
    <div role="status" aria-live="polite">
      <IdentityStatus view={view} busy={displayed.busy} />
      {displayed.busy === 'read' && <p>Checking your account…</p>}
      {displayed.busy === 'signIn' && <p>Preparing sign-in…</p>}
      {displayed.message && <p>{displayed.message}</p>}
    </div>
    {view.state === 'account' && <><h3>Account features</h3>{capabilities.length ? <ul>{capabilities.map((capability, index) => <li key={index}>{capability.label}</li>)}</ul> : <p>No account features are available for this workspace.</p>}</>}
    {displayed.redirect && <div className="eco-selection"><p>Sign-in opens in another tab. Return here when finished to keep reviewing this setup.</p><div className="btn-row"><a ref={continueLink} className="btn btn--primary" href={displayed.redirect.url} target="_blank" rel="noopener noreferrer" onClick={event => {
      if (getIdentityConnection() !== connection || busy.current) event.preventDefault();
      else setState(previous => ({ ...previous, redirect: undefined, message: 'Return to this tab after signing in, then check your account.' }));
    }}>Continue to {displayed.redirect.provider}<span className="sr-only"> in a new tab</span></a><button type="button" className="btn" onClick={() => {
      if (connection && displayed.redirect) restoreFocus.current = { connection, providerId: displayed.redirect.providerId };
      setState(previous => ({ ...previous, redirect: undefined }));
    }}>Cancel sign-in</button></div></div>}
    <div className="btn-row">
      {view.state !== 'account' && view.providers.map(provider => <button className="btn" type="button" key={provider.id} ref={element => { if (element) providerButtons.current.set(provider.id, element); else providerButtons.current.delete(provider.id); }} disabled={!!displayed.busy || !!displayed.redirect} onClick={() => void act('signIn', provider.id)}>Sign in with {provider.label}</button>)}
      {connection && <button ref={checkButton} className="btn" type="button" disabled={!!displayed.busy} onClick={() => refresh.current()}>Check account</button>}
      {connection && view.state === 'account' && connection.policy.signOutModes.map(mode => <button className="btn" type="button" key={mode} disabled={!!displayed.busy} onClick={() => void act('signOut', mode)}>{mode === 'everywhere' ? 'Sign out everywhere' : 'Sign out here'}</button>)}
    </div>
  </section>;
}
