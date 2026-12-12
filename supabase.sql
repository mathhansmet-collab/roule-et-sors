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

-- =====================================================================
-- Obstacles temporaires sur les balades (arbre tombé, travaux, boue…)
-- Visibles 7 jours, puis masqués automatiquement (RLS) et purgés après 30 jours.
-- =====================================================================
create table if not exists public.rs_obstacles (
  id          uuid primary key default gen_random_uuid(),
  item_id     text not null check (char_length(item_id) between 1 and 160),
  type        text not null check (type in ('arbre', 'travaux', 'boue', 'vehicule', 'degradation', 'autre')),
  note        text check (note is null or char_length(note) <= 140),
  lat         double precision check (lat is null or lat between -90 and 90),
  lon         double precision check (lon is null or lon between -180 and 180),
  device_id   uuid,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days'
);
create index if not exists rs_obstacles_item_idx on public.rs_obstacles (item_id);
create index if not exists rs_obstacles_exp_idx on public.rs_obstacles (expires_at);

alter table public.rs_obstacles enable row level security;
grant select, insert on public.rs_obstacles to anon, authenticated;
revoke update, delete, truncate on public.rs_obstacles from anon, authenticated;

drop policy if exists "rs_obstacles lecture non expirés" on public.rs_obstacles;
create policy "rs_obstacles lecture non expirés"
  on public.rs_obstacles for select to anon, authenticated using (expires_at > now());

drop policy if exists "rs_obstacles ajout" on public.rs_obstacles;
create policy "rs_obstacles ajout"
  on public.rs_obstacles for insert to anon, authenticated
  with check (created_at > now() - interval '1 minute' and expires_at <= now() + interval '7 days 1 minute');

-- Anti-spam (60 signalements / heure au total) + purge des signalements expirés depuis 30 jours
create or replace function public.rs_obstacles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.rs_obstacles where expires_at < now() - interval '30 days';
  if (select count(*) from public.rs_obstacles where created_at > now() - interval '1 hour') >= 60 then
    raise exception 'Trop de signalements récents, réessayez plus tard';
  end if;
  return new;
end $$;

drop trigger if exists rs_obstacles_guard on public.rs_obstacles;
create trigger rs_obstacles_guard before insert on public.rs_obstacles
  for each row execute function public.rs_obstacles_guard();

