"""Deterministic minute-resolution synthetic demo data (Python 3.13 stdlib).

Day 0 is 2026-01-01. All intervals are half-open, in minutes since day 0.
Truth is evaluation metadata, never a classifier feature. No I/O on import
except reading the two immutable, local demo configuration files.
"""
from array import array
from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass
from functools import lru_cache
import json
from pathlib import Path
import random

ROOT = Path(__file__).resolve().parents[1]
SETTINGS = json.loads((ROOT / 'data/settings.json').read_text(encoding='utf-8'))
_HOUSEHOLDS = {r['hid']: r for r in json.loads(
    (ROOT / 'data/households.json').read_text(encoding='utf-8'))}
DAYS = 90
BASELINE_DAYS = 28
DEVICES = ('radar', 'entrance', 'bath', 'motion', 'plug', 'heartbeat')
ZONE_NAMES = {'L': 'living', 'B': 'bedroom', 'K': 'kitchen',
              'T': 'bathroom', 'E': 'entrance'}
MISSING = 255
_MINUTE_TEXT = bytes(46 if v == MISSING else 48 + v if v < 10 else 46 for v in range(256))

# name, wake minute, bedtime minute (may cross midnight), characteristic
PERSONAS = {
    'garden': ('이른 텃밭', 325, 1270, 'early_riser'),
    'dawn_walk': ('아침 산책', 365, 1310, 'early_riser'),
    'homebody': ('집에서 조용히', 455, 1305, 'quiet_day'),
    'napper': ('점심 뒤 낮잠', 430, 1325, 'quiet_day'),
    'pet_home': ('반려동물과 생활', 470, 1380, 'quiet_day'),
    'family_host': ('주말 가족 방문', 425, 1340, 'frequent_visitors'),
    'weekend_host': ('오후 이웃 방문', 480, 1405, 'frequent_visitors'),
    'nocturia': ('밤중 화장실', 450, 1290, 'night_bathroom'),
    'night_tv': ('늦은 밤 TV', 555, 1480, 'late_riser'),
    'late_crafter': ('늦은 기상과 손일', 585, 1430, 'late_riser'),
    'community': ('주중 복지관', 420, 1335, 'frequent_outing'),
    'sunday_worship': ('일요일 종교 모임', 405, 1310, 'frequent_outing'),
    'clinic_round': ('격주 화요일 병원', 465, 1350, 'frequent_outing'),
}
_VARIANTS = {
    'early_riser': ('garden', 'dawn_walk'),
    'quiet_day': ('homebody', 'napper', 'pet_home'),
    'frequent_visitors': ('family_host', 'weekend_host'),
    'night_bathroom': ('nocturia',),
    'late_riser': ('night_tv', 'late_crafter'),
    'frequent_outing': ('community', 'sunday_worship', 'clinic_round'),
}
_PERSONA_IDS = {}
_counts = Counter()
for _hid, _house in sorted(_HOUSEHOLDS.items()):
    _routine = _house['routine']
    _options = _VARIANTS[_routine]
    _PERSONA_IDS[_hid] = _house.get('persona_id', _options[_counts[_routine] % len(_options)])
    _counts[_routine] += 1

EVENT_TYPES = ('fall', 'bath_long', 'night_wandering', 'skipped_meal',
               'long_out', 'hospitalization', 'offline', 'battery',
               'stuck_sensor', 'late_data', 'pet_motion', 'visitor_masked_fall')
_COLORS = dict(zip(EVENT_TYPES, ('red', 'red', 'yellow', 'yellow', 'yellow',
                               'none', 'gray', 'gray', 'gray', 'gray',
                               'none', 'red')))
# Five fixed households, with ramp onset/duration independently jittered by seed.
_TRENDS = {6: ('activity_decline', .29, 14),
           11: ('activity_decline', .34, 28),
           18: ('activity_decline', .38, 42),
           21: ('night_increase', 3.0, 21),
           28: ('morning_delay', 120.0, 35)}


def _rng(seed, *parts):
    # String seeding is independent of PYTHONHASHSEED and process call order.
    return random.Random(':'.join(map(str, (seed, *parts))))


def _validate(hid, time):
    if type(hid) is not int or hid not in _HOUSEHOLDS:
        raise ValueError(f'hid must be an integer in 1..{len(_HOUSEHOLDS)}')
    if type(time) is not int or time < 0:
        raise ValueError('day/hour must be a non-negative integer')


def persona_of(hid):
    """Return a fresh description, preserving the input routine and housing."""
    _validate(hid, 0)
    key = _PERSONA_IDS[hid]
    label, wake, bed, routine = PERSONAS[key]
    return {'id': key, 'label': label, 'routine': routine,
            'housing': _HOUSEHOLDS[hid]['housing'],
            'wake_anchor': wake + (hid * 17 % 61) - 30,
            'bed_anchor': bed + (hid * 11 % 51) - 25}


def split(hid):
    """Fixed household holdout: multiples of 3 for evaluation, no crossing."""
    _validate(hid, 0)
    return 'eval' if hid % 3 == 0 else 'tune'


@lru_cache(maxsize=8)
def _trend_records(seed):
    result = []
    for hid, (kind, magnitude, days) in _TRENDS.items():
        start = 31 + _rng(seed, hid, 'trend').randrange(8)
        result.append({'id': f'T-{hid:02d}', 'hid': hid, 'type': kind,
                       'start': start * 1440, 'end': (start + days) * 1440,
                       'ramp_days': days, 'magnitude': magnitude,
                       'expected_color': 'yellow', 'split': split(hid)})
    return tuple(result)


def trend_truth(seed):
    """Separate slow-change labels; end is ramp completion, then change persists."""
    return deepcopy(list(_trend_records(seed)))


def _trend(hid, day, seed):
    for item in _trend_records(seed):
        if item['hid'] == hid:
            fraction = max(0., min(1., (day - item['start'] / 1440) / item['ramp_days']))
            return item['type'], item['magnitude'] * fraction
    return '', 0.


def bad_weather(day, seed):
    """Shared synthetic weather, not a real forecast."""
    return _rng(seed, 'weather', day).random() < .27


