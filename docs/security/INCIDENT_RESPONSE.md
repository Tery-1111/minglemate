# Incident response

Short procedure until a fuller runbook exists.

1. **Contain.** Disable the broken path (function, policy, or key). Pause signups if abuse is ongoing.  
2. **Preserve.** Export Supabase/Vercel logs and relevant rows before rotating keys.  
3. **Credentials.** Rotate the affected secret; revoke sessions if tokens leaked.  
4. **Accounts.** Force password reset and global sign-out for affected users.  
5. **Data.** Identify whose rows were exposed; follow applicable notice duties.  
6. **Database.** Revoke unexpected grants; restore from the last good backup if integrity is lost.  
7. **Recover.** Redeploy the last known-good `main`; confirm RLS and payment callbacks.  
8. **Review.** Write cause, fix, and the control that failed.

Owner contacts and legal notice rules are not in the repo; add them when the owner names them.
