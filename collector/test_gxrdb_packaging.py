import csv
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('packaging_collector', Path(__file__).with_name('gxrdb.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
ID = '00000000-0000-4000-8000-000000000001'
SCHEMAS = g.table_schemas()


def fixture(source, empty=False):
    source.mkdir(parents=True)
    request = {'serverId': 'usegalaxy-org', 'sourceEpoch': 'test', 'bundleId': ID,
               'observationGeneration': '9007199254740993', 'galaxyRelease': '26.2',
               'timestampInterpretation': 'UTC', 'maxRows': 500, 'maxRuntimeSeconds': 180,
               'maxOutputBytes': 16777216, 'selection': {'entity': 'jobs', 'mode': 'id_list', 'ids': ['195']}}
    marker = None
    cap = {'formatVersion': 1, 'galaxyRelease': '26.2', 'postgresqlVersion': '17.2',
           'gxadminVersion': '25-pre', 'exporterBuild': 'fixture-build', 'timestampInterpretation': 'UTC',
           'components': {}, 'numericMetricAllowList': [['cgroup', 'cpuacct.usage']], 'textMetrics': []}
    payloads = {
        'jobs': ['195', '2026-09-01T00:00:00.000000Z', marker, 'ok', 'fixture', 'quote",\nΩ', '', '\\N', '', marker, marker, marker, marker, 'f'],
        'numeric_metrics': ['9223372036854775807', '195', 'cgroup', 'cpuacct.usage', '9007199254740993.1234567'],
    }
    for name, payload in payloads.items():
        columns = g.source_fields(name, 1)
        cap['components'][name] = {'schemaVersion': 1, 'status': 'supported', 'columns': columns}
        with (source/(name+'.csv')).open('w', newline='') as out:
            writer = csv.writer(out, lineterminator='\n')
            writer.writerow(columns)
            if not empty:
                writer.writerow(payload)
    metadata = {'formatVersion': 1, 'selection': request['selection'], 'observedAt': '2026-11-05T00:00:00.000000Z', 'snapshotId': '1:2:', 'capabilities': cap,
                'rows': {name: 0 if empty else 1 for name in payloads}}
    g.atomic(source/'metadata.json', metadata)
    return request, payloads


class Packaging(unittest.TestCase):
    def test_values_and_retry_bytes_are_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request, payloads = fixture(root/'source')
            for target in ['bundle-a', 'bundle-b']:
                g.package_source(root/'source', root/target, request, SCHEMAS)
            self.assertEqual((root/'bundle-a/manifest.json').read_bytes(), (root/'bundle-b/manifest.json').read_bytes())
            m = json.loads((root/'bundle-a/manifest.json').read_text())
            cap = json.loads((root/'bundle-a/capabilities.json').read_text())
            self.assertEqual(cap['sourceFormatVersion'], 1)
            self.assertEqual(cap['limits']['cpuQuota'], 'unavailable_in_v1_allowlist')
            self.assertEqual(hashlib.sha256((root/'bundle-a/capabilities.json').read_bytes()).hexdigest(), m['source']['capabilitiesSha256'])
            for component in m['components']:
                part = component['parts'][0]
                data = (root/'bundle-a'/part['file']).read_bytes()
                self.assertEqual(data, (root/'bundle-b'/part['file']).read_bytes())
                self.assertEqual(hashlib.sha256(data).hexdigest(), part['sha256'])
                with gzip.open(root/'bundle-a'/part['file'], 'rt', newline='') as inp:
                    rows = [json.loads(line) for line in inp]
                self.assertEqual(rows[0]['observation_generation'], '9007199254740993')
                fields = [f['name'] for f in SCHEMAS[component['name']]][5:]
                expected = {k: v if v != '' else None for k, v in zip(fields, payloads[component['name']])}
                if component['name'] == 'jobs':
                    expected.update(imported=False, dynamic_tool_id=None, dynamic_tool_format=None, dynamic_tool_status='not_exported')
                    self.assertEqual((component['schemaVersion'], cap['components']['jobs']['schemaVersion']), (2, 2))
                self.assertEqual({k:rows[0][k] for k in fields}, expected)
            self.assertTrue((root/'source/metadata.json').exists())

    def test_dynamic_tool_columns_from_a_current_gxadmin(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request, payloads = fixture(root/'source')
            metadata = json.loads((root/'source/metadata.json').read_text())
            metadata['capabilities']['components']['jobs'] = {'schemaVersion': 2, 'status': 'supported', 'columns': g.source_fields('jobs', 2)}
            g.atomic(root/'source/metadata.json', metadata)
            with (root/'source/jobs.csv').open('w', newline='') as out:
                writer = csv.writer(out, lineterminator='\n')
                writer.writerows([g.source_fields('jobs', 2), payloads['jobs']+['12', 'GalaxyUserTool']])
            g.package_source(root/'source', root/'bundle', request, SCHEMAS)
            m = json.loads((root/'bundle/manifest.json').read_text())
            with gzip.open(root/'bundle'/m['components'][0]['parts'][0]['file'], 'rt') as inp:
                row = json.loads(inp.readline())
            self.assertEqual((row['dynamic_tool_id'], row['dynamic_tool_format'], row['dynamic_tool_status']), ('12', 'GalaxyUserTool', 'observed'))
            metadata['capabilities']['components']['jobs']['schemaVersion'] = 3
            g.atomic(root/'source/metadata.json', metadata)
            with self.assertRaisesRegex(ValueError, 'source_columns_mismatch'):
                g.package_source(root/'source', root/'other', request, SCHEMAS)

    def test_a_refresh_does_not_package_an_older_gxadmin_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request, _ = fixture(root/'source')
            request['collection'] = {'queue': 'reexport', 'reexportJobsSchema': 2}
            with self.assertRaisesRegex(ValueError, 'source_jobs_schema_older_than_reexport'):
                g.package_source(root/'source', root/'bundle', request, SCHEMAS)

    def test_a_spooled_bundle_loads_with_its_own_version_columns(self):
        names = [f['name'] for f in g.wire_schema(SCHEMAS['jobs'], 'jobs', 1)]
        self.assertEqual(names, [f['name'] for f in SCHEMAS['jobs']][:5] + g.source_fields('jobs', 1))
        self.assertEqual(g.wire_schema(SCHEMAS['jobs'], 'jobs', 2), SCHEMAS['jobs'])

    def test_empty_snapshots_remain_complete(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request, _ = fixture(root/'source', empty=True)
            g.package_source(root/'source', root/'bundle', request, SCHEMAS)
            m = json.loads((root/'bundle/manifest.json').read_text())
            self.assertEqual([c['rows'] for c in m['components']], [0, 0])
            self.assertTrue(all(c['status'] == 'complete' for c in m['components']))

    def test_incomplete_or_mismatched_source_never_finalizes(self):
        for mode in ['count', 'selection', 'columns']:
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                request, _ = fixture(root/'source')
                metadata = json.loads((root/'source/metadata.json').read_text())
                if mode == 'count':
                    metadata['rows']['numeric_metrics'] = 2
                elif mode == 'selection':
                    metadata['selection']['ids'] = ['196']
                else:
                    metadata['capabilities']['components']['jobs']['columns'].reverse()
                g.atomic(root/'source/metadata.json', metadata)
                with self.assertRaises(ValueError):
                    g.package_source(root/'source', root/'bundle', request, SCHEMAS)
                self.assertFalse((root/'bundle').exists())
                self.assertTrue((root/'source/metadata.json').exists())

    def test_crash_after_source_export_reuses_snapshot_without_another_query(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request, _ = fixture(root/'source'/ID)
            api = type('API', (), {'deadline': time.monotonic()+60, 'check_time': lambda self: None})()
            c = g.Collector({'stateDirectory': str(root), 'serverId': 'usegalaxy-org', 'sourceEpoch': 'test'}, api)
            try:
                c.state['pending'] = [ID]
                g.atomic(root/'requests'/(ID+'.json'), request)
                with patch.object(g, 'package_source', side_effect=SystemExit(75)), patch.object(g.subprocess, 'Popen') as process:
                    with self.assertRaises(SystemExit):
                        c.recover_and_upload()
                    process.assert_not_called()
                (root/'.packaging-interrupted').mkdir()
                (root/'.packaging-interrupted/partial.csv.gz').write_bytes(b'incomplete')
                c.clean()
                self.assertFalse((root/'.packaging-interrupted').exists())
                self.assertTrue((root/'source'/ID/'metadata.json').exists())
                with patch.object(c, 'upload', return_value=False), patch.object(g.subprocess, 'Popen') as process:
                    c.recover_and_upload()
                    process.assert_not_called()
                self.assertTrue((root/'spool'/ID/'manifest.json').exists())
                self.assertFalse((root/'source'/ID).exists())
                self.assertEqual(c.state['pending'], [ID])
                self.assertIsNone(c.state['checkpoint'])
            finally:
                c.lock.close()


if __name__ == '__main__':
    unittest.main()


def family_fixture(source, selection, rows, floor=None):
    source.mkdir(parents=True)
    request = {'serverId': 'usegalaxy-org', 'sourceEpoch': 'test', 'bundleId': ID,
               'observationGeneration': '7', 'timestampInterpretation': 'UTC', 'maxRows': 500,
               'maxRuntimeSeconds': 180, 'maxOutputBytes': 16777216, 'selection': selection, 'components': list(rows)}
    if floor:
        request['collection'] = {'floor': floor}
    cap = {'formatVersion': 1, 'galaxyRelease': '26.2', 'postgresqlVersion': '17.2', 'gxadminVersion': 'branch',
           'exporterBuild': 'fixture-build', 'timestampInterpretation': 'UTC', 'components': {}}
    for name, payload in rows.items():
        columns = g.source_fields(name, 1)
        cap['components'][name] = {'schemaVersion': 1, 'status': 'supported', 'columns': columns}
        with (source/(name+'.csv')).open('w', newline='') as out:
            writer = csv.writer(out, lineterminator='\n')
            writer.writerow(columns)
            writer.writerows(payload)
    g.atomic(source/'metadata.json', {'formatVersion': 1, 'selection': selection, 'components': list(rows),
        'observedAt': '2026-12-10T00:00:00.000000Z', 'snapshotId': '1:2:', 'capabilities': cap,
        'rows': {name: len(payload) for name, payload in rows.items()}})
    return request


def bundle_rows(bundle, name):
    m = json.loads((bundle/'manifest.json').read_text())
    component = next(x for x in m['components'] if x['name'] == name)
    with gzip.open(bundle/component['parts'][0]['file'], 'rt', newline='') as inp:
        return [json.loads(line) for line in inp]


class FamilyPackaging(unittest.TestCase):
    def test_job_children_follow_the_job_floor(self):
        job = lambda i, created: [i, created, created, 'ok', 'tool', '1', '26.2', 'local', 'h', 'r', '5', '0', '', 'f']
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = family_fixture(root/'source', {'entity': 'jobs', 'mode': 'id_range', 'lowExclusive': '0', 'highInclusive': '2'}, {
                'jobs': [job('1', '2025-12-31T23:00:00.000000Z'), job('2', '2026-01-01T01:00:00.000000Z')],
                'job_states': [['10', '1', '2025-12-31T23:00:00.000000Z', 'ok'], ['11', '2', '2026-01-01T01:00:00.000000Z', 'ok']],
                'failure_evidence': [['1', 'job_messages', '0', 'exit_code', '137', '1.1', '', '', 'unknown', 'observed'],
                                     ['2', 'job_messages', '0', '', '', '', '', '', 'unknown', 'invalid_encoding']]},
                floor='2026-01-01T00:00:00+00:00')
            g.package_source(root/'source', root/'bundle', request, SCHEMAS)
            m = json.loads((root/'bundle/manifest.json').read_text())
            self.assertEqual(m['requestedComponents'], ['jobs', 'job_states', 'failure_evidence'])
            for name in m['requestedComponents']:
                self.assertEqual({r['job_id'] for r in bundle_rows(root/'bundle', name)}, {'2'})
            self.assertEqual(bundle_rows(root/'bundle', 'failure_evidence')[0]['evidence_status'], 'invalid_encoding')

    def test_users_and_activity_are_not_floor_filtered(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            users = family_fixture(root/'users-source', {'entity': 'users', 'mode': 'id_range', 'lowExclusive': '0', 'highInclusive': '2'},
                {'users': [['1', '2015-06-01T08:00:00.000000Z', '', 'f', 'f', 't'], ['2', '2026-11-06T07:00:00.000000Z', '', 't', 'f', 'f']]},
                floor='2026-01-01T00:00:00+00:00')
            g.package_source(root/'users-source', root/'users', users, SCHEMAS)
            rows = bundle_rows(root/'users', 'users')
            self.assertEqual([r['user_id'] for r in rows], ['1', '2'])
            self.assertEqual((rows[0]['deleted'], rows[1]['deleted'], rows[0]['update_time']), (False, True, None))
            activity = family_fixture(root/'activity-source', {'entity': 'job_activity', 'mode': 'id_range', 'lowExclusive': '0', 'highInclusive': '500000'},
                {'user_activity': [['1', '2016-03-01', 'f', '4'], ['1', '2016-03-01', '', '1']]}, floor='2026-01-01T00:00:00+00:00')
            g.package_source(root/'activity-source', root/'activity', activity, SCHEMAS)
            rows = bundle_rows(root/'activity', 'user_activity')
            self.assertEqual([(r['activity_date'], r['imported'], r['job_count']) for r in rows], [('2016-03-01', False, '4'), ('2016-03-01', None, '1')])

    def test_source_component_set_must_match_the_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = family_fixture(root/'source', {'entity': 'users', 'mode': 'id_range', 'lowExclusive': '0', 'highInclusive': '1'},
                {'users': [['1', '', '', 'f', 'f', 't']]})
            request['components'] = ['users', 'jobs']
            with self.assertRaisesRegex(ValueError, 'source_components_mismatch'):
                g.package_source(root/'source', root/'bundle', request, SCHEMAS)


class DatasetPackaging(unittest.TestCase):
    def test_dataset_features_follow_eligible_links(self):
        job = lambda i, created: [i, created, created, 'ok', 'tool', '1', '26.2', 'local', 'h', 'r', '5', '0', '', 'f']
        link = lambda assoc, job_id, instance, version: ['job_to_input_dataset', assoc, job_id, 'input', 'input1', 'hda', instance, '90', version, 'resolved']
        feature = lambda instance, version: ['hda', instance, '90', version, '3', 'matched_current', 'txt', '["hg38"]', 'available', '6', '6', 'ok', 'f', 'f', 'json_utf8', 'available', '', 'matched_recorded_version']
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            request = family_fixture(root/'source', {'entity': 'jobs', 'mode': 'id_range', 'lowExclusive': '0', 'highInclusive': '2'}, {
                'jobs': [job('1', '2025-12-31T23:00:00.000000Z'), job('2', '2026-01-01T01:00:00.000000Z')],
                'numeric_metrics': [],
                'job_datasets': [link('10', '1', '11', '3'), link('11', '2', '12', '3'),
                                 ['job_to_input_dataset', '12', '2', 'input', 'gone', 'hda', '', '', '', 'missing_reference']],
                'dataset_features': [feature('11', '3'), feature('12', '3')],
                'dataset_numeric_features': [['hda', '11', '3', '3', 'matched_current', 'data_lines', '1', 'count', 'available'],
                                             ['hda', '12', '3', '3', 'matched_current', 'data_lines', '0', 'count', 'ambiguous_default']]},
                floor='2026-01-01T00:00:00+00:00')
            g.package_source(root/'source', root/'bundle', request, SCHEMAS)
            self.assertEqual([r['association_id'] for r in bundle_rows(root/'bundle', 'job_datasets')], ['11', '12'])
            self.assertEqual([r['dataset_instance_id'] for r in bundle_rows(root/'bundle', 'dataset_features')], ['12'])
            self.assertEqual([(r['dataset_instance_id'], r['value_status']) for r in bundle_rows(root/'bundle', 'dataset_numeric_features')], [('12', 'ambiguous_default')])
