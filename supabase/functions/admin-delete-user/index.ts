import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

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
    .select("role,is_active,account_deleted_at").eq("id", user.id).single();
  if (actorError || !actor?.is_active || actor.account_deleted_at ||
      !["ispettore", "vice_ispettore"].includes(actor.role))
    return json({ error: "Solo Ispettore o Vice Ispettore attivo può eliminare account." }, 403);

  let body: { user_id?: string };
  try { body = await req.json(); } catch { return json({ error: "Dati non validi." }, 400); }
  const targetId = body.user_id;
  if (!targetId || targetId === user.id) return json({ error: "Account da eliminare non valido." }, 400);

  const { data: target, error: targetError } = await admin.from("profiles")
    .select("id,role,is_active,account_deleted_at,nome,cognome,display_name")
    .eq("id", targetId).single();
  if (targetError || !target) return json({ error: "Personale non trovato." }, 404);
  let allowedTarget = target.role === "comandante";
  if (target.role === "ispettore") {
    const { data: completedTransfer, error: transferError } = await admin.from("inspector_transfers")
      .select("id").eq("outgoing_user_id", targetId).eq("incoming_user_id", user.id)
      .eq("status", "completed").maybeSingle();
    if (transferError) return json({ error: "Impossibile verificare il trasferimento completato: " + transferError.message }, 500);
    allowedTarget = !!completedTransfer;
  }
  if (!allowedTarget)
    return json({ error: "Puoi eliminare un Comandante oppure il precedente Ispettore solo dopo il completamento del trasferimento." }, 403);
  if (target.account_deleted_at) return json({ error: "Account già eliminato." }, 409);

  const senderSnapshot = [target.nome, target.cognome].filter(Boolean).join(" ") ||
    target.display_name || "Utente";
  const { error: snapshotError } = await admin.from("messages")
    .update({ sender_name_snapshot: senderSnapshot })
    .eq("sender_id", targetId)
    .is("sender_name_snapshot", null);
  if (snapshotError)
    return json({ error: "Impossibile preservare il nome nello storico dei messaggi: " + snapshotError.message }, 500);

  const now = new Date().toISOString();
  const { data: memberships, error: membershipReadError } = await admin.from("conversation_members")
    .select("conversation_id,conversations(kind)").eq("user_id", targetId);
  if (membershipReadError) return json({ error: "Impossibile leggere le conversazioni: " + membershipReadError.message }, 500);

  const { error: memberError } = await admin.from("conversation_members").delete().eq("user_id", targetId);
  if (memberError) return json({ error: "Impossibile revocare l'accesso alle chat: " + memberError.message }, 500);
  const { error: mapError } = await admin.from("profile_corpi").delete().eq("profile_id", targetId);
  if (mapError) return json({ error: "Impossibile rimuovere l'assegnazione al Corpo: " + mapError.message }, 500);

  const { error: profileError } = await admin.from("profiles")
    .update({ is_active: false, account_deleted_at: now }).eq("id", targetId);
  if (profileError) return json({ error: "Impossibile marcare il profilo come eliminato: " + profileError.message }, 500);

  const { error: deleteError } = await admin.auth.admin.deleteUser(targetId);
  if (deleteError)
    return json({ error: "Profilo disattivato ma cancellazione dell'accesso non completata: " + deleteError.message }, 500);

  return json({ success: true, message: "Account eliminato. I nomi nello storico dei messaggi sono conservati." });
});