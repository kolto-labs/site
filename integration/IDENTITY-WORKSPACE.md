# Optional account panel

`/play/` renders `IdentityPanel` beside the existing workspace. With no identity connection it shows local guest browsing and creates no requests. Catalog browsing, installed-package selection, review dialogs and local workspace operations remain independent of identity. Replacing the identity connection never replaces the ecosystem provider or remounts the workspace.

## Inject a client

The embedding application's startup imports `connectIdentity` from `site-live/src/ecosystem/identity.ts` and supplies its configured browser client. This site does not import a server factory, register a provider, choose an issuer, create a transport or discover an endpoint. The reviewed core implementation is `services/identity/index.js` in the adjacent Concord workspace.

```ts
import { connectIdentity, type IdentityClient, type IdentityPolicy } from './ecosystem/identity';

export function attachAccount(client: IdentityClient, policy: IdentityPolicy) {
  return connectIdentity(client, policy);
}
```

`IdentityClient` requires `getSnapshot()`, `getSessionView()`, `beginSignIn({ providerId, returnTarget })` and `signOut({ mode })`. Runtime results follow the reviewed client contract; the UI reads display state from `getSnapshot()` after operations. The policy requires an opaque server-registered `returnTarget` ID and explicit `signOutModes` (`here`, `everywhere`, or an empty array). Optional `capabilities` map exact audience/action/resource matches to product labels. Unlabelled permissions are not printed. Labels describe available account features, never authorization decisions.

The returned cleanup function disconnects only its own connection; cleanup from an older attachment cannot remove a replacement. `connectIdentity(undefined)` disconnects explicitly. Connections are process-local browser presentation state. Only call this API from browser startup, never per-request server rendering. The panel's server-rendered state is always unconfigured. The host retains ownership of the borrowed client's lifetime and disposal.

## Display and freshness

The panel copies only account state, optional display name/session expiry, configured provider labels and permission summaries. It renders text through React. It never reads credentials, account IDs, provider subjects, cookies, browser token storage or server secrets. Provider buttons come only from the configured client's current view. Guest, expired, unavailable/error and unconfigured states remain distinct; a failed sign-out never displays confirmed logout.

The UI calls `getSnapshot()` on connection, after each identity operation, when the tab resumes, and at the earliest session or permission expiry. It schedules a single timeout for the next expiry and refreshes the session when that boundary is reached. Focus, visible-tab changes and page restoration refresh the session without periodic polling; concurrent reads are coalesced while an identity operation is pending. The core client's expiry checks are lazy, so these snapshot calls are required even without a network read. There is no client subscription contract: integrations that change a client externally should reconnect it, or allow the next resume/manual account check to refresh the display.

Async completions are checked against both the current connection and the current operation sequence. Connection replacement and unmount invalidate old results. Logout immediately removes displayed account capabilities, calls only the selected configured mode, and never queues or retries work. Reading or signing in never replays a workspace action. Identity changes do not clear search, selected packages, draft reviews or workspace state. A host must still revalidate every protected plan/effect after an account change; retaining a draft does not retain permission to apply it.

## Sign-in and redirect boundary

Choosing a provider calls `beginSignIn` with that provider ID and the configured opaque return-target ID. A successful response prepares a visible **Continue to [provider]** link, with a cancel option. It does not navigate automatically. The link opens in another tab; the current tab and its draft stay mounted. Return to this tab after the server's callback completes, or use **Check account** to read the resulting session. The same-origin cookie session must be available to the original tab. Cross-origin account handoff is not implemented here.

The panel accepts only an absolute HTTPS redirect without URL credentials. This check does **not** establish a trusted origin. The injected client and its transport must be trusted application code backed by the reviewed server contract: that server accepts only configured providers, resolves the opaque return-target ID to an exact approved HTTPS callback, and validates the returned authorization redirect against configured exact HTTPS origins. Never attach an arbitrary JSON endpoint/client that merely returns an HTTPS URL. The core browser client likewise checks HTTPS, while the trusted server performs the origin allowlist check. No provider or callback URLs are guessed or supplied by the site.

The owner supplies same-origin cookie transport, CSRF/origin checks, protocol validation, registered callbacks, authority/provider pinning, account mappings, durable revocation and supported logout behavior. Cookies and credentials stay in that transport/server boundary. A browser account view and the panel's capability labels never authorize a protected action; the actual protected server route must independently verify the authenticated request and its exact grant immediately before the effect. A linked account does not imply publisher membership, namespace ownership, game ownership, history/corpus access or runtime/filesystem permission.
