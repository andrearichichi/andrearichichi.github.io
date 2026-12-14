-- =====================================================================
-- Bilanci: incassi registrati a mano e chiusure definitive del bilancio.
-- Solo tabelle nuove: nessuna tabella esistente viene modificata.
-- Si può rieseguire senza danni (Supabase → SQL Editor → Run).
--
-- Le impostazioni dei bilanci (percentuali, compenso spedizioni, anticipi)
-- stanno nella tabella esistente "impostazioni", chiave 'bilanci'.
-- Le scarpe tenute sono quelle già segnate nell'inventario (paia.dati: stato 'tenuta' + tenuta_da).
-- Accesso: stessa password amministratore delle paia (pass_ok); l'accesso ospite usa solo la vetrina.
-- =====================================================================

-- Incassi: importi in centesimi interi, indipendenti dalle vendite dell'inventario.
create table if not exists public.incassi (
  id            uuid primary key default gen_random_uuid(),
  persona       text not null check (persona in ('andrea', 'benny')),
  importo_cent  bigint not null check (importo_cent > 0),
  data          date not null default current_date,
  nota          text,
  paia          text[] not null default '{}',   -- riferimenti facoltativi a public.paia(id)
  creato        timestamptz not null default now(),
  aggiornato    timestamptz not null default now()
);
create index if not exists incassi_data_idx on public.incassi(data);

-- Chiusure: snapshot definitivo. Non si cancellano mai; una riapertura le marca come annullate.
create table if not exists public.bilanci_chiusure (
  id                   uuid primary key default gen_random_uuid(),
  chiuso_il            timestamptz not null default now(),
  chiuso_da            text not null check (chiuso_da in ('andrea', 'benny', 'gigi')),
  snapshot             jsonb not null,
  annullata_il         timestamptz,
  annullata_da         text check (annullata_da in ('andrea', 'benny', 'gigi')),
  motivo_annullamento  text
);
-- Al massimo una chiusura valida alla volta
create unique index if not exists bilanci_chiusure_una_attiva
  on public.bilanci_chiusure ((annullata_il is null)) where annullata_il is null;

-- Lo snapshot è immutabile: si può solo annullare la chiusura, una volta.
create or replace function public.bilanci_chiusure_immutabile() returns trigger
language plpgsql as $$
begin
  if new.snapshot is distinct from old.snapshot or new.chiuso_il is distinct from old.chiuso_il
     or new.chiuso_da is distinct from old.chiuso_da or old.annullata_il is not null then
    raise exception 'Lo snapshot di una chiusura non può essere modificato';
  end if;
  return new;
end $$;
drop trigger if exists bilanci_chiusure_immutabile on public.bilanci_chiusure;
create trigger bilanci_chiusure_immutabile before update on public.bilanci_chiusure
  for each row execute function public.bilanci_chiusure_immutabile();

-- Stessa protezione del resto della logistica: senza password non si legge e non si scrive nulla.
alter table public.incassi          enable row level security;
alter table public.bilanci_chiusure enable row level security;
drop policy if exists "con password" on public.incassi;
drop policy if exists "con password" on public.bilanci_chiusure;
create policy "con password" on public.incassi          for all to anon using (public.pass_ok()) with check (public.pass_ok());
create policy "con password" on public.bilanci_chiusure for all to anon using (public.pass_ok()) with check (public.pass_ok());
grant select, insert, update, delete on public.incassi to anon;
grant select, insert, update on public.bilanci_chiusure to anon;   -- niente delete: gli snapshot restano

notify pgrst, 'reload schema';
