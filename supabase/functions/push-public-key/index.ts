import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};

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
  const {data:profile,error:profileError}=await admin.from("profiles").select("is_active,account_deleted_at").eq("id",user.id).single();
  if(profileError||!profile?.is_active||profile.account_deleted_at)return json({error:"Account non attivo."},403);
  let {data:keys,error:keyError}=await admin.from("push_vapid_keys").select("public_key,private_key").eq("id",1).maybeSingle();
  if(keyError)return json({error:"Configurazione notifiche non disponibile: "+keyError.message},500);
  if(!keys){
    try{
      const generated=webpush.generateVAPIDKeys();
      const {data:inserted,error:insertError}=await admin.from("push_vapid_keys")
        .upsert({id:1,public_key:generated.publicKey,private_key:generated.privateKey},{onConflict:"id"})
        .select("public_key,private_key").single();
      if(insertError||!inserted)return json({error:"Impossibile inizializzare le notifiche: "+(insertError?.message||"errore")},500);
      keys=inserted;
    }catch(error){return json({error:"Generazione chiavi push non riuscita: "+(error?.message||String(error))},500);}
  }
  return json({publicKey:keys.public_key});
});