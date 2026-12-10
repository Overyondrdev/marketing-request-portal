// A stand-in for the Asset Library behind the ASSET_LIBRARY service binding in tests (vitest.config.ts). It behaves
// like asset-library's POST /api/library-match and GET /files/a/:id/thumb: it insists on what the real one insists on
// (the forwarded yondr_session cookie only, X-Yondr-Assets: 1, the portal's Origin) and answers by the file's contents.
// Sessions here are "fake-<email>"; fictional data only.
export const LIB = {
  // bytes [1, 2, 3, 4]: a published wordmark every member of staff may see
  visible: '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a',
  // bytes [5, 6, 7, 8]: a draft only its uploader may see; everyone else gets "restricted"
  restricted: '55e5509f8052998294266ee5b50cb592938191fb5d67f73cac2e60b0276b1bdd',
  // bytes [9, 9, 9, 9]: the library is having a bad moment
  broken: '8493100b11a2fe625bcf97fc313f83b580ba4fd2c016221009db93bfe184ee45',
  uploader: 'dana.designer@overyondr.com',
};

const ASSET = {
  id: 'wmdarkgreen',
  title: 'Yondr wordmark',
  variant: 'Dark Green',
  type: 'logo',
  status: 'published',
  published: true,
  current: true,
  link: '/a/wmdarkgreen/yondr-wordmark-dark-green',
  url: 'https://assets.overyondrdev.com/a/wmdarkgreen/yondr-wordmark-dark-green',
  thumb_url: 'https://assets.overyondrdev.com/files/a/wmdarkgreen/thumb?v=vwmdarkgreen',
  download_url: 'https://assets.overyondrdev.com/files/a/wmdarkgreen/original?dl=1',
};

export async function fakeAssetLibrary(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const cookie = request.headers.get('cookie');
  const email = /(?:^|;\s*)yondr_session=fake-([^;]+)/.exec(cookie || '')?.[1] || null;
  if (request.method === 'POST' && url.pathname === '/api/library-match') {
    // Only the Yondr session may be forwarded (no other cookie of the portal's).
    if (
      String(cookie || '')
        .split(/;\s*/)
        .some((c) => !c.startsWith('yondr_session='))
    )
      return Response.json({ error: 'Only the Yondr session may be forwarded.' }, { status: 400 });
    if (!email) return Response.json({ error: 'Please sign in' }, { status: 401 });
    if (request.headers.get('x-yondr-assets') !== '1' || request.headers.get('origin') !== 'https://requests.overyondrdev.com')
      return Response.json({ error: 'Origin not allowed.' }, { status: 403 });
    const { sha256 } = (await request.json()) as { sha256: string };
    if (sha256 === LIB.broken) return new Response('oops', { status: 500 });
    if (sha256 === LIB.visible) return Response.json({ matches: [ASSET] });
    if (sha256 === LIB.restricted)
      return email === LIB.uploader
        ? Response.json({
            matches: [
              {
                ...ASSET,
                id: 'draftphoto1',
                title: 'Unreleased photo',
                variant: null,
                status: 'draft',
                published: false,
                url: 'https://assets.overyondrdev.com/a/draftphoto1/unreleased-photo',
                download_url: null,
              },
            ],
          })
        : Response.json({ matches: [], exists_restricted: true, id: 'draftphoto1' });
    return Response.json({ matches: [] });
  }
  if (request.method === 'GET' && url.pathname === '/files/a/wmdarkgreen/thumb' && email)
    return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'content-type': 'image/svg+xml' } });
  return new Response('Not found', { status: 404 });
}
