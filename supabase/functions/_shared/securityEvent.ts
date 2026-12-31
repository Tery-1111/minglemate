import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export async function logDenial(userId: string | null, functionName: string, reason: string) {
  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    )
    await admin.rpc('log_security_event', {
      p_user_id: userId,
      p_function: functionName,
      p_reason: reason,
    })
  } catch {
    // Denial logging must not change the response the caller already receives.
  }
}
