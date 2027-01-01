# UAT-20 mobile/role regression

From `apps/web`, generate current Tailwind CSS and run the local fixture:

```sh
node node_modules/tailwindcss/lib/cli.js -i src/app/globals.css -o /tmp/uat21.css --minify
UAT21_CSS=/tmp/uat21.css node scripts/uat21/verify-ui.cjs /tmp/masarat-uat21-ui
```

Set `CHROMIUM_PATH` when Chromium is not at `/usr/bin/chromium`. The fixture
mounts the actual dashboard layout, SubscriptionProvider, sidebar, bottom nav,
booking list, settings, permissions dialog and KPI cards. Only authentication,
the local API and theme preference are fixtures. No business records or ZATCA
services are contacted.

18 checks cover 360/390/540px portrait layouts, 1280px desktop, a 640px-high
drawer, text/button overflow, separate navigation targets, settings/error
wrapping, accountant access denial, owner-to-agent transitions with a delayed
permission response, failed/malformed context responses and sign-out.
Permission grants are recorded at every React render to detect transient use
of the previous identity, not just the final menu. Results and screenshots are
written to the supplied directory. These are automated viewport checks, not
physical-device acceptance or a live cross-tenant test.
