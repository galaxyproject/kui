import csv
from datetime import datetime, timezone
import gzip
import json
from pathlib import Path
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

import gxrdb as g
import gxrdb_lifecycle as lifecycle
from gxrdb_lifecycle import Monthly, apply_observation, initialize


class Source:
    def __init__(self, api):
        self.api = api
        self.now = '2026-11-01T01:30:00Z'
        self.jobs = {}
        self.users = {}
        self.requests = []
        self.jobs_schema = 1

    def popen(self, args, **kwargs):
        request = json.loads(Path(args[-2]).read_text())
        output = Path(args[-1]); output.mkdir(parents=True)
        selection = request['selection']
        if selection['entity'] != 'jobs':
            return self.family(request, output)
        ids = set(selection['ids']) if selection['mode']=='id_list' else {
            x for x in self.jobs if int(selection['lowExclusive'])<int(x)<=int(selection['highInclusive'])}
        rows = {name:[] for name in request.get('components', ['jobs','numeric_metrics'])}
        schemas = g.table_schemas()
        components = {}
        for identity in sorted(ids,key=int):
            if identity not in self.jobs:
                continue
            record = self.jobs[identity]
            rows['jobs'].append({**record,'job_id':identity})
            if record['state_raw']=='ok':
                rows['numeric_metrics'].extend([
                    {'metric_id':str(int(identity)*2),'job_id':identity,'plugin':'core','metric_name':'runtime_seconds','metric_value_raw':'3600'},
                    {'metric_id':str(int(identity)*2+1),'job_id':identity,'plugin':'core','metric_name':'galaxy_slots','metric_value_raw':'2'}])
        for name,data in rows.items():
            version = self.jobs_schema if name == 'jobs' else 1
            fields = g.source_fields(name, version)
            components[name] = {'columns':fields,'schemaVersion':version,'status':'supported'}
            with (output/(name+'.csv')).open('w',newline='') as f:
                writer = csv.DictWriter(f,fields,lineterminator='\n');writer.writeheader();writer.writerows(data)
        cap = {'formatVersion':1,'galaxyRelease':'26.2','postgresqlVersion':'17.2','gxadminVersion':'test','exporterBuild':'test',
               'timestampInterpretation':'UTC','components':components,'numericMetricAllowList':[],'textMetrics':[]}
        g.atomic(output/'metadata.json',{'formatVersion':1,'selection':selection,'components':list(rows),'observedAt':self.now,'snapshotId':'1:2:',
            'capabilities':cap,'rows':{k:len(v) for k,v in rows.items()}})
        self.requests.append(request)
        return type('Process',(),{'wait':lambda self,**kwargs:0})()


    def family(self, request, output):
        selection = request['selection']
        self.requests.append(request)
        if selection['entity'] == 'storage':
            name, data = 'storage', [{'observation_time':self.now,'known_bytes':'1000','included_dataset_count':'3','unknown_size_count':'1',
                'fallback_size_count':'0','scope_exception_count':'0','definition_version':'dataset-storage-v1'}]
        elif selection['entity'] == 'users':
            low, high = int(selection['lowExclusive']), int(selection['highInclusive'])
            name, data = 'users', [{'user_id':i,'create_time':u['create_time'],'update_time':'','deleted':'f','purged':'f','active':'t'}
                for i,u in sorted(self.users.items(),key=lambda x:int(x[0])) if low<int(i)<=high]
        else:
            low, high = int(selection['lowExclusive']), int(selection['highInclusive'])
            totals = {}
            for i,j in self.jobs.items():
                if low<int(i)<=high and j.get('user_id'):
                    key = (j['user_id'], j['create_time'][:10])
                    totals[key] = totals.get(key,0)+1
            name, data = 'user_activity', [{'user_id':u,'activity_date':d,'imported':'f','job_count':str(n)} for (u,d),n in sorted(totals.items())]
        fields = g.source_fields(name, 1)
        with (output/(name+'.csv')).open('w',newline='') as f:
            writer = csv.DictWriter(f,fields,lineterminator='\n');writer.writeheader();writer.writerows(data)
        cap = {'formatVersion':1,'galaxyRelease':'26.2','postgresqlVersion':'17.2','gxadminVersion':'test','exporterBuild':'test',
               'timestampInterpretation':'UTC','components':{name:{'columns':fields,'schemaVersion':1,'status':'supported'}}}
        g.atomic(output/'metadata.json',{'formatVersion':1,'selection':selection,'components':[name],'observedAt':self.now,'snapshotId':'1:2:',
            'capabilities':cap,'rows':{name:len(data)}})
        return type('Process',(),{'wait':lambda self,**kwargs:0})()


