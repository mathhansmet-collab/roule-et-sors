-- =====================================================================
-- Roule & Sors — schéma Supabase (optionnel)
-- À exécuter dans Supabase → SQL Editor, puis renseigner SUPABASE_URL
-- et SUPABASE_ANON_KEY en haut de app.js.
--
-- Règles RLS : lecture publique, ajout public avec contrôles de taille,
-- AUCUNE modification ni suppression côté client (modération via le
-- tableau de bord Supabase uniquement).
-- Relançable sans risque. Tables préfixées rs_ : cohabitent avec celles de GPS PMR.
-- =====================================================================

create table if not exists public.rs_items (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('event', 'walk')),
  city        text not null check (char_length(city) between 1 and 80),
  data        jsonb not null check (pg_column_size(data) < 8000),
  created_at  timestamptz not null default now()
);
create index if not exists rs_items_city_idx on public.rs_items (lower(city));

create table if not exists public.rs_confirmations (
  id          bigint generated always as identity primary key,
  item_id     text not null check (char_length(item_id) between 1 and 120),
  device_id   uuid not null,
  created_at  timestamptz not null default now(),
  unique (item_id, device_id)            -- une confirmation par appareil et par fiche
);

alter table public.rs_items         enable row level security;
alter table public.rs_confirmations enable row level security;

-- Droits minimaux (le projet ne les accorde pas par défaut) : lecture + ajout, rien d'autre
grant usage on schema public to anon, authenticated;
grant select, insert on public.rs_items to anon, authenticated;
grant select, insert on public.rs_confirmations to anon, authenticated;
grant usage on sequence public.rs_confirmations_id_seq to anon, authenticated;
revoke update, delete, truncate on public.rs_items, public.rs_confirmations from anon, authenticated;

-- Lecture publique
drop policy if exists "rs_items lecture publique" on public.rs_items;
create policy "rs_items lecture publique"
  on public.rs_items for select to anon, authenticated using (true);
drop policy if exists "rs_confirmations lecture publique" on public.rs_confirmations;
create policy "rs_confirmations lecture publique"
  on public.rs_confirmations for select to anon, authenticated using (true);

-- Ajout public (contrôlé)
drop policy if exists "rs_items ajout public" on public.rs_items;
create policy "rs_items ajout public"
  on public.rs_items for insert to anon, authenticated
  with check (
    kind in ('event', 'walk')
    and jsonb_typeof(data) = 'object'
    and char_length(coalesce(data->>'title', '')) between 1 and 120
  );
drop policy if exists "rs_confirmations ajout public" on public.rs_confirmations;
create policy "rs_confirmations ajout public"
  on public.rs_confirmations for insert to anon, authenticated
  with check (true);

-- Pas de policy UPDATE / DELETE → interdits pour anon et authenticated.

-- Anti-spam simple : 20 fiches max par heure au total (à ajuster)
create or replace function public.rs_rate_limit() returns trigger
language plpgsql as $$
begin
  if (select count(*) from public.rs_items where created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Trop de fiches publiées récemment, réessayez plus tard';
  end if;
  return new;
end $$;

drop trigger if exists rs_items_rate_limit on public.rs_items;
create trigger rs_items_rate_limit before insert on public.rs_items
  for each row execute function public.rs_rate_limit();
