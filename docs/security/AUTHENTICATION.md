# Authentication

Flows: `Signup.jsx` → `VerifyCode.jsx`; `Login.jsx` password or Google; `ForgotPassword.jsx` → `ResetPassword.jsx`. `AuthGuard.jsx` requires `getUser()` and `email_confirmed_at`.

Passwords are hashed by Supabase Auth. The app never stores them.

Dashboard checks (NEEDS VERIFICATION): confirm email, password policy, leaked-password protection, CAPTCHA enforcement, rate limits, MFA.

Smallest closes: enable those Auth settings; add TOTP for admins. Do not build a custom auth server.
