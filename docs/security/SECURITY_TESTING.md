# Security testing

CI (`.github/workflows/ci.yml`) runs lint, build, `npm run verify`, OTP mocks, Section 1 DB tests, users-update hardening, and WP2 payment tests.

Not in CI: `scripts/verify-rls-closure.mjs`, storage tests, hosted cross-user RLS matrix, header checks, bundle secret scan.

Smallest close: add a `dist/` grep for service-role material; run existing RLS scripts on staging; add an IntaSend negative test when that function is in repo. Reuse current scripts. Do not add a new test framework first.