class API:
    def __init__(self):
        self.deadline = time.monotonic()+3600
        self.remaining = 4294967296
        self.jobs = {}
        self.parts = {}
        self.load_calls = {}
        self.receipts = {}

    def check_time(self):
        if time.monotonic()>=self.deadline:
            raise ValueError('run_budget_exceeded')

    def query(self, sql, params=None):
        self.check_time()
        if 'manifest_json,pending_jobs_json' in sql:
            return sorted([r for r in self.receipts.values() if int(r['generation'])>int(params['after'])],key=lambda r:int(r['generation']))[:100]
        if 'MAX(observation_generation)' in sql:
            assert '.jobs`' not in sql and '.numeric_metrics`' not in sql
            generations=[int(row['observation_generation']) for rows in self.parts.values() for row in rows if 'manifest_json' in row]
            generations+=[int(r['generation']) for r in self.receipts.values()]
            return [{'generation':str(max(generations,default=0))}]
        return [{'status':self.receipts[params['id']].get('status','accepted')}] if params['id'] in self.receipts else []

    def wait(self, identity):
        return self.jobs.get(identity)

    def load(self, path, table, schema, identity, *args):
        self.load_calls[identity] = self.load_calls.get(identity,0)+1
        opener = gzip.open if path.name.endswith('.gz') else open
        with opener(path,'rt') as f:
            self.parts[identity] = [json.loads(line) for line in f]
        self.jobs[identity] = {'status':{'state':'DONE'}}
        return self.jobs[identity]

    def accept(self, high=None):
        for rows in list(self.parts.values()):
            for row in rows:
                if 'manifest_json' not in row:
                    continue
                m=json.loads(row['manifest_json'])
                if high is not None and m['selection'].get('highInclusive')!=high:
                    continue
                jobs=[j for values in self.parts.values() for j in values if 'state_raw' in j and j['bundle_id']==m['bundleId']]
                pending=[{'id':j['job_id'],'month':j['create_time'][:7]} for j in jobs if not g.settled(j,m['observedAt'],g.contract()['jobStates'])]
                self.receipts[m['bundleId']]={'generation':m['observationGeneration'],'manifest_json':row['manifest_json'],'pending_jobs_json':json.dumps(pending)}


class LifecycleCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.api=API();self.source=Source(self.api)
        sample=json.loads((Path(__file__).parent/'gxrdb.conf.sample.json').read_text())
        sample.update(stateDirectory=str(self.root),maxRangeWidth=2,maxRows=2,acceptedGraceSeconds=0,gxadmin='gxadmin')
        sample['monthly']['floorMarginIds']=1
        sample['monthly']['backfill']['bundles']=1
        self.config=sample;self.c=None
        self.source.jobs={
            '1':{'create_time':'2025-12-31T00:00:00Z','state_raw':'ok','update_time':'2025-12-31T01:00:00Z'},
            '2':{'create_time':'2026-01-01T00:00:00Z','state_raw':'skipped','update_time':'2026-01-01T01:00:00Z'},
            '3':{'create_time':'2026-02-01T00:00:00Z','state_raw':'paused','update_time':'2026-10-15T00:00:00Z'},
            '4':{'create_time':'2026-02-02T00:00:00Z','state_raw':'running','update_time':'2026-10-30T00:00:00Z'}}
        self.patch=patch.object(g.subprocess,'Popen',side_effect=self.source.popen);self.patch.start()
        self.capabilities=patch.object(lifecycle,'source_jobs_schema',side_effect=lambda c:self.source.jobs_schema);self.capabilities.start()

    def tearDown(self):
        if self.c:self.c.lock.close()
        self.patch.stop();self.capabilities.stop();self.tmp.cleanup()

    def restart(self):
        if self.c:self.c.lock.close()
        self.c=g.Collector(self.config,self.api)
        return Monthly(self.c)

    def run_cycle(self, month='11', high='4', year=2026):
        self.source.now=f'{year}-{month}-01T01:30:00Z'
        return self.restart().run({'createdBefore':f'{year}-{month}-01T00:00:00Z','maxId':high,'floorId':'2','floor':'2026-01-01T00:00:00Z'},datetime.fromisoformat(self.source.now))



