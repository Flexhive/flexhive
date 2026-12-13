-- ============================================================
-- FLEXHIVE — Module 3 : liens de paiement Stripe
-- Ajoute la colonne du lien de paiement aux formules et
-- associe chaque formule à son lien Stripe (mode test).
-- ============================================================

alter table public.plans add column if not exists stripe_link text;

update public.plans set stripe_link = 'https://buy.stripe.com/test_28E3co6Q2aBTdSo1H3ebu00'
  where name = 'Hot Desk 10 jours';

update public.plans set stripe_link = 'https://buy.stripe.com/test_dRm7sEdeq11j29GbhDebu01'
  where name = 'Full Time illimité';

update public.plans set stripe_link = 'https://buy.stripe.com/test_aFafZacam11j4hO1H3ebu02'
  where name = 'Day Pass';
