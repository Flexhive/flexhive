-- ============================================================
-- FLEXHIVE — Correctif : boucle infinie de règles (récursion)
-- Les règles du portail qui vérifient les membres créaient une
-- boucle : spaces -> members -> spaces. Cette fonction sécurisée
-- (security definer) casse la boucle proprement.
-- ============================================================

create or replace function public.is_active_member(space uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members m
    where m.space_id = space
      and lower(m.email) = lower(public.current_user_email())
      and m.status = 'active'
  );
$$;

grant execute on function public.is_active_member(uuid) to authenticated;

-- Remplacer les règles qui causaient la récursion
drop policy if exists portal_spaces_member on public.spaces;
create policy portal_spaces_member
  on public.spaces for select to authenticated
  using (public.is_active_member(id));

drop policy if exists portal_resources_member on public.resources;
create policy portal_resources_member
  on public.resources for select to authenticated
  using (public.is_active_member(space_id));

drop policy if exists portal_plans_member on public.plans;
create policy portal_plans_member
  on public.plans for select to authenticated
  using (public.is_active_member(space_id));