class Lifecycle(LifecycleCase):
    def test_backfill_acceptance_pending_refresh_and_state_loss(self):
        self.run_cycle()
        self.assertEqual(self.c.state['lifecycle']['backfillWatermark'],'0')
        self.api.accept();self.run_cycle()
        self.assertEqual(self.c.state['lifecycle']['backfillWatermark'],'2')
        self.api.accept();self.run_cycle()
        self.assertEqual(self.c.state['lifecycle']['backfillWatermark'],'4')
        self.assertEqual(self.c.state['pendingJobs'],['3','4'])
        self.assertFalse(any(j.get('job_id')=='1' for rows in self.api.parts.values() for j in rows))
        self.source.jobs['4'].update(state_raw='ok',update_time='2026-11-15T00:00:00Z')
        self.source.jobs['3']['update_time']='2026-11-15T00:00:00Z'
        self.source.jobs['5']={'create_time':'2026-11-20T00:00:00Z','state_raw':'skipped','update_time':'2026-11-20T01:00:00Z'}
        self.run_cycle('12','5');self.api.accept();self.run_cycle('12','5')
        self.assertEqual(self.c.state['pendingJobs'],['3'])
        self.assertEqual(Monthly(self.c).progress()['pendingByMonth'],{'2026-02':1})
        saved=json.loads(json.dumps(self.c.state['lifecycle']))
        (self.root/'state.json').unlink()
        recovered=self.restart();recovered.restore()
        self.assertEqual(self.c.state['lifecycle'],saved)
        self.assertEqual(self.c.state['pendingJobs'],['3'])
        self.run_cycle('01','5',year=2027);self.api.accept();self.run_cycle('01','5',year=2027)
        self.assertEqual(self.c.state['pendingJobs'],[])

    def test_lost_load_response_preserves_queue_and_reuses_load(self):
        original=self.api.load
        def lose_response(*args):
            original(*args)
            raise ConnectionError('lost response')
        with patch.object(self.api,'load',side_effect=lose_response):
            with self.assertRaises(ConnectionError):self.run_cycle()
        first_job=next(iter(self.api.jobs))
        self.assertEqual(self.c.state['lifecycle']['backfillWatermark'],'0')
        self.run_cycle();self.api.accept();self.run_cycle()
        self.assertIn(first_job,self.api.jobs)
        self.assertEqual(self.api.load_calls[first_job],1)
        self.assertEqual(self.c.state['lifecycle']['backfillWatermark'],'4')

    def test_state_loss_does_not_skip_an_unaccepted_gap(self):
        self.config['monthly']['backfill']['bundles']=3
        self.run_cycle(high='6')
        self.api.accept(high='6')
        (self.root/'state.json').unlink()
        restored=self.restart();restored.restore()
        self.assertEqual(self.c.state['lifecycle']['backfillWatermark'],'0')
        self.assertEqual(restored.next_selection('backfill')['lowExclusive'],'0')
        self.assertEqual(self.c.state['lifecycle']['ranges']['backfill'],[[4,6]])

    def test_bounds_must_have_one_hour_lag(self):
        monthly=self.restart()
        with self.assertRaisesRegex(ValueError,'too_recent'):
            monthly.run({'createdBefore':'2026-11-01T01:00:00Z','maxId':'4','floorId':'2','floor':'2026-01-01T00:00:00Z'},datetime.fromisoformat('2026-11-01T01:30:00Z'))

    def test_automatic_source_bounds(self):
        calls=[]
        def lookup(command, **kwargs):
            calls.append(command)
            output={'entity':'jobs','maxId':'4','createdBefore':'2026-11-01T00:30:00.000000Z'}
            if len(command)==5:
                output.update(floor='2026-01-01T00:00:00.000000Z',floorId='2')
            return subprocess.CompletedProcess(command,0,('noise\n'+json.dumps(output)+'\n').encode(),b'')
        self.source.now='2026-11-01T01:30:00Z'
        with patch.object(lifecycle.subprocess,'run',side_effect=lookup):
            self.restart().run(None,datetime.fromisoformat(self.source.now))
            self.api.accept()
            self.restart().run(None,datetime.fromisoformat(self.source.now))
        self.assertEqual(calls[0][:3],['gxadmin','galaxy','job-observation-bounds'])
        self.assertEqual(calls[0][3],'2026-11-01T00:30:00+00:00')
        self.assertEqual(calls[0][4],'2026-01-01T00:00:00+00:00')
        self.assertEqual(len(calls[1]),4)
        self.assertEqual(self.c.state['lifecycle']['backfillStart'],'0')

    def test_floor_compared_by_value(self):
        monthly=self.restart()
        with self.assertRaisesRegex(ValueError,'source_floor_mismatch'):
            monthly.run({'createdBefore':'2026-11-01T00:00:00Z','maxId':'4','floorId':'2','floor':'2026-02-01T00:00:00.000000Z'},datetime.fromisoformat('2026-11-01T01:30:00Z'))

    def test_reserved_backfill_runs_after_discovery_budget_exhaustion(self):
        self.source.jobs['8']={'create_time':'2026-10-05T00:00:00Z','state_raw':'ok','update_time':'2026-10-05T01:00:00Z'}
        self.run_cycle(high='8');self.api.accept();self.run_cycle(high='8');self.api.accept()
        self.config['monthly']['discovery']['bundles']=1
        result=self.run_cycle('12','12')
        self.assertEqual(result['queues']['discovery']['status'],'budget_limited')
        self.assertEqual(result['queues']['backfill']['submitted'],1)

    def test_source_timeout_does_not_consume_backfill_reservation(self):
        self.source.jobs['8']={'create_time':'2026-10-05T00:00:00Z','state_raw':'ok','update_time':'2026-10-05T01:00:00Z'}
        self.run_cycle(high='8');self.api.accept();self.run_cycle(high='8');self.api.accept()
        original=self.api.check_time
        def check_time():
            if getattr(self.c,'active_queue',None)=='discovery':
                raise ValueError('source_run_budget_exceeded')
            original()
        with patch.object(self.api,'check_time',side_effect=check_time):
            result=self.run_cycle('12','12')
        self.assertEqual(result['queues']['discovery']['status'],'source_run_budget_exceeded')
        self.assertEqual(result['queues']['backfill']['submitted'],1)


