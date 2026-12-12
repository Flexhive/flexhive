\echo === REGLES RLS ===
select tablename, policyname, cmd from pg_policies where schemaname = 'public' order by tablename, policyname;
\echo === COLONNES MEMBERS ===
select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = 'members' order by ordinal_position;
\echo === COLONNES BOOKINGS ===
select column_name, data_type from information_schema.columns where table_schema = 'public' and table_name = 'bookings' order by ordinal_position;
