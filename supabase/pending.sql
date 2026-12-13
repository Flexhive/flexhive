-- ============================================================
-- Module credits v2 : decompte automatique par les reservations
-- 1 reservation confirmee = 1 credit (si la formule a des credits)
-- Annulation -> credit restitue. Solde 0 -> reservation refusee.
-- Formules illimites (booking_credits = 0) et membres sans formule : non concernes.
-- ============================================================

alter table public.bookings add column if not exists credits_charged integer not null default 0;

create or replace function public.booking_credit_trigger() returns trigger as $fn$
declare
  v_plan_credits integer;
  v_member_credits integer;
begin
  if TG_OP = 'INSERT' then
    if NEW.status = 'confirmed' then
      select p.booking_credits into v_plan_credits
        from public.members m join public.plans p on p.id = m.plan_id
        where m.id = NEW.member_id;
      if coalesce(v_plan_credits, 0) > 0 then
        select credits_remaining into v_member_credits from public.members where id = NEW.member_id;
        if coalesce(v_member_credits, 0) <= 0 then
          raise exception 'Crédits épuisés : rachetez une passe pour réserver.';
        end if;
        update public.members set credits_remaining = credits_remaining - 1 where id = NEW.member_id;
        NEW.credits_charged := 1;
      end if;
    end if;
    return NEW;
  elsif TG_OP = 'UPDATE' then
    if OLD.status = 'confirmed' and NEW.status = 'cancelled' and coalesce(OLD.credits_charged, 0) > 0 then
      update public.members set credits_remaining = credits_remaining + OLD.credits_charged where id = NEW.member_id;
      NEW.credits_charged := 0;
    end if;
    return NEW;
  end if;
  return NEW;
end;
$fn$ language plpgsql security definer set search_path = public;

drop trigger if exists bookings_credit on public.bookings;
create trigger bookings_credit
  before insert or update of status on public.bookings
  for each row execute function public.booking_credit_trigger();

-- ============================================================
-- TESTS AUTOMATIQUES (membre de test, nettoyage inclus)
-- ============================================================
do $fn$
declare
  v_member uuid;
  v_before integer;
  v_after integer;
  v_booking uuid;
begin
  select id, credits_remaining into v_member, v_before from public.members where email ilike 'flexhive-cowork.diving479%';
  raise notice 'TEST credits avant = %', v_before;

  -- Test 1 : reservation -> -1 credit
  begin
    insert into public.bookings (space_id, resource_id, member_id, starts_at, ends_at, status)
      select r.space_id, r.id, v_member, now() + interval '1 day', now() + interval '1 day 2 hours', 'confirmed'
      from public.resources r order by r.id limit 1
      returning id into v_booking;
    select credits_remaining into v_after from public.members where id = v_member;
    if v_after = v_before - 1 then
      raise notice 'TEST 1 OK : reservation -> credits % (attendu %)', v_after, v_before - 1;
    else
      raise notice 'TEST 1 ECHEC : credits % (attendu %)', v_after, v_before - 1;
    end if;
  exception when others then
    raise notice 'TEST 1 ERREUR insert : %', sqlerrm;
  end;

  -- Test 2 : annulation -> credit restitue
  if v_booking is not null then
    update public.bookings set status = 'cancelled' where id = v_booking;
    select credits_remaining into v_after from public.members where id = v_member;
    if v_after = v_before then
      raise notice 'TEST 2 OK : annulation -> credits % (attendu %)', v_after, v_before;
    else
      raise notice 'TEST 2 ECHEC : credits % (attendu %)', v_after, v_before;
    end if;
    delete from public.bookings where id = v_booking;
    raise notice 'TEST 2 : booking test supprime';
  end if;

  -- Test 3 : solde 0 -> reservation refusee
  update public.members set credits_remaining = 0 where id = v_member;
  begin
    insert into public.bookings (space_id, resource_id, member_id, starts_at, ends_at, status)
      select r.space_id, r.id, v_member, now() + interval '2 days', now() + interval '2 days 2 hours', 'confirmed'
      from public.resources r order by r.id limit 1
      returning id into v_booking;
    raise notice 'TEST 3 ECHEC : reservation acceptee a 0 credits !';
    delete from public.bookings where id = v_booking;
  exception when others then
    raise notice 'TEST 3 OK : refuse a 0 credits : %', sqlerrm;
  end;
  update public.members set credits_remaining = v_before where id = v_member;
  select credits_remaining into v_after from public.members where id = v_member;
  raise notice 'TEST 3 : credits restaures a %', v_after;
end
$fn$;
