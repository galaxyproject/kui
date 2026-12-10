"""Monthly work planning and accepted progress."""
from datetime import datetime, timedelta, timezone
import json
import subprocess
import time


QUEUES = ('discovery', 'pending', 'backfill')
DEFAULT_BUDGETS = {
    'discovery': {'bundles': 16, 'seconds': 1800, 'queryBytes': 2147483648},
    'pending': {'bundles': 4, 'seconds': 600, 'queryBytes': 1073741824},
    'backfill': {'bundles': 32, 'seconds': 3000, 'queryBytes': 2147483648},
}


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
    return policy


def cycle(context, pending):
    return {'month': context['cycle'], 'cutoff': context['cutoff'], 'high': context['target'],
            'pendingIds': sorted(pending, key=int), 'pendingDone': []}


def initialize(state, context):
    state['lifecycle'] = {
        'floor': context['floor'], 'discoveryBase': context['discoveryBase'],
        'watermark': context['discoveryBase'], 'backfillStart': context['backfillStart'],
        'backfillEnd': context['backfillEnd'], 'backfillWatermark': context['backfillStart'],
        'ranges': {'discovery': [], 'backfill': []}, 'cycle': cycle(context, state['pendingJobs']),
    }


def advance(lifecycle, queue, low, high):
    key = 'watermark' if queue == 'discovery' else 'backfillWatermark'
    through = int(lifecycle[key])
    ranges = sorted(lifecycle['ranges'][queue] + [[int(low), int(high)]])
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
    selection = manifest['selection']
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
        if queue == 'pending':
            done = set(lifecycle['cycle']['pendingDone']) | set(selection['ids'])
            lifecycle['cycle']['pendingDone'] = sorted(done, key=int)
        else:
            advance(lifecycle, queue, selection['lowExclusive'], selection['highInclusive'])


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
        return {'queue': queue, 'cycle': current['month'], 'cutoff': current['cutoff'],
                'target': current['high'], 'floor': lifecycle['floor'],
                **{key: lifecycle[key] for key in ['discoveryBase','backfillStart','backfillEnd']}}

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
        key = 'watermark' if queue == 'discovery' else 'backfillWatermark'
        low = max([int(lifecycle[key])] + [int(r['selection']['highInclusive']) for r in waiting])
        end = int(current['high'] if queue == 'discovery' else lifecycle['backfillEnd'])
        if low >= end:
            return None
        return {'entity':'jobs','mode':'id_range','lowExclusive':str(low),
                'highInclusive':str(min(low+c.c['maxRangeWidth'], end))}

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
            c.save()
        lifecycle = c.state['lifecycle']
        current = lifecycle['cycle']
        if not same_time(lifecycle['floor'], self.policy['jobFloor']):
            raise ValueError('collection_floor_changed')
        unfinished = c.state['pending'] or int(lifecycle['watermark']) < int(current['high']) or set(current['pendingIds'])-set(current['pendingDone'])
        # A new monthly snapshot starts only after the previous cycle's work is accepted.
        if current['month'] != month and not unfinished:
            lifecycle['cycle'] = cycle({'cycle':month, 'cutoff':bounds['createdBefore'], 'target':high}, c.state['pendingJobs'])
            c.save()
        results = {q:{'submitted':0,'status':'not_run'} for q in QUEUES}
        for queue in QUEUES:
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
                    if not c.collect(selection, self.context(queue)):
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
                'pendingByMonth': months}
