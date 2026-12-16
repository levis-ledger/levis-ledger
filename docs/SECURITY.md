# Security

- **Invite-only.** Public sign-up is disabled. Members are added only by the administrator. The app requests codes with `shouldCreateUser: false`.
- **Roles are server-side.** `public.members` (role `levi` or `parent`) is writable only by the administrator (service role). All access checks use `app.is_levi()` / `app.is_parent()` / `app.is_member()`, which are `SECURITY DEFINER` functions with a fixed `search_path`.
- **Row-level security on every table**, plus table grants restricted to `SELECT` for signed-in users. Writes go through vetted database functions (added from Phase 2).
- **Age-18 transition** (spec §5): `app.is_parent()` is false from `levi_age18_date` onward unless Levi calls `renew_parental_access()`. Because this is checked on every query, existing parent sessions lose access immediately. The infrastructure administrator (Jeff, as Supabase owner) keeps *technical* access until ownership is transferred. That is separate from app access and is disclosed to Levi.
- **Receipts** live in a private bucket (15 MB limit, images and PDF only). Members can read them; uploads go only into the uploader's own folder. No policy permits overwrite or delete.
- **Audit log** is append-only (trigger blocks update and delete, even for the administrator).
- **Secrets:** only the publishable key is in client code. Service keys, SMTP passwords and VAPID keys live in Supabase secret stores or `.env` (gitignored).
- **Remote settings that must match the code** (set in the Supabase dashboard): sign-ups disabled, email OTP expiry 600 seconds, Site URL set to https://levis-ledger.vercel.app, Magic Link email template shows {{ .Token }}. Verified by Jeff (see `PROJECT_STATUS.md`).
