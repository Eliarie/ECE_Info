#!/usr/bin/env python3
"""每周复检已保存主题；默认演练不访问文献库、不写回。不使用管理密钥。"""
import argparse
import base64
import copy
import json
import math
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request


class JobError(Exception):
    pass


def request_json(url, headers=None, body=None):
    payload = None if body is None else json.dumps(body).encode()
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=payload, headers=headers or {})
            with urllib.request.urlopen(req, timeout=30) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if attempt < 2 and (error.code == 429 or error.code >= 500):
                time.sleep(2 ** (attempt + 1))
                continue
            raise JobError('request_failed') from None
        except (OSError, ValueError):
            if attempt < 2:
                time.sleep(2 ** (attempt + 1))
                continue
            raise JobError('request_failed') from None


def anon_key(key):
    if key.startswith('sb_publishable_'):
        return True
    try:
        payload = key.split('.')[1]
        return json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4))).get('role') == 'anon'
    except (ValueError, IndexError, TypeError):
        return False


class Rpc:
    def __init__(self):
        self.url = os.environ['SUPABASE_URL'].rstrip('/')
        key = os.environ.get('SUPABASE_ANON_KEY') or os.environ['SUPABASE_KEY']
        if not self.url.startswith('https://') or not anon_key(key):
            raise JobError('anon_configuration_required')
        self.headers = {'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'}
        self.token = os.environ['INTEREST_DIGEST_JOB_TOKEN']

    def __call__(self, name, body):
        return request_json(self.url + '/rest/v1/rpc/' + name, self.headers,
                            {'p_job_token': self.token, **body})


def clean(text):
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', str(text or ''))).strip()


def doi(paper):
    return re.sub(r'^https?://(dx\.)?doi\.org/', '', str(paper.get('doi') or '').strip(), flags=re.I).lower()


def parse_work(work):
    key = str(work.get('id', '')).split('/')[-1]
    title = clean(work.get('display_name'))
    if not title or not re.fullmatch(r'W[0-9]+', key):
        return None
    location = work.get('primary_location') or {}
    venue = (location.get('source') or {}).get('display_name') or ''
    index = work.get('abstract_inverted_index') or {}
    # Bound inverted-index positions to avoid malformed upstream allocation.
    words = {p: word for word, positions in index.items() for p in positions if isinstance(p, int) and 0 <= p < 10000}
    abstract = clean(' '.join(words[p] for p in sorted(words)))[:600]
    paper_doi = doi(work)
    return dict(key=key, title=title, authors=[a['author']['display_name'] for a in work.get('authorships', [])
                if (a.get('author') or {}).get('display_name')], year=work.get('publication_year'), venue=venue,
                doi=paper_doi or None, url='https://doi.org/' + paper_doi if paper_doi else location.get('landing_page_url') or work['id'],
                cited_by=work.get('cited_by_count') or 0, abstract=abstract, core=False,
                is_review=work.get('type') == 'review' or bool(re.search(r'\b(review|meta-analy|systematic|scoping|synthesis)', title, re.I)))


def fetch_papers(data, fetch=request_json, pause=time.sleep):
    queries = data.get('queries')
    if not isinstance(queries, list) or not 1 <= len(queries) <= 3 or any(not isinstance(q, str) or not 1 <= len(q.strip()) <= 300 for q in queries):
        raise JobError('invalid_saved_search')
    filters = ['type:article|review']
    years = [data.get('from_year'), data.get('to_year')]
    if any(y is not None and (type(y) is not int or not 1900 <= y <= 2100) for y in years):
        raise JobError('invalid_saved_search')
    if any(years):
        filters.append(f'publication_year:{years[0] or ""}-{years[1] or ""}')
    scored = {}
    for query in queries:
        params = dict(search=query, filter=','.join(filters), per_page=40, sort='publication_date:desc',
                      select='id,doi,display_name,publication_year,cited_by_count,type,primary_location,authorships,abstract_inverted_index')
        if os.environ.get('OPENALEX_API_KEY'):
            params['api_key'] = os.environ['OPENALEX_API_KEY']
        elif os.environ.get('OPENALEX_EMAIL'):
            params['mailto'] = os.environ['OPENALEX_EMAIL']
        pause(0.4)
        try:
            result = fetch('https://api.openalex.org/works?' + urllib.parse.urlencode(params))
            if not isinstance(result.get('results'), list):
                raise JobError('openalex_unavailable')
            for rank, work in enumerate(result['results']):
                paper = parse_work(work)
                if not paper:
                    continue
                identity = doi(paper) or paper['key']
                score = 2 - rank / 40 + .25 * math.log10(1 + paper['cited_by'])
                if identity in scored:
                    scored[identity][1] += score
                else:
                    scored[identity] = [paper, score]
        except (JobError, TypeError, ValueError, KeyError):
            # A partial search must not advance the weekly success timestamp.
            raise JobError('openalex_unavailable') from None
    return [p for p, _ in sorted(scored.values(), key=lambda item: item[1], reverse=True)]