class FamilyQueues(LifecycleCase):
    def run_families(self):
        self.source.now='2026-11-01T01:30:00Z'
        bounds={'createdBefore':'2026-11-01T00:00:00Z','maxId':'4','floorId':'2','floor':'2026-01-01T00:00:00Z','maxUserId':'3','activityFloorId':'1'}
        return self.restart().run(bounds,datetime.fromisoformat(self.source.now))

    def test_users_and_activity_progress_and_recover(self):
        self.config['monthly']['families']={'users':True,'activity':True}
        self.config['monthly']['activityRangeWidth']=2
        self.source.users={'1':{'create_time':'2015-06-01T00:00:00Z'},'2':{'create_time':'2026-01-05T00:00:00Z'},'3':{'create_time':'2026-11-01T00:00:00Z'}}
        for i,user in [('1','2'),('2','2'),('3','3'),('4','3')]:
            self.source.jobs[i]['user_id']=user
        result=self.run_families()
        self.assertEqual(result['queues']['users'],{'submitted':2,'status':'awaiting_acceptance'})
        self.assertEqual(result['queues']['activity'],{'submitted':2,'status':'awaiting_acceptance'})
        requests=[json.loads(p.read_text()) for p in (self.root/'requests').glob('*.json') if not p.name.endswith('.source.json')]
        family={(r['selection']['entity'],r['selection']['lowExclusive'],r['selection']['highInclusive']):r for r in requests if r['selection']['entity']!='jobs'}
        self.assertEqual(sorted(family),[('job_activity','0','2'),('job_activity','2','4'),('users','0','2'),('users','2','3')])
        self.assertEqual(family[('users','0','2')]['components'],['users'])
        self.assertEqual(family[('job_activity','0','2')]['maxRows'],2000000)
        self.assertEqual(family[('job_activity','0','2')]['collection']['activityEnd'],'4')
        self.assertEqual(family[('job_activity','0','2')]['collection']['activityFloor'],'2016-01-01T00:00:00Z')
        pending_before=list(self.c.state['pendingJobs'])
        self.api.accept();self.run_families()
        lifecycle=self.c.state['lifecycle']
        self.assertEqual((lifecycle['usersWatermark'],lifecycle['activityWatermark'],lifecycle['activityStart'],lifecycle['activityEnd']),('3','4','0','4'))
        self.assertEqual(lifecycle['cycle']['usersHigh'],'3')
        self.assertTrue(set(pending_before)<=set(self.c.state['pendingJobs'])|{'4'})
        saved=json.loads((self.root/'state.json').read_text())
        (self.root/'state.json').unlink()
        self.c.lock.close();self.c=g.Collector(self.config,self.api);Monthly(self.c).restore()
        restored=self.c.state['lifecycle']
        for key in ['usersWatermark','activityWatermark','activityStart','activityEnd','watermark','backfillWatermark']:
            self.assertEqual(restored.get(key),saved['lifecycle'].get(key),key)
        self.assertEqual(self.c.state['pendingJobs'],saved['pendingJobs'])

    def test_rejected_family_retry_keeps_its_settings_and_current_lineage(self):
        self.config['monthly']['families']={'users':False,'activity':True}
        self.config['monthly']['activityRangeWidth']=2
        self.run_families()
        identity=next(i for i in self.c.state['pending'] if json.loads((self.root/'requests'/(i+'.json')).read_text())['selection']['entity']=='job_activity')
        manifest=json.loads((self.root/'spool'/identity/'manifest.json').read_text())
        self.api.receipts[identity]={'generation':manifest['observationGeneration'],'status':'rejected'}
        self.c.state['lifecycle']['cycle']['month']='2026-12'
        retry=self.c.retry_rejected(identity)
        self.assertEqual((retry['components'],retry['queue'],retry['limits']['maxRows'],retry['limits']['maxRangeWidth']),(['user_activity'],'activity',2000000,2))
        self.c.collect(retry['selection'],Monthly(self.c).context(retry['queue']),retry['components'],retry['limits'])
        requests=[json.loads(p.read_text()) for p in (self.root/'requests').glob('*.json') if not p.name.endswith('.source.json')]
        new=[r for r in requests if r['selection']==retry['selection'] and r['bundleId']!=identity]
        self.assertEqual(len(new),1)
        self.assertEqual((new[0]['components'],new[0]['maxRows'],new[0]['collection']['queue'],new[0]['collection']['cycle']),(['user_activity'],2000000,'activity','2026-12'))
        self.assertGreater(int(new[0]['observationGeneration']),int(manifest['observationGeneration']))

    def test_job_bundles_require_metrics(self):
        self.config['monthly']['jobComponents']=['jobs','job_states']
        with self.assertRaisesRegex(ValueError,'invalid_monthly_policy'):
            self.restart()
            Monthly(self.c)
        self.config['monthly']['jobComponents']=['jobs','numeric_metrics']
        with self.assertRaisesRegex(ValueError,'job_bundles_require_metrics'):
            self.restart().collector.collect({'entity':'jobs','mode':'id_list','ids':['2']},components=['jobs','job_states'])

    def test_storage_is_observed_once_per_cycle(self):
        self.config['monthly']['families']={'storage':True}
        result=self.run_families()
        self.assertEqual(result['queues']['storage'],{'submitted':1,'status':'awaiting_acceptance'})
        request=next(r for r in self.source.requests if r['selection']['entity']=='storage')
        self.assertEqual((request['components'],request['statementTimeoutMs'],request['maxRuntimeSeconds']),(['storage'],600000,900))
        self.assertEqual(self.run_families()['queues']['storage'],{'submitted':0,'status':'awaiting_acceptance'})
        self.api.accept();result=self.run_families()
        self.assertEqual(result['queues']['storage'],{'submitted':0,'status':'complete'})
        self.assertTrue(result['progress']['storageObserved'])
        self.assertEqual(sum(r['selection']['entity']=='storage' for r in self.source.requests),1)
        (self.root/'state.json').unlink()
        self.c.lock.close();self.c=g.Collector(self.config,self.api);Monthly(self.c).restore()
        self.assertTrue(self.c.state['lifecycle']['cycle']['storageObserved'])
        self.api.accept()
        self.source.now='2026-12-01T01:30:00Z'
        bounds={'createdBefore':'2026-12-01T00:00:00Z','maxId':'4','floorId':'2','floor':'2026-01-01T00:00:00Z'}
        result=self.restart().run(bounds,datetime.fromisoformat(self.source.now))
        self.assertEqual(result['queues']['storage']['submitted'],1)

    def test_generation_lookup_uses_the_run_budget_not_a_small_queue_budget(self):
        self.config['monthly']['families']={'storage':True}
        self.config['monthly']['storage']={'bundles':1,'seconds':900,'queryBytes':1}
        budgets=[]
        query=self.api.query
        def recording(sql, params=None):
            if 'MAX(observation_generation)' in sql:
                budgets.append(self.api.remaining)
            return query(sql, params)
        self.api.query=recording
        self.assertEqual(self.run_families()['queues']['storage']['submitted'],1)
        self.assertEqual(budgets,[4294967296])

    def test_configured_statement_timeout_reaches_job_exports(self):
        self.config['statementTimeoutMs']=300000
        self.run_cycle()
        job=next(r for r in self.source.requests if r['selection']['entity']=='jobs')
        self.assertEqual(job['statementTimeoutMs'],300000)

    def test_disabled_families_do_not_run(self):
        result=self.run_cycle()
        self.assertEqual(result['queues']['storage'],{'submitted':0,'status':'disabled'})
        self.assertEqual(result['queues']['users'],{'submitted':0,'status':'disabled'})
        self.assertEqual(result['queues']['activity'],{'submitted':0,'status':'disabled'})
        self.assertNotIn('activityStart',self.c.state['lifecycle'])


