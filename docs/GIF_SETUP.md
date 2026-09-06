# GIF providers (GIPHY / Tenor)

The GIFs tab in the picker works out of the box with a curated set of famous
reaction GIFs. To get **live trending and full-text search**, set one key —
it is read server-side only (`app/api/gifs/route.ts`) and never sent to browsers.

| Provider | Env var | Get a key |
|---|---|---|
| GIPHY (preferred if both set) | `GIPHY_API_KEY` | https://developers.giphy.com/dashboard/ → *Create an App* → **API** (not SDK) → copy the key |
| Tenor | `TENOR_API_KEY` | https://console.cloud.google.com/ → enable **Tenor API** → *Credentials* → API key |

Both free tiers are more than enough: results are cached for 5 minutes per
query on the server.

## Local

```bash
# .env.local (git-ignored)
GIPHY_API_KEY=your_key_here
```

Restart `npm run dev`. The footer of the GIFs tab switches from
"Famous GIFs · add GIPHY_API_KEY…" to "Powered by GIPHY".

## Vercel

Project → *Settings* → *Environment Variables* → add `GIPHY_API_KEY` (all
environments) → redeploy.

## Check

`GET /api/gifs?limit=1` returns `"live": true` and `"provider": "giphy"` (or
`"tenor"`) once the key is picked up. If the provider errors or times out
(4 s), the route logs a warning and falls back to the curated list so the tab
never breaks.
