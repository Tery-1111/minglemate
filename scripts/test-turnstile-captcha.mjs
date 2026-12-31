// CAPTCHA token wiring for the auth calls Supabase can protect.
//   node scripts/test-turnstile-captcha.mjs

import { readFileSync } from 'node:fs'

const files = {
  login: readFileSync('src/pages/Login.jsx', 'utf8'),
  signup: readFileSync('src/pages/Signup.jsx', 'utf8'),
  forgot: readFileSync('src/pages/ForgotPassword.jsx', 'utf8'),
  verify: readFileSync('src/pages/VerifyCode.jsx', 'utf8'),
  turnstile: readFileSync('src/components/Turnstile.jsx', 'utf8'),
  captcha: readFileSync('src/lib/captcha.js', 'utf8'),
  src: [
    'src/pages/Login.jsx',
    'src/pages/Signup.jsx',
    'src/pages/ForgotPassword.jsx',
    'src/pages/VerifyCode.jsx',
    'src/pages/ResetPassword.jsx',
    'src/components/GoogleButton.jsx',
  ].map((path) => readFileSync(path, 'utf8')).join('\n'),
}

let passed = 0
let failed = 0
function check(name, ok, detail = '') {
  if (ok) { passed += 1; console.log(`PASS  ${name}`) }
  else { failed += 1; console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`) }
}

check('signUp passes captchaToken', /signUp\([\s\S]*captchaToken/.test(files.signup))
check('signInWithPassword passes captchaToken', /signInWithPassword\([\s\S]*captchaToken/.test(files.login))
check('resetPasswordForEmail passes captchaToken', /resetPasswordForEmail\([\s\S]*captchaToken/.test(files.forgot))
check('Login resend passes captchaToken', /auth\.resend\(\{[\s\S]*captchaToken/.test(files.login))
check('VerifyCode resend passes captchaToken', /auth\.resend\(\{[\s\S]*captchaToken/.test(files.verify))
check('VerifyCode renders the Turnstile widget', /<Turnstile/.test(files.verify))
const verifyCall = files.verify.match(/verifyOtp\(\{[\s\S]*?\}\)/)?.[0] || ''
check('verifyOtp is left without a captcha token', verifyCall.includes('verifyOtp') && !verifyCall.includes('captchaToken'), verifyCall)
check('Turnstile can reset a spent widget', /turnstile\.reset/.test(files.turnstile) && /reset\(/.test(files.turnstile))
check('auth screens reset the widget after an attempt',
  /resetCaptcha\(/.test(files.login)
  && /resetCaptcha\(/.test(files.signup)
  && /resetCaptcha\(/.test(files.forgot)
  && /resetCaptcha\(/.test(files.verify))
check('no site key does not block the next token', /if \(!import\.meta\.env\.VITE_TURNSTILE_SITE_KEY\) return null/.test(files.captcha))
check('the app has no signInWithOtp or anonymous sign-in call',
  !/signInWithOtp|signInAnonymously/.test(files.src))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
