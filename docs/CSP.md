# Content-Security-Policy — how the shell is hardened

The HTML shell ships a nonce-based CSP on every page response. This doc says
what the policy is, why it is shaped the way it is, and how to verify it is
actually in force.

## Where it lives

- `lib/csp.ts` — builds the policy string and mints the nonce. Pure and
  unit-tested through the verify harness (both dev and production shapes).
- `proxy.ts` — attaches it. Every page answer carries the `Content-Security-Policy`
  response header, and the request forwarded to the renderer carries the same
  header plus `x-nonce`, which is the Next.js 16 contract: the renderer reads
  the header, extracts the nonce and stamps it on every script element it
  emits (framework bootstrap, route chunks, the inline theme script).
- `app/(auth)/register/page.tsx` and `app/(auth)/forgot-password/page.tsx` —
  carry `export const dynamic = "force-dynamic"`. Nonces only exist during
  dynamic rendering; a statically prerendered page would ship scripts that its
  own CSP header forbids. Every other page is already dynamic (the `(app)`
  group reads the session; the remaining auth pages read `searchParams`), and
  the verify harness fails if one of the two force-dynamic markers disappears.

## The production policy

```
default-src 'self';
script-src 'self' 'nonce-{fresh-per-request}' 'strict-dynamic';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: https:;
media-src 'self' data: blob: https:;
connect-src 'self' https:;
font-src 'self' data:;
object-src 'none';
base-uri 'none';
form-action 'self';
worker-src 'self' blob:;
frame-ancestors 'none';
upgrade-insecure-requests;
```

What each choice buys, and what it deliberately gives up:

| Directive | Why |
| --- | --- |
| `script-src` nonce + `strict-dynamic` | Scripts only execute when this server wrote them in this response. `'unsafe-inline'` never appears in production, so an injected `<script>` is dead on arrival. `strict-dynamic` keeps dynamically-imported chunks loading. |
| `style-src 'unsafe-inline'` | React writes styles through the CSSOM (not governed by CSP), but server-rendered style attributes and framer-motion SSR output need inline styles. A style injection is a much weaker primitive than script injection — accepted. |
| `img-src` / `media-src` `https:` | Avatars, GIFs (GIPHY/Tenor) and the music catalog live on operator-configured object stores and providers. The wildcard covers passive subresources only; scripts cannot load from them. |
| `connect-src 'self' https:` | Presigned S3 PUTs go straight from the browser to the bucket. Same rationale, same risk class. |
| `object-src 'none'` | No plugins, ever. |
| `base-uri 'none'` | No `<base>` tag can be injected to rewrite relative URLs. |
| `form-action 'self'` | Forms post to this origin only. |
| `worker-src 'self' blob:` | The service worker (`/sw.js`) keeps registering; blob workers for client-side processing stay possible. |
| `frame-ancestors 'none'` | The shell is not frameable (clickjacking). Override with `MATCHAT_CSP_FRAME_ANCESTORS` if the app is deliberately embedded. |
| `upgrade-insecure-requests` | Every subresource request is forced to https. |

## Development differences

The dev policy (what `npm run dev` serves) adds `'unsafe-eval'` (React uses it
for error-stack reconstruction in development only) and `ws: wss:` (the HMR
socket), omits `frame-ancestors` (the sandbox preview runs inside a cross-origin
iframe), and omits `upgrade-insecure-requests` (it would rewrite the dev
server's own `http://` subresources to `https://` and break the page).

None of those allowances exist in a production build.

## `MATCHAT_CSP_FRAME_ANCESTORS`

Comma-separated sources, e.g. `https://intranet.example`. Unset, production
sends `frame-ancestors 'none'`. Development ignores the variable. Only set it
when the app is deliberately embedded somewhere.

## What does NOT get the header

- `/api/*` — JSON answers, not documents.
- `/sw.js` and `/manifest.webmanifest` — a CSP on the worker script itself
  would break the push service worker.
- `/demo-audio/*`, `/_next/*` and static assets (matcher exclusions).

## Verifying it live

```bash
npm run dev &
curl -sI http://localhost:3000/login | grep -i content-security-policy
# → script-src 'self' 'nonce-…' 'strict-dynamic' 'unsafe-eval'  (dev)

curl -s http://localhost:3000/login | grep -o 'nonce="[^"]*"' | head -3
# → the rendered scripts carry the same nonce the header advertised
```

In the harness, `npm run verify` asserts: a page answer carries the header, a
fresh request gets a fresh nonce, `/api` and `/sw.js` get none, the production
policy contains no `'unsafe-inline'` in `script-src` and no `unsafe-eval`, the
dev policy omits `frame-ancestors`, and the two force-dynamic markers are in
place.

## Why nonces instead of `'unsafe-inline'` or SRI

`'unsafe-inline'` in `script-src` is the traditional Next.js answer and it is
mostly decorative: it permits exactly the class of injection a CSP exists to
stop. SRI (experimental) hashes build-time scripts but cannot cover the inline
scripts a chat app necessarily renders per request. Nonces require dynamic
rendering — already true for this app (the `(app)` group reads the session on
every request) — and give the strict guarantee without losing static hosting
anywhere it mattered.
