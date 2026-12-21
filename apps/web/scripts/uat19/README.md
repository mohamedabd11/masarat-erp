# Booking invoice/cancellation regression

Run from `apps/web` after installing the locked dependencies and Chromium:

```sh
node scripts/uat19/verify-ui.cjs /tmp/masarat-uat19-ui
```

The fixture mounts the actual `BookingDetailClient`, `BookingActions`, invoice
creation button, API client/hooks and cancellation dialog. Only unrelated detail
sections, authentication and the local API are fixtures. It checks:

- Creating an invoice immediately hides cancellation and updates the parent page,
  with no page reload or booking refetch.
- A failed invoice leaves the booking unbilled and cancellable.
- An invoice created in another tab replaces stale cancellation with guidance.
- Unrelated authorization errors remain visible.
- An unbilled booking can still be cancelled.

Set `CHROMIUM_PATH` if Chromium is not at `/usr/bin/chromium`. Results and the
post-invoice screenshot are written to the output directory. No live business
records or ZATCA services are used.
