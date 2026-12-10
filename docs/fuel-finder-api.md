# Fuel Finder API notes

Unverified against the live developer portal (it returned 403 to us); from a mirror of the
portal docs (April 2026) and working clients. Recheck once signed in.

- Base `https://www.fuel-finder.service.gov.uk`. Token: `POST /api/v1/oauth/generate_access_token`
  with JSON `{client_id, client_secret}`, answer `{success, data: {access_token, expires_in}}`.
- `GET /api/v1/pfs?batch-number=N` (stations) and `GET /api/v1/pfs/fuel-prices?batch-number=N`
  (prices), 500 records a batch, 404 past the end. Add
  `effective-start-timestamp=YYYY-MM-DD HH:MM:SS` for records changed since then; 404 on batch 1
  means nothing changed. Its time zone is undocumented: we send UTC and overlap by 65 minutes.
- No location, brand or fuel filter: everything is fetched and filtered locally.
- Limits: 30 requests a minute, one concurrent. 429 when over.
- Bad tokens: documented as 403, seen as 401. Both mean "new token, retry once". A failed token
  request is reportedly locked out for 5 minutes, so it is never retried.
- Breaking changes so far (Feb 2026): wrappers removed, `price_change_effective_timestamp` added,
  past-the-end batches switched to 404, `mft_organisation_name` removed.
- Prices have been entered as pounds, pence and tenths of a penny, and as zero.
- Fuel codes: E10, E5, B7_STANDARD, B7_PREMIUM, B10, HVO. Unknown codes are passed through.
- Fair Use Policy: refresh on average at least every 5 minutes, present prices without bias,
  don't alter timestamps, link to Report a Discrepancy, attribute the source.
