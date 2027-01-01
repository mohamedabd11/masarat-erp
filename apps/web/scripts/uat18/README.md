# UAT-16/17 local UI regression checks

From `apps/web`, after installing the locked dependencies and Chromium:

```sh
node scripts/uat18/verify-ui.cjs /tmp/masarat-uat18-ui
```

Set `CHROMIUM_PATH` if Chromium is not at `/usr/bin/chromium`. The fixture bundles
the actual settings, print pages, booking actions and supplier aging component.
Authentication and API responses are synthetic, including the saved logo. It
tests canvas PNG transparency, save/reload, all three print headers, save/load
errors, invoice action routing and reconciliation source links. The private
supplier component is exported only inside the fixture bundle; its body is
unchanged. Results and screenshots are written outside the repository.

These checks do not submit business transactions or contact ZATCA, and do not
replace user UAT or testing on a physical phone.
