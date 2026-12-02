"""시나리오 정답과 관측을 분리하는 결정적 시간 줄 생성기."""
from functools import lru_cache
import random

DEVICES = ('radar', 'entrance', 'bath', 'motion', 'plug', 'heartbeat')
SCENARIOS = ('night_out', 'long_out', 'bath_long', 'inactive', 'fall', 'offline', 'battery', 'drift')


def life(hid, h, seed):
    day, hour = divmod(h, 24)
    rng = random.Random(f'{seed}:{hid}:{day}')
    wake = 6 + hid % 3 + rng.choice((-1, 0, 0, 0, 1))
    shift = min(5, max(0, (day - 28) // 5)) if (hid - 1) % 8 == 7 else 0
    wake = min(13, wake + shift)
    state = 'sleep' if hour < wake or hour >= 22 + min(1, shift) else 'active'
    if hour in (12, 13): state = 'away'
    scenario = None
    if day >= 28 and day % 9 in (1, 2, 3):
        scenario = SCENARIOS[(hid - 1) % 8]
        if scenario == 'night_out' and 1 <= hour <= 6: state = 'away'
        elif scenario == 'long_out' and 9 <= hour <= 20: state = 'away'
        elif scenario == 'bath_long' and 7 <= hour <= 10: state = 'bath'
        elif scenario == 'inactive' and 8 <= hour <= 16: state = 'still'
        elif scenario == 'fall' and 10 <= hour <= 11: state = 'fallen'
        elif scenario == 'offline' and 8 <= hour <= 16: state = 'unknown'
        elif scenario == 'battery' and 8 <= hour <= 16: state = 'low_battery'
    return state


def radar_seconds(state):
    """한 분의 60개 1초 상태. 무수신은 None이며 안전·0으로 바꾸지 않는다."""
    for second in range(60):
        yield {'t': second, 'online': state != 'unknown',
               'present': None if state == 'unknown' else state != 'away',
               'moving': None if state == 'unknown' else state in ('active', 'low_battery') and second < 24,
               'fall': None if state == 'unknown' else state == 'fallen'}


def summarize_minute(seconds):
    rows = list(seconds)
    known = [r for r in rows if r['online']]
    return {'n': len(rows), 'ok_s': len(known),
            'present_s': sum(r['present'] for r in known) if known else None,
            'moving_s': sum(r['moving'] for r in known) if known else None,
            'fall_s': sum(r['fall'] for r in known) if known else None}


@lru_cache(maxsize=16)
def minute_template(state):
    return summarize_minute(radar_seconds(state))


def hour_row(hid, h, seed):
    state = life(hid, h, seed)
    previous = life(hid, max(0, h-1), seed)
    minute = minute_template(state)
    known = minute['ok_s'] == 60
    # 같은 상태의 각 분은 동일한 60초 관측을 사용해 큰 원자료 저장을 피한다.
    minutes = [minute] * 60
    active = sum(m['moving_s'] or 0 for m in minutes) / 36 if known else None
    return {'hid': hid, 'h': h, 'comm_ok': known, 'sensing_online': known,
            'devices_online': 6 if known else 0, 'motion': active > 0 if known else None,
            'door': (state == 'away' and previous != 'away') if known else None,
            'bath_inside': state == 'bath' if known else None,
            'bath_door': ((state == 'bath') != (previous == 'bath')) if known else None,
            'power_switch': (state in ('active', 'low_battery') and h % 24 in (8, 18)) if known else None,
            'power_load': (state in ('active', 'low_battery')) if known else None,
            'presence_zones': ['room'] if known and state != 'away' else ([] if known else None),
            'alarms': ['fall'] if known and any(m['fall_s'] for m in minutes) else [],
            'activity': active, 'rest': state == 'sleep' if known else None,
            'battery': 12 if state == 'low_battery' else (88 if known else None),
            'known_minutes': sum(m['ok_s'] for m in minutes) // 60,
            'raw_count': sum(m['n'] for m in minutes),
            'heartbeat': known}


def raw_sample(hid, h, seed):
    state = life(hid, h, seed)
    return {'seconds': list(radar_seconds(state)), 'minute': minute_template(state),
            'events': [{'hid': hid, 'dev': d, 'kind': 'status', 't': h*3600,
                        'value': 'ok' if state != 'unknown' else 'unknown'} for d in DEVICES],
            'hour': hour_row(hid, h, seed)}
