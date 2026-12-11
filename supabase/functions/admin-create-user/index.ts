import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ error: "Metodo non consentito." }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Accesso non autorizzato." }, 401);

  const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user) return json({ error: "Sessione non valida." }, 401);

  const admin = createClient(url, service);
  const { data: actor, error: actorError } = await admin.from("profiles")
    .select("role,is_active").eq("id", user.id).single();
  if (actorError || actor?.role !== "ispettore" || !actor.is_active)
    return json({ error: "Solo l'Ispettore attivo può creare account." }, 403);

  let body: Record<string, string>;
  try { body = await req.json(); } catch { return json({ error: "Dati non validi." }, 400); }
  const nome = (body.nome || "").trim();
  const cognome = (body.cognome || "").trim();
  const email = (body.email || "").trim().toLowerCase();
  const nome_corpo = (body.nome_corpo || "").trim();
  if (!nome || !cognome || !nome_corpo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return json({ error: "Compila nome, cognome, e-mail e nome del Corpo." }, 400);

  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { nome, cognome, nome_corpo, role: "comandante" }
  });
  if (inviteError || !invited.user) return json({ error: inviteError?.message || "Invito non riuscito." }, 400);

  const { error: profileError } = await admin.from("profiles").upsert({
    id: invited.user.id,
    nome,
    cognome,
    nome_corpo,
    email,
    display_name: nome + " " + cognome,
    role: "comandante",
    is_active: true
  });
  if (profileError) {
    await admin.auth.admin.deleteUser(invited.user.id);
    return json({ error: "Account creato ma profilo non salvato: " + profileError.message }, 500);
  }
  return json({ success: true, email });
});
