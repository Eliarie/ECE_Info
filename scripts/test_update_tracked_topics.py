import copy
import unittest
from update_tracked_topics import JobError, anon_key, fetch_papers, merge_papers, process_job


def paper(key, **kwargs):
    return dict(key=key, title=key, doi=None, abstract='', **kwargs)


class TopicTrackingTests(unittest.TestCase):
    def test_doi_merge_keeps_original_key_and_translation(self):
        old = paper('Dabc', title_zh='原译文', relevance=2)
        old['doi'] = 'https://doi.org/10.123/ABC'
        incoming = paper('W123')
        incoming['doi'] = '10.123/abc'
        data = dict(papers=[old], review={'overview': '[文章](Dabc)'})
        original = copy.deepcopy(data)
        merged = merge_papers(data, [incoming, incoming])
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]['key'], 'Dabc')
        self.assertEqual(merged[0]['title_zh'], '原译文')
        self.assertFalse(merged[0]['is_new'])
        self.assertEqual(data, original)

    def test_cap_preserves_review_references_and_marks_only_new(self):
        old = [paper(f'W{i}') for i in range(100)]
        merged = merge_papers(dict(papers=old, review={'overview': '[旧文](W99)'}), [paper('W101')])
        self.assertEqual(len(merged), 100)
        self.assertIn('W99', [p['key'] for p in merged])
        self.assertEqual(sum(p['is_new'] for p in merged), 1)

    def test_two_cited_old_keys_with_same_doi_both_survive(self):
        first, second = paper('Dabc'), paper('W123')
        first['doi'] = second['doi'] = '10.123/duplicate'
        merged = merge_papers(dict(papers=[first, second], review={'overview': '[a](Dabc) [b](W123)'}), [])
        self.assertEqual([p['key'] for p in merged], ['Dabc', 'W123'])

    def test_empty_success_keeps_old_records(self):
        merged = merge_papers(dict(papers=[paper('W1')]), [])
        self.assertEqual(merged[0]['key'], 'W1')
        self.assertFalse(merged[0]['is_new'])

    def test_query_failure_never_saves_partial_success(self):
        calls = []
        def fetch(url):
            calls.append(url)
            if len(calls) == 2:
                raise JobError('request_failed')
            return {'results': []}
        with self.assertRaisesRegex(JobError, 'openalex_unavailable'):
            fetch_papers(dict(queries=['early childhood', 'preschool'], from_year=2020), fetch, lambda _: None)
        self.assertEqual(len(calls), 2)
        self.assertIn('publication_year%3A2020-', calls[0])
        self.assertIn('sort=publication_date%3Adesc', calls[0])

    def test_worker_error_uses_sanitized_code_and_version(self):
        calls = []
        target = dict(id='id', version=7, expected_updated_at='timestamp', data={})
        def fail(_):
            raise JobError('private-url-or-token')
        self.assertEqual(process_job(lambda name, body: calls.append(body), target, fail), 'error')
        self.assertEqual(calls[0]['p_error_code'], 'worker_error')
        self.assertEqual(calls[0]['p_expected_version'], 7)
        self.assertNotIn('p_papers', calls[0])

    def test_stale_version_result_is_not_reported_updated(self):
        target = dict(id='id', version=7, expected_updated_at='timestamp', data={'papers': []})
        status = process_job(lambda *_: dict(saved=False, reason='topic_changed'), target, lambda _: [])
        self.assertEqual(status, 'stale')

    def test_service_key_rejected(self):
        import base64, json
        payload = base64.urlsafe_b64encode(json.dumps({'role': 'service_role'}).encode()).decode().rstrip('=')
        self.assertFalse(anon_key('header.' + payload + '.sig'))
        self.assertFalse(anon_key('malformed'))


if __name__ == '__main__':
    unittest.main()
