"""Read-only content snapshot through the authenticated Supabase CLI.

Backs up articles, sources and weekly digests only. Account data, credentials,
RLS, functions and Storage are outside this snapshot's restore scope.
Usage: python3 scripts/backup_content.py /absolute/private/path/snapshot.json
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess

TABLES = ('articles', 'sources', 'weekly_digests')


def snapshot_sql():
    entries = []
    for table in TABLES:
        entries.append(f"""'{table}', jsonb_build_object(
          'columns', (select jsonb_agg(jsonb_build_object(
            'name',a.attname,'type',pg_catalog.format_type(a.atttypid,a.atttypmod),
            'not_null',a.attnotnull) order by a.attnum)
            from pg_catalog.pg_attribute a
            where a.attrelid='public.{table}'::regclass and a.attnum>0 and not a.attisdropped),
          'rows', (select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb)
            from public.{table} t))""")
    return "select jsonb_build_object('schema_version',1,'created_at',now(),'tables',jsonb_build_object(" + ','.join(entries) + ')) as snapshot'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if not args.output.is_absolute():
        parser.error('Use an absolute path outside the repository, in a private directory.')
    repository = Path(__file__).resolve().parents[1]
    if args.output.resolve().is_relative_to(repository):
        parser.error('Content snapshots must stay outside the Git repository.')
    result = subprocess.run(['npx', 'supabase', 'db', 'query', '--remote', '--read-only',
                             '--output-format', 'json', snapshot_sql()],
                            capture_output=True, text=True, cwd=repository)
    if result.returncode:
        raise SystemExit('Supabase content export failed; no snapshot written.')
    try:
        response = json.loads(result.stdout)
        # CLI JSON envelopes may wrap the query result in a data member.
        payload = response.get('data', response)
        snapshot = payload['rows'][0]['snapshot']
        assert set(snapshot['tables']) == set(TABLES)
        assert all(isinstance(snapshot['tables'][table]['rows'], list) for table in TABLES)
    except (ValueError, KeyError, TypeError, AssertionError):
        raise SystemExit('Unexpected CLI response; no snapshot written.') from None
    content = (json.dumps(snapshot, ensure_ascii=False, indent=2) + '\n').encode()
    args.output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Never replace an existing backup or follow an existing output symlink.
    with os.fdopen(os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as target:
        target.write(content)
    print(json.dumps({'output': str(args.output), 'sha256': hashlib.sha256(content).hexdigest(),
                      'rows': {table: len(snapshot['tables'][table]['rows']) for table in TABLES}}))


if __name__ == '__main__': main()
