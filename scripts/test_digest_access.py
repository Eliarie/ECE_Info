"""隔离验证周报任务令牌写入、缺迁移兼容及CI日志脱敏；不连接服务。"""
import ast
from pathlib import Path
import unittest

class ApiFailure(Exception):
    def __init__(self, code):
        super().__init__('PRIVATE_PROVIDER_PAYLOAD')
        self.code = code

class Query:
    def __init__(self, result=None, error=None): self.result, self.error = result, error
    def __getattr__(self, name): return lambda *args, **kwargs: self
    def execute(self):
        if self.error: raise self.error
        return type('Result', (), {'data': self.result})()

class Backend:
    def __init__(self, error=None): self.error, self.calls = error, []
    def rpc(self, name, body): self.calls.append(('rpc', name, body)); return Query([], self.error)
    def table(self, name): self.calls.append(('table', name)); return Query([])

def isolated(backend, token='synthetic-credential'):
    source = ast.parse((Path(__file__).parent/'generate_digest.py').read_text())
    wanted = {'save_digest_row', 'load_digest_row', 'load_interest_window', '_safe_error'}
    module = ast.Module(body=[node for node in source.body if isinstance(node, ast.FunctionDef) and node.name in wanted], type_ignores=[])
    scope = dict(supabase=backend, INTEREST_JOB_TOKEN=token, IN_CI=True, INTEREST_WINDOW_WEEKS=4)
    exec(compile(module, 'isolated-weekly-functions', 'exec'), scope)
    return scope

class AccessTests(unittest.TestCase):
    def test_valid_job_path_never_uses_public_table_write(self):
        backend=Backend(); isolated(backend)['save_digest_row']({'example':'payload'})
        self.assertEqual([c[0] for c in backend.calls], ['rpc'])
        self.assertEqual(backend.calls[0][1], 'save_weekly_digest_for_job')

    def test_only_missing_rpc_allows_legacy_migration_compatibility(self):
        for code in ['42501','PGRST301','NETWORK_FAILURE']:
            with self.subTest(code=code):
                backend=Backend(ApiFailure(code))
                with self.assertRaises(ApiFailure): isolated(backend)['save_digest_row']({})
                self.assertFalse(any(c[0]=='table' for c in backend.calls))
        backend=Backend(ApiFailure('PGRST202'));isolated(backend)['save_digest_row']({})
        self.assertEqual([c[0] for c in backend.calls], ['rpc','table'])

    def test_missing_job_credential_fails_before_any_write(self):
        backend=Backend()
        with self.assertRaises(RuntimeError):isolated(backend, '')['save_digest_row']({})
        self.assertEqual(backend.calls, [])

    def test_metadata_denial_cannot_fall_back_to_full_table(self):
        for func,args in [('load_digest_row',(None,)),('load_interest_window',('2026-11-16',))]:
            backend=Backend(ApiFailure('42501'))
            with self.assertRaises(ApiFailure): isolated(backend)[func](*args)
            self.assertEqual(len(backend.calls),1)

    def test_ci_error_excludes_response_and_prompt_text(self):
        error=ApiFailure('PROVIDER_ERROR')
        self.assertEqual(isolated(Backend())['_safe_error'](error),'PROVIDER_ERROR')
        source=(Path(__file__).parent/'generate_digest.py').read_text()
        self.assertNotIn('print(overview_zh)', source)
        self.assertIn('RuntimeError(_safe_error(last_error)) from None', source)
        self.assertIn('raise SystemExit(1) from None', source)

if __name__=='__main__':unittest.main()
