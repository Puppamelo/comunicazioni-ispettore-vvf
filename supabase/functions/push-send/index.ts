import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const APP_URL="https://puppamelo.github.io/comunicazioni-ispettore-vvf/";

Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
  const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
  if(req.method!=="POST")return json({error:"Metodo non consentito."},405);
  const url=Deno.env.get("SUPABASE_URL")!,anon=Deno.env.get("SUPABASE_ANON_KEY")!,service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization");
  if(!auth)return json({error:"Accesso non autorizzato."},401);
  const caller=createClient(url,anon,{global:{headers:{Authorization:auth}}});
  const {data:{user},error:authError}=await caller.auth.getUser();
  const {data:sessionActive,error:sessionCheckError}=await caller.rpc("is_active_user");
  if(sessionCheckError||sessionActive!==true)return json({error:"Sessione revocata o non valida."},401);

  if(authError||!user)return json({error:"Sessione non valida."},401);
  const admin=createClient(url,service);
  const {data:actor,error:actorError}=await admin.from("profiles").select("role,is_active,account_deleted_at").eq("id",user.id).single();
  if(actorError||!actor?.is_active||actor.account_deleted_at)return json({error:"Account non attivo."},403);
  let body:{message_id?:string;official_notice_id?:string};
  try{body=await req.json();}catch{return json({error:"Dati non validi."},400);}

  let title="Comunicazione VVF",messageText="Nuova comunicazione",conversationId:string|null=null;
  let recipientRows:{user_id:string;category:string|null}[]=[];
  if(body.message_id){
    const {data:message,error}=await admin.from("messages")
      .select("id,conversation_id,sender_id,body,attachment_name").eq("id",body.message_id).single();
    if(error||!message)return json({error:"Messaggio non trovato."},404);
    if(message.sender_id!==user.id)return json({error:"Puoi notificare soltanto un tuo messaggio."},403);
    conversationId=message.conversation_id;
    const {data:ownMembership}=await admin.from("conversation_members").select("user_id")
      .eq("conversation_id",conversationId).eq("user_id",user.id).maybeSingle();
    if(!ownMembership)return json({error:"Non fai parte della conversazione."},403);
    const {data:conversation}=await admin.from("conversations").select("title").eq("id",conversationId).single();
    title=conversation?.title||"Nuovo messaggio";
    messageText=message.body||message.attachment_name||"Nuovo allegato";
    const {data:members,error:membersError}=await admin.from("conversation_members")
      .select("user_id,category").eq("conversation_id",conversationId).neq("user_id",user.id);
    if(membersError)return json({error:"Destinatari non disponibili."},500);
    recipientRows=members||[];
  }else if(body.official_notice_id){
    if(!["ispettore","vice_ispettore"].includes(actor.role))return json({error:"Non autorizzato a pubblicare comunicazioni ufficiali."},403);
    const {data:notice,error}=await admin.from("official_notices").select("id,title,body").eq("id",body.official_notice_id).single();
    if(error||!notice)return json({error:"Comunicazione non trovata."},404);
    title="Comunicazione ufficiale: "+notice.title;
    messageText=notice.body||"Nuova comunicazione ufficiale";
    const {data:profiles,error:profilesError}=await admin.from("profiles").select("id").eq("is_active",true).is("account_deleted_at",null).neq("id",user.id);
    if(profilesError)return json({error:"Destinatari non disponibili."},500);
    recipientRows=(profiles||[]).map(p=>({user_id:p.id,category:"normal"}));
  }else return json({error:"Indica un messaggio o una comunicazione."},400);

  const recipientIds=recipientRows.filter(x=>x.category!=="silent").map(x=>x.user_id);
  if(!recipientIds.length)return json({success:true,sent:0,reason:"Nessun destinatario con notifiche attive."});
  const {data:profiles,error:profileError}=await admin.from("profiles")
    .select("id,push_enabled,push_preview").in("id",recipientIds)
    .eq("is_active",true).is("account_deleted_at",null).eq("push_enabled",true);
  if(profileError)return json({error:"Preferenze notifiche non disponibili."},500);
  const enabled=profiles||[];
  if(!enabled.length)return json({success:true,sent:0,reason:"Nessun destinatario ha attivato le notifiche."});
  const prefs=new Map(enabled.map(p=>[p.id,p.push_preview]));
  const enabledIds=enabled.map(p=>p.id);
  const {data:subscriptions,error:subscriptionError}=await admin.from("push_subscriptions")
    .select("id,user_id,endpoint,p256dh,auth").in("user_id",enabledIds);
  if(subscriptionError)return json({error:"Dispositivi non disponibili."},500);
  const {data:keys,error:keyError}=await admin.from("push_vapid_keys")
    .select("public_key,private_key").eq("id",1).single();
  if(keyError||!keys)return json({error:"Chiavi push non configurate."},500);
  webpush.setVapidDetails(APP_URL,keys.public_key,keys.private_key);

  let sent=0,failed=0,removed=0;
  for(const sub of subscriptions||[]){
    const preview=!!prefs.get(sub.user_id);
    const payload={
      title:preview?title:"Comunicazioni VVF",
      body:preview?messageText.slice(0,160):"Hai ricevuto una nuova comunicazione.",
      url:APP_URL+(conversationId?"?conversation="+encodeURIComponent(conversationId):"?tab=official"),
      conversation_id:conversationId
    };
    try{
      await webpush.sendNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},JSON.stringify(payload));
      sent++;
      await admin.from("push_subscriptions").update({last_used_at:new Date().toISOString()}).eq("id",sub.id);
    }catch(error){
      failed++;
      const status=error?.statusCode||error?.status;
      if(status===404||status===410){
        await admin.from("push_subscriptions").delete().eq("id",sub.id);
        removed++;
      }
    }
  }
  return json({success:true,sent,failed,removed});
});