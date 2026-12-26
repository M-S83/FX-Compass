"""Builds private/seed.sql from a recovered-results CSV (pair,tests,follow,reverse) and a text note.
The output holds personal research and is ignored by git. Usage: private-seed.py results.csv expected note.txt title scan_note"""
import csv, sys
rows = [r for r in csv.reader(open(sys.argv[1])) if r]
q = lambda s: "'" + s.replace("'", "''") + "'"
print("begin;\ninsert into public.notes (title, body) values (%s, %s) on conflict (title) do nothing;" % (q(sys.argv[4]), q(open(sys.argv[3]).read())))
print("with s as (insert into public.scans (source, rule, expected, note)\n  select 'screenshots', 'momentum-5m-original', %d, %s where not exists (select 1 from public.scans where source = 'screenshots') returning id),"
      % (int(sys.argv[2]), q(sys.argv[5])))
v = ",\n".join("  (%s, %d, %s, %s)" % (q(p.replace("/", "_")), int(n), (f or "null") + "::float8", (r or "null") + "::float8") for p, n, f, r in rows)
print("v(instrument, tests, follow_bp, reverse_bp) as (values\n%s),\np as (insert into public.scan_pairs (scan_id, instrument) select s.id, v.instrument from s, v returning scan_id, instrument)" % v)
print("insert into public.scan_results (scan_id, instrument, horizon, tests, follow_bp, reverse_bp)\n  select p.scan_id, p.instrument, 5, v.tests, v.follow_bp, v.reverse_bp from p join v using (instrument);\ncommit;")
