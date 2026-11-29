"""Verify backfill progress across daily runs without network or credentials."""
import ast
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from uuid import UUID


class Query:
    def __init__(self, rows):
        self.rows = rows
        self.not_ = self

    def select(self, *_): return self
    def is_(self, *_): return self
    def eq(self, *_): return self
    def order(self, *_):
        self.rows = sorted(self.rows, key=lambda row: row['id'])
        return self
    def gt(self, _, cursor):
        self.rows = [row for row in self.rows if row['id'] > cursor]
        return self
    def limit(self, size):
        self.rows = self.rows[:size]
        return self
    def execute(self): return SimpleNamespace(data=self.rows)


class Backend:
    def __init__(self, rows): self.rows = rows
    def table(self, _): return Query(list(self.rows))


def functions():
    tree = ast.parse(Path(__file__).with_name('fill_missing_abstracts.py').read_text())
    names = {'load_cursor', 'save_cursor', 'load_batch'}
    module = ast.Module(body=[node for node in tree.body
                             if isinstance(node, ast.FunctionDef) and node.name in names], type_ignores=[])
    scope = dict(Path=Path, UUID=UUID, json=json, BATCH_SIZE=50)
    exec(compile(module, 'isolated-backfill', 'exec'), scope)
    return SimpleNamespace(**scope)


class BackfillTests(unittest.TestCase):
    def setUp(self):
        self.fn = functions()
        self.rows = [{'id': str(UUID(int=i)), 'title_original': 'Paper', 'doi': '10.test/paper'}
                     for i in range(1, 121)]

    def test_unavailable_first_fifty_do_not_block_later_papers(self):
        backend = Backend(self.rows)
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'cursor.json'
            batches = []
            for _ in range(4):
                batch = self.fn.load_batch(backend, self.fn.load_cursor(path))
                batches.append([row['id'] for row in batch])
                self.fn.save_cursor(path, batch[-1]['id'])
            self.assertEqual(list(map(len, batches)), [50, 50, 20, 50])
            self.assertEqual(len(set(sum(batches[:3], []))), 120)
            self.assertEqual(batches[0], batches[3])

    def test_removed_or_filled_cursor_record_does_not_skip_next_records(self):
        backend = Backend(self.rows[50:])
        batch = self.fn.load_batch(backend, self.rows[49]['id'])
        self.assertEqual(batch, self.rows[50:100])

    def test_empty_queue_and_deleted_tail_wrap_safely(self):
        self.assertEqual(self.fn.load_batch(Backend([]), self.rows[-1]['id']), [])
        self.assertEqual(self.fn.load_batch(Backend(self.rows[:3]), self.rows[-1]['id']), self.rows[:3])

    def test_missing_or_corrupt_checkpoint_restarts_safely(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'cursor.json'
            self.assertIsNone(self.fn.load_cursor(path))
            for value in ['broken', '{}', 'null', '{"last_id": "invalid"}']:
                path.write_text(value)
                self.assertIsNone(self.fn.load_cursor(path))

    def test_checkpoint_contains_only_validated_id(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / 'nested' / 'cursor.json'
            self.fn.save_cursor(path, self.rows[0]['id'])
            self.assertEqual(json.loads(path.read_text()), {'last_id': self.rows[0]['id']})
            self.assertFalse(path.with_suffix('.tmp').exists())
            with self.assertRaises(ValueError):
                self.fn.save_cursor(path, 'not-an-id')
            self.assertEqual(self.fn.load_cursor(path), self.rows[0]['id'])


if __name__ == '__main__': unittest.main()
