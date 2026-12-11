# Comunicazioni Ispettore VVF

PWA per comunicazioni riservate tra Ispettore e comandanti dei corpi assegnati.

## Stato
Base applicativa iniziale: interfaccia PWA, autenticazione Supabase, messaggi, canale ufficiale e archivio documenti. Prima dell'uso reale vanno configurati Supabase, le variabili e-mail e i primi account. Non inserire dati reali finché non sono completati test e revisione delle policy.

## Avvio
1. Creare un progetto Supabase.
2. Eseguire `supabase/schema.sql` nell'SQL Editor.
3. In Authentication disabilitare le registrazioni pubbliche e creare gli account su invito.
4. Copiare URL e chiave anonima del progetto in `assets/config.js`.
5. Pubblicare il contenuto del repository con GitHub Pages (root, branch `main`).
6. Configurare il provider SMTP in Supabase Auth per le e-mail di accesso/reset.
7. Configurare e distribuire la Edge Function `notify` solo dopo aver scelto un provider e-mail e inserito i segreti.

## Ruoli previsti
- `ispettore`: amministrazione completa e comunicazioni ufficiali.
- `comandante`: accesso alle conversazioni e ai documenti autorizzati per i propri corpi.

## Sicurezza
Le autorizzazioni effettive sono applicate da PostgreSQL RLS, non dalla sola interfaccia. Le chiavi `service_role` non devono mai essere inserite nel frontend. Prima del rilascio verificare le policy con account di prova appartenenti a corpi diversi.
