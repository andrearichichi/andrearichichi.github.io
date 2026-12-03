-- Le policy esistenti di public.paia proteggono anche questa colonna.
-- Il valore predefinito vale per le paia esistenti e per i nuovi inserimenti.
alter table public.paia
  add column if not exists assegnazione text not null default 'nessuno'
    constraint paia_assegnazione_check
    check (assegnazione in ('nessuno', 'andrea', 'benny', 'entrambi'));

notify pgrst, 'reload schema';
