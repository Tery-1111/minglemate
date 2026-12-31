import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

// Retired. Admin membership is public.admin_users, checked by am_i_admin()
// and the admin RPCs. This function previously compared the caller to the
// ADMIN_UUID environment variable. Redeploying this stub makes the old
// endpoint fail closed; the owner may also delete the function.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  return new Response(
    JSON.stringify({
      isAdmin: false,
      error: 'check-admin is retired. Use am_i_admin().',
    }),
    { status: 410, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
  )
})
