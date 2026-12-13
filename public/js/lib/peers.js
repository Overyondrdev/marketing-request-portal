// The other Yondr portals this one links to, per environment: a staging page links to the staging twins, so trying
// something on staging never lands on (or files anything into) a live portal.

/** The Ad Library for this host: staging-ads on a staging host, else the live one. Pure. */
export function adLibraryBase(hostname) {
  return /^staging-/.test(String(hostname || '')) ? 'https://staging-ads.overyondrdev.com' : 'https://ads.overyondrdev.com';
}
