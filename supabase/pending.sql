-- Vérification : emails membres et formules avant retest du webhook
select id, name from plans order by name;
select email, plan_id, status from members order by email;