@lru_cache(maxsize=128)
def _plan(hid, day, seed):
    p = persona_of(hid)
    rng = _rng(seed, hid, day, 'plan')
    weekday = (day + 3) % 7  # 2026-01-01 is Thursday, Monday=0.
    weekend = weekday >= 5
    kind, change = _trend(hid, day, seed)
    wake_jitter = rng.choice((-1, 1)) * rng.randint(20, 40)
    bed_jitter = rng.choice((-1, 1)) * rng.randint(20, 40)
    wake = p['wake_anchor'] + wake_jitter + (20 if weekend else 0)
    if kind == 'morning_delay':
        wake += round(change)
    bed = p['bed_anchor'] + bed_jitter + (25 if weekend else 0)
    season = round(min(89, max(0, day)) * 35 / 89)
    breakfast = (wake + rng.randint(20, 55), rng.randint(25, 42))
    lunch = (max(breakfast[0] + breakfast[1] + 90,
                 735 + (hid * 13 % 71) - 35 + rng.randint(-22, 22)), rng.randint(30, 48))
    dinner = (max(lunch[0] + lunch[1] + 150,
                  1100 + (hid * 19 % 91) - 45 - season + rng.randint(-25, 25)), rng.randint(35, 52))
    meals = (breakfast, lunch, dinner)
    outings = []
    key = p['id']
    jitter = rng.randint(-25, 25)
    if key == 'garden':
        outings.append((wake + 90, rng.randint(65, 145)))
    elif key == 'dawn_walk':
        outings.append((wake + 65, rng.randint(35, 80)))
        if weekday in (1, 4):
            outings.append((890 + jitter, 70))
    elif key == 'community' and not weekend:
        outings.append((600 + jitter, rng.randint(110, 205)))
    elif key == 'sunday_worship' and weekday == 6:
        outings.append((565 + jitter, rng.randint(160, 215)))
    elif key == 'clinic_round' and weekday == 1 and (day // 7) % 2 == 0:
        outings.append((540 + jitter, rng.randint(160, 220)))
    elif key not in ('homebody', 'napper', 'pet_home') and rng.random() < .35:
        outings.append((870 + jitter, rng.randint(30, 100)))
    elif key in ('homebody', 'napper', 'pet_home') and rng.random() < .09:
        outings.append((930 + jitter, rng.randint(25, 50)))
    wet = bad_weather(day, seed)
    if wet and key != 'clinic_round':
        outings = [(at + 15, max(15, duration // 3)) for at, duration in outings
                   if rng.random() > .55]
    hobbies = ((wake + 75 + hid * 29 % 160 + jitter, 35 + hid * 7 % 65),
               (830 + hid * 37 % 150 + jitter, 40 + hid * 13 % 80),
               (1160 + hid * 23 % 160 - season + jitter, 35 + hid * 3 % 60))
    return {'wake': wake, 'bed': bed, 'meals': meals, 'outings': tuple(outings),
            'hobbies': hobbies, 'weekend': weekend, 'bad_weather': wet,
            'season_advance': season, 'wake_jitter': wake_jitter,
            'bed_jitter': bed_jitter}


def day_context(hid, day, seed):
    """Synthetic schedule metadata for auditing, excluded from model features."""
    _validate(hid, day)
    return deepcopy(_plan(hid, day, seed))


def _event_batch(seed, first, last):
    """Reserve every touched hour, including midnight and multiday spans."""
    rng = _rng(seed, 'events-v1')
    requests = []
    for hid in range(first, last + 1):
        for slot in range(2 + hid % 5):
            kind = EVENT_TYPES[(hid * 3 + slot) % 10]
            if slot == 0 and _PERSONA_IDS[hid] == 'pet_home':
                kind = 'pet_motion'
            elif slot == 0 and _HOUSEHOLDS[hid]['routine'] == 'frequent_visitors':
                kind = 'visitor_masked_fall'
            duration = {'fall': rng.randint(12, 42), 'bath_long': rng.randint(140, 210),
                        'night_wandering': rng.randint(65, 130), 'skipped_meal': 50,
                        'long_out': rng.randint(720, 1100),
                        'hospitalization': rng.randint(48, 66) * 60,
                        'offline': rng.randint(180, 330), 'battery': rng.randint(180, 360),
                        'stuck_sensor': rng.randint(150, 260), 'late_data': rng.randint(65, 130),
                        'pet_motion': rng.randint(65, 95), 'visitor_masked_fall': rng.randint(17, 37)}[kind]
            requests.append((duration, hid, slot, kind))
    # Largest spans first avoids fragmentation; seed controls tie-breaking order.
    rng.shuffle(requests)
    requests.sort(key=lambda item: -item[0])
    occupied = set()
    result = []
    for duration, hid, slot, kind in requests:
        days = list(range(28, 90))
        rng.shuffle(days)
        placed = False
        for day in days:
            hours = list(range(24))
            if kind in ('night_wandering', 'pet_motion'):
                hours = [0, 1, 2, 3, 4, 22, 23]
            rng.shuffle(hours)
            if kind == 'skipped_meal':
                plan = _plan(hid, day, seed)
                candidates = [(at, n) for at, n in plan['meals']
                              if not any(out < at + n and out + span > at
                                         for out, span in plan['outings'])]
                rng.shuffle(candidates)
            else:
                candidates = [(hour * 60 + rng.randint(3, 42), duration) for hour in hours]
            for minute, span in candidates:
                start, end = day * 1440 + minute, day * 1440 + minute + span
                slots = set(range(start // 60, (end - 1) // 60 + 1))
                if end > DAYS * 1440 or occupied.intersection(slots):
                    continue
                observable = kind != 'visitor_masked_fall'
                if kind == 'fall' and _HOUSEHOLDS[hid]['housing'] == 'blind_spots':
                    observable = False
                event = {'id': f'E-{hid:02d}-{slot + 1:02d}', 'hid': hid, 'type': kind,
                         'start': start, 'end': end, 'observable': observable,
                         'confounder': kind in ('pet_motion', 'visitor_masked_fall'),
                         'expected_color': _COLORS[kind],
                         'baseline_freeze': kind == 'hospitalization',
                         'delay_minutes': rng.randint(90, 240) if kind == 'late_data' else 0}
                if kind == 'late_data':
                    # Queue the whole interval, then deliver it as one burst.
                    event['arrived_at'] = end + event['delay_minutes']
                if kind in ('fall', 'visitor_masked_fall'):
                    # Entrance is not a routine dwelling zone; a nighttime
                    # kitchen fall is also away from the usual sleeping zone.
                    event['zone'] = 'K' if minute < 300 and minute // 60 % 2 == 0 else 'E'
                    event['moving_minutes'] = 2
                occupied.update(slots)
                result.append(event)
                placed = True
                break
            if placed:
                break
        if not placed:
            raise RuntimeError(f'No non-overlapping event slot for {hid}/{kind}')
    return result


@lru_cache(maxsize=8)
def _events(seed):
    # Preserve the complete original 1..30 schedule and its random draw order.
    # Separate household batches allow realistic simultaneous events across homes.
    events = [event for first in range(1, len(_HOUSEHOLDS) + 1, 30)
              for event in _event_batch(seed, first, min(first + 29, len(_HOUSEHOLDS)))]
    return tuple(sorted(events, key=lambda e: (e['start'], e['id'])))


def truth_events(seed):
    """Fresh acute-event labels; intervals include all affected minutes."""
    return deepcopy(list(_events(seed)))


@lru_cache(maxsize=8)
def _event_index(seed):
    index = defaultdict(list)
    for event in _events(seed):
        for day in range(event['start'] // 1440, (event['end'] - 1) // 1440 + 1):
            index[event['hid'], day].append(event)
    return dict(index)


@dataclass(frozen=True)
class _Day:
    activity: bytes
    zones: bytes
    door: bytes
    bath_door: bytes
    plug: bytes
    rest: bytes
    battery: bytes
    heartbeat: bytes
    fall: bytes
    delay: array


def _paint(levels, zones, rests, plugs, start, duration, level, zone, rest=0, plug=0):
    lo, hi = max(0, start), min(1440, start + duration)
    if hi <= lo:
        return
    n = hi - lo
    levels[lo:hi] = [level] * n
    zones[lo:hi] = bytes((ord(zone),)) * n
    rests[lo:hi] = bytes((rest,)) * n
    plugs[lo:hi] = bytes((plug,)) * n


@lru_cache(maxsize=100)
def _waves(hid):
    cycle = 21 + hid * 7 % 41
    return tuple(.65 - abs((m + hid * 13) % cycle / cycle - .5) * 2.6 for m in range(1440))


@lru_cache(maxsize=64)
def _day(hid, day, seed):
    p = persona_of(hid)
    plan = _plan(hid, day, seed)
    rng = _rng(seed, hid, day, 'observation-v1')
    noise = rng.randbytes(1440 * 3)
    levels = [0.] * 1440
    zones = bytearray(b'B' * 1440)
    rests = bytearray([1]) * 1440
    plugs = bytearray(1440)
    base = .85 + (hid * 7 % 17) / 9
    if p['routine'] == 'quiet_day':
        base *= .72
    paint = lambda at, n, level, zone, rest=0, plug=0: _paint(
        levels, zones, rests, plugs, at, n, level, zone, rest, plug)
    paint(plan['wake'], plan['bed'] - plan['wake'], base, 'L')
    tail = max(0, _plan(hid, day - 1, seed)['bed'] - 1440)
    if tail:
        paint(0, tail, 1.4, 'L', plug=1)
    for i, (at, duration) in enumerate(plan['hobbies']):
        paint(at, duration, 3.0 + (hid + 2 * i) % 5, 'B' if (hid + i) % 3 == 0 else 'L')
    if p['id'] == 'night_tv':
        paint(1270 + hid % 40, plan['bed'] - 1270 - hid % 40, 1.6, 'L', plug=1)
    if p['id'] in ('napper', 'homebody'):
        paint(805 + hid * 11 % 60, 50 + hid % 50, 0., 'B', rest=1)
    if p['routine'] == 'frequent_visitors' and (plan['weekend'] or day % 7 == hid % 7):
        paint(845 + hid * 17 % 90, 140 + hid * 3 % 100, 4.8, 'L', plug=1)
    for at, duration in plan['meals']:
        paint(at, duration, 5.8, 'K', plug=1)
    # Ordinary bathroom trips; nocturia has 2-3 explicitly separated night trips.
    for at in (plan['wake'] + 5, 790 + hid * 9 % 80, plan['bed'] - 15):
        paint(at, 5 + hid % 7, 2.2, 'T')
    if p['id'] == 'nocturia':
        for i in range(2 + hid % 2):
            at = 35 + i * 110 + rng.randint(-15, 20)
            paint(at, rng.randint(5, 10), 2.5, 'T')
    kind, change = _trend(hid, day, seed)
    if kind == 'night_increase' and change:
        for at in (65, 155, 245):
            paint(at + hid % 17, round(8 * change), 2.8, 'L')
    for at, duration in plan['outings']:
        paint(at, duration, 0., '-')
    if p['id'] == 'pet_home':
        for at in range(15 + hid, 1440, 171):
            if zones[at] != ord('-'):
                paint(at, 3, 2.2, 'L')
    activity = bytearray(1440)
    battery = bytearray([84 - (hid * 3 % 13) - day % 11]) * 1440
    heartbeat = bytearray([1]) * 1440
    falls = bytearray(1440)
    delay = array('H', [0]) * 1440
    factor = 1. - change if kind == 'activity_decline' else 1.
    waves = _waves(hid)
    for m in range(1440):
        level = levels[m]
        if level > 0:
            # Smooth short cycles + bounded measurement noise + stochastic rounding.
            value = level + waves[m] + (noise[m] / 255 - .5) * 1.7
            if value < 0.:
                value = 0.
            elif value > 9.:
                value = 9.
            value *= factor
            rounded = int(value) + (noise[1440 + m] / 256 < value % 1)
            activity[m] = 9 if rounded > 9 else rounded
    events = _event_index(seed).get((hid, day), ())
    no_signal = set()
    for event in events:
        lo, hi = max(0, event['start'] - day * 1440), min(1440, event['end'] - day * 1440)
        kind = event['type']
        for m in range(lo, hi):
            elapsed = day * 1440 + m - event['start']
            if kind in ('long_out', 'hospitalization'):
                activity[m], zones[m], plugs[m], rests[m] = 0, ord('-'), 0, 0
            elif kind == 'offline':
                no_signal.add(m)
                heartbeat[m] = 0
            elif kind == 'battery':
                battery[m] = 12
            elif kind == 'late_data':
                delay[m] = event['arrived_at'] - (day * 1440 + m)
            elif kind == 'stuck_sensor':
                activity[m], zones[m], plugs[m], rests[m] = 3, ord('L'), 0, 0
            elif kind == 'skipped_meal':
                activity[m], zones[m], plugs[m], rests[m] = noise[m] % 2, ord('L'), 0, 0
            elif kind == 'bath_long':
                activity[m], zones[m], plugs[m], rests[m] = int(elapsed % 43 == 0), ord('T'), 0, 0
            elif kind == 'night_wandering':
                activity[m], zones[m], plugs[m], rests[m] = 3 + noise[m] % 4, ord('BLTE'[elapsed // 7 % 4]), 0, 0
            elif kind == 'pet_motion':
                activity[m], zones[m], plugs[m], rests[m] = (5 if elapsed % 9 < 3 else 1), ord('L'), 0, 0
            elif kind in ('fall', 'visitor_masked_fall'):
                zones[m], plugs[m], rests[m] = ord(event['zone']), 0, 0
                activity[m] = 7 if elapsed < 2 else 0
                if kind == 'visitor_masked_fall':
                    activity[m] = 3 + noise[m] % 4
                elif event['observable']:
                    falls[m] = elapsed >= 2
                else:
                    no_signal.add(m)
    # Door transitions are derived from the latent zone, before masking samples.
    door, bath_door = bytearray(1440), bytearray(1440)
    previous = ord('L') if tail else ord('B')
    for event in events:
        if event['start'] < day * 1440 < event['end']:
            if event['type'] in ('long_out', 'hospitalization'):
                previous = ord('-')
            elif event['type'] == 'bath_long':
                previous = ord('T')
    for m, zone in enumerate(zones):
        door[m] = (zone == 45) != (previous == 45)
        bath_door[m] = (zone == 84) != (previous == 84)
        previous = zone
    # At an exact midnight event end, preserve the return/exit transition.
    if day:
        for e in _event_index(seed).get((hid, day - 1), ()):
            if e['end'] == day * 1440:
                if e['type'] in ('long_out', 'hospitalization'):
                    door[0] = 1
                if e['type'] == 'bath_long':
                    bath_door[0] = 1
    # Sparse missing data is distinct from a received, known zero. It never
    # masks a prescribed observable event: those cases have explicit labels.
    protected = set(m for e in events for m in range(max(0, e['start'] - day * 1440),
                                                    min(1440, e['end'] - day * 1440)))
    for _ in range(rng.randrange(3)):
        m = rng.randrange(1440)
        if m not in protected:
            no_signal.add(m)
    if p['housing'] == 'blind_spots' and rng.random() < .4:
        at = rng.randrange(1440 - 5)
        no_signal.update(m for m in range(at, at + rng.randint(2, 5)) if m not in protected)
    for m in no_signal:
        activity[m] = door[m] = bath_door[m] = plugs[m] = rests[m] = battery[m] = MISSING
        zones[m], falls[m] = ord('.'), 0
    return _Day(bytes(activity), bytes(zones), bytes(door), bytes(bath_door),
                bytes(plugs), bytes(rests), bytes(battery), bytes(heartbeat),
                bytes(falls), delay)


def minute_series(hid, day, seed):
    """1,440 observed activity levels (0..9 or None), returned as a fresh list."""
    _validate(hid, day)
    return [None if v == MISSING else v for v in _day(hid, day, seed).activity]


def minute_observations(hid, day, seed):
    """Full minute channels, generated on demand; not retained in hourly rows."""
    _validate(hid, day)
    data = _day(hid, day, seed)
    rows = []
    for m, level in enumerate(data.activity):
        known = level != MISSING
        zone = chr(data.zones[m])
        t = day * 1440 + m
        rows.append({'t': t, 'arrived_t': t + data.delay[m],
                     'activity': level if known else None,
                     'present': zone != '-' if known else None,
                     'zone': ZONE_NAMES.get(zone),
                     'door': bool(data.door[m]) if known else None,
                     'bath_door': bool(data.bath_door[m]) if known else None,
                     'plug': bool(data.plug[m]) if known else None,
                     'heartbeat': bool(data.heartbeat[m]), 'sensing_online': known,
                     'fall': bool(data.fall[m]) if known else None,
                     'battery': data.battery[m] if known else None})
    return rows


def _any_known(values):
    if not values or values.count(MISSING) == len(values):
        return None
    return bool(values.translate(None, b'\x00\xff'))


def hour_row(hid, h, seed):
    """Old 0..100 activity contract plus compact minute/arrival/truth metadata."""
    _validate(hid, h)
    day, hour = divmod(h, 24)
    data = _day(hid, day, seed)
    lo, hi = hour * 60, (hour + 1) * 60
    levels = data.activity[lo:hi]
    known = levels.translate(None, b'\xff')
    zones = data.zones[lo:hi].decode('ascii')
    count = len(known)
    events = [e for e in _event_index(seed).get((hid, day), ())
              if e['start'] < h * 60 + 60 and e['end'] > h * 60]
    power = _any_known(data.plug[lo:hi])
    connected = bool(data.heartbeat[lo:hi].strip(b'\x00'))
    delays = data.delay[lo:hi]
    arrived_h = max((h * 60 + i + lag) // 60 for i, lag in enumerate(delays)) if any(delays) else h
    return {'hid': hid, 'h': h, 'comm_ok': connected,
            'sensing_online': bool(count), 'devices_online': 6 if count else (1 if connected else 0),
            'motion': bool(known.strip(b'\x00')) if count else None,
            'door': _any_known(data.door[lo:hi]),
            'bath_inside': 'T' in zones if count else None,
            'bath_door': _any_known(data.bath_door[lo:hi]),
            'power_switch': power, 'power_load': power,
            'presence_zones': [name for code, name in ZONE_NAMES.items() if code in zones] if count else None,
            'alarms': ['fall'] if data.fall[lo:hi].strip(b'\x00') else [],
            'activity': sum(known) * 100. / (9 * count) if count else None,
            'rest': data.rest[lo:hi].count(1) >= count * .8 if count else None,
            'battery': min(data.battery[lo:hi].translate(None, b'\xff')) if count else None,
            'known_minutes': count, 'raw_count': 3600,
            'heartbeat': connected,
            'minutes': levels.translate(_MINUTE_TEXT).decode('ascii'),
            'zones': zones, 'arrived_h': arrived_h, 'truth': [e['id'] for e in events],
            'baseline_frozen': any(e['baseline_freeze'] for e in events)}


def raw_sample(hid, h, seed):
    """Representative first minute reconstructed at 1 Hz, plus the real hour.

    The 60 second slots are synthetic expansion, not independent measurements.
    raw_count retains the old 3,600 attempted-slots convention, even on outage.
    """
    _validate(hid, h)
    day, hour = divmod(h, 24)
    data = _day(hid, day, seed)
    m = hour * 60
    level = data.activity[m]
    known = level != MISSING
    moving_s = round(level * 60 / 9) if known else None
    seconds = [{'t': s, 'online': known,
                'present': chr(data.zones[m]) != '-' if known else None,
                'moving': s < moving_s if known else None,
                'fall': bool(data.fall[m]) if known else None} for s in range(60)]
    minute = {'n': 60, 'ok_s': 60 if known else 0,
              'present_s': sum(r['present'] for r in seconds) if known else None,
              'moving_s': moving_s,
              'fall_s': 60 * int(bool(data.fall[m])) if known else None}
    return {'seconds': seconds, 'minute': minute,
            'events': [{'hid': hid, 'dev': dev, 'kind': 'status', 't': h * 3600,
                        'arrived_t': (h * 60 + data.delay[m]) * 60,
                        'value': 'ok' if (bool(data.heartbeat[m]) if dev == 'heartbeat' else known) else 'unknown'}
                       for dev in DEVICES],
            'hour': hour_row(hid, h, seed)}


def clear_caches():
    """Cold-run timing and bounded-cache diagnostics; does not change outputs."""
    for function in (_day, _plan, _event_index, _events, _trend_records, _waves):
        function.cache_clear()


def _percentile(values, p):
    values = sorted(values)
    if not values:
        return None
    index = (len(values) - 1) * p
    lo = int(index)
    hi = min(len(values) - 1, lo + 1)
    return values[lo] + (values[hi] - values[lo]) * (index - lo)


def _deep_size(value):
    """Approximate retained Python object bytes, counting shared objects once."""
    import sys
    seen = set()

    def visit(obj):
        ident = id(obj)
        if ident in seen:
            return 0
        seen.add(ident)
        size = sys.getsizeof(obj)
        if isinstance(obj, dict):
            size += sum(visit(k) + visit(v) for k, v in obj.items())
        elif isinstance(obj, (list, tuple)):
            size += sum(visit(v) for v in obj)
        return size

    return visit(value)


def _process_memory():
    """Windows working set at this instant; optional on other platforms."""
    import sys
    if sys.platform != 'win32':
        return {'status': 'not_measured', 'reason': 'Windows working-set probe only'}
    import ctypes
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [('cb', wintypes.DWORD), ('faults', wintypes.DWORD),
                    ('peak', ctypes.c_size_t), ('current', ctypes.c_size_t),
                    ('peak_paged', ctypes.c_size_t), ('paged', ctypes.c_size_t),
                    ('peak_nonpaged', ctypes.c_size_t), ('nonpaged', ctypes.c_size_t),
                    ('pagefile', ctypes.c_size_t), ('peak_pagefile', ctypes.c_size_t)]

    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    psapi = ctypes.WinDLL('psapi', use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    psapi.GetProcessMemoryInfo.argtypes = (wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD)
    psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
    if not psapi.GetProcessMemoryInfo(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
        return {'status': 'not_measured', 'reason': f'Windows error {ctypes.get_last_error()}'}
    return {'status': 'measured', 'working_set_bytes': counters.current,
            'peak_working_set_bytes': counters.peak}


def write_report():
    """Build only out/richdata artifacts. Run: python -B -m sim.richdata --report."""
    from datetime import datetime, timezone
    import hashlib
    import statistics
    import sys
    import time

    folder = ROOT / 'out/richdata'
    folder.mkdir(parents=True, exist_ok=True)
    seed = SETTINGS['seed']
    clear_caches()
    before = _process_memory()
    wall, cpu = time.perf_counter(), time.process_time()
    rows = [hour_row(hid, h, seed) for hid in range(1, len(_HOUSEHOLDS) + 1) for h in range(2160)]
    elapsed, cpu_elapsed = time.perf_counter() - wall, time.process_time() - cpu
    after = _process_memory()
    object_bytes = _deep_size(rows)
    events = truth_events(seed)

    def row_at(hid, day, hour):
        return rows[(hid - 1) * 2160 + day * 24 + hour]

    def day_mean(hid, day, night=False):
        chars = ''.join(row_at(hid, day, h)['minutes'] for h in range(5 if night else 24))
        known = [int(c) for c in chars if c != '.']
        return statistics.mean(known) if known else None

    affected_days = {(e['hid'], day) for e in events
                     for day in range(e['start'] // 1440, (e['end'] - 1) // 1440 + 1)}
    personae = Counter(persona_of(h)['id'] for h in range(1, len(_HOUSEHOLDS) + 1))
    types = Counter(e['type'] for e in events)
    hours = Counter(e['start'] // 60 % 24 for e in events)
    occupancy = Counter(h for e in events for h in range(e['start'] // 60, (e['end'] - 1) // 60 + 1))
    curves = [[statistics.mean(row_at(hid, d, h)['activity'] for d in range(28))
               for h in range(24)] for hid in range(1, len(_HOUSEHOLDS) + 1)]
    correlations = [statistics.correlation(a, b) for i, a in enumerate(curves) for b in curves[i + 1:]]
    weekdays, weekends = [], []
    for hid in range(1, len(_HOUSEHOLDS) + 1):
        for day in range(28):
            item = {'activity': day_mean(hid, day),
                    'away_minutes': sum(row_at(hid, day, h)['zones'].count('-') for h in range(24))}
            (weekends if (day + 3) % 7 >= 5 else weekdays).append(item)
    calendar_stats = {name: {key: statistics.mean(x[key] for x in group)
                             for key in ('activity', 'away_minutes')}
                      for name, group in (('weekday', weekdays), ('weekend', weekends))}
    by_persona = []
    for key in personae:
        record = {'persona': key, 'label': PERSONAS[key][0], 'households': personae[key]}
        for label, weekend in (('weekday', False), ('weekend', True)):
            data = [(h, d) for h in range(1, len(_HOUSEHOLDS) + 1) if persona_of(h)['id'] == key
                    for d in range(28) if ((d + 3) % 7 >= 5) == weekend]
            record[label + '_activity'] = statistics.mean(day_mean(h, d) for h, d in data)
            record[label + '_away_minutes'] = statistics.mean(
                sum(row_at(h, d, k)['zones'].count('-') for k in range(24)) for h, d in data)
        by_persona.append(record)
    changes = trend_truth(seed)
    for change in changes:
        hid = change['hid']
        early_days = list(range(14, 28))
        late_days = [d for d in range(80, 90) if (hid, d) not in affected_days]
        early = statistics.mean(day_mean(hid, d) for d in early_days)
        late = statistics.mean(day_mean(hid, d) for d in late_days)
        change.update({'baseline_activity': early, 'late_activity': late,
                       'observed_decline_fraction': 1 - late / early,
                       'early_days': early_days, 'late_event_free_days': late_days})
        if change['type'] == 'morning_delay':
            change['observed_wake_delay_minutes'] = (
                statistics.mean(_plan(hid, d, seed)['wake'] for d in late_days)
                - statistics.mean(_plan(hid, d, seed)['wake'] for d in early_days))
        if change['type'] == 'night_increase':
            change['night_activity_ratio'] = (statistics.mean(day_mean(hid, d, True) for d in late_days)
                                               / statistics.mean(day_mean(hid, d, True) for d in early_days))
    stable = []
    for hid in range(1, len(_HOUSEHOLDS) + 1):
        if hid in _TRENDS:
            continue
        late = [day_mean(hid, d) for d in range(76, 90) if (hid, d) not in affected_days]
        early = statistics.mean(day_mean(hid, d) for d in range(14, 28))
        stable.append({'hid': hid, 'late_to_early': statistics.mean(late) / early})
    weather_stats = {}
    for wet, label in ((False, 'dry'), (True, 'wet')):
        values = [sum(row_at(hid, d, h)['zones'].count('-') for h in range(24))
                  for hid in range(1, len(_HOUSEHOLDS) + 1) for d in range(28) if bad_weather(d, seed) == wet]
        weather_stats[label + '_away_minutes'] = statistics.mean(values)
    extra_keys = ('minutes', 'zones', 'arrived_h', 'truth', 'baseline_frozen')
    total_bytes = extra_bytes = 0
    for row in rows:
        size = len(json.dumps(row, separators=(',', ':'), ensure_ascii=False).encode('utf-8'))
        old_size = len(json.dumps({k: v for k, v in row.items() if k not in extra_keys},
                                  separators=(',', ':'), ensure_ascii=False).encode('utf-8'))
        total_bytes += size
        extra_bytes += size - old_size
    stats = {'schema': 'richdata-report-v1', 'seed': seed, 'days': 90,
             'generated_utc': datetime.now(timezone.utc).isoformat(), 'python': sys.version.split()[0],
             'performance': {'rows': len(rows), 'cold_wall_seconds': elapsed, 'cpu_seconds': cpu_elapsed,
                             'limit_seconds': 90, 'within_limit': elapsed < 90,
                             'retained_rows_approx_bytes': object_bytes,
                             'process_before': before, 'process_after_generation': after,
                             'json_payload_bytes': total_bytes, 'mean_row_json_bytes': total_bytes / len(rows),
                             'mean_extra_json_bytes': extra_bytes / len(rows), 'day_cache_limit': 64},
             'personas': by_persona, 'event_type_counts': dict(types),
             'event_start_hour_counts': [hours[h] for h in range(24)],
             'hour_collisions': sum(n > 1 for n in occupancy.values()),
             'baseline_event_count': sum(e['start'] < 28 * 1440 for e in events),
             'event_count_by_household': dict(Counter(e['hid'] for e in events)),
             'truth_events': events, 'trend_truth': changes,
             'calendar': calendar_stats, 'weather': weather_stats, 'stable_households': stable,
             'curve_diversity': {'pairs': len(correlations), 'above_095': sum(c > .95 for c in correlations),
                                 'fraction_above_095': sum(c > .95 for c in correlations) / len(correlations),
                                 'limit': .10},
             'missing_minutes': sum(r['minutes'].count('.') for r in rows),
             'total_minutes': len(_HOUSEHOLDS) * 90 * 1440,
             'split': {name: [h for h in range(1, len(_HOUSEHOLDS) + 1) if split(h) == name] for name in ('tune', 'eval')}}

    sample_event = next(e for e in events if e['type'] == 'fall' and e['observable'])
    hid, event_day = sample_event['hid'], sample_event['start'] // 1440
    normal_day = next(d for d in range(7, 28) if (d + 3) % 7 == (event_day + 3) % 7)
    sample = {'schema': 'richdata-day-v1', 'seed': seed, 'hid': hid, 'persona': persona_of(hid),
              'unit': 'activity_level_0_to_9', 'minute_origin': '2026-01-01T00:00',
              'event': sample_event}
    for label, day in (('normal', normal_day), ('event_day', event_day)):
        sample[label] = {'day': day, 'start': day * 1440, 'values': minute_series(hid, day, seed),
                         'zones': ''.join(row_at(hid, day, hour)['zones'] for hour in range(24)),
                         'truth': [e['id'] for e in events if e['hid'] == hid
                                   and e['start'] < (day + 1) * 1440 and e['end'] > day * 1440]}
    # All 28 days contribute a mean of available samples to each 15-minute bin.
    days = [minute_series(hid, d, seed) for d in range(28)]
    bands = []
    for at in range(0, 1440, 15):
        values, known_counts = [], []
        for values_day in days:
            known = [v for v in values_day[at:at + 15] if v is not None]
            known_counts.append(len(known))
            if known:
                values.append(statistics.mean(known))
        bands.append({'minute': at, 'p10': _percentile(values, .1), 'p50': _percentile(values, .5),
                      'p90': _percentile(values, .9), 'n_days': len(values),
                      'known_minutes_by_day': known_counts})
    band = {'schema': 'richdata-band-v1', 'seed': seed, 'hid': hid, 'days': list(range(28)),
            'bin_minutes': 15, 'unit': 'activity_level_0_to_9',
            'method': 'linear interpolation of daily available-minute means', 'bins': bands}
    for name, value in (('sample_day.json', sample), ('baseline_band.json', band)):
        (folder / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        # Read back the actual artifact and check its contract, not just existence.
        assert json.loads((folder / name).read_text(encoding='utf-8')) == value
    assert len(sample['normal']['values']) == len(sample['event_day']['values']) == 1440
    assert len(band['bins']) == 96
    assert all(0 <= b['p10'] <= b['p50'] <= b['p90'] <= 9 for b in bands)

    verification_file = folder / 'verification.json'
    stats['verification'] = (json.loads(verification_file.read_text(encoding='utf-8'))
                             if verification_file.exists() else {'status': 'not_run'})
    originals_file = folder / 'original_hashes.json'
    if originals_file.exists():
        originals = json.loads(originals_file.read_text(encoding='utf-8'))
        changed = [name for name, digest in originals.items()
                   if hashlib.sha256((ROOT / name).read_bytes()).hexdigest() != digest]
        stats['original_files'] = {'checked': len(originals), 'changed': changed}
    stats['artifact_sha256'] = {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
                                for name in ('sim/richdata.py', 'tests/test_richdata.py', 'docs/DEMO_DATA.md',
                                             'out/richdata/sample_day.json', 'out/richdata/baseline_band.json')}
    (folder / 'stats.json').write_text(json.dumps(stats, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    assert json.loads((folder / 'stats.json').read_text(encoding='utf-8')) == json.loads(json.dumps(stats))

    lines = ['# 분 단위 합성 데이터 통계 보고서', '',
             f"생성 시각(UTC): {stats['generated_utc']}. Python {stats['python']}, seed `{seed}`.", '',
             '자료 범위는 2026-01-01부터 90일, 100가구다. 앞 28일은 기준선, 뒤 62일은 평가다.',
             '이번 작업은 새 생성기·시험·설명·통계 파일만 만든다. 웹 import와 기존 런타임 DB는 변경하지 않았다.', '',
             '## 성향별 가구 수와 주중·주말', '',
             '아래 수치는 사건이 없는 앞 28일에서 계산했다. 활동은 0~9 척도의 관측 분 평균, 외출은 하루 평균 분이다.', '',
             '| 성향 | 가구 수 | 주중 활동 | 주말 활동 | 주중 외출(분) | 주말 외출(분) |',
             '|---|---:|---:|---:|---:|---:|']
    for r in by_persona:
        lines.append(f"| {r['label']} | {r['households']} | {r['weekday_activity']:.3f} | {r['weekend_activity']:.3f} | {r['weekday_away_minutes']:.1f} | {r['weekend_away_minutes']:.1f} |")
    lines += ['', f"전체 주중 활동 {calendar_stats['weekday']['activity']:.3f}, 주말 {calendar_stats['weekend']['activity']:.3f}.",
              f"궂은 날의 평균 외출 {weather_stats['wet_away_minutes']:.1f}분, 그 밖의 날 {weather_stats['dry_away_minutes']:.1f}분. 요일을 통제하지 않은 기술통계다.", '',
              '## 사건 수와 시작 시각', '',
              f"기준선 사건 0건, 평가 사건 {len(events)}건. 가구별 2~6건. 사건 지속 구간 전체에서 시간 칸 충돌 **{stats['hour_collisions']}건**.", '',
              '| 유형 | 건수 | 기대 색 |', '|---|---:|---|']
    for kind in EVENT_TYPES:
        lines.append(f'| {kind} | {types[kind]} | {_COLORS[kind]} |')
    lines += ['', '| 시작 시 | 건수 |', '|---:|---:|']
    lines += [f'| {h:02d} | {hours[h]} |' for h in range(24)]
    lines += ['', '같은 가구·같은 유형 반복은 없다. 위 분포는 사건의 시작 시각만 세며, 입원 등 긴 사건의 점유 시간과는 다르다.',
              '급성 정답 전체와 분 단위 시작·끝, 관측 가능 여부, 혼란 요인, 기대 색은 `stats.json`의 `truth_events`에 보존했다.', '',
              '## 장기 변화', '',
              '초기 비교는 day 14~27, 후기 비교는 day 80~89 중 급성 사건이 없는 날이다. 계절·요일·날씨를 통제한 인과 효과가 아닌 관측 비교다.', '',
              '| 가구 | 변화 | 시작 day | 완성 day | 진행 기간 | 초기 활동 | 후기 활동 | 관측 감소 |',
              '|---:|---|---:|---:|---:|---:|---:|---:|']
    for r in changes:
        lines.append(f"| {r['hid']:02d} | {r['type']} | {r['start'] // 1440} | {r['end'] // 1440} | {r['ramp_days']}일 | {r['baseline_activity']:.3f} | {r['late_activity']:.3f} | {100 * r['observed_decline_fraction']:.1f}% |")
    wake = next(r for r in changes if 'observed_wake_delay_minutes' in r)
    lines += ['', f"가구 {wake['hid']:02d} 기상 변화: {wake['observed_wake_delay_minutes']:.1f}분 늦어짐."]
    night = next(r for r in changes if 'night_activity_ratio' in r)
    ratios = [r['late_to_early'] for r in stable]
    lines += ['', f"가구 {night['hid']:02d} 00~05시 활동 평균은 초기의 {night['night_activity_ratio']:.2f}배다.",
              f"지속 변화 인자가 없는 25가구의 후기/초기 활동비 범위는 {min(ratios):.3f}~{max(ratios):.3f}, 중앙값 {statistics.median(ratios):.3f}다.", '',
              '## 분 해상도와 다양성', '',
              f"총 {stats['total_minutes']:,}분 중 관측 불명 {stats['missing_minutes']:,}분 ({stats['missing_minutes'] / stats['total_minutes']:.3%}). 미관측은 0으로 채우지 않았다.",
              f"28일 평균 하루 24시간 곡선의 435쌍 중 상관 > 0.95는 {stats['curve_diversity']['above_095']}쌍 ({stats['curve_diversity']['fraction_above_095']:.2%}); 시험 상한 10%.",
              f"예시 가구 {hid:02d}: 평소 day {normal_day}, 사건 day {event_day}, 사건 `{sample_event['id']}`. 두 활동 목록은 각각 1,440분이고 기준선은 15분×96칸이다.",
              'JSON을 저장 후 다시 파싱하여 길이, 값 범위, p10≤p50≤p90, 본문 일치를 확인했다. 화면 import를 바꾸지 않았으므로 웹 렌더링은 not_run이다.', '',
              '## 생성 시간·메모리', '',
              f'- 차가운 캐시에서 216,000행 생성·리스트 유지: **{elapsed:.3f}초**, CPU {cpu_elapsed:.3f}초. 100가구 제한 90초: {"PASS" if elapsed < 90 else "FAIL"}. 기존 30가구의 30초 검사는 별도 유지.',
              f'- 행 객체의 중복 참조를 제외한 근사 보유 메모리: {object_bytes / 1024 ** 2:.2f} MiB.',
              f'- JSON 총 크기: {total_bytes:,} bytes, 행당 평균 {total_bytes / len(rows):.1f} bytes.',
              f'- 추가 5개 키의 JSON 증가: 행당 평균 {extra_bytes / len(rows):.1f} bytes.',
              '- 분 관측 캐시는 최대 64일이다. 모든 분의 dict를 시간 행에 저장하지 않는다.',
              '- 위 시간은 DB 삽입·JSON 직렬화·통계·메모리 조사 시간을 포함하지 않는다. 실제 Store 저장·수신은 별도 시험에서 확인한다.']
    if after['status'] == 'measured':
        lines.append(f"- 생성 직후 프로세스 working set: {after['working_set_bytes'] / 1024 ** 2:.2f} MiB, 그 시점까지 peak {after['peak_working_set_bytes'] / 1024 ** 2:.2f} MiB. 인터프리터·캐시를 포함하므로 행 객체 추정치와 다르다.")
    else:
        lines.append(f"- 프로세스 working set: not_measured ({after['reason']}).")
    lines += ['', '## 실제 검증 출력', '']
    for name, command in (('pytest_richdata.log', 'python -B -m pytest -p no:cacheprovider tests/test_richdata.py -q'),
                           ('pytest_all.log', 'python -B -m pytest -p no:cacheprovider -q')):
        log = folder / name
        if log.exists():
            payload = log.read_bytes()
            output = payload.decode('utf-16' if payload.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig')
        else:
            output = 'not_run: test output file not present'
        lines += [f'명령: `{command}`', '', '```text', output.strip(), '```', '']
    lines += ['프로세스 종료 코드와 실제 runtime 경로는 `verification.json`에 기록했다. 전체 시험은 기존 시험과 새 시험을 모두 포함한다. 기존 시험의 생성기 import는 바꾸지 않았다.', '',
              '## 보존·가정·열린 위험', '',
              '- 기존 파일의 SHA-256 전후 대조는 `stats.json`의 `original_files`를 확인한다. 새 핵심 산출물 해시는 `artifact_sha256`에 있다.',
              '- 달력은 기존 저장소의 2026-01-01을 유지한다. seed 설정과 가구 메타데이터가 고정된 경우 결정성을 보장한다.',
              '- 시연을 위한 사건 빈도·동시 발생 금지·유형별 모형이다. 실제 어르신 생활이나 의료 성능을 대표하지 않는다.',
              '- `truth`·장기 변화·일정은 평가 정답이다. 분류 특성에 넣지 않는다. 가구 기준 tune 20/eval 10으로 나눈다.',
              '- 입원 동결·도착 지연은 표식을 제공한다. 기존 엔진의 실제 동결·도착 대기는 후속 통합이 필요하다. 기존 DB의 source 자료도 자동 교체되지 않는다.',
              '- Markdown과 JSON 구조·내용을 확인했다. GUI 금지 및 웹 교체 범위 제외에 따라 문서의 시각 렌더링·웹 그래프 표시는 not_verified이다.',
              '- 해결한 실패: F-TEST-COLLECTION-ENCODING. 첫 전체 pytest가 UTF-16 `test_*.txt` 로그를 수집하여 실패했다(exit 2). 원본을 `.utf16.log`로 보존하고 UTF-8 `.log` 출력으로 바꾼 후 재실행했다. 최초 실패 출력은 `pytest_all_first.utf16.log`에 있다.',
              '- 열린 실패 코드는 verification.json의 최종 종료 코드와 위 출력으로 판단한다. 실행하지 않은 검사는 not_run/not_verified를 유지한다.', '',
              '다음 한 걸음: 리드가 기존 런타임 자료를 보존한 별도 시연 실행에서 두 import를 교체해 새 분 곡선과 카드 동작을 확인한다.', '']
    (folder / 'REPORT.md').write_text('\n'.join(lines), encoding='utf-8')
    print(json.dumps({'report': str(folder / 'REPORT.md'), 'rows': len(rows),
                      'generation_seconds': round(elapsed, 3), 'hour_collisions': stats['hour_collisions']},
                     ensure_ascii=False))


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--report', action='store_true', help='write out/richdata statistics and samples')
    args = parser.parse_args()
    if args.report:
        write_report()
    else:
        parser.print_help()
