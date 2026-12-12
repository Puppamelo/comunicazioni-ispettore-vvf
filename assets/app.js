(() => {
  const cfg = window.APP_CONFIG || {};
  const configured = cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes("INSERISCI") && cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes("INSERISCI");
  const $ = id => document.getElementById(id);
  let sb, profile, activeConversation = null, channel = null, showArchivedChats = false, selectedReply = null, pinnedMessageId = null;
  const contactNames = new Map();
  const contactRoles = new Map();
  let savedMessageIds = new Set();
  const say = (id, msg) => { $(id).textContent = msg || ""; };
  const normalizedRole = role => String(role || "").trim().toLowerCase();
  const isManager = role => ["ispettore", "vice_ispettore"].includes(normalizedRole(role));
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  if (!configured || !window.supabase) { say("loginStatus","Configurazione Supabase da completare in assets/config.js."); return; }
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  async function boot() {
    const hashParams = new URLSearchParams(location.hash.slice(1));
    const setupType = hashParams.get("type");
    const authError = hashParams.get("error_description") || hashParams.get("error");
    if (authError) {
      $("loginView").classList.remove("hidden");
      say("loginStatus", "Verifica e-mail non riuscita: " + authError);
      return;
    }
    const {data:{session},error} = await sb.auth.getSession();
    if (error) {
      say("loginStatus", "Impossibile verificare la sessione: " + error.message);
      return;
    }
    if (setupType === "invite" || setupType === "recovery") {
      $("loginView").classList.add("hidden");
      $("appView").classList.add("hidden");
      $("passwordSetupView").classList.remove("hidden");
      $("passwordSetupTitle").textContent = setupType === "invite" ? "Completa l'attivazione" : "Imposta una nuova password";
      $("passwordSetupDescription").textContent = setupType === "invite"
        ? "Indirizzo e-mail verificato. Scegli una password personale per attivare il tuo account."
        : "Scegli una nuova password per il tuo account.";
      if (!session) {
        $("passwordSetupForm").classList.add("hidden");
        say("passwordSetupStatus", "Collegamento non valido o scaduto. Chiedi all'amministratore di inviare un nuovo invito.");
      }
      return;
    }
    if (session) await enter();
  }

  async function loadCandidateTransferPanel(){
    const {data,error}=await sb.rpc("get_my_inspector_transfer");
    if(error){say("candidateTransferStatus","Impossibile verificare l'invito: "+error.message);return;}
    const transfer=(data||[]).find(x=>x.is_incoming);
    const button=$("acceptInspectorTransfer");
    if(!transfer){say("candidateTransferStatus","Non risulta un invito valido associato a questo account.");button.disabled=true;return;}
    if(transfer.status==="invited"){
      say("candidateTransferStatus","Invito ricevuto da "+transfer.outgoing_email+". Accetta per confermare la disponibilità.");
      button.disabled=false;
    }else if(transfer.status==="accepted"){
      say("candidateTransferStatus","Invito accettato. Attendi che l'Ispettore uscente completi le operazioni sulle proprie chat private.");
      button.disabled=true;button.textContent="INVITO ACCETTATO";
    }else{
      say("candidateTransferStatus","Stato invito: "+transfer.status);
      button.disabled=true;
    }
    button.onclick=async()=>{
      button.disabled=true;
      const {error:acceptError}=await sb.rpc("accept_inspector_transfer");
      if(acceptError){button.disabled=false;say("candidateTransferStatus","Accettazione non riuscita: "+acceptError.message);return;}
      button.textContent="INVITO ACCETTATO";
      say("candidateTransferStatus","Accettazione registrata. Il tuo account non ha accesso alle chat private dell'Ispettore uscente. Attendi il completamento del passaggio.");
    };
  }

  async function loadInspectorTransferPanel(){
    const {data,error}=await sb.rpc("get_my_inspector_transfer");
    const status=$("transferInspectorStatus");
    const complete=$("completeInspectorTransfer");
    const remove=$("deleteOutgoingInspector");
    if(!status||!complete||!remove)return;
    complete.classList.add("hidden");remove.classList.add("hidden");
    if(error){status.textContent="Verifica trasferimento non riuscita: "+error.message;return;}
    const transfer=(data||[])[0];
    if(!transfer){status.textContent="Nessun trasferimento in corso.";return;}
    if(transfer.is_outgoing){
      if(transfer.status==="invited"){
        status.textContent="Invito inviato a "+transfer.incoming_email+". In attesa dell'accettazione. Il tuo account resta attivo.";
      }else if(transfer.status==="accepted"){
        status.textContent="Il successore ha accettato. Chat private ancora da archiviare o rimuovere: "+transfer.pending_private_chats+". Il tuo account resta attivo.";
        complete.classList.remove("hidden");
        complete.disabled=Number(transfer.pending_private_chats)>0;
        complete.textContent=Number(transfer.pending_private_chats)>0?"ARCHIVIA PRIMA LE CHAT PRIVATE":"HO COMPLETATO TUTTE LE OPERAZIONI";
      }else if(transfer.status==="completed"){
        status.textContent="Passaggio completato. Il tuo account resta attivo finché il nuovo Ispettore non decide di eliminarlo.";
      }else status.textContent="Stato trasferimento: "+transfer.status;
    }else if(transfer.is_incoming){
      if(transfer.status==="completed"){
        status.textContent="Sei il nuovo Ispettore. Le conversazioni private del predecessore non sono state trasferite.";
        if(transfer.outgoing_user_id)remove.classList.remove("hidden");
      }else{
        status.textContent=transfer.status==="accepted"?"Hai accettato l'invito. In attesa del completamento da parte dell'Ispettore uscente.":"Invito non ancora accettato.";
      }
    }
    complete.onclick=async()=>{
      if(!confirm("Confermi di aver archiviato o rimosso tutte le chat private? Questa conferma sblocca il passaggio al nuovo Ispettore."))return;
      complete.disabled=true;
      const {error:completeError}=await sb.rpc("complete_inspector_transfer");
      complete.disabled=false;
      if(completeError){status.textContent="Passaggio non completato: "+completeError.message;await loadInspectorTransferPanel();return;}
      status.textContent="Passaggio completato. Il nuovo Ispettore può ora assumere l'incarico. Il tuo account non è stato eliminato.";
      await loadInspectorTransferPanel();
    };
    remove.onclick=async()=>{
      if(!transfer.outgoing_user_id||!confirm("Confermi l'eliminazione definitiva dell'account del precedente Ispettore? Le sue chat private non saranno trasferite. I messaggi storici resteranno senza accesso al vecchio account."))return;
      remove.disabled=true;
      const {data:result,error:deleteError}=await sb.functions.invoke("admin-delete-user",{body:{user_id:transfer.outgoing_user_id}});
      remove.disabled=false;
      if(deleteError||result?.error){status.textContent="Eliminazione non riuscita: "+(result?.error||deleteError?.message||"errore");return;}
      status.textContent="Account precedente eliminato.";
      remove.classList.add("hidden");
      await loadPersonnel();
    };
  }

  let pushEnabled=false;
  const base64UrlToBytes=value=>{
    const padding="=".repeat((4-value.length%4)%4);
    const base64=(value+padding).replace(/-/g,"+").replace(/_/g,"/");
    return Uint8Array.from(atob(base64),char=>char.charCodeAt(0));
  };
  async function loadPushPreferences(){
    const {data,error}=await sb.from("profiles").select("push_enabled,push_preview").eq("id",profile.id).single();
    if(error){say("pushStatus","Impostazioni notifiche non disponibili: "+error.message);return;}
    pushEnabled=!!data.push_enabled;
    $("pushPreviewToggle").checked=!!data.push_preview;
    $("enablePush").classList.toggle("hidden",pushEnabled);
    $("disablePush").classList.toggle("hidden",!pushEnabled);
    $("pushPreviewToggle").disabled=!pushEnabled;
    say("pushStatus",pushEnabled?"Notifiche push attive su questo account.":"Notifiche push disattivate.");
  }
  $("enablePush")?.addEventListener("click",async()=>{
    const button=$("enablePush");
    if(!("Notification" in window)||!("PushManager" in window)||!("serviceWorker" in navigator)){
      say("pushStatus","Questo browser non supporta le notifiche push.");return;
    }
    button.disabled=true;say("pushStatus","Attivazione notifiche…");
    try{
      let permission=Notification.permission;
      if(permission==="default")permission=await Notification.requestPermission();
      if(permission!=="granted")throw new Error("Permesso notifiche non concesso. Abilitalo dalle impostazioni del browser.");
      const registration=await navigator.serviceWorker.ready;
      const {data:keyData,error:keyError}=await sb.functions.invoke("push-public-key",{body:{}});
      if(keyError||!keyData?.publicKey)throw new Error(keyData?.error||keyError?.message||"Chiave pubblica non disponibile");
      let subscription=await registration.pushManager.getSubscription();
      if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:base64UrlToBytes(keyData.publicKey)});
      const sub=subscription.toJSON();
      if(!sub.keys?.p256dh||!sub.keys?.auth)throw new Error("Il browser non ha restituito le chiavi del dispositivo.");
      const {error:saveError}=await sb.from("push_subscriptions").upsert({
        user_id:profile.id,endpoint:subscription.endpoint,p256dh:sub.keys.p256dh,auth:sub.keys.auth
      },{onConflict:"user_id,endpoint"});
      if(saveError)throw saveError;
      const {error:prefError}=await sb.rpc("update_my_push_preferences",{p_enabled:true,p_preview:$("pushPreviewToggle").checked});
      if(prefError)throw prefError;
      await loadPushPreferences();
      say("pushStatus","Notifiche push attivate su questo dispositivo.");
    }catch(error){say("pushStatus","Attivazione non riuscita: "+(error?.message||String(error)));}
    finally{button.disabled=false;}
  });
  $("disablePush")?.addEventListener("click",async()=>{
    const button=$("disablePush");button.disabled=true;
    try{
      const registration=await navigator.serviceWorker.ready;
      const subscription=await registration.pushManager.getSubscription();
      if(subscription){
        const endpoint=subscription.endpoint;
        await subscription.unsubscribe();
        const {error}=await sb.from("push_subscriptions").delete().eq("user_id",profile.id).eq("endpoint",endpoint);
        if(error)throw error;
      }
      const {error:prefError}=await sb.rpc("update_my_push_preferences",{p_enabled:false,p_preview:false});
      if(prefError)throw prefError;
      await loadPushPreferences();
    }catch(error){say("pushStatus","Disattivazione non riuscita: "+(error?.message||String(error)));}
    finally{button.disabled=false;}
  });
  $("pushPreviewToggle")?.addEventListener("change",async()=>{
    if(!pushEnabled)return;
    const {error}=await sb.rpc("update_my_push_preferences",{p_enabled:true,p_preview:$("pushPreviewToggle").checked});
    if(error){say("pushStatus","Preferenza non salvata: "+error.message);return;}
    say("pushStatus","Preferenza anteprima aggiornata.");
  });

  let autoLockMinutes=5,autoLockTimer=null,lastActivityAt=Date.now(),sessionCheckBusy=false;
  function resetAutoLockTimer(){
    if(!profile||profile.role==="ispettore_designato")return;
    lastActivityAt=Date.now();
    clearTimeout(autoLockTimer);
    autoLockTimer=setTimeout(()=>lockApp("Sessione bloccata per inattività. Accedi nuovamente."),autoLockMinutes*60*1000);
  }
  async function lockApp(reason){
    if(!profile)return;
    clearTimeout(autoLockTimer);profile=null;
    await sb.auth.signOut({scope:"local"});
    $("appView").classList.add("hidden");$("loginView").classList.remove("hidden");$("logout").classList.add("hidden");
    say("loginStatus",reason);
  }
  async function checkActiveSession(){
    if(!profile||sessionCheckBusy)return;
    sessionCheckBusy=true;
    try{
      const {data,error}=await sb.rpc("is_active_user");
      if(!error&&data===false)await lockApp("Sessione revocata da un altro dispositivo. Accedi nuovamente.");
    }finally{sessionCheckBusy=false;}
  }
  ["pointerdown","keydown","touchstart","scroll"].forEach(eventName=>
    window.addEventListener(eventName,resetAutoLockTimer,{passive:true})
  );
  document.addEventListener("visibilitychange",()=>{
    if(document.hidden||!profile)return;
    if(Date.now()-lastActivityAt>=autoLockMinutes*60*1000)lockApp("Sessione bloccata per inattività.");
    else checkActiveSession();
  });
  setInterval(checkActiveSession,30000);

  async function loadDeviceSessions(){
    const list=$("deviceSessionList");if(!list)return;
    const {data,error}=await sb.rpc("list_my_sessions");
    list.innerHTML="";
    if(error){list.textContent="Dispositivi non disponibili: "+error.message;return;}
    (data||[]).forEach(session=>{
      const row=document.createElement("div");row.className="device-session-row";
      const info=document.createElement("div");info.className="device-session-info";
      const agent=document.createElement("strong");agent.textContent=session.user_agent||"Browser o dispositivo";
      const meta=document.createElement("small");
      meta.textContent=(session.is_current?"Sessione corrente · ":"")+
        (session.updated_at?new Date(session.updated_at).toLocaleString("it-IT"):"Data non disponibile")+
        (session.ip_address?" · IP "+session.ip_address:"");
      info.append(agent,meta);row.append(info);
      if(session.is_current){
        const current=document.createElement("span");current.className="chip";current.textContent="Questo dispositivo";row.append(current);
      }else{
        const revoke=document.createElement("button");revoke.type="button";revoke.className="message-action danger";revoke.textContent="Disconnetti";
        revoke.onclick=async()=>{
          if(!confirm("Disconnettere questo dispositivo? La sessione verrà revocata."))return;
          revoke.disabled=true;
          const {data:ok,error:revokeError}=await sb.rpc("revoke_my_session",{p_session_id:session.session_id});
          if(revokeError||!ok){revoke.disabled=false;alert("Disconnessione non riuscita: "+(revokeError?.message||"sessione non trovata"));return;}
          await loadDeviceSessions();
        };
        row.append(revoke);
      }
      list.append(row);
    });
    if(!list.children.length)list.textContent="Nessuna sessione attiva.";
  }
  async function loadSecuritySettings(){
    const {data,error}=await sb.from("profiles").select("auto_lock_minutes").eq("id",profile.id).single();
    if(error){say("pushStatus","Impostazioni sicurezza non disponibili: "+error.message);return;}
    autoLockMinutes=Number(data.auto_lock_minutes)||5;
    $("autoLockMinutes").value=String(autoLockMinutes);
    resetAutoLockTimer();
    await loadDeviceSessions();
  }
  $("refreshSessions")?.addEventListener("click",loadDeviceSessions);
  $("autoLockMinutes")?.addEventListener("change",async()=>{
    const value=Number($("autoLockMinutes").value);
    const {error}=await sb.rpc("update_my_auto_lock_minutes",{p_minutes:value});
    if(error){$("autoLockMinutes").value=String(autoLockMinutes);say("pushStatus","Impostazione blocco non salvata: "+error.message);return;}
    autoLockMinutes=value;resetAutoLockTimer();
  });

  async function enter() {
    const {data:{user}} = await sb.auth.getUser();
    if (!user) return;
    const {data:sessionActive,error:sessionCheckError}=await sb.rpc("is_active_user");
    if(sessionCheckError||sessionActive!==true){
      await sb.auth.signOut({scope:"local"});
      say("loginStatus","Sessione non valida o revocata. Accedi nuovamente.");
      return;
    }
    const {data,error} = await sb.from("profiles").select("display_name,nome,cognome,cellulare,email,role,is_active,account_deleted_at").eq("id",user.id).single();
    if (error || !data || !data.is_active) {
      await sb.auth.signOut();
      say("loginStatus","Account non attivo o profilo non configurato. Contatta l'amministratore.");
      return;
    }
    profile = {...data,id:user.id};
    if(profile.role==="ispettore_designato"){
      $("loginView").classList.add("hidden");
      $("appView").classList.remove("hidden");
      $("logout").classList.remove("hidden");
      $("welcomeTitle").textContent="Invito a Ispettore";
      $("roleChip").textContent="ISPETTORE DESIGNATO";
      ["profileDetailsPanel","appTabs","messagesPane","officialPane","adminPane","filesPane"].forEach(id=>$(id)?.classList.add("hidden"));
      $("inspectorCandidatePanel")?.classList.remove("hidden");
      await loadCandidateTransferPanel();
      return;
    }
    $("inspectorCandidatePanel")?.classList.add("hidden");
    await loadPushPreferences();
    const viceOption = $("personRole")?.querySelector('option[value="vice_ispettore"]');
    if (viceOption) viceOption.disabled = profile.role !== "ispettore";
    if (isManager(profile.role) && (!profile.nome || profile.nome.trim().toLowerCase() === "ispettore")) {
      const nomeInserito = prompt("Benvenuto. Inserisci il tuo nome di battesimo per configurare il profilo:");
      if (!nomeInserito || !nomeInserito.trim()) {
        await sb.auth.signOut();
        say("loginStatus","Per proseguire, l'Ispettore deve inserire il proprio nome.");
        return;
      }
      const { error: nomeError } = await sb.from("profiles").update({ nome: nomeInserito.trim() }).eq("id", user.id);
      if (nomeError) {
        say("loginStatus","Non è stato possibile salvare il nome: " + nomeError.message);
        return;
      }
      profile.nome = nomeInserito.trim();
    }
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("logout").classList.remove("hidden");
    const nomeDiBattesimo = (profile.nome || profile.display_name || "").trim().split(/\s+/)[0];
    $("welcomeTitle").textContent = nomeDiBattesimo && nomeDiBattesimo.toLowerCase() !== "ispettore" ? `Ciao, ${nomeDiBattesimo}` : "Ciao";
    $("roleChip").textContent = profile.role === "ispettore" ? "ISPETTORE" : profile.role === "vice_ispettore" ? "VICE ISPETTORE" : profile.role === "ispettore_designato" ? "ISPETTORE DESIGNATO" : "COMANDANTE";
    $("officialForm").classList.toggle("hidden",!isManager(profile.role));
    $("adminTab").classList.toggle("hidden",!isManager(profile.role));
    $("adminTab").setAttribute("aria-hidden",String(!isManager(profile.role)));
    $("newChatTools")?.classList.toggle("hidden",!isManager(profile.role));
    $("transferInspectorPanel")?.classList.toggle("hidden",profile.role!=="ispettore");
    await loadSecuritySettings();
    const startupTasks=[loadConversations(),loadOfficial(),loadFiles(),loadDirectContacts()];
    if(isManager(profile.role)){
      startupTasks.push(loadPrivateCorpi());
      startupTasks.push(loadGroupPeople());
      startupTasks.push(loadAdminPanel());
    }
    // Un errore in una sezione non deve bloccare il caricamento delle altre.
    await Promise.allSettled(startupTasks);
    if ($("myProfileForm")) { $("myProfileNome").value=profile.nome||""; $("myProfileCognome").value=profile.cognome||""; $("myProfileCellulare").value=profile.cellulare||""; $("myProfileEmail").value=profile.email||""; }
    if(isManager(profile.role)) await loadAdminPanel();
    if(profile.role==="ispettore") await loadInspectorTransferPanel();
    const notificationUrl=new URLSearchParams(location.search);
    const requestedConversation=notificationUrl.get("conversation");
    if(requestedConversation){
      const {data:membership}=await sb.from("conversation_members")
        .select("conversations(id,title,kind,description,updated_at,archived_at)")
        .eq("user_id",user.id).eq("conversation_id",requestedConversation).maybeSingle();
      if(membership?.conversations)await openChat(membership.conversations);
      history.replaceState(null,"",location.pathname);
    }else if(notificationUrl.get("tab")==="official"){
      document.querySelector('.tab[data-tab="official"]')?.click();
      history.replaceState(null,"",location.pathname);
    }
  }

  $("loginForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const button=$("loginForm").querySelector('button[type="submit"]');
    button.disabled=true;
    button.textContent="Accesso in corso…";
    say("loginStatus","Verifica delle credenziali…");
    try {
      const {data,error}=await sb.auth.signInWithPassword({
        email:$("email").value.trim(),
        password:$("password").value
      });
      if(error){say("loginStatus","Accesso non riuscito: "+error.message);return;}
      if(!data?.user){say("loginStatus","Accesso non completato: Supabase non ha restituito un utente.");return;}
      say("loginStatus","Credenziali verificate. Caricamento del profilo…");
      await enter();
    } catch(err) {
      console.error("Errore durante l'accesso:",err);
      say("loginStatus","Errore durante il caricamento: "+(err?.message||String(err))+". Riprova aggiornando la pagina.");
    } finally {
      button.disabled=false;
      button.textContent="Accedi";
    }
  });

  $("passwordSetupForm")?.addEventListener("submit", async e => {
    e.preventDefault();
    const password = $("newAccountPassword").value;
    const confirmation = $("confirmAccountPassword").value;
    if (password.length < 8) {
      say("passwordSetupStatus", "La password deve contenere almeno 8 caratteri.");
      return;
    }
    if (password !== confirmation) {
      say("passwordSetupStatus", "Le due password non coincidono.");
      return;
    }
    const button = $("passwordSetupForm").querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = "Attivazione in corso…";
    say("passwordSetupStatus", "Salvataggio della password…");
    try {
      const {error} = await sb.auth.updateUser({password});
      if (error) {
        say("passwordSetupStatus", "Password non salvata: " + error.message);
        return;
      }
      history.replaceState(null, "", location.pathname + location.search);
      $("passwordSetupView").classList.add("hidden");
      $("passwordSetupForm").reset();
      await enter();
    } catch (err) {
      say("passwordSetupStatus", "Attivazione non riuscita: " + (err?.message || String(err)));
    } finally {
      button.disabled = false;
      button.textContent = "Conferma e attiva account";
    }
  });

  $("myProfileForm")?.addEventListener("submit",async e=>{
    e.preventDefault();
    const button=$("myProfileForm").querySelector("button[type=submit]");
    button.disabled=true;
    const {error}=await sb.rpc("update_my_profile_data",{p_nome:$("myProfileNome").value.trim(),p_cognome:$("myProfileCognome").value.trim(),p_cellulare:$("myProfileCellulare").value.trim()});
    button.disabled=false;
    if(error){say("myProfileStatus","Salvataggio non riuscito: "+error.message);return;}
    profile.nome=$("myProfileNome").value.trim(); profile.cognome=$("myProfileCognome").value.trim(); profile.cellulare=$("myProfileCellulare").value.trim();
    $("welcomeTitle").textContent="Ciao, "+profile.nome;
    say("myProfileStatus","Dati personali aggiornati.");
    if(isManager(profile.role)) await loadPersonnel();
  });

  $("logout").addEventListener("click",async()=>{
    if(channel)await sb.removeChannel(channel);
    await sb.auth.signOut();
    location.reload();
  });

  const applyTheme=theme=>{
    document.documentElement.dataset.theme=theme;
    const toggle=$("themeToggle");
    if(toggle){toggle.textContent=theme==="dark"?"Tema chiaro":"Tema scuro";toggle.setAttribute("aria-label",theme==="dark"?"Attiva tema chiaro":"Attiva tema scuro");}
  };
  let savedTheme="light";
  try{savedTheme=localStorage.getItem("comunicazioni-vvf-theme")==="dark"?"dark":"light";}catch{}
  applyTheme(savedTheme);
  $("themeToggle")?.addEventListener("click",()=>{
    const next=document.documentElement.dataset.theme==="dark"?"light":"dark";
    applyTheme(next);
    try{localStorage.setItem("comunicazioni-vvf-theme",next);}catch{}
  });

  $("resetPassword").addEventListener("click",async()=>{
    const email=$("email").value.trim();
    if(!email){say("loginStatus","Inserisci prima la tua e-mail.");return;}
    const {error}=await sb.auth.resetPasswordForEmail(email,{
      redirectTo:location.origin+location.pathname
    });
    say("loginStatus",error?error.message:"Se l'indirizzo è registrato, riceverai le istruzioni.");
  });

  document.querySelectorAll(".admin-subtab").forEach(b=>b.addEventListener("click",()=>{
    document.querySelectorAll(".admin-subtab").forEach(x=>x.classList.toggle("active",x===b));
    ["personnelSection","corpiSection","receiptsSection"].forEach(id=>
      $(id).classList.toggle("hidden",id!==b.dataset.adminTab)
    );
  }));

  document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>{
    document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));
    ["messages","official","files","admin"].forEach(x=>
      $(`${x}Pane`).classList.toggle("hidden",x!==b.dataset.tab)
    );
  }));

  async function loadConversations(){
    const me=(await sb.auth.getUser()).data.user.id;
    const {data,error}=await sb.from("conversation_members")
      .select("conversation_id,archived_at,category,last_read_at,conversations(id,title,kind,description,updated_at,archived_at)")
      .eq("user_id",me);
    const el=$("conversationList");
    if(error){el.textContent=error.message;return;}
    el.innerHTML="";
    const rows=(data||[]).filter(x=>!!x.archived_at===showArchivedChats)
      .sort((a,b)=>{
        const rank={favorite:0,normal:1,silent:2};
        const categoryOrder=(rank[a.category]??1)-(rank[b.category]??1);
        return categoryOrder || new Date(b.conversations?.updated_at||0)-new Date(a.conversations?.updated_at||0);
      });
    const unreadCounts=await Promise.all(rows.map(async x=>{
      const {count,error:countError}=await sb.from("messages").select("id",{count:"exact",head:true})
        .eq("conversation_id",x.conversation_id)
        .neq("sender_id",me)
        .gt("created_at",x.last_read_at||"1970-01-01T00:00:00.000Z");
      return [x.conversation_id,countError?0:(count||0)];
    }));
    const unreadByChat=new Map(unreadCounts);
    const conversationIds=rows.map(x=>x.conversation_id);
    const latestByChat=new Map();
    if(conversationIds.length){
      const {data:recentMessages,error:recentError}=await sb.from("messages")
        .select("conversation_id,body,created_at,attachment_name")
        .in("conversation_id",conversationIds)
        .order("created_at",{ascending:false});
      if(recentError)console.warn("Anteprime conversazioni non disponibili:",recentError.message);
      (recentMessages||[]).forEach(message=>{
        if(!latestByChat.has(message.conversation_id))latestByChat.set(message.conversation_id,message);
      });
    }
    const toggle=document.createElement("button");
    toggle.className="secondary";
    toggle.textContent=showArchivedChats?"← Chat attive":"Archiviate";
    toggle.addEventListener("click",()=>{showArchivedChats=!showArchivedChats;loadConversations();});
    el.append(toggle);
    rows.forEach(x=>{
      const c=x.conversations;if(!c)return;
      const row=document.createElement("div");row.className="list-item";row.dataset.search=String(c.title||"").toLocaleLowerCase("it");
      const open=document.createElement("button");open.className="text-button";
      const lastMessage=latestByChat.get(c.id);
      const preview=lastMessage?(lastMessage.body||lastMessage.attachment_name||"Allegato"):"Nessun messaggio";
      const previewTime=lastMessage?new Date(lastMessage.created_at).toLocaleTimeString("it-IT",{hour:"2-digit",minute:"2-digit"}):"";
      open.innerHTML=`<strong>${esc(c.title||"Conversazione")}</strong><small>${esc(c.kind==="group"?"Gruppo":"Chat privata")} · ${esc(preview.slice(0,58))} ${esc(previewTime)}${x.archived_at?" · ARCHIVIATA":""}</small>`;
      open.addEventListener("click",()=>openChat(c));
      const archive=document.createElement("button");archive.className="secondary";
      archive.textContent=x.archived_at?"Ripristina":"Archivia";
      archive.addEventListener("click",async()=>{
        const {error}=await sb.rpc("set_my_conversation_archived",{p_conversation_id:c.id,p_archived:!x.archived_at});
        if(error){alert("Operazione non riuscita: "+error.message);return;}
        await loadConversations();
      });
      const del=document.createElement("button");del.className="danger";del.textContent="Cancella";
      del.addEventListener("click",async()=>{
        if(!confirm("Rimuovere questa chat dal tuo elenco? I messaggi non verranno cancellati agli altri partecipanti."))return;
        const {error}=await sb.rpc("delete_my_conversation",{p_conversation_id:c.id});
        if(error){alert("Cancellazione non riuscita: "+error.message);return;}
        await loadConversations();
      });
      const unread=unreadByChat.get(c.id)||0;
      if(unread>0){
        const badge=document.createElement("span");
        badge.className="unread-badge";
        badge.textContent=unread>99?"99+":String(unread);
        badge.setAttribute("aria-label",unread+" messaggi non letti");
        row.append(badge);
      }
      const category=document.createElement("select");
      category.className="chat-category";
      category.setAttribute("aria-label","Categoria conversazione");
      [["favorite","Preferite"],["normal","Normali"],["silent","Silenziose"]].forEach(([value,label])=>{
        const option=document.createElement("option");option.value=value;option.textContent=label;category.append(option);
      });
      category.value=x.category||"normal";
      category.addEventListener("change",async()=>{
        category.disabled=true;
        const {error}=await sb.from("conversation_members").update({category:category.value})
          .eq("conversation_id",c.id).eq("user_id",me);
        category.disabled=false;
        if(error){alert("Non è stato possibile aggiornare la categoria: "+error.message);category.value=x.category||"normal";return;}
        await loadConversations();
      });
      row.append(open,category);
      row.append(archive,del);
      el.append(row);
    });
    if(!rows.length){const p=document.createElement("p");p.className="muted";p.textContent=showArchivedChats?"Nessuna chat archiviata.":"Nessuna conversazione disponibile.";el.append(p);}
  }

  $("conversationSearch")?.addEventListener("input",e=>{ const q=e.target.value.trim().toLocaleLowerCase("it"); document.querySelectorAll("#conversationList .list-item").forEach(row=>{row.classList.toggle("hidden",!row.dataset.search?.includes(q));}); });

  async function markConversationRead(c){
    if(!c||!profile)return;
    const me=(await sb.auth.getUser()).data.user.id;
    const {error}=await sb.from("conversation_members")
      .update({last_read_at:new Date().toISOString()})
      .eq("conversation_id",c.id).eq("user_id",me);
    if(error)console.warn("Aggiornamento lettura chat non riuscito:",error.message);
  }

  async function loadGroupManagement(){
    const panel=$("groupManagement");
    const controls=$("groupAdminControls");
    if(!panel||!controls||!activeConversation)return;
    const isGroup=activeConversation.kind==="group";
    panel.classList.toggle("hidden",!isGroup);
    if(!isGroup)return;
    const status=$("groupManageStatus");
    const {data:conversation,error:conversationError}=await sb.from("conversations")
      .select("id,created_by,only_admins_can_send").eq("id",activeConversation.id).single();
    if(conversationError){say("groupManageStatus","Impossibile caricare i permessi: "+conversationError.message);return;}
    const me=(await sb.auth.getUser()).data.user.id;
    const {data:members,error:membersError}=await sb.from("conversation_members")
      .select("user_id,member_role,profiles(nome,cognome,display_name,role)")
      .eq("conversation_id",activeConversation.id).order("joined_at");
    if(membersError){say("groupManageStatus","Impossibile caricare i partecipanti: "+membersError.message);return;}
    const mine=(members||[]).find(x=>x.user_id===me);
    const canManage=conversation.created_by===me||mine?.member_role==="admin"||isManager(profile?.role);
    controls.classList.toggle("hidden",!canManage);
    const list=$("groupMemberList");
    list.innerHTML="";
    (members||[]).forEach(member=>{
      const person=member.profiles||{};
      const name=[person.nome,person.cognome].filter(Boolean).join(" ")||person.display_name||"Utente";
      const row=document.createElement("div");row.className="group-member-row";
      const label=document.createElement("span");
      label.textContent=name+(member.member_role==="admin"?" · Amministratore":"")+(member.user_id===me?" · Tu":"");
      row.append(label);
      if(canManage&&member.user_id!==conversation.created_by){
        const roleButton=document.createElement("button");
        roleButton.type="button";roleButton.className="message-action";
        roleButton.textContent=member.member_role==="admin"?"Rimuovi admin":"Nomina admin";
        roleButton.addEventListener("click",async()=>{
          roleButton.disabled=true;
          const {error}=await sb.rpc("manage_group_member",{p_conversation_id:activeConversation.id,p_action:"role",p_target_user_id:member.user_id,p_member_role:member.member_role==="admin"?"member":"admin"});
          roleButton.disabled=false;
          if(error){say("groupManageStatus","Modifica ruolo non riuscita: "+error.message);return;}
          say("groupManageStatus","Ruolo aggiornato.");
          await loadGroupManagement();
        });
        row.append(roleButton);
        const remove=document.createElement("button");
        remove.type="button";remove.className="message-action danger";remove.textContent="Rimuovi";
        remove.addEventListener("click",async()=>{
          if(!confirm("Rimuovere "+name+" dal gruppo? La cronologia resta disponibile agli altri partecipanti."))return;
          remove.disabled=true;
          const {error}=await sb.rpc("manage_group_member",{p_conversation_id:activeConversation.id,p_action:"remove",p_target_user_id:member.user_id,p_member_role:"member"});
          remove.disabled=false;
          if(error){say("groupManageStatus","Rimozione non riuscita: "+error.message);return;}
          say("groupManageStatus","Partecipante rimosso.");
          await loadGroupManagement();
        });
        row.append(remove);
      }
      list.append(row);
    });
    if(!list.children.length)list.textContent="Nessun partecipante.";
    const addSelect=$("groupAddPerson");
    if(canManage){
      const existing=new Set((members||[]).map(x=>x.user_id));
      const {data:people,error:peopleError}=await sb.from("profiles")
        .select("id,nome,cognome,display_name")
        .eq("is_active",true).is("account_deleted_at",null).order("cognome");
      addSelect.innerHTML="";
      if(peopleError){say("groupManageStatus","Elenco personale non disponibile: "+peopleError.message);}
      else{
        (people||[]).filter(x=>!existing.has(x.id)).forEach(person=>{
          const option=document.createElement("option");option.value=person.id;
          option.textContent=[person.nome,person.cognome].filter(Boolean).join(" ")||person.display_name||"Utente";
          addSelect.append(option);
        });
      }
      if(!addSelect.options.length)addSelect.innerHTML='<option value="">Nessun altro utente disponibile</option>';
    }
    const adminsOnly=$("groupAdminsOnly");
    adminsOnly.checked=!!conversation.only_admins_can_send;
    adminsOnly.onchange=async()=>{
      adminsOnly.disabled=true;
      const {error}=await sb.rpc("set_group_posting_mode",{p_conversation_id:activeConversation.id,p_admins_only:adminsOnly.checked});
      adminsOnly.disabled=false;
      if(error){adminsOnly.checked=!adminsOnly.checked;say("groupManageStatus","Permessi non aggiornati: "+error.message);return;}
      say("groupManageStatus","Permessi di scrittura aggiornati.");
    };
    adminsOnly.disabled=!canManage;
    $("groupAddButton").onclick=async()=>{
      const targetId=addSelect.value;
      if(!targetId){say("groupManageStatus","Seleziona un partecipante.");return;}
      $("groupAddButton").disabled=true;
      const {error}=await sb.rpc("manage_group_member",{p_conversation_id:activeConversation.id,p_action:"add",p_target_user_id:targetId,p_member_role:"member"});
      $("groupAddButton").disabled=false;
      if(error){say("groupManageStatus","Aggiunta non riuscita: "+error.message);return;}
      say("groupManageStatus","Partecipante aggiunto.");
      await loadGroupManagement();
      await loadConversations();
    };
  }

  async function openChat(c){
    activeConversation=c;
    $("sendMessage").classList.toggle("hidden",!!c.archived_at);
    $("chatPanel").classList.remove("hidden");
    $("messengerLayout")?.classList.toggle("mobile-chat-open",window.matchMedia("(max-width: 760px)").matches);
    $("chatTitle").textContent=c.title||"Conversazione";
    if($("chatSubtitle"))$("chatSubtitle").textContent=c.description||"Messaggistica riservata VVF";
    await loadGroupManagement();
    await markConversationRead(c);
    await loadPinnedMessage();
    await loadMessages();
    await loadConversations();

    if(channel)await sb.removeChannel(channel);

    const myUserId=(await sb.auth.getUser()).data.user.id;
    const presenceLabel=$("chatPresence");
    const typingLabel=$("typingIndicator");
    channel=sb.channel("chat-"+c.id,{config:{private:true,presence:{key:myUserId}}})
      .on("postgres_changes",{
        event:"INSERT",
        schema:"public",
        table:"messages",
        filter:`conversation_id=eq.${c.id}`
      },async()=>{await loadMessages();await markConversationRead(c);await loadConversations();})
      .on("postgres_changes",{
        event:"*",
        schema:"public",
        table:"message_reactions",
        filter:`conversation_id=eq.${c.id}`
      },async()=>{await loadMessages();})
      .on("presence",{event:"sync"},()=>{
        const state=channel.presenceState();
        const online=Object.keys(state).filter(key=>key!==myUserId).length;
        if(presenceLabel)presenceLabel.textContent=online?online+" partecipante/i online":"Nessun altro online";
      })
      .on("broadcast",{event:"typing"},({payload})=>{
        if(!payload||payload.user_id===myUserId)return;
        if(typingLabel)typingLabel.textContent=(payload.name||"Un partecipante")+" sta scrivendo…";
        clearTimeout(window.__chatTypingTimer);
        window.__chatTypingTimer=setTimeout(()=>{if(typingLabel)typingLabel.textContent="";},2400);
      })
      .on("broadcast",{event:"voice_recording"},({payload})=>{
        if(!payload||payload.user_id===myUserId)return;
        const indicator=$("voiceRecordingIndicator");
        if(!indicator)return;
        if(payload.recording){
          indicator.textContent=(payload.name||"Un partecipante")+" sta registrando un vocale…";
          indicator.classList.remove("hidden");
          clearTimeout(window.__chatVoiceTimer);
          window.__chatVoiceTimer=setTimeout(()=>indicator.classList.add("hidden"),60000);
        }else{
          indicator.classList.add("hidden");
          clearTimeout(window.__chatVoiceTimer);
        }
      })
      .subscribe(async status=>{
        if(status==="SUBSCRIBED"){
          await channel.track({user_id:myUserId,name:profile.nome||profile.display_name||"Utente",online_at:new Date().toISOString()});
          if(presenceLabel)presenceLabel.textContent="Connesso";
        }
      });

  }

  $("backChats").addEventListener("click",async()=>{
    $("chatPanel").classList.add("hidden");
    $("messengerLayout")?.classList.remove("mobile-chat-open");
    if(channel){
      await sb.removeChannel(channel);
      channel=null;
    }
  });

  async function loadPinnedMessage(){
    if(!activeConversation)return;
    const {data:pin,error}=await sb.from("conversation_pins")
      .select("message_id,pinned_by,created_at")
      .eq("conversation_id",activeConversation.id).maybeSingle();
    const banner=$("pinnedMessage");
    if(error){banner.classList.add("hidden");pinnedMessageId=null;return;}
    if(!pin){banner.classList.add("hidden");pinnedMessageId=null;return;}
    const {data:message}=await sb.from("messages").select("id,body").eq("id",pin.message_id).eq("conversation_id",activeConversation.id).maybeSingle();
    if(!message){banner.classList.add("hidden");pinnedMessageId=null;return;}
    pinnedMessageId=pin.message_id;
    $("pinnedMessageText").textContent=message.body;
    banner.classList.remove("hidden");
  }

  async function loadMessages(){
    if(!activeConversation)return;
    const {data,error}=await sb.from("messages")
      .select("id,body,reply_to_id,created_at,sender_id,sender_name_snapshot,attachment_path,attachment_name,attachment_mime,attachment_size,is_forwarded,profiles(display_name,role,nome,cognome)")
      .eq("conversation_id",activeConversation.id)
      .order("created_at");
    const el=$("messageList");
    if(error){el.textContent=error.message;return;}
    const me=(await sb.auth.getUser()).data.user.id;
    const [{data:reactions,error:reactionError},{data:savedRows,error:savedError}]=await Promise.all([
      sb.from("message_reactions").select("id,message_id,user_id,emoji").eq("conversation_id",activeConversation.id),
      sb.from("saved_messages").select("message_id").eq("user_id",me).eq("conversation_id",activeConversation.id)
    ]);
    if(reactionError) console.warn("Reazioni non disponibili:",reactionError.message);
    if(savedError)console.warn("Messaggi salvati non disponibili:",savedError.message);
    savedMessageIds=new Set((savedRows||[]).map(x=>x.message_id));
    const byId=new Map((data||[]).map(m=>[m.id,m]));
    const reactionGroups=new Map();
    (reactions||[]).forEach(r=>{
      if(!reactionGroups.has(r.message_id))reactionGroups.set(r.message_id,[]);
      reactionGroups.get(r.message_id).push(r);
    });
    const emojiSet=["👍","❤️","😂","😮","🙏","🔥"];
    el.innerHTML=(data||[]).map(m=>{
      const sender=m.profiles||{};
      const senderRole=sender.role||contactRoles.get(m.sender_id);
      const senderName=senderRole==="ispettore"?"Ispettore":senderRole==="vice_ispettore"?"Vice Ispettore":(contactNames.get(m.sender_id)||[sender.nome,sender.cognome].filter(Boolean).join(" ")||sender.display_name||m.sender_name_snapshot||(m.sender_id===me?[profile.nome,profile.cognome].filter(Boolean).join(" ")||profile.display_name:"Utente"));
      const parent=m.reply_to_id?byId.get(m.reply_to_id):null;
      const quote=parent?'<div class="reply-quote">'+esc(parent.body.slice(0,180))+'</div>':"";
      const pinLabel=pinnedMessageId===m.id?"Rimuovi fissaggio":"Fissa in alto";
      const saveLabel=savedMessageIds.has(m.id)?"Rimuovi dai salvati":"Salva";
      const mine=(reactionGroups.get(m.id)||[]);
      const reactionsHtml=emojiSet.map(emoji=>{
        const matches=mine.filter(x=>x.emoji===emoji);
        return '<button type="button" class="reaction-chip '+(matches.some(x=>x.user_id===me)?"mine":"")+'" data-action="react" data-id="'+esc(m.id)+'" data-emoji="'+emoji+'" aria-pressed="'+matches.some(x=>x.user_id===me)+'">'+emoji+(matches.length?" "+matches.length:"")+'</button>';
      }).join("");
      const forwarded=m.is_forwarded?'<small class="forwarded-label">↪ Inoltrato</small>':"";
      const attachment=m.attachment_path?'<div class="message-attachment" data-attachment="'+esc(m.id)+'"><span>Caricamento allegato…</span></div>':"";
      const body=m.body?'<div class="bubble-body">'+esc(m.body)+'</div>':"";
      return '<div class="bubble '+(m.sender_id===me?"mine":"")+'" data-message-id="'+esc(m.id)+'">'+forwarded+quote+body+attachment+'<small>'+esc(senderName)+' · '+new Date(m.created_at).toLocaleString("it-IT")+'</small><div class="reaction-row">'+reactionsHtml+'</div><div class="message-actions"><button type="button" class="message-action" data-action="reply" data-id="'+esc(m.id)+'">Rispondi</button><button type="button" class="message-action" data-action="pin" data-id="'+esc(m.id)+'">'+pinLabel+'</button><button type="button" class="message-action" data-action="save" data-id="'+esc(m.id)+'">'+saveLabel+'</button><button type="button" class="message-action" data-action="forward" data-id="'+esc(m.id)+'">Inoltra</button></div></div>';
    }).join("");
    filterVisibleMessages();
    for(const m of data||[]){
      if(!m.attachment_path)continue;
      const target=el.querySelector('[data-attachment="'+CSS.escape(m.id)+'"]');
      if(!target)continue;
      const {data:link,error:linkError}=await sb.storage.from("chat-allegati").createSignedUrl(m.attachment_path,3600);
      if(linkError||!link?.signedUrl){target.textContent="Allegato non disponibile";continue;}
      const url=esc(link.signedUrl);
      if(m.attachment_mime?.startsWith("image/"))target.innerHTML='<a href="'+url+'" target="_blank" rel="noopener"><img class="chat-image" src="'+url+'" alt="'+esc(m.attachment_name||"Immagine allegata")+'"></a>';
      else if(m.attachment_mime?.startsWith("audio/")){
        target.innerHTML='<div class="audio-player"><audio controls preload="metadata" src="'+url+'"></audio><select class="audio-speed" aria-label="Velocità audio"><option value="1">1×</option><option value="1.5">1,5×</option><option value="2">2×</option></select></div>';
        const audio=target.querySelector("audio");
        target.querySelector(".audio-speed").addEventListener("change",event=>{audio.playbackRate=Number(event.target.value);});
      }
      else target.innerHTML='<a class="chat-file-link" href="'+url+'" target="_blank" rel="noopener">📄 '+esc(m.attachment_name||"Apri documento")+'</a>';
    }
    el.querySelectorAll("[data-action='reply']").forEach(button=>button.addEventListener("click",()=>{
      const message=byId.get(button.dataset.id);if(!message)return;
      selectedReply=message;
      $("replyPreviewText").textContent=message.body.slice(0,180)||message.attachment_name||"Allegato";
      $("replyPreview").classList.remove("hidden");
      $("messageText").focus();
    }));
    el.querySelectorAll("[data-action='react']").forEach(button=>button.addEventListener("click",async()=>{
      button.disabled=true;
      const emoji=button.dataset.emoji;
      const existing=(reactionGroups.get(button.dataset.id)||[]).find(x=>x.user_id===me&&x.emoji===emoji);
      const result=existing
        ?await sb.from("message_reactions").delete().eq("id",existing.id)
        :await sb.from("message_reactions").insert({message_id:button.dataset.id,conversation_id:activeConversation.id,user_id:me,emoji});
      button.disabled=false;
      if(result.error){alert("Reazione non salvata: "+result.error.message);return;}
      await loadMessages();
    }));
    el.querySelectorAll("[data-action='save']").forEach(button=>button.addEventListener("click",async()=>{
      button.disabled=true;
      const messageId=button.dataset.id;
      const exists=savedMessageIds.has(messageId);
      const result=exists
        ?await sb.from("saved_messages").delete().eq("user_id",me).eq("message_id",messageId)
        :await sb.from("saved_messages").insert({user_id:me,message_id:messageId,conversation_id:activeConversation.id});
      button.disabled=false;
      if(result.error){alert("Modifica dei salvati non riuscita: "+result.error.message);return;}
      if(exists)savedMessageIds.delete(messageId);else savedMessageIds.add(messageId);
      button.textContent=exists?"Salva":"Rimuovi dai salvati";
      filterVisibleMessages();
    }));
    el.querySelectorAll("[data-action='forward']").forEach(button=>button.addEventListener("click",async()=>{
      const message=byId.get(button.dataset.id);if(!message)return;
      const bubble=button.closest(".bubble");
      const oldBox=bubble.querySelector(".forward-box");
      if(oldBox){oldBox.remove();return;}
      const box=document.createElement("div");box.className="forward-box";
      const select=document.createElement("select");select.setAttribute("aria-label","Destinazione inoltro");
      select.innerHTML='<option value="">Caricamento conversazioni…</option>';
      const send=document.createElement("button");send.type="button";send.className="message-action";send.textContent="Conferma inoltro";
      const cancel=document.createElement("button");cancel.type="button";cancel.className="message-action";cancel.textContent="Annulla";
      box.append(select,send,cancel);bubble.append(box);
      cancel.onclick=()=>box.remove();
      const {data:mine,error:mineError}=await sb.from("conversation_members")
        .select("conversation_id,conversations(id,title,kind)").eq("user_id",me);
      if(mineError){select.innerHTML='<option value="">Elenco non disponibile</option>';say("chatSendStatus","Impossibile caricare le destinazioni: "+mineError.message);return;}
      const destinations=(mine||[]).map(x=>x.conversations).filter(x=>x&&x.id!==activeConversation.id);
      select.innerHTML="";
      destinations.forEach(c=>{const option=document.createElement("option");option.value=c.id;option.textContent=(c.kind==="group"?"Gruppo · ":"Chat · ")+(c.title||"Conversazione");select.append(option);});
      if(!destinations.length){select.innerHTML='<option value="">Nessun altra conversazione disponibile</option>';send.disabled=true;return;}
      send.onclick=async()=>{
        const target=destinations.find(x=>x.id===select.value);if(!target)return;
        send.disabled=true;send.textContent="Invio…";
        let attachmentPath=null;
        if(message.attachment_path){
          const {data:file,error:downloadError}=await sb.storage.from("chat-allegati").download(message.attachment_path);
          if(downloadError||!file){send.disabled=false;send.textContent="Conferma inoltro";say("chatSendStatus","Download allegato non riuscito: "+(downloadError?.message||"file non disponibile"));return;}
          const safe=(message.attachment_name||"allegato").replace(/[^a-zA-Z0-9._-]/g,"_").slice(-100);
          attachmentPath=target.id+"/"+me+"/"+crypto.randomUUID()+"-"+safe;
          const {error:uploadError}=await sb.storage.from("chat-allegati").upload(attachmentPath,file,{upsert:false,contentType:message.attachment_mime||file.type});
          if(uploadError){send.disabled=false;send.textContent="Conferma inoltro";say("chatSendStatus","Copia allegato non riuscita: "+uploadError.message);return;}
        }
        const payload={conversation_id:target.id,body:message.body||"",sender_id:me,is_forwarded:true};
        if(attachmentPath){payload.attachment_path=attachmentPath;payload.attachment_name=message.attachment_name;payload.attachment_mime=message.attachment_mime;payload.attachment_size=message.attachment_size;}
        const {data:forwardedMessage,error:insertError}=await sb.from("messages").insert(payload).select("id").single();
        if(insertError){
          if(attachmentPath)await sb.storage.from("chat-allegati").remove([attachmentPath]);
          send.disabled=false;send.textContent="Conferma inoltro";say("chatSendStatus","Inoltro non riuscito: "+insertError.message);return;
        }
        if(forwardedMessage?.id)sb.functions.invoke("push-send",{body:{message_id:forwardedMessage.id}}).catch(error=>console.warn("Push non inviata:",error));
        box.remove();say("chatSendStatus","Messaggio inoltrato.");await loadConversations();
      };
    }));
    el.querySelectorAll("[data-action='pin']").forEach(button=>button.addEventListener("click",async()=>{
      const messageId=button.dataset.id;
      const userId=(await sb.auth.getUser()).data.user.id;
      if(pinnedMessageId===messageId){
        const {error}=await sb.from("conversation_pins").delete().eq("conversation_id",activeConversation.id);
        if(error){alert("Non è stato possibile rimuovere il messaggio fissato: "+error.message);return;}
      }else{
        const {error:removeError}=await sb.from("conversation_pins").delete().eq("conversation_id",activeConversation.id);
        if(removeError){alert("Non è stato possibile aggiornare il messaggio fissato: "+removeError.message);return;}
        const {error}=await sb.from("conversation_pins").insert({conversation_id:activeConversation.id,message_id:messageId,pinned_by:userId});
        if(error){alert("Non è stato possibile fissare il messaggio: "+error.message);return;}
      }
      await loadPinnedMessage();await loadMessages();
    }));
    el.scrollTop=el.scrollHeight;
  }

  let lastTypingBroadcast=0;
  $("messageText")?.addEventListener("input",()=>{
    if(!channel||!activeConversation)return;
    const now=Date.now();
    if(now-lastTypingBroadcast<1200)return;
    lastTypingBroadcast=now;
    const userId=profile?.id;
    channel.send({type:"broadcast",event:"typing",payload:{user_id:userId,name:profile?.nome||profile?.display_name||"Un partecipante"}});
  });

  $("clearReply").addEventListener("click",()=>{
    selectedReply=null;
    $("replyPreview").classList.add("hidden");
    $("replyPreviewText").textContent="";
  });

  $("pinnedMessage").addEventListener("click",()=>{
    if(!pinnedMessageId)return;
    const target=$("messageList").querySelector(`[data-message-id="${CSS.escape(pinnedMessageId)}"]`);
    target?.scrollIntoView({behavior:"smooth",block:"center"});
  });

  let selectedAttachments=[];
  let activeRecorder=null;
  let recorderStream=null;
  let discardRecording=false;
  let voiceRecordingTimer=null;
  let voiceRecordingStartedAt=0;
  let attachmentPreviewUrls=[];
  const broadcastVoiceRecording=recording=>{
    if(!channel||!activeConversation)return;
    channel.send({type:"broadcast",event:"voice_recording",payload:{
      user_id:profile?.id,name:profile?.nome||profile?.display_name||"Un partecipante",recording
    }});
  };
  const formatRecordingTime=seconds=>{
    const value=Math.max(0,Math.floor(seconds));
    return String(Math.floor(value/60)).padStart(2,"0")+":"+String(value%60).padStart(2,"0");
  };
  const attachmentInput=$("fileAttachment");
  const clearAttachmentPreview=()=>{
    attachmentPreviewUrls.forEach(url=>URL.revokeObjectURL(url));
    attachmentPreviewUrls=[];
    $("attachmentPreview").innerHTML="";
  };
  const showAttachmentPreview=()=>{
    const preview=$("attachmentPreview");
    clearAttachmentPreview();
    if(!selectedAttachments.length){preview.classList.add("hidden");return;}
    selectedAttachments.forEach((file,index)=>{
      const item=document.createElement("div");
      item.className="attachment-preview-item";
      const label=document.createElement("span");
      label.textContent=file.name+" ("+(file.size/1024/1024).toFixed(1)+" MB)";
      item.append(label);
      const remove=document.createElement("button");
      remove.type="button";remove.className="message-action";remove.textContent="Rimuovi";
      remove.addEventListener("click",()=>{
        selectedAttachments.splice(index,1);
        showAttachmentPreview();
        attachmentInput.value="";
      });
      item.append(remove);
      if(file.type.startsWith("image/")){
        const url=URL.createObjectURL(file);attachmentPreviewUrls.push(url);
        const img=document.createElement("img");img.className="chat-image attachment-local-preview";img.src=url;img.alt="Anteprima allegato";item.append(img);
      }else if(file.type.startsWith("audio/")){
        const url=URL.createObjectURL(file);attachmentPreviewUrls.push(url);
        const audio=document.createElement("audio");audio.controls=true;audio.src=url;item.append(audio);
      }
      preview.append(item);
    });
    preview.classList.remove("hidden");
  };
  $("attachFile")?.addEventListener("click",()=>attachmentInput?.click());
  attachmentInput?.addEventListener("change",()=>{
    const incoming=Array.from(attachmentInput.files||[]);
    if(!incoming.length)return;
    const allImages=incoming.every(file=>file.type.startsWith("image/"));
    if(incoming.length>1&&!allImages){say("chatSendStatus","Seleziona più foto insieme oppure un solo documento o vocale.");attachmentInput.value="";return;}
    if(incoming.length>10){say("chatSendStatus","Puoi inviare al massimo 10 foto per volta.");attachmentInput.value="";return;}
    if(incoming.some(file=>file.size>20*1024*1024)){say("chatSendStatus","Ogni file deve essere inferiore a 20 MB.");attachmentInput.value="";return;}
    selectedAttachments=incoming;
    showAttachmentPreview();
    say("chatSendStatus","");
  });
  const compressImage=async file=>{
    if(!file.type.startsWith("image/")||!window.createImageBitmap)return file;
    try{
      const bitmap=await createImageBitmap(file);
      const scale=Math.min(1,1920/Math.max(bitmap.width,bitmap.height));
      if(scale===1&&file.size<350*1024){bitmap.close?.();return file;}
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
      bitmap.close?.();
      const type=file.type==="image/png"?"image/png":"image/jpeg";
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,type,type==="image/jpeg"?0.82:undefined));
      if(!blob)return file;
      const extension=type==="image/png"?".png":".jpg";
      const name=file.name.replace(/\.[^.]+$/,"")+extension;
      return new File([blob],name,{type,lastModified:Date.now()});
    }catch(error){console.warn("Compressione immagine non disponibile:",error);return file;}
  };
  $("recordVoice")?.addEventListener("click",async()=>{
    const button=$("recordVoice");
    if(activeRecorder&&activeRecorder.state==="recording"){activeRecorder.stop();button.textContent="🎙";button.classList.remove("recording");$("cancelVoice").classList.add("hidden");return;}
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){say("chatSendStatus","Registrazione vocale non supportata da questo browser.");return;}
    try{
      recorderStream=await navigator.mediaDevices.getUserMedia({audio:true});
      const mime=["audio/webm;codecs=opus","audio/ogg;codecs=opus","audio/mp4"].find(type=>MediaRecorder.isTypeSupported(type));
      activeRecorder=new MediaRecorder(recorderStream,mime?{mimeType:mime}:{});
      const chunks=[];
      activeRecorder.ondataavailable=event=>{if(event.data?.size)chunks.push(event.data);};
      activeRecorder.onstop=()=>{
        const wasDiscarded=discardRecording;
        const type=activeRecorder.mimeType||"audio/webm";
        if(!wasDiscarded){
          const ext=type.includes("ogg")?"ogg":type.includes("mp4")?"m4a":"webm";
          selectedAttachments=[new File([new Blob(chunks,{type})],"messaggio-vocale."+ext,{type})];
          attachmentInput.value="";
          showAttachmentPreview();
        }else{
          selectedAttachments=[];
          $("attachmentPreview").classList.add("hidden");
          clearAttachmentPreview();
          say("chatSendStatus","Registrazione annullata.");
        }
        discardRecording=false;
        broadcastVoiceRecording(false);
        if(voiceRecordingTimer){clearInterval(voiceRecordingTimer);voiceRecordingTimer=null;}
        recorderStream?.getTracks().forEach(track=>track.stop());
        recorderStream=null;activeRecorder=null;
        $("cancelVoice").classList.add("hidden");
        $("recordVoice").textContent="🎙";$("recordVoice").classList.remove("recording");
        if(!wasDiscarded)say("chatSendStatus","Vocale pronto. Puoi ascoltarlo prima di inviarlo.");
      };
      activeRecorder.start();
      voiceRecordingStartedAt=Date.now();
      broadcastVoiceRecording(true);
      if(voiceRecordingTimer)clearInterval(voiceRecordingTimer);
      voiceRecordingTimer=setInterval(()=>{
        const elapsed=(Date.now()-voiceRecordingStartedAt)/1000;
        say("chatSendStatus","Registrazione vocale · "+formatRecordingTime(elapsed)+" · Premi ■ per terminare oppure × per annullare.");
      },500);
      button.textContent="■";button.classList.add("recording");
      $("cancelVoice").classList.remove("hidden");
      say("chatSendStatus","Registrazione vocale · 00:00 · Premi ■ per terminare oppure × per annullare.");
    }catch(err){say("chatSendStatus","Microfono non disponibile o permesso negato: "+(err?.message||"errore"));}
  });
  $("cancelVoice")?.addEventListener("click",()=>{
    if(!activeRecorder||activeRecorder.state!=="recording")return;
    discardRecording=true;
    activeRecorder.stop();
  });
  $("sendMessage").addEventListener("submit",async e=>{
    e.preventDefault();
    const body=$("messageText").value.trim();
    const files=[...selectedAttachments];
    if((!body&&!files.length)||!activeConversation)return;
    const submit=$("sendMessage").querySelector('button[type="submit"]');
    submit.disabled=true;
    say("chatSendStatus","Invio in corso…");
    const userId=(await sb.auth.getUser()).data.user.id;
    const allowed=["image/jpeg","image/png","application/pdf","audio/webm","audio/ogg","audio/mpeg","audio/mp4","audio/aac"];
    let sent=0;
    const total=Math.max(1,files.length);
    for(let index=0;index<files.length;index++){
      const file=await compressImage(files[index]);
      const mime=(file.type||"application/octet-stream").split(";")[0];
      if(file.size>20*1024*1024||!allowed.includes(mime)){
        submit.disabled=false;
        say("chatSendStatus","Formato non supportato o file superiore a 20 MB. Inviati "+sent+" di "+files.length+".");
        return;
      }
      const safe=file.name.replace(/[^a-zA-Z0-9._-]/g,"_").slice(-100);
      const attachmentPath=activeConversation.id+"/"+userId+"/"+crypto.randomUUID()+"-"+safe;
      const {error:uploadError}=await sb.storage.from("chat-allegati").upload(attachmentPath,file,{upsert:false,contentType:mime});
      if(uploadError){
        submit.disabled=false;
        say("chatSendStatus","Caricamento interrotto dopo "+sent+" di "+files.length+" allegati: "+uploadError.message);
        return;
      }
      const payload={conversation_id:activeConversation.id,body:index===0?body:"",sender_id:userId,
        attachment_path:attachmentPath,attachment_name:file.name,attachment_mime:mime,attachment_size:file.size};
      if(selectedReply)payload.reply_to_id=selectedReply.id;
      const {data:insertedMessage,error:insertError}=await sb.from("messages").insert(payload).select("id").single();
      if(insertError){
        await sb.storage.from("chat-allegati").remove([attachmentPath]);
        submit.disabled=false;
        say("chatSendStatus","Invio interrotto dopo "+sent+" di "+files.length+" allegati: "+insertError.message);
        return;
      }
      if(insertedMessage?.id)sb.functions.invoke("push-send",{body:{message_id:insertedMessage.id}}).catch(error=>console.warn("Push non inviata:",error));
      sent++;
    }
    if(!files.length){
      const payload={conversation_id:activeConversation.id,body,sender_id:userId};
      if(selectedReply)payload.reply_to_id=selectedReply.id;
      const {data:insertedMessage,error}=await sb.from("messages").insert(payload).select("id").single();
      if(error){submit.disabled=false;say("chatSendStatus","Invio non riuscito: "+error.message);return;}
      if(insertedMessage?.id)sb.functions.invoke("push-send",{body:{message_id:insertedMessage.id}}).catch(error=>console.warn("Push non inviata:",error));
    }
    $("messageText").value="";
    selectedAttachments=[];attachmentInput.value="";
    $("attachmentPreview").classList.add("hidden");clearAttachmentPreview();
    selectedReply=null;$("replyPreview").classList.add("hidden");$("replyPreviewText").textContent="";
    submit.disabled=false;say("chatSendStatus","");
    await loadMessages();await markConversationRead(activeConversation);await loadConversations();
  });

  $("messageSearch")?.addEventListener("input",()=>filterVisibleMessages());
  $("mediaOnlyToggle")?.addEventListener("change",()=>filterVisibleMessages());
  $("savedOnlyToggle")?.addEventListener("change",()=>filterVisibleMessages());
  function filterVisibleMessages(){
    const query=($("messageSearch")?.value||"").trim().toLocaleLowerCase("it");
    const mediaOnly=!!$("mediaOnlyToggle")?.checked;
    const savedOnly=!!$("savedOnlyToggle")?.checked;
    document.querySelectorAll("#messageList .bubble").forEach(bubble=>{
      const text=bubble.textContent.toLocaleLowerCase("it");
      const hasMedia=!!bubble.querySelector(".message-attachment");
      const saved=bubble.dataset.messageId&&savedMessageIds.has(bubble.dataset.messageId);
      bubble.classList.toggle("hidden",!!query&&!text.includes(query)||mediaOnly&&!hasMedia||savedOnly&&!saved);
    });
  }

  // NUOVE CHAT: privata tramite Corpo oppure gruppo generale con tutto il personale.
  async function loadDirectContacts(){
    const select=$("directPersonSelect");
    if(!select)return;
    const {data,error}=await sb.rpc("list_chat_contacts");
    select.innerHTML="";
    contactNames.clear();
    contactRoles.clear();
    if(error){
      select.innerHTML='<option value="">Elenco personale non disponibile</option>';
      say("directChatStatus","Impossibile caricare il personale: "+error.message);
      return;
    }
    const people=data||[];
    people.forEach(person=>{
      contactNames.set(person.user_id,person.display_name);
      contactRoles.set(person.user_id,person.role);
      const option=document.createElement("option");
      option.value=person.user_id;
      option.textContent=(person.display_name||"Utente")+
        (person.role==="ispettore"?" · Ispettore":person.role==="vice_ispettore"?" · Vice Ispettore": " · Comandante");
      select.append(option);
    });
    if(!people.length){
      select.innerHTML='<option value="">Nessun altro utente attivo</option>';
      say("directChatStatus","Non risultano altri account attivi. La chat privata sarà disponibile dopo l'attivazione di un altro utente.");
    }else{
      select.selectedIndex=0;
      say("directChatStatus","");
    }
  }

  $("startDirectChat")?.addEventListener("click",async()=>{
    const targetId=$("directPersonSelect")?.value;
    if(!targetId){say("directChatStatus","Seleziona un destinatario.");return;}
    const button=$("startDirectChat");
    button.disabled=true;
    say("directChatStatus","Apertura chat privata…");
    try{
      const {data:conversationId,error}=await sb.rpc("start_direct_conversation",{p_other_user_id:targetId});
      if(error)throw error;
      const {data:conversation,error:loadError}=await sb.from("conversations")
        .select("id,title,kind,description,updated_at,archived_at")
        .eq("id",conversationId).single();
      if(loadError)throw loadError;
      say("directChatStatus","");
      await loadConversations();
      await openChat(conversation);
    }catch(err){
      say("directChatStatus","Apertura non riuscita: "+(err?.message||String(err)));
    }finally{
      button.disabled=false;
    }
  });

  async function loadPrivateCorpi(){
    const select=$("privateCorpoSelect");
    if(!select)return;
    select.innerHTML='<option value="">Caricamento Corpi…</option>';
    const [corpi,maps,people]=await Promise.all([
      sb.from("corpi").select("id,nome").order("nome"),
      sb.from("profile_corpi").select("corpo_id,profile_id"),
      sb.from("profiles").select("id,nome,cognome,display_name,role,is_active,account_deleted_at").eq("is_active",true).is("account_deleted_at",null)
    ]);
    const err=corpi.error||maps.error||people.error;
    if(err){select.innerHTML='<option value="">Errore nel caricamento</option>';say("newChatStatus","Impossibile caricare i Corpi: "+err.message);return;}
    const me=(await sb.auth.getUser()).data.user.id;
    const profileById=new Map((people.data||[]).map(p=>[p.id,p]));
    const assigned=new Map((maps.data||[]).map(m=>[m.corpo_id,m.profile_id]));
    select.innerHTML='<option value="">Seleziona un Corpo…</option>';
    (corpi.data||[]).forEach(c=>{
      const commander=profileById.get(assigned.get(c.id));
      const option=document.createElement("option");
      option.value=c.id;
      option.textContent=c.nome+(commander?" · "+([commander.nome,commander.cognome].filter(Boolean).join(" ")||commander.display_name||"Comandante"):" · Nessun Comandante");
      option.disabled=!commander||commander.id===me;
      select.append(option);
    });
    if(!(corpi.data||[]).length)select.innerHTML='<option value="">Nessun Corpo registrato</option>';
  }

  async function loadGroupPeople(){
    const select=$("groupPeopleSelect");
    if(!select)return;
    const me=(await sb.auth.getUser()).data.user.id;
    const {data,error}=await sb.from("profiles")
      .select("id,nome,cognome,display_name,role")
      .eq("is_active",true).is("account_deleted_at",null).neq("id",me)
      .order("cognome");
    if(error){select.innerHTML='<option disabled>Errore nel caricamento del personale</option>';say("newChatStatus","Impossibile caricare i partecipanti: "+error.message);return;}
    select.innerHTML="";
    (data||[]).forEach(person=>{
      const option=document.createElement("option");
      option.value=person.id;
      option.textContent=[person.nome,person.cognome].filter(Boolean).join(" ")||person.display_name||"Utente";
      select.append(option);
    });
    if(!select.options.length)select.innerHTML='<option disabled>Nessun altro utente attivo</option>';
  }

  async function createConversation(title,kind,selectedPeople,description=""){
    const me=(await sb.auth.getUser()).data.user.id;
    const {data:mine,error:mineError}=await sb.from("conversation_members")
      .select("conversation_id,conversations(id,title,kind,updated_at,archived_at)")
      .eq("user_id",me);
    if(mineError){say("newChatStatus","Impossibile verificare le chat esistenti: "+mineError.message);return;}

    const candidates=(mine||[]).filter(x=>x.conversations?.kind===kind);
    let conv=null;

    if(kind==="direct"){
      const otherId=selectedPeople.find(p=>p.id!==me)?.id;
      if(!otherId){say("newChatStatus","Destinatario non valido.");return;}
      const ids=candidates.map(x=>x.conversation_id);
      if(ids.length){
        const {data:members,error}=await sb.from("conversation_members")
          .select("conversation_id,user_id").in("conversation_id",ids);
        if(error){say("newChatStatus","Impossibile verificare le chat private: "+error.message);return;}
        const byChat=new Map();
        (members||[]).forEach(m=>{if(!byChat.has(m.conversation_id))byChat.set(m.conversation_id,new Set());byChat.get(m.conversation_id).add(m.user_id);});
        const found=candidates.find(x=>{const set=byChat.get(x.conversation_id);return set?.size===2&&set.has(me)&&set.has(otherId);});
        if(found)conv=found.conversations;
      }
    }else if(kind==="group" && title==="Gruppo generale"){
      const found=candidates.find(x=>x.conversations?.title===title);
      if(found)conv=found.conversations;
    }

    if(!conv){
      const {data:created,error}=await sb.from("conversations")
        .insert({title,kind,created_by:me,description:description||null})
        .select("id,title,kind,description,updated_at,archived_at").single();
      if(error){say("newChatStatus","Creazione non riuscita: "+error.message);return;}
      conv=created;
      const {error:memberError}=await sb.from("conversation_members")
        .insert([{conversation_id:conv.id,user_id:me}]);
      if(memberError){say("newChatStatus","Impossibile aprire la conversazione: "+memberError.message);return;}
    }

    const {data:existing,error:existingError}=await sb.from("conversation_members")
      .select("user_id").eq("conversation_id",conv.id);
    if(existingError){say("newChatStatus","Impossibile caricare i partecipanti: "+existingError.message);return;}
    const present=new Set((existing||[]).map(x=>x.user_id));
    const missing=selectedPeople.filter(p=>p.id!==me&&!present.has(p.id))
      .map(p=>({conversation_id:conv.id,user_id:p.id}));
    if(missing.length){
      const {error}=await sb.from("conversation_members").insert(missing);
      if(error){say("newChatStatus","Chat trovata, ma aggiornamento partecipanti non riuscito: "+error.message);return;}
    }

    say("newChatStatus","");
    await loadConversations();
    await openChat(conv);
  }

  $("startPrivateChat")?.addEventListener("click",async()=>{
    if(!isManager(profile?.role)){alert("Solo Ispettore o Vice Ispettore può avviare conversazioni.");return;}
    const corpoId=$("privateCorpoSelect").value;
    if(!corpoId){say("newChatStatus","Seleziona prima un Corpo.");return;}
    const [{data:map,error:mapError},{data:people,error:peopleError},{data:corpi,errorCorpi}]=await Promise.all([
      sb.from("profile_corpi").select("profile_id").eq("corpo_id",corpoId).maybeSingle(),
      sb.from("profiles").select("id,nome,cognome,display_name,role").eq("is_active",true).is("account_deleted_at",null),
      sb.from("corpi").select("id,nome").eq("id",corpoId).single()
    ]);
    const err=mapError||peopleError||errorCorpi;
    if(err){say("newChatStatus","Errore: "+err.message);return;}
    if(!map){say("newChatStatus","Questo Corpo non ha un Comandante assegnato.");return;}
    const me=(await sb.auth.getUser()).data.user.id;
    const target=(people||[]).find(p=>p.id===map.profile_id&&p.id!==me);
    if(!target){say("newChatStatus","Il Comandante del Corpo non ha un account attivo.");return;}
    const nome=[target.nome,target.cognome].filter(Boolean).join(" ")||target.display_name||"Comandante";
    await createConversation(corpi.nome+" · "+nome,"direct",[target]);
  });

  $("createGroupForm")?.addEventListener("submit",async e=>{
    e.preventDefault();
    if(!isManager(profile?.role)){say("newChatStatus","Non hai i permessi per creare gruppi.");return;}
    const title=$("groupName").value.trim();
    const description=$("groupDescription").value.trim();
    const selectedPeople=Array.from($("groupPeopleSelect").selectedOptions).map(option=>({id:option.value}));
    if(!title){say("newChatStatus","Inserisci il nome del gruppo.");return;}
    if(!selectedPeople.length){say("newChatStatus","Seleziona almeno un partecipante.");return;}
    const button=$("createGroupForm").querySelector('button[type="submit"]');
    button.disabled=true;
    await createConversation(title,"group",selectedPeople,description);
    button.disabled=false;
    if(!$("newChatStatus").textContent){$("createGroupForm").reset();}
  });

  $("createAllGroup")?.addEventListener("click",async()=>{
    if(!isManager(profile?.role)){alert("Solo Ispettore o Vice Ispettore può avviare conversazioni.");return;}
    if(!confirm("Creare il gruppo generale includendo TUTTI gli account attivi, senza distinzione di Corpo o ruolo?"))return;
    const me=(await sb.auth.getUser()).data.user.id;
    const {data:people,error}=await sb.from("profiles")
      .select("id,nome,cognome,display_name")
      .eq("is_active",true).is("account_deleted_at",null).neq("id",me);
    if(error){say("newChatStatus","Impossibile caricare il personale: "+error.message);return;}
    if(!people?.length){say("newChatStatus","Non ci sono altri utenti attivi da inserire.");return;}
    await createConversation("Gruppo generale","group",people);
  });

  async function loadOfficial(){
    const {data,error}=await sb.from("official_notices")
      .select("id,title,body,created_at")
      .order("created_at",{ascending:false});

    const el=$("officialList");
    if(error){el.textContent=error.message;return;}
    const me=(await sb.auth.getUser()).data.user.id;
    const {data:receipts,error:receiptError}=await sb.from("notice_reads")
      .select("notice_id,user_id,read_at");
    if(receiptError){el.textContent="Impossibile caricare le conferme di lettura: "+receiptError.message;return;}
    const mine=new Set((receipts||[]).filter(r=>r.user_id===me).map(r=>r.notice_id));
    el.innerHTML="";
    (data||[]).forEach(n=>{
      const article=document.createElement("article");
      article.className="list-item";
      const content=document.createElement("div");
      const title=document.createElement("strong");
      title.textContent=n.title;
      const body=document.createElement("p");
      body.textContent=n.body;
      const meta=document.createElement("small");
      meta.textContent=new Date(n.created_at).toLocaleString("it-IT")+" · Ispettore";
      content.append(title,body,meta);
      article.append(content);
      if(isManager(profile.role)){
        const count=(receipts||[]).filter(r=>r.notice_id===n.id).length;
        const badge=document.createElement("small");
        badge.textContent="Conferme di lettura: "+count;
        article.append(badge);
      }else{
        const button=document.createElement("button");
        button.className="secondary";
        button.textContent=mine.has(n.id)?"Lettura confermata":"Conferma lettura";
        button.disabled=mine.has(n.id);
        button.addEventListener("click",async()=>{
          button.disabled=true;
          const {error}=await sb.from("notice_reads").insert({notice_id:n.id,user_id:me});
          if(error){button.disabled=false;alert("Conferma non registrata: "+error.message);return;}
          button.textContent="Lettura confermata";
        });
        article.append(button);
      }
      el.append(article);
    });
    if(!el.children.length)el.innerHTML='<p class="muted">Nessuna comunicazione pubblicata.</p>';
  }

  $("officialForm").addEventListener("submit",async e=>{
    e.preventDefault();

    const {data:notice,error}=await sb.from("official_notices").insert({
      title:$("officialTitle").value.trim(),
      body:$("officialBody").value.trim()
    }).select("id").single();

    if(error){alert(error.message);return;}
    if(notice?.id)sb.functions.invoke("push-send",{body:{official_notice_id:notice.id}}).catch(error=>console.warn("Push comunicazione non inviata:",error));

    $("officialTitle").value="";
    $("officialBody").value="";
    await loadOfficial();
  });

  async function loadFiles(){
    const el=$("fileList");
    el.textContent="Caricamento documenti…";
    const bucket=sb.storage.from("documenti");
    const {data:root,error}=await bucket.list("",{limit:200,sortBy:{column:"name",order:"asc"}});
    if(error){el.textContent="Impossibile caricare i documenti: "+error.message;return;}

    // I caricamenti vengono salvati in cartelle con l'ID dell'utente.
    // La lista alla radice contiene quindi cartelle, non i file stessi.
    const paths=[];
    for(const item of root||[]){
      if(item.id){
        paths.push(item.name);
        continue;
      }
      const {data:children,error:childError}=await bucket.list(item.name,{
        limit:200,sortBy:{column:"created_at",order:"desc"}
      });
      if(childError){
        console.warn("Cartella documenti non leggibile:",item.name,childError.message);
        continue;
      }
      for(const child of children||[]){
        if(child.id) paths.push(item.name+"/"+child.name);
      }
    }

    el.innerHTML="";
    for(const path of paths){
      const {data:link,error:linkError}=await bucket.createSignedUrl(path,300);
      if(linkError||!link?.signedUrl) continue;
      const a=document.createElement("a");
      a.className="list-item";
      a.href=link.signedUrl;
      a.target="_blank";
      a.rel="noopener";
      a.textContent=path.split("/").pop();
      el.append(a);
    }
    if(!el.children.length)
      el.innerHTML='<p class="muted">Nessun documento disponibile.</p>';
  }

  $("uploadForm").addEventListener("submit",async e=>{
    e.preventDefault();

    const f=$("fileInput").files[0];
    if(!f)return;

    const safe=f.name.replace(/[^a-zA-Z0-9._-]/g,"_");
    const path=`${(await sb.auth.getUser()).data.user.id}/${Date.now()}-${safe}`;

    const {error}=await sb.storage.from("documenti").upload(path,f,{upsert:false,contentType:f.type|| (f.name.toLowerCase().endsWith(".mp3")?"audio/mpeg":undefined)});

    if(error){alert(error.message);return;}

    $("fileInput").value="";
    await loadFiles();
  });



  async function loadAdminPanel(){
    await Promise.allSettled([loadPersonnel(),loadCorpi(),loadReceipts(),loadAdminStats()]);
  }

  async function loadAdminStats(){
    const results=await Promise.all([
      sb.from("profiles").select("is_active"),
      sb.from("corpi").select("id"),
      sb.from("official_notices").select("id")
    ]);
    if(results.some(x=>x.error)) return;
    const people=results[0].data||[];
    $("statActive").textContent=people.filter(x=>x.is_active).length;
    $("statInactive").textContent=people.filter(x=>!x.is_active).length;
    $("statCorpi").textContent=(results[1].data||[]).length;
    $("statNotices").textContent=(results[2].data||[]).length;
  }

  async function loadCorpi(){
    const el=$("corpiList");
    const [corpi,maps,people]=await Promise.all([
      sb.from("corpi").select("id,nome").order("nome"),
      sb.from("profile_corpi").select("corpo_id,profile_id"),
      sb.from("profiles").select("id,nome,cognome,display_name,is_active,role").eq("role","comandante").eq("is_active",true).order("display_name")
    ]);
    const err=corpi.error||maps.error||people.error;
    if(err){el.textContent="Errore: "+err.message;return;}
    const names=new Map((people.data||[]).map(p=>[p.id,[p.nome,p.cognome].filter(Boolean).join(" ")||p.display_name]));
    const allProfiles=await sb.from("profiles").select("id,nome,cognome,display_name,role,is_active");
    if(allProfiles.error){el.textContent=allProfiles.error.message;return;}
    const profileMap=new Map((allProfiles.data||[]).map(p=>[p.id,p]));
    const assignedByCorpo=new Map((maps.data||[]).map(m=>[m.corpo_id,m.profile_id]));
    const assignedProfiles=new Set((maps.data||[]).map(m=>m.profile_id));
    el.innerHTML="";
    (corpi.data||[]).forEach(c=>{
      const row=document.createElement("article");row.className="corpo-card";
      const title=document.createElement("strong");title.textContent=c.nome;row.append(title);
      const currentId=assignedByCorpo.get(c.id)||"";
      const current=profileMap.get(currentId);
      const detail=document.createElement("p");detail.textContent="Comandante: "+(current?([current.nome,current.cognome].filter(Boolean).join(" ")||current.display_name):"Nessuno assegnato");
      row.append(detail);
      const select=document.createElement("select");select.className="corpo-select";
      select.innerHTML='<option value="">Nessun Comandante</option>';
      (allProfiles.data||[]).filter(p=>p.role==="comandante"&&p.is_active&&(!assignedProfiles.has(p.id)||p.id===currentId)).forEach(p=>{
        const option=document.createElement("option");option.value=p.id;option.textContent=[p.nome,p.cognome].filter(Boolean).join(" ")||p.display_name;option.selected=p.id===currentId;select.append(option);
      });
      const actions=document.createElement("div");actions.className="row-actions";
      const save=document.createElement("button");save.className="primary";save.textContent="Salva assegnazione";
      save.onclick=async()=>{
        const next=select.value||null;
        if(next===currentId)return;
        if(!confirm(next?"Confermi l’assegnazione del Comandante a "+c.nome+"?":"Rimuovere il Comandante da "+c.nome+"?"))return;
        const {error}=await sb.rpc("assign_commander_to_corpo",{p_corpo_id:c.id,p_profile_id:next});
        if(error){alert("Assegnazione non riuscita: "+error.message);return;}
        await loadCorpi();await loadPersonnel();await loadConversations();
      };
      const edit=document.createElement("button");edit.className="secondary";edit.textContent="Rinomina";
      edit.onclick=async()=>{const nome=prompt("Nuovo nome del Corpo:",c.nome);if(!nome||!nome.trim()||nome.trim()===c.nome)return;const {error}=await sb.from("corpi").update({nome:nome.trim()}).eq("id",c.id);if(error){alert(error.message);return;}await loadCorpi();await loadAdminStats();};
      const del=document.createElement("button");del.className="secondary";del.textContent="Elimina";
      del.onclick=async()=>{if(currentId){alert("Rimuovi prima il Comandante assegnato.");return;}if(!confirm("Eliminare "+c.nome+"?"))return;const {error}=await sb.from("corpi").delete().eq("id",c.id);if(error){alert(error.message);return;}await loadCorpi();await loadAdminStats();};
      actions.append(save,edit,del);row.append(select,actions);el.append(row);
    });
    if(!el.children.length)el.textContent="Nessun Corpo registrato.";
  }

  $("corpoForm").addEventListener("submit",async e=>{
    e.preventDefault();
    const nome=$("corpoNome").value.trim();
    const {error}=await sb.from("corpi").insert({nome});
    if(error){say("corpoStatus","Errore: "+error.message);return;}
    $("corpoForm").reset();say("corpoStatus","Corpo aggiunto.");
    await loadCorpi();await loadAdminStats();
  });

  async function loadReceipts(){
    const el=$("receiptList");
    const [n,r,p]=await Promise.all([
      sb.from("official_notices").select("id,title").order("created_at",{ascending:false}),
      sb.from("notice_reads").select("notice_id,user_id,read_at"),
      sb.from("profiles").select("id,display_name,nome,cognome")
    ]);
    const err=n.error||r.error||p.error;
    if(err){el.textContent="Errore: "+err.message;return;}
    const names=new Map((p.data||[]).map(x=>[x.id,[x.nome,x.cognome].filter(Boolean).join(" ")||x.display_name||"Utente"]));
    el.innerHTML="";
    (n.data||[]).forEach(notice=>{
      const reads=(r.data||[]).filter(x=>x.notice_id===notice.id);
      const row=document.createElement("div");row.className="list-item";
      const box=document.createElement("div");
      const title=document.createElement("strong");title.textContent=notice.title;
      const count=document.createElement("small");count.textContent=reads.length+" conferme";
      const detail=document.createElement("p");detail.textContent=reads.length?reads.map(x=>(names.get(x.user_id)||"Utente")+" · "+new Date(x.read_at).toLocaleString("it-IT")).join("\n"):"Nessuna conferma";
      box.append(title,count,detail);row.append(box);el.append(row);
    });
    if(!el.children.length)el.textContent="Nessuna comunicazione pubblicata.";
  }

  async function loadPersonnel(){
    const el=$("personnelList");
    if(!el)return;
    el.innerHTML='<p class="muted">Caricamento del personale…</p>';
    try {
    const {data,error}=await sb.from("profiles")
      .select("id,display_name,nome,cognome,email,cellulare,is_active,role,account_deleted_at")
      .is("account_deleted_at",null)
      .order("cognome");
    if(error){el.textContent=error.message;return;}
    el.innerHTML="";
    const {data:userData,error:userError}=await sb.auth.getUser();
    if(userError||!userData?.user?.id) throw new Error("Sessione non disponibile. Esci e accedi di nuovo.");
    const currentUserId=userData.user.id;
    const [maps,corpi]=await Promise.all([sb.from("profile_corpi").select("profile_id,corpo_id"),sb.from("corpi").select("id,nome")]);
    const corpoNames=new Map((corpi.data||[]).map(c=>[c.id,c.nome]));
    const assigned=new Map((maps.data||[]).map(m=>[m.profile_id,corpoNames.get(m.corpo_id)||""]));
    (data||[]).forEach(p=>{
      const row=document.createElement("div");
      row.className="list-item";
      const label=document.createElement("span");
      const nome=[p.nome,p.cognome].filter(Boolean).join(" ")||p.display_name||p.email||"Utente";
      label.innerHTML="<strong>"+esc(nome)+"</strong><small>"+esc(p.email||"")+" · "+esc(p.cellulare||"Cellulare non inserito")+" · "+esc(assigned.get(p.id)||"Non assegnato")+" · "+esc(p.role==="vice_ispettore"?"Vice Ispettore":p.role==="ispettore"?"Ispettore":p.role==="ispettore_designato"?"Ispettore designato":"Comandante")+" · "+(p.is_active?"ATTIVO":"DISATTIVATO")+"</small>";
      row.append(label);
      // Modifica dati e ruolo: disponibile solo nel pannello dei profili amministrativi.
      if((p.role==="comandante" || p.role==="vice_ispettore") && p.is_active){
        const editor=document.createElement("details");
        editor.className="commander-editor";
        const summary=document.createElement("summary");
        summary.textContent="Modifica dati";
        const form=document.createElement("form");
        form.className="compose";
        form.innerHTML='<label>Nome</label><input name="nome" maxlength="80" required><label>Cognome</label><input name="cognome" maxlength="80" required><label>Cellulare</label><input name="cellulare" type="tel" maxlength="30"><label>E-mail (non modificabile da qui)</label><input name="email" type="email" disabled><label>Ruolo</label><select name="role" required><option value="comandante">Comandante</option><option value="vice_ispettore">Vice Ispettore</option></select><button class="primary" type="submit">Salva modifiche</button>';
        form.elements.nome.value=p.nome||"";
        form.elements.cognome.value=p.cognome||"";
        form.elements.cellulare.value=p.cellulare||"";
        form.elements.email.value=p.email||"";
        form.elements.role.value=p.role;
        if(profile.role!=="ispettore") form.elements.role.disabled=true;
        form.addEventListener("submit",async ev=>{
          ev.preventDefault();
          const nomeNuovo=form.elements.nome.value.trim();
          const cognomeNuovo=form.elements.cognome.value.trim();
          const ruoloNuovo=form.elements.role.value;
          if(!nomeNuovo||!cognomeNuovo){alert("Nome e cognome sono obbligatori.");return;}
          if(!["comandante","vice_ispettore"].includes(ruoloNuovo)){alert("Ruolo non valido.");return;}
          if(ruoloNuovo!==p.role && !confirm("Confermi la modifica del ruolo di "+nome+" in "+(ruoloNuovo==="vice_ispettore"?"Vice Ispettore":"Comandante")+"?"))return;
          const save=form.querySelector('button[type="submit"]');
          save.disabled=true;
          const {data,error}=await sb.functions.invoke("admin-update-personnel",{body:{
            user_id:p.id,nome:nomeNuovo,cognome:cognomeNuovo,
            cellulare:form.elements.cellulare.value.trim(),role:ruoloNuovo
          }});
          save.disabled=false;
          if(error||data?.error){let detail=data?.error||error?.message||"Errore sconosciuto"; if(error?.context?.json){try{const body=await error.context.json();detail=body.error||body.message||detail;}catch{}} alert("Modifica non riuscita: "+detail);return;}
          await loadPersonnel();
        });
        editor.append(summary,form);
        row.append(editor);
      }
      // Rimozione operativa: blocca l'accesso e conserva lo storico dei messaggi.
      if(p.role==="comandante" && p.id!==currentUserId){
        const removeBtn=document.createElement("button");
        removeBtn.className="secondary";
        removeBtn.textContent=p.account_deleted_at?"ACCOUNT ELIMINATO":(p.is_active?"Disattiva":"Riattiva");
        removeBtn.disabled=!!p.account_deleted_at;
        removeBtn.addEventListener("click",async()=>{
          if(!p.is_active){
            if(!confirm("Riattivare l'account di "+nome+"? Non verranno ripristinati automaticamente Corpo e chat precedenti."))return;
            const {error}=await sb.from("profiles").update({is_active:true}).eq("id",p.id);
            if(error){alert("Riattivazione non riuscita: "+error.message);return;}
            await loadPersonnel();await loadCorpi();return;
          }
          if(!confirm("Rimuovere "+nome+" dall'organico? L'accesso verrà disattivato, l'assegnazione al Corpo e l'accesso alle chat attive saranno rimossi. I messaggi storici resteranno conservati."))return;
          const {data:members,error:membersError}=await sb.from("conversation_members").select("conversation_id").eq("user_id",p.id);
          if(membersError){alert("Impossibile verificare le chat: "+membersError.message);return;}
          const conversationIds=(members||[]).map(x=>x.conversation_id);
          if(conversationIds.length){
            const {error:archiveError}=await sb.from("conversations").update({archived_at:new Date().toISOString(),archived_for:p.id}).in("id",conversationIds).eq("kind","direct");
            if(archiveError){alert("Impossibile archiviare le chat: "+archiveError.message);return;}
            const {error:memberError}=await sb.from("conversation_members").delete().eq("user_id",p.id);
            if(memberError){alert("Impossibile revocare l'accesso alle chat: "+memberError.message);return;}
          }
          const {error:mapError}=await sb.from("profile_corpi").delete().eq("profile_id",p.id);
          if(mapError){alert("Impossibile rimuovere l'assegnazione al Corpo: "+mapError.message);return;}
          const {error}=await sb.from("profiles").update({is_active:false}).eq("id",p.id);
          if(error){alert("Rimozione non riuscita: "+error.message);return;}
          await Promise.all([loadPersonnel(),loadCorpi(),loadAdminStats(),loadConversations()]);
        });
        row.append(removeBtn);
      }
      if(p.role==="comandante" && p.id!==currentUserId && p.is_active && !p.account_deleted_at){
        const deleteBtn=document.createElement("button"); deleteBtn.className="danger"; deleteBtn.textContent="Elimina";
        deleteBtn.addEventListener("click",async()=>{
          if(!confirm("ELIMINARE DEFINITIVAMENTE l’account di "+nome+"? L’accesso verrà cancellato, le chat private archiviate, il personale rimosso dalle conversazioni e dal Corpo. I messaggi storici resteranno conservati. L’operazione non è reversibile."))return;
          deleteBtn.disabled=true;
          const {data,error}=await sb.functions.invoke("admin-delete-user",{body:{user_id:p.id}});
          deleteBtn.disabled=false;
          if(error||data?.error){alert("Eliminazione non riuscita: "+(data?.error||error.message));return;}
          alert("Account eliminato. I messaggi storici sono conservati.");
          await Promise.all([loadPersonnel(),loadCorpi(),loadAdminStats(),loadConversations()]);
        });
        row.append(deleteBtn);
      }
      el.append(row);
    });
    if(!el.children.length)el.innerHTML='<p class="muted">Nessun utente registrato.</p>';
    } catch(err) {
      console.error("Errore nel caricamento del personale:",err);
      el.textContent="Errore nel caricamento del personale: "+(err?.message||String(err));
    }
  }

  $("transferInspectorForm")?.addEventListener("submit",async e=>{
    e.preventDefault();
    if(profile?.role!=="ispettore"){say("transferInspectorStatus","Solo l'Ispettore in carica può invitare il successore.");return;}
    const email=$("transferInspectorEmail").value.trim();
    const button=$("transferInspectorForm").querySelector('button[type="submit"]');
    button.disabled=true;say("transferInspectorStatus","Invio invito al successore…");
    const {data,error}=await sb.functions.invoke("admin-create-user",{body:{
      nome:"Nuovo Ispettore",cognome:"Designato",cellulare:"",email,role:"ispettore_designato"
    }});
    button.disabled=false;
    if(error||data?.error){say("transferInspectorStatus","Invito non riuscito: "+(data?.error||error?.message||"errore"));return;}
    $("transferInspectorForm").reset();
    say("transferInspectorStatus","Invito inviato a "+email+". Il tuo account resta attivo fino alla conferma finale.");
    await loadInspectorTransferPanel();
    await loadPersonnel();
  });

  $("personnelForm").addEventListener("submit",async e=>{
    e.preventDefault();
    say("personnelStatus","Creazione account in corso…");
    const payload={
      nome:$("personNome").value.trim(),
      cognome:$("personCognome").value.trim(),
      cellulare:$("personCellulare").value.trim(),
      email:$("personEmail").value.trim(),
      role:$("personRole").value
    };
    const {data,error}=await sb.functions.invoke("admin-create-user",{body:payload});
    if(error){say("personnelStatus","Errore: "+error.message);return;}
    if(data?.error){say("personnelStatus","Errore: "+data.error);return;}
    $("personnelForm").reset();
    say("personnelStatus","Invito inviato a "+payload.email+".");
    await loadPersonnel();
  });

  boot();

  if("serviceWorker" in navigator)
    window.addEventListener("load",()=>navigator.serviceWorker.register("./sw.js").catch(()=>{}));

})();

