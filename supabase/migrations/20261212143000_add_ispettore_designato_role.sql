-- Aggiunge un ruolo transitorio per il successore invitato.
-- Deve essere applicata prima della migrazione chat/trasferimento.
alter type public.app_role add value if not exists 'ispettore_designato';