class Reexport(LifecycleCase):
    def accept_and_run(self, month='11', high='4'):
        self.api.accept()
        return self.run_cycle(month, high)

    def test_new_job_components_reexport_the_collected_range_once(self):
        self.config['monthly']['backfill']['bundles']=8
        self.run_cycle();self.accept_and_run()
        lifecycle=self.c.state['lifecycle']
        self.assertEqual((lifecycle['backfillWatermark'],lifecycle['componentsCollected']),('4',['jobs','numeric_metrics']))
        self.assertNotIn('reexportStart',lifecycle)
        self.config['monthly']['jobComponents']=['jobs','numeric_metrics','job_states']
        self.source.requests.clear()
        result=self.run_cycle()
        self.assertEqual(result['queues']['reexport']['status'],'awaiting_acceptance')
        reexports=[r for r in self.source.requests if r['selection']['entity']=='jobs']
        self.assertEqual([(r['selection']['lowExclusive'],r['selection']['highInclusive'],r['components']) for r in reexports],
            [('0','2',['jobs','numeric_metrics','job_states']),('2','4',['jobs','numeric_metrics','job_states'])])
        saved=json.loads((self.root/'state.json').read_text())
        self.assertEqual(saved['lifecycle']['reexportEnd'],'4')
        (self.root/'state.json').unlink()
        self.api.accept(high='2')
        self.restart();Monthly(self.c).restore()
        restored=self.c.state['lifecycle']
        self.assertEqual((restored['reexportStart'],restored['reexportWatermark'],restored['reexportEnd']),('0','2','4'))
        # The unaccepted (2, 4] bundle is replayed under a new generation after the state loss.
        self.accept_and_run();self.accept_and_run()
        lifecycle=self.c.state['lifecycle']
        self.assertEqual(lifecycle['componentsCollected'],['jobs','numeric_metrics','job_states'])
        self.assertNotIn('reexportStart',lifecycle)
        self.source.requests.clear()
        self.run_cycle()
        self.assertEqual([r for r in self.source.requests if r['selection']['mode']=='id_range'],[])

    def test_a_newer_gxadmin_refreshes_only_the_jobs_columns_once(self):
        self.config['monthly']['backfill']['bundles']=8
        self.config['monthly']['jobComponents']=['jobs','numeric_metrics','job_states']
        self.run_cycle();self.accept_and_run()
        lifecycle=self.c.state['lifecycle']
        self.assertEqual((lifecycle['backfillWatermark'],lifecycle['jobsSchemaCollected']),('4',1))
        self.assertNotIn('reexportStart',lifecycle)
        self.source.jobs_schema=2
        self.source.requests.clear()
        self.run_cycle()
        reexports=[r for r in self.source.requests if r['selection']['mode']=='id_range']
        self.assertEqual([(r['selection']['lowExclusive'],r['selection']['highInclusive'],r['components']) for r in reexports],
            [('0','2',['jobs','numeric_metrics']),('2','4',['jobs','numeric_metrics'])])
        (self.root/'state.json').unlink()
        self.api.accept(high='2')
        self.restart();Monthly(self.c).restore()
        restored=self.c.state['lifecycle']
        self.assertEqual((restored['reexportWatermark'],restored['reexportJobsSchema'],restored['jobsSchemaCollected']),('2',2,1))
        self.accept_and_run();self.accept_and_run()
        lifecycle=self.c.state['lifecycle']
        self.assertEqual((lifecycle['componentsCollected'],lifecycle['jobsSchemaCollected']),(['jobs','numeric_metrics','job_states'],2))
        self.assertNotIn('reexportStart',lifecycle)
        jobs=[j for name,rows in self.api.parts.items() if '_jobs_' in name for j in rows]
        self.assertEqual({j['dynamic_tool_status'] for j in jobs},{'observed','not_exported'})
        self.source.requests.clear()
        self.run_cycle()
        self.assertEqual([r for r in self.source.requests if r['selection']['mode']=='id_range'],[])

    def test_a_site_starting_on_a_current_gxadmin_needs_no_refresh(self):
        self.config['monthly']['backfill']['bundles']=8
        self.source.jobs_schema=2
        self.run_cycle();self.accept_and_run()
        self.source.requests.clear()
        self.accept_and_run()
        lifecycle=self.c.state['lifecycle']
        self.assertEqual((lifecycle['backfillWatermark'],lifecycle['jobsSchemaCollected']),('4',2))
        self.assertNotIn('reexportStart',lifecycle)
        self.assertEqual([r for r in self.source.requests if r['selection']['mode']=='id_range'],[])

    def test_an_empty_collected_range_upgrades_without_a_refresh(self):
        self.source.now='2026-11-01T01:30:00Z'
        bounds={'createdBefore':'2026-11-01T00:00:00Z','maxId':'4','floorId':None,'floor':'2026-01-01T00:00:00Z'}
        self.restart().run(bounds,datetime.fromisoformat(self.source.now))
        self.assertEqual(self.c.state['lifecycle']['backfillStart'],'4')
        self.source.jobs_schema=2
        self.restart().run(bounds,datetime.fromisoformat(self.source.now))
        lifecycle=self.c.state['lifecycle']
        self.assertEqual(lifecycle['jobsSchemaCollected'],2)
        self.assertNotIn('reexportStart',lifecycle)

    def test_a_late_bundle_does_not_restart_a_finished_reexport(self):
        context={'cycle':'2026-11','cutoff':'c','target':'4','floor':'f','discoveryBase':'4','backfillStart':'0','backfillEnd':'4',
                 'queue':'activity','componentsCollected':['jobs','numeric_metrics'],'reexportStart':'0','reexportEnd':'4',
                 'reexportComponents':['jobs','numeric_metrics','job_states']}
        state={'pendingJobs':[]}
        apply_observation(state,{'collection':context,'selection':{'entity':'jobs','mode':'id_range','lowExclusive':'0','highInclusive':'4'}},[])
        self.assertEqual(state['lifecycle']['reexportWatermark'],'0')
        apply_observation(state,{'collection':{**context,'queue':'reexport'},'selection':{'entity':'jobs','mode':'id_range','lowExclusive':'0','highInclusive':'4'}},[])
        self.assertNotIn('reexportStart',state['lifecycle'])
        apply_observation(state,{'collection':context,'selection':{'entity':'user_activity','mode':'id_range','lowExclusive':'4','highInclusive':'8'}},[])
        self.assertNotIn('reexportStart',state['lifecycle'])
        self.assertEqual(state['lifecycle']['componentsCollected'],['jobs','numeric_metrics','job_states'])

    def test_reexport_waits_for_the_backfill(self):
        self.config['monthly']['jobComponents']=['jobs','numeric_metrics','job_states']
        self.run_cycle()
        self.assertNotIn('reexportStart',self.c.state['lifecycle'])
        self.assertEqual(self.c.state['lifecycle']['componentsCollected'],['jobs','numeric_metrics','job_states'])


