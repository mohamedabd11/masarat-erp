# UAT-12 developer panel regression

From `apps/web`, with normal workspace dependencies installed:

```sh
node scripts/uat12/verify-ui.cjs /tmp/masarat-uat12-ui
```

The script bundles the actual settings page and developer component with synthetic authentication, subscription and API fixtures. It runs eight Chromium cases, uses a temporary local HTTP listener on `127.0.0.1:31350`, and saves results and screenshots to the output directory. Chromium defaults to `/usr/bin/chromium`; set `CHROMIUM_PATH` for another installation. Build the web app first to include its generated CSS in the captures. The fallback styling is only for functional assertions when no build exists.

No ZATCA or other external request is sent by these cases. This is a component regression check, not the tester's live UAT session. The protected routes retain their normal server authorization.

API tests are in `src/__tests__/zatca-developer-access.test.ts`. The documented UAT-11 group can also be rerun against a fresh, isolated PostgreSQL database with all registered migrations applied. Never use a customer or preview database for the test suite.
