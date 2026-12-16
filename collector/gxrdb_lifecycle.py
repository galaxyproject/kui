"""Monthly work planning and accepted progress."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import time


QUEUES = ('discovery', 'pending', 'storage', 'backfill', 'reexport', 'users', 'activity')
FAMILY_QUEUES = ('storage', 'users', 'activity')
DEFAULT_BUDGETS = {
    'discovery': {'bundles': 16, 'seconds': 1800, 'queryBytes': 2147483648},
    'pending': {'bundles': 4, 'seconds': 600, 'queryBytes': 1073741824},
    'storage': {'bundles': 1, 'seconds': 900, 'queryBytes': 1073741824},
    'backfill': {'bundles': 32, 'seconds': 3000, 'queryBytes': 2147483648},
    'reexport': {'bundles': 32, 'seconds': 3000, 'queryBytes': 2147483648},
    'users': {'bundles': 8, 'seconds': 600, 'queryBytes': 1073741824},
    'activity': {'bundles': 4, 'seconds': 3000, 'queryBytes': 2147483648},
}
WATERMARKS = {'discovery': 'watermark', 'backfill': 'backfillWatermark', 'reexport': 'reexportWatermark',
              'users': 'usersWatermark', 'activity': 'activityWatermark'}
JOB_COMPONENTS = ('jobs', 'numeric_metrics', 'job_states', 'failure_evidence', 'job_datasets', 'dataset_features', 'dataset_numeric_features')
REQUIRED_JOB_COMPONENTS = ('jobs', 'numeric_metrics')
# The jobs schema version this collector sends; a range collected from an
# older gxadmin is exported again once the source supports it.
JOBS_SCHEMA = json.loads((Path(__file__).parent.parent/'schemas/gxrdb/export-v1.json').read_text())['components']['jobs']['schemaVersion']
REEXPORT_KEYS = ('reexportStart', 'reexportEnd', 'reexportComponents', 'reexportJobsSchema')
LIMITS = {'activityRangeWidth': (500000, 1000000), 'activityMaxRows': (2000000, 5000000), 'activityMaxRuntimeSeconds': (1800, 3600),
          'storageStatementTimeoutMs': (600000, 3600000), 'storageMaxRuntimeSeconds': (900, 3600)}


def monthly_configuration(c):
    policy = c.setdefault('monthly', {})
    policy.setdefault('jobFloor', '2026-01-01T00:00:00Z')
    policy.setdefault('floorMarginIds', 50000)
    policy.setdefault('minimumAgeSeconds', 3600)
    if type(policy['floorMarginIds']) is not int or policy['floorMarginIds'] < 0 or type(policy['minimumAgeSeconds']) is not int or policy['minimumAgeSeconds'] < 3600:
        raise ValueError('invalid_monthly_policy')
    for queue, defaults in DEFAULT_BUDGETS.items():
        budget = policy.setdefault(queue, {})
        for key, value in defaults.items():
            budget.setdefault(key, value)
            if type(budget[key]) is not int or budget[key] < 1:
                raise ValueError('invalid_monthly_budget')
    families = policy.setdefault('families', {})
    for name in FAMILY_QUEUES:
        if type(families.setdefault(name, False)) is not bool:
            raise ValueError('invalid_monthly_policy')
    components = policy.setdefault('jobComponents', ['jobs', 'numeric_metrics'])
    if not set(REQUIRED_JOB_COMPONENTS) <= set(components) <= set(JOB_COMPONENTS):
        raise ValueError('invalid_monthly_policy')
    # gxadmin returns components in its own fixed order; requests must match it.
    policy['jobComponents'] = [name for name in JOB_COMPONENTS if name in components]
    if 'dataset_features' in components and 'job_datasets' not in components or 'dataset_numeric_features' in components and 'dataset_features' not in components:
        raise ValueError('invalid_monthly_policy')
    policy.setdefault('activityFloor', '2016-01-01T00:00:00Z')
    for key, (default, maximum) in LIMITS.items():
        if type(policy.setdefault(key, default)) is not int or not 1 <= policy[key] <= maximum:
            raise ValueError('invalid_monthly_policy')
    return policy


def cycle(context, pending):
    return {'month': context['cycle'], 'cutoff': context['cutoff'], 'high': context['target'],
            'usersHigh': context.get('usersTarget'), 'pendingIds': sorted(pending, key=int), 'pendingDone': []}


def initialize(state, context):
    state['lifecycle'] = {
        'floor': context['floor'], 'discoveryBase': context['discoveryBase'],
        'watermark': context['discoveryBase'], 'backfillStart': context['backfillStart'],
        'backfillEnd': context['backfillEnd'], 'backfillWatermark': context['backfillStart'],
        'ranges': {'discovery': [], 'backfill': []}, 'cycle': cycle(context, state['pendingJobs']),
    }


def advance(lifecycle, queue, low, high):
    key = WATERMARKS[queue]
    through = int(lifecycle.setdefault(key, '0'))
    ranges = sorted(lifecycle['ranges'].setdefault(queue, []) + [[int(low), int(high)]])
    remaining = []
    for lo, hi in ranges:
        if lo <= through:
            through = max(through, hi)
        elif remaining and lo <= remaining[-1][1]:
            remaining[-1][1] = max(remaining[-1][1], hi)
        else:
            remaining.append([lo, hi])
    lifecycle[key] = str(through)
    lifecycle['ranges'][queue] = remaining


def apply_observation(state, manifest, pending_rows):
    context = manifest.get('collection')
    if context:
        if 'lifecycle' not in state:
            initialize(state, context)
        lifecycle = state['lifecycle']
        if lifecycle['cycle']['month'] != context['cycle']:
            lifecycle['cycle'] = cycle(context, state['pendingJobs'])
        if context.get('usersTarget') and not lifecycle['cycle'].get('usersHigh'):
            lifecycle['cycle']['usersHigh'] = context['usersTarget']
        if 'activityStart' in context and 'activityStart' not in lifecycle:
            lifecycle.update(activityStart=context['activityStart'], activityEnd=context['activityEnd'], activityWatermark=context['activityStart'])
        # Delayed bundles carry an older, smaller set; the collected set only grows.
        if set(context.get('componentsCollected', [])) > set(lifecycle.get('componentsCollected', [])):
            lifecycle['componentsCollected'] = context['componentsCollected']
        # Bundles from before the jobs schema was tracked count as version 1.
        if context.get('jobsSchemaCollected', 1) > lifecycle.get('jobsSchemaCollected', 0):
            lifecycle['jobsSchemaCollected'] = context.get('jobsSchemaCollected', 1)
        # Bundles submitted during a re-export carry its range; one accepted after
        # the re-export finished must not start it again.
        if 'reexportStart' in context and 'reexportStart' not in lifecycle \
                and (not set(context['reexportComponents']) <= set(lifecycle.get('componentsCollected', []))
                     or context.get('reexportJobsSchema', 1) > lifecycle.get('jobsSchemaCollected', 1)):
            lifecycle.update({key: context[key] for key in REEXPORT_KEYS if key in context},
                             reexportWatermark=context['reexportStart'])
    selection = manifest['selection']
    if selection['entity'] == 'storage':
        if context and lifecycle['cycle']['month'] == context['cycle']:
            lifecycle['cycle']['storageObserved'] = True
        return
    if selection['entity'] != 'jobs':
        if context:
            advance(lifecycle, context['queue'], selection['lowExclusive'], selection['highInclusive'])
        return
    months = state.setdefault('pendingMonths', {})
    pending = set(state['pendingJobs'])
    if selection['mode'] == 'id_list':
        selected = set(selection['ids'])
        pending -= selected
        for identity in selected:
            months.pop(identity, None)
    else:
        low, high = int(selection['lowExclusive']), int(selection['highInclusive'])
        pending = {x for x in pending if not low < int(x) <= high}
        months = {x: month for x, month in months.items() if not low < int(x) <= high}
        state['pendingMonths'] = months
    for row in pending_rows:
        pending.add(row['id'])
        months[row['id']] = row['month']
    state['pendingJobs'] = sorted(pending, key=int)
    if context:
        queue = context['queue']
        if queue == 'reexport' and 'reexportStart' not in lifecycle:
            return
        if queue == 'pending':
            done = set(lifecycle['cycle']['pendingDone']) | set(selection['ids'])
            lifecycle['cycle']['pendingDone'] = sorted(done, key=int)
        else:
            advance(lifecycle, queue, selection['lowExclusive'], selection['highInclusive'])
        finish_reexport(lifecycle)


def finish_reexport(lifecycle):
    if 'reexportStart' in lifecycle and int(lifecycle['reexportWatermark']) >= int(lifecycle['reexportEnd']):
        # A refresh of the jobs columns re-exports fewer components than were
        # collected; those keep their earlier observations.
        collected = set(lifecycle.get('componentsCollected', REQUIRED_JOB_COMPONENTS)) | set(lifecycle['reexportComponents'])
        lifecycle['componentsCollected'] = [name for name in JOB_COMPONENTS if name in collected]
        if lifecycle.get('reexportJobsSchema', 1) > lifecycle.get('jobsSchemaCollected', 1):
            lifecycle['jobsSchemaCollected'] = lifecycle['reexportJobsSchema']
        for key in REEXPORT_KEYS + ('reexportWatermark',):
            lifecycle.pop(key, None)
        lifecycle['ranges'].pop('reexport', None)


def source_jobs_schema(c):
    """The jobs schema version the site's gxadmin exports."""
    result = subprocess.run([c['gxadmin'], 'galaxy', 'job-observation-capabilities'], capture_output=True, timeout=300)
    if result.returncode:
        raise ValueError('source_capabilities_failed: ' + result.stderr.decode('utf-8', 'replace').strip()[-500:])
    lines = [line for line in result.stdout.decode().splitlines() if line.startswith('{')]
    if not lines:
        raise ValueError('source_capabilities_missing_output')
    jobs = json.loads(lines[-1]).get('components', {}).get('jobs', {})
    version = jobs.get('schemaVersion')
    return version if type(version) is int and jobs.get('status') == 'supported' else 1


