# Testing

All tests run against a **disposable local Supabase** (Docker). They never touch the production project.

```bash
npx supabase start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit
npm run test:db                     # database access-control tests (pgTAP)
eval "$(npx supabase status -o env | grep -E '^(ANON_KEY|SERVICE_ROLE_KEY|API_URL)=')"
LOCAL_SUPABASE_URL=$API_URL LOCAL_SUPABASE_ANON_KEY=$ANON_KEY LOCAL_SUPABASE_SERVICE_KEY=$SERVICE_ROLE_KEY npm test
npm run build
```

GitHub Actions runs the same steps on every pull request (`.github/workflows/ci.yml`).

## Phase 1 gate coverage (spec §29, §30 security)
| Area | Test |
|---|---|
| RLS on every public table | `supabase/tests/001_access_control.test.sql` |
| Anonymous, uninvited and signed-in outsider see nothing | db + `tests/api.test.ts` |
| Public sign-up disabled; unknown email gets no account | `tests/api.test.ts` |
| Invited member signs in with an email code and is recognised | `tests/api.test.ts` |
| Levi cannot change his role, invite members, or edit settings | db |
| Exactly one Levi account | db |
| Receipts: members read, upload only into own folder, nobody can overwrite or delete | db |
| Audit log records member changes and is append-only, even for admin | db |
| Age 18: parental access ends server-side; Levi can renew; parents cannot | db |
| Theme toggle persists; sign-in input validation | `src/lib/*.test.ts` |

Still to verify by hand in Phase 1 acceptance: sign-in on a real iPhone Home Screen app and on Mac Safari, and that the session survives closing the app for several days.
