-- ============================================================
-- FLEXHIVE — Correctif horaire + vérification contraintes
-- Les réservations existantes ont été créées avec un décalage
-- d'une heure (heure locale enregistrée comme heure UTC).
-- On les ramène à l'heure réelle.
-- ============================================================

update public.bookings
  set starts_at = starts_at - interval '1 hour',
      ends_at = ends_at - interval '1 hour';

\echo === CONTRAINTES TABLE MEMBERS ===
select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.members'::regclass;
