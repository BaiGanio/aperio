SELECT table_name,
       (xpath('/row/total/text()', query_to_xml(format('SELECT count(*) AS total FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint AS total
  FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
 ORDER BY table_name;
