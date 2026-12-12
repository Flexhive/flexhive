-- ============================================================
-- FLEXHIVE — Module 2 : Portail membre
-- Ajoute les règles de sécurité (RLS) pour que les MEMBRES
-- puissent se connecter, voir leur espace et réserver en
-- autonomie, sans jamais voir les données des autres espaces.
--
-- À exécuter UNE SEULE FOIS dans Supabase → SQL Editor → Run.
-- Ce script ne supprime rien d'existant : il ajoute des règles
-- (les règles de l'opérateur créées au module 1 restent actives).
-- ============================================================

-- Fonction utilitaire : email de la personne connectée
create or replace function public.current_user_email()
returns text
language sql
stable
as $$
  select auth.jwt() ->> 'email'
$$;

grant execute on function public.current_user_email() to anon, authenticated;

-- 1. Le membre voit sa propre fiche membre
drop policy if exists portal_members_self on public.members;
create policy portal_members_self
  on public.members
  for select
  to authenticated
  using (lower(email) = lower(public.current_user_email()));

-- 2. Le membre actif voit son espace
drop policy if exists portal_spaces_member on public.spaces;
create policy portal_spaces_member
  on public.spaces
  for select
  to authenticated
  using (
    exists (
      select 1 from public.members m
      where m.space_id = spaces.id
        and lower(m.email) = lower(public.current_user_email())
        and m.status = 'active'
    )
  );

-- 3. Le membre actif voit les ressources de son espace
drop policy if exists portal_resources_member on public.resources;
create policy portal_resources_member
  on public.resources
  for select
  to authenticated
  using (
    exists (
      select 1 from public.members m
      where m.space_id = resources.space_id
        and lower(m.email) = lower(public.current_user_email())
        and m.status = 'active'
    )
  );

-- 4. Le membre actif voit les formules de son espace
drop policy if exists portal_plans_member on public.plans;
create policy portal_plans_member
  on public.plans
  for select
  to authenticated
  using (
    exists (
      select 1 from public.members m
      where m.space_id = plans.space_id
        and lower(m.email) = lower(public.current_user_email())
        and m.status = 'active'
    )
  );

-- 5. Le membre voit ses propres réservations
drop policy if exists portal_bookings_select on public.bookings;
create policy portal_bookings_select
  on public.bookings
  for select
  to authenticated
  using (
    member_id in (
      select id from public.members
      where lower(email) = lower(public.current_user_email())
    )
  );

-- 6. Le membre actif peut créer des réservations à son nom
--    (la protection anti double-réservation de la base reste active)
drop policy if exists portal_bookings_insert on public.bookings;
create policy portal_bookings_insert
  on public.bookings
  for insert
  to authenticated
  with check (
    member_id in (
      select id from public.members
      where lower(email) = lower(public.current_user_email())
        and status = 'active'
    )
  );

-- 7. Le membre peut annuler ses propres réservations
drop policy if exists portal_bookings_update on public.bookings;
create policy portal_bookings_update
  on public.bookings
  for update
  to authenticated
  using (
    member_id in (
      select id from public.members
      where lower(email) = lower(public.current_user_email())
    )
  )
  with check (
    member_id in (
      select id from public.members
      where lower(email) = lower(public.current_user_email())
    )
  );

-- exécution avec secret configuré
