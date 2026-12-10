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

    def popen(self, args, **kwargs):
        request = json.loads(Path(args[-2]).read_text())
        output = Path(args[-1]); output.mkdir(parents=True)
        selection = request['selection']
        ids = set(selection['ids']) if selection['mode']=='id_list' else {
            x for x in self.jobs if int(selection['lowExclusive'])<int(x)<=int(selection['highInclusive'])}
        rows = {'jobs':[], 'numeric_metrics':[]}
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
            fields = [f['name'] for f in schemas[name]][5:]
            components[name] = {'columns':fields,'schemaVersion':1,'status':'supported'}
            with (output/(name+'.csv')).open('w',newline='') as f:
                writer = csv.DictWriter(f,fields,lineterminator='\n');writer.writeheader();writer.writerows(data)
        cap = {'formatVersion':1,'galaxyRelease':'26.2','postgresqlVersion':'17.2','gxadminVersion':'test','exporterBuild':'test',
               'timestampInterpretation':'UTC','components':components,'numericMetricAllowList':[],'textMetrics':[]}
        g.atomic(output/'metadata.json',{'formatVersion':1,'selection':selection,'observedAt':self.now,'snapshotId':'1:2:',
            'capabilities':cap,'rows':{k:len(v) for k,v in rows.items()}})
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
            generations=[int(row['observation_generation']) for rows in self.parts.values() for row in rows]
            return [{'generation':str(max(generations,default=0))}]
        return [{'status':'accepted'}] if params['id'] in self.receipts else []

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


class Lifecycle(unittest.TestCase):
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

    def tearDown(self):
        if self.c:self.c.lock.close()
        self.patch.stop();self.tmp.cleanup()

    def restart(self):
        if self.c:self.c.lock.close()
        self.c=g.Collector(self.config,self.api)
        return Monthly(self.c)

    def run_cycle(self, month='11', high='4', year=2026):
        self.source.now=f'{year}-{month}-01T01:30:00Z'
        return self.restart().run({'createdBefore':f'{year}-{month}-01T00:00:00Z','maxId':high,'floorId':'2','floor':'2026-01-01T00:00:00Z'},datetime.fromisoformat(self.source.now))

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