def same_time(a, b):
    return datetime.fromisoformat(a) == datetime.fromisoformat(b)


def source_bounds(c, cutoff, floor=None):
    command = [c['gxadmin'], 'galaxy', 'job-observation-bounds', cutoff.isoformat()]
    if floor:
        command.append(datetime.fromisoformat(floor).isoformat())
    result = subprocess.run(command, capture_output=True, timeout=300)
    if result.returncode:
        raise ValueError('source_bounds_failed: ' + result.stderr.decode('utf-8', 'replace').strip()[-500:])
    lines = [line for line in result.stdout.decode().splitlines() if line.startswith('{')]
    if not lines:
        raise ValueError('source_bounds_missing_output')
    return json.loads(lines[-1])


class Monthly:
    def __init__(self, collector):
        self.collector = collector
        self.policy = monthly_configuration(collector.c)

    def restore(self):
        c = self.collector
        if not c.new_state:
            return
        after = '0'
        while True:
            rows = c.api.query(f"SELECT CAST(observation_generation AS STRING) AS generation,manifest_json,pending_jobs_json "
                f"FROM {c.table(c.c['centralDataset'], 'org_receipts')} WHERE server_id=@server AND source_epoch=@epoch "
                "AND status='accepted' AND observation_generation>CAST(@after AS INT64) ORDER BY observation_generation LIMIT 100",
                {'server': c.c['serverId'], 'epoch': c.c['sourceEpoch'], 'after': after})
            if not rows:
                break
            for row in rows:
                if row['manifest_json'] is None or row['pending_jobs_json'] is None:
                    raise ValueError('accepted_receipt_missing_recovery_data')
                manifest = json.loads(row['manifest_json'])
                apply_observation(c.state, manifest, json.loads(row['pending_jobs_json']))
                c.state['checkpoint'] = {'bundleId':manifest['bundleId'], 'observationGeneration':manifest['observationGeneration'], 'selection':manifest['selection']}
                after = row['generation']
                c.state['nextGeneration'] = str(int(after)+1)
        c.save()
        c.new_state = False

    def context(self, queue):
        lifecycle = self.collector.state['lifecycle']
        current = lifecycle['cycle']
        context = {'queue': queue, 'cycle': current['month'], 'cutoff': current['cutoff'],
                'target': current['high'], 'floor': lifecycle['floor'],
                **{key: lifecycle[key] for key in ['discoveryBase','backfillStart','backfillEnd']}}
        if current.get('usersHigh'):
            context['usersTarget'] = current['usersHigh']
        if 'activityStart' in lifecycle:
            context.update(activityStart=lifecycle['activityStart'], activityEnd=lifecycle['activityEnd'],
                           activityFloor=self.policy['activityFloor'])
        context['componentsCollected'] = lifecycle.get('componentsCollected', list(REQUIRED_JOB_COMPONENTS))
        context['jobsSchemaCollected'] = lifecycle.get('jobsSchemaCollected', 1)
        if 'reexportStart' in lifecycle:
            context.update({key: lifecycle[key] for key in REEXPORT_KEYS if key in lifecycle})
        return context

    def selection_options(self, selection):
        queue = {'jobs': 'backfill', 'users': 'users', 'job_activity': 'activity', 'storage': 'storage'}.get(selection.get('entity'))
        if queue is None:
            raise ValueError('unsupported_selection')
        return self.request_options(queue)

    def request_options(self, queue):
        if queue == 'users':
            return {'components': ['users']}
        if queue == 'storage':
            return {'components': ['storage'], 'limits': {'statementTimeoutMs': self.policy['storageStatementTimeoutMs'],
                'maxRuntimeSeconds': min(self.collector.c['maxRuntimeSeconds'], self.policy['storageMaxRuntimeSeconds'])}}
        if queue == 'reexport':
            return {'components': self.collector.state['lifecycle']['reexportComponents']}
        if queue == 'activity':
            return {'components': ['user_activity'], 'limits': {'maxRangeWidth': self.policy['activityRangeWidth'],
                'maxRows': self.policy['activityMaxRows'],
                'maxRuntimeSeconds': min(self.collector.c['maxRuntimeSeconds'], self.policy['activityMaxRuntimeSeconds'])}}
        return {'components': self.policy['jobComponents']}

    def requests(self, queue):
        c = self.collector
        requests = [json.loads((c.root/'requests'/(identity+'.json')).read_text()) for identity in c.state['pending']]
        return [r for r in requests if r.get('collection', {}).get('queue') == queue]

    def next_selection(self, queue):
        c = self.collector
        lifecycle = c.state['lifecycle']
        current = lifecycle['cycle']
        waiting = self.requests(queue)
        if queue == 'pending':
            done = set(current['pendingDone'])
            for request in waiting:
                if request['collection']['cycle'] == current['month']:
                    done.update(request['selection']['ids'])
            ids = [x for x in current['pendingIds'] if x not in done][:c.c['maxRows']]
            return {'entity':'jobs','mode':'id_list','ids':ids} if ids else None
        if queue == 'storage':
            # One whole-table observation per cycle; a bundle still awaiting
            # acceptance from any cycle counts as this cycle's attempt.
            return None if current.get('storageObserved') or waiting else {'entity':'storage','mode':'observation'}
        entity, width = 'jobs', c.c['maxRangeWidth']
        if queue == 'discovery':
            end = current['high']
        elif queue == 'backfill':
            end = lifecycle['backfillEnd']
        elif queue == 'reexport':
            end = lifecycle.get('reexportEnd')
        elif queue == 'users':
            entity, end = 'users', current.get('usersHigh')
        else:
            entity, width, end = 'job_activity', self.policy['activityRangeWidth'], lifecycle.get('activityEnd')
        if end is None:
            return None
        low = max([int(lifecycle.get(WATERMARKS[queue], '0'))] + [int(r['selection']['highInclusive']) for r in waiting])
        if low >= int(end):
            return None
        return {'entity':entity,'mode':'id_range','lowExclusive':str(low),
                'highInclusive':str(min(low+width, int(end)))}

    def run(self, bounds=None, now=None):
        c = self.collector
        now = now or datetime.now(timezone.utc)
        self.restore()
        c.clean()
        c.recover_and_upload()
        current_lifecycle = c.state.get('lifecycle')
        if bounds is None:
            cutoff = now-timedelta(seconds=self.policy['minimumAgeSeconds'])
            bounds = source_bounds(c.c, cutoff, None if current_lifecycle else self.policy['jobFloor'])
        cutoff = datetime.fromisoformat(bounds['createdBefore'])
        if cutoff > now-timedelta(seconds=self.policy['minimumAgeSeconds']):
            raise ValueError('source_bound_is_too_recent')
        if 'floor' in bounds and not same_time(bounds['floor'], self.policy['jobFloor']):
            raise ValueError('source_floor_mismatch')
        high = str(int(bounds['maxId']))
        month = now.strftime('%Y-%m')
        if (not current_lifecycle or current_lifecycle['cycle']['month'] != month) and cutoff < now-timedelta(days=1,seconds=self.policy['minimumAgeSeconds']):
            raise ValueError('new_cycle_requires_fresh_source_bounds')
        if current_lifecycle and int(high) < int(current_lifecycle['watermark']):
            raise ValueError('source_watermark_regressed')
        if 'lifecycle' not in c.state:
            if 'floorId' not in bounds:
                raise ValueError('source_floor_lookup_required')
            start = max(0, int(bounds['floorId'])-1-self.policy['floorMarginIds']) if bounds['floorId'] else int(high)
            start = min(start, int(high))
            initialize(c.state, {'floor': self.policy['jobFloor'], 'cycle': month,
                'cutoff': bounds['createdBefore'], 'target': high, 'discoveryBase': high,
                'backfillStart': str(start), 'backfillEnd': high})
            c.state['lifecycle']['componentsCollected'] = self.policy['jobComponents']
            c.state['lifecycle']['jobsSchemaCollected'] = min(source_jobs_schema(c.c), JOBS_SCHEMA)
            c.save()
        lifecycle = c.state['lifecycle']
        current = lifecycle['cycle']
        if not same_time(lifecycle['floor'], self.policy['jobFloor']):
            raise ValueError('collection_floor_changed')
        unfinished = c.state['pending'] or int(lifecycle['watermark']) < int(current['high']) or set(current['pendingIds'])-set(current['pendingDone'])
        # A new monthly snapshot starts only after the previous cycle's work is accepted.
        users_high = str(int(bounds['maxUserId'])) if bounds.get('maxUserId') is not None else None
        if current['month'] != month and not unfinished:
            lifecycle['cycle'] = cycle({'cycle':month, 'cutoff':bounds['createdBefore'], 'target':high, 'usersTarget':users_high}, c.state['pendingJobs'])
            c.save()
        current = lifecycle['cycle']
        if self.policy['families']['users'] and not current.get('usersHigh') and users_high:
            current['usersHigh'] = users_high
            c.save()
        if self.policy['families']['activity'] and 'activityStart' not in lifecycle:
            floor_id = bounds['activityFloorId'] if 'activityFloorId' in bounds else source_bounds(c.c, cutoff, self.policy['activityFloor'])['floorId']
            end = int(lifecycle['discoveryBase'])
            start = min(max(0, int(floor_id)-1-self.policy['floorMarginIds']), end) if floor_id else end
            lifecycle.update(activityStart=str(start), activityEnd=str(end), activityWatermark=str(start))
            c.save()
        collected = lifecycle.setdefault('componentsCollected', list(REQUIRED_JOB_COMPONENTS))
        backfilled = int(lifecycle['backfillWatermark']) >= int(lifecycle['backfillEnd'])
        if 'reexportStart' not in lifecycle and backfilled:
            growing = not set(self.policy['jobComponents']) <= set(collected)
            schema = lifecycle.setdefault('jobsSchemaCollected', 1)
            source = min(source_jobs_schema(c.c), JOBS_SCHEMA) if growing or schema < JOBS_SCHEMA else schema
            # New columns alone need only the jobs and their metrics again.
            if growing or source > schema:
                # Discovery bundles awaiting acceptance, or accepted above a gap,
                # were exported the old way too.
                end = max([int(lifecycle['watermark'])] + [int(r['selection']['highInclusive']) for r in self.requests('discovery')]
                          + [high for _, high in lifecycle['ranges'].get('discovery', [])])
                lifecycle.update(reexportStart=lifecycle['backfillStart'], reexportEnd=str(end),
                                 reexportWatermark=lifecycle['backfillStart'],
                                 reexportComponents=self.policy['jobComponents'] if growing else list(REQUIRED_JOB_COMPONENTS),
                                 reexportJobsSchema=max(source, schema))
                finish_reexport(lifecycle)
            c.save()
        # The generation lookup reads every intake table, so it is charged to
        # the run's budget rather than to whichever queue submits first.
        c.load_generation_floor()
        results = {q:{'submitted':0,'status':'not_run'} for q in QUEUES}
        for queue in QUEUES:
            if queue in FAMILY_QUEUES and not self.policy['families'][queue]:
                results[queue] = {'submitted': 0, 'status': 'disabled'}
                continue
            c.active_queue = queue
            budget = self.policy[queue]
            deadline, remaining = c.api.deadline, c.api.remaining
            c.api.deadline = min(deadline, time.monotonic()+budget['seconds'])
            c.api.remaining = min(remaining, budget['queryBytes'])
            allocation = c.api.remaining
            submitted = 0
            status = 'complete'
            try:
                for _ in range(budget['bundles']):
                    selection = self.next_selection(queue)
                    if selection is None:
                        break
                    c.api.check_time()
                    if not c.collect(selection, self.context(queue), **self.request_options(queue)):
                        status = 'awaiting_acceptance'
                        break
                    submitted += 1
                if self.next_selection(queue) is not None:
                    status = 'budget_limited'
                elif self.requests(queue):
                    status = 'awaiting_acceptance'
            except ValueError as error:
                if str(error) not in ['run_budget_exceeded','source_run_budget_exceeded','query_budget_exceeded','spool_budget_exhausted']:
                    raise
                status = str(error)
            finally:
                c.api.deadline = deadline
                c.api.remaining = remaining-(allocation-c.api.remaining)
            results[queue] = {'submitted': submitted, 'status': status}
            if time.monotonic() >= deadline:
                break
        c.active_queue = None
        c.state['lastMonthlyRun'] = {'cycle': c.state['lifecycle']['cycle']['month'], 'queues': results}
        c.save()
        return {**c.state['lastMonthlyRun'], 'progress': self.progress()}

    def progress(self):
        c = self.collector
        lifecycle = c.state['lifecycle']
        months = {}
        for identity in c.state['pendingJobs']:
            month = c.state.get('pendingMonths', {}).get(identity) or 'unknown'
            months[month] = months.get(month, 0)+1
        return {'floor':lifecycle['floor'], 'cutoff':lifecycle['cycle']['cutoff'], 'discoveryBase':lifecycle['discoveryBase'],
                'backfillStart':lifecycle['backfillStart'], 'discoveryWatermark': lifecycle['watermark'],
                'discoveryTarget': lifecycle['cycle']['high'],
                'backfillWatermark': lifecycle['backfillWatermark'], 'backfillEnd': lifecycle['backfillEnd'],
                'componentsCollected': lifecycle.get('componentsCollected'),
                'jobsSchemaCollected': lifecycle.get('jobsSchemaCollected', 1),
                'reexportWatermark': lifecycle.get('reexportWatermark'), 'reexportEnd': lifecycle.get('reexportEnd'),
                'usersWatermark': lifecycle.get('usersWatermark', '0'), 'usersTarget': lifecycle['cycle'].get('usersHigh'),
                'activityWatermark': lifecycle.get('activityWatermark'), 'activityEnd': lifecycle.get('activityEnd'),
                'storageObserved': lifecycle['cycle'].get('storageObserved', False),
                'pendingByMonth': months}
