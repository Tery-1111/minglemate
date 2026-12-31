# Security overview

MingleMate is a Vite + React SPA on Vercel. Identity is Supabase Auth. Data access is PostgREST with RLS and SECURITY DEFINER RPCs. Privileged HTTP is Supabase Edge Functions. There is no Fastify server.

Protect identity, privacy, integrity, and availability. Supabase Auth is the only session authority. React is never the authority for payments, entitlements, or admin rights.

See [SECURITY_AUDIT.md](SECURITY_AUDIT.md) for the 167-control classification and [FASTIFY_BACKEND_DESIGN.md](FASTIFY_BACKEND_DESIGN.md) for the optional Node API.
