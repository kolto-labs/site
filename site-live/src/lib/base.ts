export const SITE_BASE = import.meta.env.BASE_URL;

/** Accept a site-local path beginning with one slash. */
export function withBase(path: string): string {
  return SITE_BASE + path.slice(1);
}

/** Return the application path only when the URL belongs to this mount. */
export function withoutBase(path: string): string | undefined {
  if (path === SITE_BASE.slice(0, -1)) return '/';
  return path.startsWith(SITE_BASE) ? path.slice(SITE_BASE.length - 1) : undefined;
}