-- =====================================================================
-- Événements : tarif, billetterie et accompagnant en vraies colonnes
-- (jusqu'ici rangés dans data->price / data->ticketUrl / data->pmr->companionFree)
-- Relançable sans risque.
-- =====================================================================
alter table public.rs_items
  add column if not exists tarif text,
  add column if not exists billetterie_url text,
  add column if not exists gratuit_accompagnant boolean not null default false;

do $$ begin
  alter table public.rs_items add constraint rs_items_tarif_len
    check (tarif is null or char_length(tarif) <= 60);
exception when duplicate_object then null; end $$;

do $$ begin
  -- uniquement http(s), sans espace ni caractère HTML : bloque javascript:, data:… (XSS)
  alter table public.rs_items add constraint rs_items_billetterie_url_ok
    check (billetterie_url is null or (billetterie_url ~* '^https?://[^[:space:]<>"'']+$' and char_length(billetterie_url) <= 500));
exception when duplicate_object then null; end $$;

-- Reprise des événements déjà proposés
update public.rs_items set
  tarif = nullif(left(data->>'price', 60), ''),
  billetterie_url = case when data->>'ticketUrl' ~* '^https?://[^[:space:]<>"'']+$' and char_length(data->>'ticketUrl') <= 500 then data->>'ticketUrl' end,
  gratuit_accompagnant = coalesce((data #>> '{pmr,companionFree}')::boolean, false)
where kind = 'event' and tarif is null and billetterie_url is null and gratuit_accompagnant = false;

-- =====================================================================
-- Score de fraîcheur : last_verified_at + confirmations_count
-- Relançable sans risque.
-- =====================================================================
alter table public.rs_items
  add column if not exists last_verified_at timestamptz,
  add column if not exists confirmations_count integer not null default 0;

do $$ begin
  alter table public.rs_items add constraint rs_items_confirmations_count_ok check (confirmations_count >= 0);
exception when duplicate_object then null; end $$;

-- Une fiche publiée part toujours de zéro (le client ne peut pas s'attribuer de confirmations)
create or replace function public.rs_items_fresh_defaults() returns trigger
language plpgsql set search_path = public as $$
begin
  new.confirmations_count := 0;
  new.last_verified_at := null;
  return new;
end $$;
drop trigger if exists rs_items_fresh_defaults on public.rs_items;
create trigger rs_items_fresh_defaults before insert on public.rs_items
  for each row execute function public.rs_items_fresh_defaults();

-- Chaque confirmation met à jour la fiche communautaire correspondante (identifiant client « sb-<uuid> »)
create or replace function public.rs_confirmations_bump() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.item_id like 'sb-%' then
    update public.rs_items
       set confirmations_count = confirmations_count + 1,
           last_verified_at = greatest(coalesce(last_verified_at, new.created_at), new.created_at)
     where 'sb-' || id::text = new.item_id;
  end if;
  return new;
end $$;
drop trigger if exists rs_confirmations_bump on public.rs_confirmations;
create trigger rs_confirmations_bump after insert on public.rs_confirmations
  for each row execute function public.rs_confirmations_bump();

-- Reprise des confirmations déjà enregistrées
update public.rs_items i set confirmations_count = s.n, last_verified_at = s.last
  from (select item_id, count(*)::int n, max(created_at) last from public.rs_confirmations group by item_id) s
 where s.item_id = 'sb-' || i.id::text;

-- Statistiques pour TOUTES les fiches (événements OpenAgenda, lieux OSM, restaurants, balades…)
create or replace view public.rs_item_stats with (security_invoker = true) as
  select item_id, count(*)::int as confirmations_count, max(created_at) as last_verified_at
    from public.rs_confirmations group by item_id;
grant select on public.rs_item_stats to anon, authenticated;

-- =====================================================================
-- Avis terrain « J'ai testé sur place » (3 questions oui/non + mesures + commentaire)
-- Un avis par appareil, par fiche et par jour. Lecture publique, ajout contrôlé, ni modification ni suppression.
-- Relançable sans risque.
-- =====================================================================
create table if not exists public.rs_avis (
  id            bigint generated always as identity primary key,
  item_id       text not null check (char_length(item_id) between 1 and 120),
  device_id     uuid not null,
  entree        boolean,               -- entrée de plain-pied ou rampe praticable ?
  wc_sans_aide  boolean,               -- WC accessible sans aide ?
  circulation   boolean,               -- circulation aisée entre les tables ?
  terrasse_sans_ressaut boolean,
  porte_wc_cm   smallint check (porte_wc_cm is null or porte_wc_cm between 40 and 200),
  sous_table_cm smallint check (sous_table_cm is null or sous_table_cm between 40 and 120),
  commentaire   text check (commentaire is null or char_length(commentaire) <= 280),
  jour          date not null default current_date,
  created_at    timestamptz not null default now(),
  unique (item_id, device_id, jour),
  check (entree is not null or wc_sans_aide is not null or circulation is not null
         or terrasse_sans_ressaut is not null or porte_wc_cm is not null or sous_table_cm is not null
         or char_length(coalesce(commentaire, '')) > 0)
);
alter table public.rs_avis enable row level security;
grant select, insert on public.rs_avis to anon, authenticated;
grant usage on sequence public.rs_avis_id_seq to anon, authenticated;
revoke update, delete, truncate on public.rs_avis from anon, authenticated;

drop policy if exists "rs_avis lecture publique" on public.rs_avis;
create policy "rs_avis lecture publique" on public.rs_avis for select to anon, authenticated using (true);
drop policy if exists "rs_avis ajout public" on public.rs_avis;
create policy "rs_avis ajout public" on public.rs_avis for insert to anon, authenticated with check (true);

-- Date et jour imposés par le serveur + anti-spam (200 avis par heure au total)
create or replace function public.rs_avis_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  new.created_at := now();
  new.jour := current_date;
  new.commentaire := nullif(btrim(new.commentaire), '');
  if (select count(*) from public.rs_avis where created_at > now() - interval '1 hour') >= 200 then
    raise exception 'Trop d''avis envoyés récemment, réessayez plus tard';
  end if;
  return new;
end $$;
drop trigger if exists rs_avis_guard on public.rs_avis;
create trigger rs_avis_guard before insert on public.rs_avis
  for each row execute function public.rs_avis_guard();

-- Un avis positif sur l'entrée compte comme une confirmation de la fiche communautaire
create or replace function public.rs_avis_bump() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.entree is distinct from false then
    perform public.rs_confirmations_bump_item(new.item_id, new.created_at);
  end if;
  return new;
end $$;
create or replace function public.rs_confirmations_bump_item(p_item text, p_at timestamptz) returns void
language sql security definer set search_path = public as $$
  update public.rs_items
     set confirmations_count = confirmations_count + 1,
         last_verified_at = greatest(coalesce(last_verified_at, p_at), p_at)
   where p_item like 'sb-%' and 'sb-' || id::text = p_item;
$$;
revoke execute on function public.rs_confirmations_bump_item(text, timestamptz) from public, anon, authenticated;
drop trigger if exists rs_avis_bump on public.rs_avis;
create trigger rs_avis_bump after insert on public.rs_avis
  for each row execute function public.rs_avis_bump();

-- Statistiques : confirmations simples + avis dont l'entrée n'est pas jugée impraticable
drop view if exists public.rs_item_stats;
create view public.rs_item_stats with (security_invoker = true) as
  select item_id,
         count(*)::int as confirmations_count,
         max(created_at) as last_verified_at,
         count(*) filter (where created_at > now() - interval '90 days')::int as recent_90j
    from (select item_id, created_at from public.rs_confirmations
          union all
          select item_id, created_at from public.rs_avis where entree is distinct from false) x
   group by item_id;
grant select on public.rs_item_stats to anon, authenticated;

-- =====================================================================
-- Avis terrain : détails pratiques (type de menu, ambiance sonore, table PMR réservable)
-- Relançable sans risque.
-- =====================================================================
alter table public.rs_avis
  add column if not exists menu text[],
  add column if not exists ambiance text,
  add column if not exists table_pmr boolean;
do $$ begin
  alter table public.rs_avis add constraint rs_avis_menu_ok
    check (menu is null or (menu <@ array['qr', 'papier', 'grands-caracteres', 'braille']::text[] and cardinality(menu) <= 4));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.rs_avis add constraint rs_avis_ambiance_ok check (ambiance is null or ambiance in ('calme', 'modere', 'anime'));
exception when duplicate_object then null; end $$;
-- « Au moins une réponse » doit aussi accepter un avis qui ne porte que sur ces détails
alter table public.rs_avis drop constraint if exists rs_avis_check;
alter table public.rs_avis drop constraint if exists rs_avis_au_moins_une_reponse;
alter table public.rs_avis add constraint rs_avis_au_moins_une_reponse check (
  entree is not null or wc_sans_aide is not null or circulation is not null or terrasse_sans_ressaut is not null
  or porte_wc_cm is not null or sous_table_cm is not null or char_length(coalesce(commentaire, '')) > 0
  or cardinality(coalesce(menu, '{}')) > 0 or ambiance is not null or table_pmr is not null);

-- Seul un avis « entrée praticable : oui » vaut confirmation (un avis qui ne parle que du menu ne confirme rien)
create or replace function public.rs_avis_bump() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.entree is true then
    perform public.rs_confirmations_bump_item(new.item_id, new.created_at);
  end if;
  return new;
end $$;
create or replace view public.rs_item_stats with (security_invoker = true) as
  select item_id,
         count(*)::int as confirmations_count,
         max(created_at) as last_verified_at,
         count(*) filter (where created_at > now() - interval '90 days')::int as recent_90j
    from (select item_id, created_at from public.rs_confirmations
          union all
          select item_id, created_at from public.rs_avis where entree is true) x
   group by item_id;
grant select on public.rs_item_stats to anon, authenticated;
