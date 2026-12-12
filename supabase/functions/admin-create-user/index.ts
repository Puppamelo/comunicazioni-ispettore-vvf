import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const APP_URL = "https://puppamelo.github.io/comunicazioni-ispettore-vvf/";

Deno.serve(async (req: Request) => {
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
  const {data:sessionActive,error:sessionCheckError}=await caller.rpc("is_active_user");
  if(sessionCheckError||sessionActive!==true)return json({error:"Sessione revocata o non valida."},401);

  if (authError || !user) return json({ error: "Sessione non valida." }, 401);

  const admin = createClient(url, service);
  const { data: actor, error: actorError } = await admin.from("profiles")
    .select("role,is_active,account_deleted_at,email").eq("id", user.id).single();
  if (actorError || !["ispettore", "vice_ispettore"].includes(actor?.role) ||
      !actor.is_active || actor.account_deleted_at)
    return json({ error: "Solo Ispettore o Vice Ispettore attivo può creare account." }, 403);

  let body: Record<string, string>;
  try { body = await req.json(); } catch { return json({ error: "Dati non validi." }, 400); }
  const email = (body.email || "").trim().toLowerCase();
  const role = (body.role || "comandante").trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return json({ error: "Indirizzo e-mail non valido." }, 400);

  if (role === "ispettore_designato") {
    if (actor.role !== "ispettore")
      return json({ error: "Solo l'Ispettore in carica può invitare il successore." }, 403);
    if ((actor.email || user.email || "").toLowerCase() === email)
      return json({ error: "Il successore deve usare un indirizzo e-mail diverso." }, 400);
    const { data: existingTransfer, error: transferCheckError } = await admin.from("inspector_transfers")
      .select("id").eq("outgoing_user_id", user.id).in("status", ["invited", "accepted"]).maybeSingle();
    if (transferCheckError) return json({ error: "Impossibile verificare un altro trasferimento: " + transferCheckError.message }, 500);
    if (existingTransfer) return json({ error: "Esiste già un trasferimento in corso. Annullalo o completalo prima di crearne un altro." }, 409);

    const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { nome: "Nuovo Ispettore", cognome: "Designato", cellulare: "", role },
      redirectTo: APP_URL
    });
    if (inviteError || !invited.user) return json({ error: inviteError?.message || "Invito non riuscito." }, 400);

    const { error: profileError } = await admin.from("profiles").upsert({
      id: invited.user.id, nome: "Nuovo Ispettore", cognome: "Designato", cellulare: "",
      email, display_name: "Nuovo Ispettore Designato", role,
      is_active: true, account_deleted_at: null
    }, { onConflict: "id" });
    if (profileError) {
      await admin.auth.admin.deleteUser(invited.user.id);
      return json({ error: "Profilo designato non salvato: " + profileError.message }, 500);
    }

    const { error: transferError } = await admin.from("inspector_transfers").insert({
      outgoing_user_id: user.id, incoming_user_id: invited.user.id,
      outgoing_email: actor.email || user.email || "",
      incoming_email: email, status: "invited"
    });
    if (transferError) {
      await admin.from("profiles").delete().eq("id", invited.user.id);
      await admin.auth.admin.deleteUser(invited.user.id);
      return json({ error: "Trasferimento non registrato: " + transferError.message }, 500);
    }
    return json({ success: true, email, redirectTo: APP_URL, transfer: true,
      message: "Invito al successore inviato. Il tuo account resta attivo fino al completamento esplicito." });
  }

  const nome = (body.nome || "").trim();
  const cognome = (body.cognome || "").trim();
  const cellulare = (body.cellulare || "").trim();
  const password = body.password || "";
  if (!nome || !cognome || !cellulare || !["comandante", "vice_ispettore"].includes(role))
    return json({ error: "Compila nome, cognome, cellulare, e-mail e ruolo valido." }, 400);
  if (password.length < 8) return json({ error: "La password iniziale deve contenere almeno 8 caratteri." }, 400);
  if (role === "vice_ispettore" && actor.role !== "ispettore")
    return json({ error: "Solo l'Ispettore può nominare un Vice Ispettore." }, 403);

  const { data: invited, error: inviteError } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { nome, cognome, cellulare, role },
    redirectTo: APP_URL
  });
  if (inviteError || !invited.user) return json({ error: inviteError?.message || "Invito non riuscito." }, 400);

  const { error: passwordError } = await admin.auth.admin.updateUserById(invited.user.id, { password });
  if (passwordError) { await admin.auth.admin.deleteUser(invited.user.id); return json({ error: "Impossibile impostare la password iniziale: " + passwordError.message }, 500); }

  const { error: profileError } = await admin.from("profiles").upsert({
    id: invited.user.id, nome, cognome, cellulare, email,
    display_name: nome + " " + cognome, role, is_active: true, account_deleted_at: null
  }, { onConflict: "id" });
  if (profileError) {
    await admin.auth.admin.deleteUser(invited.user.id);
    return json({ error: "Profilo non salvato: " + profileError.message }, 500);
  }
  return json({ success: true, email, redirectTo: APP_URL, passwordSet: true });
});