def merge_papers(data, incoming):
    old = copy.deepcopy(data.get('papers', []))
    by_key = {p['key']: p for p in old}
    by_doi = {doi(p): p for p in old if doi(p)}
    refreshed = []
    seen_keys, seen_dois = set(), set()
    for paper in incoming:
        previous = by_key.get(paper['key']) or by_doi.get(doi(paper))
        item = copy.deepcopy(paper)
        if previous:
            # Keep the original key so every saved review reference still resolves.
            item.update({k: previous[k] for k in ('key', 'title_zh', 'gist_zh', 'relevance', 'core') if k in previous})
        item['is_new'] = previous is None
        if item['key'] in seen_keys or (doi(item) and doi(item) in seen_dois):
            continue
        seen_keys.add(item['key'])
        if doi(item):
            seen_dois.add(doi(item))
        refreshed.append(item)
    refreshed_by_key = {p['key']: p for p in refreshed}
    # Pin review references ahead of the cap; never remove a cited old record.
    references = set(re.findall(r'\]\(([WD][0-9a-z]+)\)', json.dumps(data.get('review'), ensure_ascii=False), re.I))
    pinned = [refreshed_by_key.get(p['key'], {**p, 'is_new': False}) for p in old if p['key'] in references]
    result, keys, dois = [], set(), set()
    for p in pinned + refreshed + [{**p, 'is_new': False} for p in old]:
        if p['key'] in keys or (p['key'] not in references and doi(p) and doi(p) in dois):
            continue
        p['abstract'] = str(p.get('abstract') or '')[:600]
        result.append(p)
        keys.add(p['key'])
        if doi(p):
            dois.add(doi(p))
        if len(result) == 100:
            break
    return result


def process_job(rpc, target, fetcher=fetch_papers):
    body = dict(p_tracking_id=target['id'], p_expected_version=target['version'],
                p_expected_updated_at=target['expected_updated_at'])
    try:
        papers = merge_papers(target['data'], fetcher(target['data']))
    except (JobError, TypeError, ValueError, KeyError) as error:
        code = str(error) if str(error) in ('openalex_unavailable', 'invalid_saved_search') else 'worker_error'
        rpc('save_topic_tracking_result', {**body, 'p_error_code': code})
        return 'error'
    result = rpc('save_topic_tracking_result', {**body, 'p_papers': papers})
    return 'updated' if result.get('saved') else 'stale'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='真实查询并写回；默认仅列待办数量')
    parser.add_argument('--dry-run', action='store_true', help='显式演练（优先于 --apply）')
    parser.add_argument('--limit', type=int, default=20)
    args = parser.parse_args()
    try:
        rpc = Rpc()
        targets = rpc('list_due_topic_tracking', {'p_limit': min(50, max(1, args.limit))})
        print(f'due={len(targets)} mode={"apply" if args.apply and not args.dry_run else "dry_run"}')
        if not args.apply or args.dry_run:
            return 0
        counts = dict(updated=0, stale=0, error=0)
        for target in targets:
            try:
                counts[process_job(rpc, target)] += 1
            except Exception:
                counts['error'] += 1
        print(' '.join(f'{key}={value}' for key, value in counts.items()))
        return 1 if counts['error'] else 0
    except Exception:
        print('追踪任务失败：请检查配置、RPC或上游状态（敏感内容未输出）。')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