class ManualSelection(LifecycleCase):
    def test_manual_selections_use_the_configured_settings(self):
        self.config['monthly']['jobComponents']=['jobs','numeric_metrics','job_datasets','dataset_features']
        self.config['monthly']['activityRangeWidth']=7
        monthly=Monthly(self.restart().collector)
        self.assertEqual(monthly.selection_options({'entity':'jobs','mode':'id_list','ids':['2']}),
                         {'components':['jobs','numeric_metrics','job_datasets','dataset_features']})
        self.assertEqual(monthly.selection_options({'entity':'users','mode':'id_range','lowExclusive':'0','highInclusive':'1'}),{'components':['users']})
        activity=monthly.selection_options({'entity':'job_activity','mode':'id_range','lowExclusive':'0','highInclusive':'7'})
        self.assertEqual((activity['components'],activity['limits']['maxRangeWidth']),(['user_activity'],7))
        storage=monthly.selection_options({'entity':'storage','mode':'observation'})
        self.assertEqual((storage['components'],storage['limits']['statementTimeoutMs']),(['storage'],600000))
        with self.assertRaisesRegex(ValueError,'unsupported_selection'):
            monthly.selection_options({'entity':'datasets','mode':'observation'})
        self.c.collect({'entity':'jobs','mode':'id_list','ids':['2']},**monthly.selection_options({'entity':'jobs','mode':'id_list','ids':['2']}))
        self.assertEqual(self.source.requests[-1]['components'],['jobs','numeric_metrics','job_datasets','dataset_features'])
