import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

const usernamePattern = /^[A-Za-z0-9_]{3,24}$/;
const unavailableEmail = "username-login-placeholder@invalid.invalid";
const supabaseUrl = Deno.env.get("SUPABASE_URL");
const publicKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY")
  ?? Deno.env.get("SUPABASE_ANON_KEY");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

const adminClient = supabaseUrl && serviceRoleKey
  ? createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  : null;
const authClient = supabaseUrl && publicKey
  ? createClient(supabaseUrl, publicKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  : null;

function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed." });
  }
  if (!adminClient || !authClient) {
    console.error("[username-login] Required Supabase function secrets are unavailable.");
    return jsonResponse(500, { error: "Username sign-in is temporarily unavailable." });
  }

  let requestBody: unknown;
  try {
    requestBody = await request.json();
  } catch {
    return jsonResponse(400, { error: "Enter a valid username and password." });
  }

  const credentials = isRecord(requestBody) ? requestBody : {};
  const username = typeof credentials.username === "string"
    ? credentials.username.trim()
    : "";
  const password = typeof credentials.password === "string"
    ? credentials.password
    : "";
  if (!usernamePattern.test(username) || !password) {
    return jsonResponse(400, { error: "Enter a valid username and password." });
  }

  const { data: userId, error: lookupError } = await adminClient.rpc(
    "lookup_user_id_for_username_login",
    { candidate_username: username },
  );
  if (lookupError) {
    if (lookupError.code === "42883" || lookupError.code === "PGRST202") {
      console.error("[username-login] Username lookup migration is missing.");
      return jsonResponse(503, {
        error: "Apply the 20261212000000_username_login_lookup.sql migration.",
      });
    }
    console.error("[username-login] Username lookup failed.", lookupError.code);
    return jsonResponse(500, { error: "Username sign-in is temporarily unavailable." });
  }

  let loginEmail = unavailableEmail;
  if (typeof userId === "string") {
    const { data, error: userError } = await adminClient.auth.admin.getUserById(userId);
    if (userError) {
      console.error("[username-login] Auth user lookup failed.", userError.status);
      return jsonResponse(500, { error: "Username sign-in is temporarily unavailable." });
    }
    if (data.user?.email) loginEmail = data.user.email;
  }

  const { data, error: signInError } = await authClient.auth.signInWithPassword({
    email: loginEmail,
    password,
  });
  if (signInError || !data.session) {
    if (
      signInError?.code === "email_not_confirmed"
      || signInError?.message.toLowerCase().includes("email not confirmed")
    ) {
      return jsonResponse(403, { error: "Confirm your email address before signing in." });
    }
    if (signInError?.status === 429) {
      return jsonResponse(429, { error: "Too many sign-in attempts. Try again later." });
    }
    if (signInError && signInError.status >= 500) {
      console.error("[username-login] Auth service failed.", signInError.status);
      return jsonResponse(502, { error: "Username sign-in is temporarily unavailable." });
    }
    return jsonResponse(401, { error: "Invalid username or password." });
  }

  return jsonResponse(200, { session: data.session });
});
