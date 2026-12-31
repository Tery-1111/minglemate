# Database security

Clients use the anon key and user JWT. Edge Functions use the service role. RLS and column grants are the access control.

Least privilege already used: payment tables revoked from `authenticated`; contact columns revoked; matches client UPDATE revoked.

Open items: prove RLS on every exposed table; confirm DB network/SSL settings; confirm production `max_rows`.

Encryption at rest is a platform property (NEEDS VERIFICATION). Application-level encryption of contact columns is not the smallest close while grants and RLS hold.
