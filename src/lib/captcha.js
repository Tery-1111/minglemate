// A Turnstile token is single-use. After the widget resets, wait for the
// next token only when a site key is configured. With no key, return null
// immediately so local development is not blocked.
export async function nextCaptchaToken(tokenRef, timeoutMs = 8000) {
  if (!import.meta.env.VITE_TURNSTILE_SITE_KEY) return null
  const started = Date.now()
  while (!tokenRef.current && Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return tokenRef.current
}
