import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHead } from '../components/PageHead';
import { ReviewDialog, type ReviewIntent } from '../ecosystem/ReviewDialog';
import { safeWebUrl, useEcosystem, validateDetail, type PackageDetail, type PackageSummary } from '../ecosystem/provider';

const PAGE_SIZE = 24;
const GROUPS = [
  { key: 'kind', label: 'Package kind', values: (p: PackageSummary) => [p.kind] },
  { key: 'target', label: 'Game or runtime', values: (p: PackageSummary) => p.targets },
  { key: 'platform', label: 'Platform', values: (p: PackageSummary) => p.platforms },
  { key: 'state', label: 'Release state', values: (p: PackageSummary) => [p.releaseState] },
  { key: 'compatibility', label: 'Compatibility', values: (p: PackageSummary) => [p.compatibility] },
] as const;
function filterKey(params: URLSearchParams) {
  const filters = new URLSearchParams();
  const query = params.get('q')?.trim();
  if (query) filters.set('q', query);
  for (const group of GROUPS) for (const value of [...new Set(params.getAll(group.key))].sort()) filters.append(group.key, value);
  return filters.toString();
}
const selectedIn = (params: URLSearchParams, key: string) => params.getAll(key);
const matchesQuery = (p: PackageSummary, query: string) => `${p.name} ${p.id} ${p.description} ${p.tags.join(' ')}`.toLocaleLowerCase().includes(query.toLocaleLowerCase());
function matchesFilters(p: PackageSummary, params: URLSearchParams, except?: string) {
  return GROUPS.every(group => group.key === except || !params.getAll(group.key).length || params.getAll(group.key).some(v => group.values(p).includes(v)));
}
function score(p: PackageSummary, query: string) { const q = query.toLocaleLowerCase(); return p.id.toLocaleLowerCase() === q || p.name.toLocaleLowerCase() === q ? 4 : p.name.toLocaleLowerCase().startsWith(q) ? 3 : p.tags.some(t => t.toLocaleLowerCase().includes(q)) ? 2 : 1; }
function FilterFields({ params, packages, update }: { params: URLSearchParams; packages: PackageSummary[]; update: (key: string, value: string, checked: boolean) => void }) {
  const filtersKey = filterKey(params);
  const facets = useMemo(() => {
    const filters = new URLSearchParams(filtersKey);
    const query = filters.get('q')?.trim().toLocaleLowerCase() ?? '';
    const groups = GROUPS.map(group => ({ ...group, selected: selectedIn(filters, group.key), counts: new Map<string, number>() }));
    for (const pkg of packages) {
      const values = groups.map(group => [...new Set(group.values(pkg))]);
      const matches = groups.map((group, index) => !group.selected.length || group.selected.some(value => values[index].includes(value)));
      const queryMatches = `${pkg.name} ${pkg.id} ${pkg.description} ${pkg.tags.join(' ')}`.toLocaleLowerCase().includes(query);
      groups.forEach((group, index) => {
        const eligible = queryMatches && matches.every((match, other) => other === index || match);
        for (const value of values[index]) group.counts.set(value, (group.counts.get(value) ?? 0) + Number(eligible));
      });
    }
    return groups.map(group => ({ ...group, values: [...new Set([...group.counts.keys(), ...group.selected])].sort() }));
  }, [packages, filtersKey]);
  return <>{facets.map(group => {
    const { values } = group;
    if (!values.length) return null;
    return <fieldset key={group.key}><legend>{group.label}</legend>{values.map(value => {
      const count = group.counts.get(value) ?? 0;
      return <label className="eco-check" key={value}><input type="checkbox" checked={group.selected.includes(value)} onChange={e => update(group.key, value, e.target.checked)} /><span>{value} <span className="eco-muted">({count})</span></span></label>;
    })}</fieldset>;
  })}<p className="eco-muted">Choices within a group are combined. Each group narrows the results.</p></>;
}
function SourceStatus() {
  const { source, retry } = useEcosystem();
  return <section className="eco-source" aria-label="Catalog source"><div role="status" aria-live="polite">
    {source.status === 'loading' ? <p>Loading extension catalog…</p> : source.status === 'invalid' ? <p className="eco-warning">{source.message} Browsing is unavailable.</p> : source.status === 'unavailable' ? <p>{source.message} {source.catalog ? 'The last snapshot is available for browsing.' : 'Browsing is unavailable.'}</p> : null}
    {source.catalog && <p>{source.catalog.source} · {source.catalog.packages.length} packages · Updated {new Date(source.catalog.fetchedAt).toLocaleString()}{source.catalog.stale || source.status !== 'available' ? <strong className="eco-warning"> · Saved snapshot; installation paused</strong> : null}</p>}
    {source.catalog?.issues?.length ? <details><summary>Catalog issues ({source.catalog.issues.length})</summary><ul>{source.catalog.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul></details> : null}
  </div><button className="btn" type="button" onClick={retry} disabled={source.status === 'loading'}>Retry catalog</button></section>;
}
function Detail({ id, back, onReview }: { id: string; back: string; onReview: (intent: ReviewIntent) => void }) {
  const { provider, source, workspace, workspaceStatus } = useEcosystem();
  const [detail, setDetail] = useState<PackageDetail>();
  const [status, setStatus] = useState<'loading' | 'available' | 'error'>('loading');
  const [optional, setOptional] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, [id]);
  useEffect(() => {
    const controller = new AbortController(); setDetail(undefined); setStatus('loading'); setOptional([]);
    if (!provider) { setStatus('error'); return; }
    void Promise.resolve().then(() => provider.loadDetail(id, { signal: controller.signal })).then(value => {
      if (!controller.signal.aborted) { try { setDetail(validateDetail(value, id)); setStatus('available'); } catch { setStatus('error'); } }
    }, () => { if (!controller.signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [id, provider, attempt, source.catalog?.revision]);
  const installed = workspace?.installed.find(p => p.id === id);
  const mayReview = Boolean(workspaceStatus === 'available' && provider?.host && workspace?.supportedActions?.some(action => ['preview', 'install', 'update'].includes(action)) && source.status === 'available' && !source.catalog?.stale && detail);
  return <section className="eco-detail"><Link className="eco-back" to={back}>← Back to results</Link><h2 ref={title} tabIndex={-1}>{detail?.name ?? id}</h2>
    {status === 'loading' && <p role="status">Loading package details…</p>}
    {status === 'error' && <div role="status"><p>Details for this package could not be loaded.</p><button className="btn" type="button" onClick={() => setAttempt(a => a + 1)}>Retry details</button></div>}
    {detail && <div className="eco-detail__grid"><div>
      <p>{detail.description}</p>
      <dl className="eco-meta"><div><dt>Package</dt><dd>{detail.id}</dd></div><div><dt>Version</dt><dd>{detail.version}</dd></div><div><dt>Release</dt><dd>{detail.releaseState}</dd></div><div><dt>Game / runtime</dt><dd>{detail.targets.join(', ') || 'Not specified'}</dd></div><div><dt>Platforms</dt><dd>{detail.platforms.join(', ') || 'Not specified'}</dd></div><div><dt>Compatibility</dt><dd>{detail.compatibility}</dd></div><div><dt>License</dt><dd>{detail.license || 'Not specified'}</dd></div><div><dt>Release identity</dt><dd>{detail.releaseIdentity || 'Not supplied'}</dd></div>{detail.sizeBytes !== undefined && <div><dt>Download size</dt><dd>{detail.sizeBytes.toLocaleString()} bytes</dd></div>}</dl>
      {detail.features?.length ? <section><h3>Features</h3><ul>{detail.features.map((feature, i) => <li key={i}>{feature}</li>)}</ul></section> : null}
      <section><h3>Required dependencies</h3><ul>{detail.dependencies.filter(d => !d.optional).map((d, i) => <li key={i}>{d.id} {d.range}{d.reason ? ` — ${d.reason}` : ''}</li>)}</ul>{!detail.dependencies.some(d => !d.optional) && <p>No required dependencies are declared.</p>}</section>
      <section><h3>Optional additions</h3>{detail.dependencies.some(d => d.optional) ? <fieldset><legend>Include in review</legend>{detail.dependencies.filter(d => d.optional).map((d, i) => <label className="eco-check" key={i}><input type="checkbox" checked={optional.includes(d.id)} onChange={e => setOptional(current => e.target.checked ? [...current, d.id] : current.filter(value => value !== d.id))} /><span>{d.id} {d.range}{d.reason ? ` — ${d.reason}` : ''}</span></label>)}</fieldset> : <p>No optional additions are declared.</p>}</section>
      <section><h3>Used by other packages</h3>{detail.dependents ? detail.dependents.length ? <ul>{detail.dependents.map(dependent => <li key={dependent}>{dependent}</li>)}</ul> : <p>No reverse dependencies were reported.</p> : <p>Reverse dependencies have not been reported by this source. Removal is checked in the workspace review.</p>}</section>
      <section><h3>Declared conflicts</h3>{detail.conflicts.length ? <ul>{detail.conflicts.map((conflict, i) => <li key={i}>{conflict.id}: {conflict.reason}</li>)}</ul> : <p>No package conflicts are declared. File conflicts are checked by the installation workspace when supported.</p>}</section>
      <section><h3>Permissions and connections</h3><p>{detail.permissions.length ? detail.permissions.join('; ') : 'No permissions are declared.'}</p><p>{detail.externalServices.length ? `External services: ${detail.externalServices.join('; ')}` : 'No external services are declared.'}</p></section>
      {detail.releaseNotes && <section><h3>Release notes</h3><p className="eco-prewrap">{detail.releaseNotes}</p></section>}
      {detail.documentation && <section><h3>Documentation</h3><p className="eco-prewrap">{detail.documentation}</p></section>}
      <div className="btn-row">{safeWebUrl(detail.releaseUrl) && <a className="btn" href={safeWebUrl(detail.releaseUrl)} rel="noreferrer" target="_blank">Inspect release</a>}{safeWebUrl(detail.sourceUrl) && <a className="btn" href={safeWebUrl(detail.sourceUrl)} rel="noreferrer" target="_blank">Source repository</a>}</div>
    </div><aside className="eco-panel" aria-label="Installation selection"><h3>{detail.version}</h3><p>{workspace?.profile || 'Profile not connected'} · {workspace?.target || 'Target not checked'}</p>
      <p>{installed ? `Installed ${installed.version}; ${installed.enabled === null ? 'activation unknown' : installed.enabled ? 'enabled' : 'disabled'}. Runtime ${installed.runtime}. ${installed.runtimeDetail}` : workspace ? 'Not installed in this profile.' : 'Installed state is unavailable.'}</p>
      <button type="button" className="btn btn--primary" disabled={!mayReview} onClick={() => onReview({ label: `Review ${detail.name}`, request: { action: 'install', packages: [{ id: detail.id, version: detail.version }], optional } })}>Review installation</button>
      {!provider?.host && <p>Connect an installation workspace to review changes.</p>}
      {source.catalog?.stale && <p>A current catalog is required for an installation review.</p>}
      <p>Dependencies and changes will be shown before applying.</p>
    </aside></div>}
  </section>;
}

export default function Extensions() {
  const { source, provider, workspace, workspaceStatus, refreshWorkspace } = useEcosystem();
  const [params, setParams] = useSearchParams();
  const filtersKey = filterKey(params);
  const query = params.get('q')?.trim() ?? '';
  const [draft, setDraft] = useState(query);
  const [filterDraft, setFilterDraft] = useState(new URLSearchParams(params));
  const [intent, setIntent] = useState<ReviewIntent>();
  const filterDialog = useRef<HTMLDialogElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const lastDetail = useRef<string | null>(null);
  const savedPosition = useRef<{ y: number; id: string } | undefined>(undefined);
  const id = params.get('package');
  const packages = source.catalog?.packages ?? [];
  const picks = [...new Set(params.getAll('pick'))];
  const sort = ['name', 'updated', 'relevance'].includes(params.get('sort') ?? '') ? params.get('sort')! : query ? 'relevance' : 'name';
  useEffect(() => setDraft(query), [query]);
  useEffect(() => {
    if (lastDetail.current && !id && savedPosition.current) {
      const position = savedPosition.current;
      requestAnimationFrame(() => { document.getElementById(`package-${encodeURIComponent(position.id)}`)?.focus({ preventScroll: true }); window.scrollTo(0, position.y); });
    }
    lastDetail.current = id;
  }, [id]);
  const filtered = useMemo(() => {
    const filters = new URLSearchParams(filtersKey);
    const search = filters.get('q') ?? '';
    return packages.filter(p => matchesQuery(p, search) && matchesFilters(p, filters));
  }, [packages, filtersKey]);
  const results = useMemo(() => [...filtered].sort((a, b) => {
    if (sort === 'relevance' && query) { const difference = score(b, query) - score(a, query); if (difference) return difference; }
    if (sort === 'updated') { const difference = (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0); if (difference) return difference; }
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  }), [filtered, query, sort]);
  const pageCount = Math.max(1, Math.ceil(results.length / PAGE_SIZE));
  const requestedPage = Number(params.get('page') ?? '1');
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? Math.min(requestedPage, pageCount) : 1;
  const countFilters = GROUPS.reduce((count, group) => count + params.getAll(group.key).length, 0);
  const set = (edit: (next: URLSearchParams) => void, resetPage = true) => { const next = new URLSearchParams(params); edit(next); if (resetPage) next.delete('page'); setParams(next); };
  const changeFilter = (next: URLSearchParams, key: string, value: string, checked: boolean) => { const values = next.getAll(key).filter(v => v !== value); next.delete(key); for (const v of checked ? [...values, value] : values) next.append(key, v); };
  const clearFilters = () => set(next => GROUPS.forEach(group => next.delete(group.key)));
  const detailLink = (packageId: string) => { const next = new URLSearchParams(params); next.set('package', packageId); return `?${next}`; };
  const back = new URLSearchParams(params); back.delete('package');
  const selected = picks.map(pick => packages.find(p => p.id === pick));
  const canReview = workspaceStatus === 'available' && !!provider?.host && !!workspace?.supportedActions?.some(action => ['preview', 'install', 'update'].includes(action)) && source.status === 'available' && !source.catalog?.stale && selected.every(Boolean);
  return <div className="page eco">
    <PageHead dir="extensions" title="Extensions" lede={<p>Find packages for your game and review the changes for your profile.</p>} />
    <div className="eco-toolbar"><Link to="/play/">Open Play workspace</Link><span>{workspace ? `${workspace.profile} · ${workspace.target}` : 'Installation workspace not connected'}</span></div>
    {workspaceStatus === 'loading' && <p role="status">Reading workspace…</p>}
    {workspaceStatus === 'error' && <div className="eco-panel" role="alert"><p>The connected workspace could not be read. Installation is paused.{workspace ? ' Installed packages below are from a saved snapshot.' : ''}</p><button type="button" className="btn" onClick={refreshWorkspace}>Retry workspace</button></div>}
    <SourceStatus />
    {id ? <Detail id={id} back={`?${back}`} onReview={setIntent} /> : <>
      <form className="eco-search" role="search" onSubmit={event => { event.preventDefault(); set(next => { draft.trim() ? next.set('q', draft.trim()) : next.delete('q'); }); }}><label htmlFor="extension-search">Search extensions</label><div><input id="extension-search" type="search" value={draft} onChange={event => setDraft(event.target.value)} placeholder="Name, package ID, description or tag" /><button className="btn btn--primary" type="submit">Search</button></div></form>
      <div className="eco-toolbar"><p role="status" aria-live="polite">{source.catalog ? `${results.length} results${query ? ` for “${query}”` : ''}` : 'Search will be available when the catalog connects.'}</p><label className="eco-sort">Sort <select value={sort} onChange={event => set(next => next.set('sort', event.target.value))}><option value="name">Name</option><option value="relevance">Relevance</option>{packages.some(p => p.updatedAt) && <option value="updated">Recently updated</option>}</select></label><button type="button" className="btn eco-filter-button" ref={filterButton} onClick={() => { setFilterDraft(new URLSearchParams(params)); filterDialog.current?.showModal(); }}>Filters ({countFilters})</button></div>
      {(query || countFilters > 0) && <div className="eco-chips" aria-label="Active search and filters">{query && <button className="btn" type="button" onClick={() => set(next => next.delete('q'))}>Clear search: {query} ×</button>}{GROUPS.flatMap(group => params.getAll(group.key).map(value => <button key={`${group.key}-${value}`} className="btn" type="button" onClick={() => set(next => changeFilter(next, group.key, value, false))}>Remove {group.label}: {value} ×</button>))}{countFilters > 0 && <button className="btn" type="button" onClick={clearFilters}>Clear filters</button>}</div>}
      {picks.length > 0 && <section className="eco-selection" aria-label="Selected packages"><h2>Selected ({picks.length})</h2><ul>{picks.map((pick, index) => <li key={pick}>{selected[index]?.name ?? `${pick} — unavailable`} <button type="button" className="eco-text-button" onClick={() => set(next => { next.delete('pick'); picks.filter(value => value !== pick).forEach(value => next.append('pick', value)); }, false)}>Remove <span className="sr-only">{pick} from selection</span></button></li>)}</ul><div className="btn-row"><button className="btn btn--primary" type="button" disabled={!canReview} onClick={() => setIntent({ label: 'Review selected extensions', request: { action: 'install', packages: selected.filter((p): p is PackageSummary => !!p).map(p => ({ id: p.id, version: p.version })), optional: [] } })}>Review selected changes</button><button className="btn" type="button" onClick={() => set(next => next.delete('pick'), false)}>Clear selection</button></div>{!provider?.host && <p>Browsing is connected. Installation requires a workspace connection.</p>}</section>}
      <div className="eco-catalog"><aside className="eco-filters" aria-label="Catalog filters"><h2>Filters</h2><FilterFields params={params} packages={packages} update={(key, value, checked) => set(next => changeFilter(next, key, value, checked))} /></aside><section aria-label="Extension results" aria-busy={source.status === 'loading'}>
        {source.catalog && !results.length && <div className="eco-panel"><h2>{packages.length ? 'No matching extensions' : 'The catalog is empty'}</h2><p>{packages.length ? 'Change your search or remove a filter to see more packages.' : 'This source has not listed any packages.'}</p>{query && <button className="btn" type="button" onClick={() => set(next => next.delete('q'))}>Clear search</button>}{countFilters > 0 && <button className="btn" type="button" onClick={clearFilters}>Clear filters</button>}</div>}
        <ul className="eco-results">{results.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(pkg => {
          const installed = workspace?.installed.find(p => p.id === pkg.id);
          return <li key={pkg.id}><article className="eco-card"><div className="eco-card__head"><h2><Link id={`package-${encodeURIComponent(pkg.id)}`} to={detailLink(pkg.id)} onClick={() => { savedPosition.current = { y: window.scrollY, id: pkg.id }; }}>{pkg.name}</Link></h2><span>{pkg.version}</span></div><p>{pkg.description}</p><dl className="eco-meta"><div><dt>Kind</dt><dd>{pkg.kind}</dd></div><div><dt>Game / runtime</dt><dd>{pkg.targets.join(', ') || 'Not specified'}</dd></div><div><dt>Release</dt><dd>{pkg.releaseState}</dd></div><div><dt>Compatibility</dt><dd>{pkg.compatibility}</dd></div></dl>{installed && <p>Installed {installed.version} · {installed.enabled === null ? 'Activation unknown' : installed.enabled ? 'Enabled' : 'Disabled'} · Runtime {installed.runtime}{installed.version !== pkg.version ? ` · Catalog version ${pkg.version}` : ''}</p>}<div className="eco-card__actions"><Link to={detailLink(pkg.id)} onClick={() => { savedPosition.current = { y: window.scrollY, id: pkg.id }; }} aria-label={`Details for ${pkg.name}`}>Details</Link><label className="eco-check"><input type="checkbox" checked={picks.includes(pkg.id)} onChange={event => set(next => changeFilter(next, 'pick', pkg.id, event.target.checked), false)} />Select <span className="sr-only">{pkg.name}</span></label></div></article></li>;
        })}</ul>
        {results.length > 0 && <nav className="eco-pagination" aria-label="Catalog pages"><button type="button" className="btn" disabled={page <= 1} onClick={() => set(next => next.set('page', String(page - 1)), false)}>Previous</button><span role="status" aria-live="polite">Page {page} of {pageCount}</span><button type="button" className="btn" disabled={page >= pageCount} onClick={() => set(next => next.set('page', String(page + 1)), false)}>Next</button></nav>}
      </section></div>
      <dialog ref={filterDialog} className="eco-dialog eco-mobile-filters" aria-labelledby="eco-filter-title" onClose={() => filterButton.current?.focus()}><div className="eco-dialog__body"><h2 id="eco-filter-title">Filter extensions</h2><FilterFields params={filterDraft} packages={packages} update={(key, value, checked) => setFilterDraft(current => { const next = new URLSearchParams(current); changeFilter(next, key, value, checked); return next; })} /><div className="btn-row"><button className="btn btn--primary" type="button" onClick={() => { const next = new URLSearchParams(params); GROUPS.forEach(group => { next.delete(group.key); filterDraft.getAll(group.key).forEach(value => next.append(group.key, value)); }); next.delete('page'); setParams(next); filterDialog.current?.close(); }}>Apply filters</button><button type="button" className="btn" onClick={() => filterDialog.current?.close()}>Cancel</button></div></div></dialog>
    </>}
    {intent && <ReviewDialog intent={intent} onClose={() => setIntent(undefined)} />}
  </div>;
}
