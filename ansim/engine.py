"""시연 전용 규칙. 관측만 읽으며 미래 자료나 시나리오 정답을 읽지 않는다."""
import statistics
import math
from functools import lru_cache
from operator import itemgetter

LABELS = {'night_out': '밤중 외출 확인', 'long_out': '평소보다 긴 외출',
          'bath_long': '욕실 장시간 체류', 'inactive': '평소 활동 시간대 무활동',
          'fall': '낙상 신호 확인', 'offline': '센서 연결 끊김',
          'battery': '배터리 점검', 'drift': '생활 리듬의 느린 변화',
          'night_wandering': '밤중 여러 구역 이동', 'skipped_meal': '평소 식사 시간 부엌 신호 없음',
          'stuck_sensor': '센서 값 고정', 'late_data': '자료 도착 지연'}


def baseline(history, hour):
    same = [r for r in history if r['h'] % 24 == hour and r['comm_ok'] and r['activity'] is not None]
    values = [r['activity'] for r in same]
    return {'days': len(same), 'low': min(values) if values else None,
            'high': max(values) if values else None,
            'mean': round(statistics.mean(values), 1) if values else None}


def evaluate(row, history, recent, sensitivity=1.0):
    if 'minutes' in row and 'zones' in row:
        return _evaluate_minutes(row, history, recent, sensitivity)
    findings = _evaluate_hourly(row, history, recent)
    return [finding for finding in findings if finding['kind'] in ('fall', 'offline', 'battery')
            or sensitivity >= finding['risk'] / 100]


def _evaluate_hourly(row, history, recent):
    if row['h'] < 28*24: return []
    b = baseline(history, row['h'] % 24)
    known = row['comm_ok'] and row['sensing_online']
    results = []

    def add(kind, color, risk, reason, evidence, unknown):
        results.append({'kind': kind, 'color': color, 'risk': risk, 'title': LABELS[kind],
                        'reason': reason, 'evidence': evidence, 'unknown': unknown,
                        'baseline': b})

    def run(predicate):
        count = 0
        for r in reversed(recent + [row]):
            if not predicate(r): break
            count += 1
        return count

    if not known:
        hours = run(lambda r: not r['comm_ok'] or not r['sensing_online'])
        if hours >= 2:
            add('offline', 'gray', 40, f'연결 신호 {hours}시간 끊김 · 생활 상태 알 수 없음',
                {'지속 시간': f'{hours}시간', '수신 장치': '0 / 6'}, '끊긴 구간은 관측 불명 · 활동 없음·안전으로 해석 안 함')
        return results
    if row['battery'] is not None and row['battery'] <= 20:
        add('battery', 'gray', 35, f"배터리 {row['battery']}% · 점검 기준 20% 이하",
            {'배터리': f"{row['battery']}%", '점검 기준': '20%'}, '남은 작동 시간 알 수 없음')
    if 'fall' in row['alarms']:
        add('fall', 'red', 100, '60GHz 레이더 낙상 상태 관측 · 담당자 확인 필요',
            {'신호 종류': '낙상', '장치 연결': '정상'}, '사람 확인 전 낙상·도움 필요 여부 확정 불가')
    away = not row['presence_zones'] and not row['motion'] and not row['bath_inside']
    away_hours = run(lambda r: r['comm_ok'] and not r['presence_zones'] and not r['motion'] and not r['bath_inside'])
    door_seen = any(r['door'] for r in (recent + [row])[-away_hours:]) if away_hours else False
    night_departure = any(r['door'] and (r['h'] % 24 < 6 or r['h'] % 24 >= 22)
                          for r in (recent + [row])[-away_hours:]) if away_hours else False
    if away and door_seen and night_departure:
        add('night_out', 'red', 95, f'밤중 현관 열림 뒤 {away_hours}시간 집 안 재실 없음',
            {'재실 없음': f'{away_hours}시간', '현관 신호': '열림'}, '집 밖 위치·상태·외출 이유 알 수 없음')
    usual_out = {}
    for r in history:
        day = r['h']//24
        usual_out[day] = usual_out.get(day, 0) + int(r['comm_ok'] and not r['presence_zones'])
    upper_out = max(3, max(usual_out.values(), default=4))
    if away and door_seen and away_hours > upper_out and not night_departure:
        add('long_out', 'yellow', 72, f'외출 {away_hours}시간 · 지난 날 하루 외출 상한 {upper_out}시간 초과',
            {'외출 지속': f'{away_hours}시간', '평소 상한': f'{upper_out}시간'}, '집 밖 안전 상태 관측 불가')
    bath_hours = run(lambda r: r['comm_ok'] and bool(r['bath_inside']))
    if bath_hours >= 2:
        add('bath_long', 'red', 92, f'욕실 신호 {bath_hours}시간 지속 · 시연 기준 2시간 초과',
            {'욕실 체류': f'{bath_hours}시간', '확인 기준': '2시간'}, '욕실 내 행동·신체 상태 알 수 없음')
    quiet_hours = run(lambda r: r['comm_ok'] and bool(r['presence_zones']) and not r['motion'] and not r['rest'])
    if b['days'] >= 14 and b['mean'] and b['mean'] >= 20 and quiet_hours >= 3:
        add('inactive', 'yellow', 78, f"이 시간대 평소 활동 {b['mean']}% · 오늘 0% · {quiet_hours}시간째 움직임 없음",
            {'평소 활동': f"{b['mean']}%", '오늘 활동': '0%', '지속': f'{quiet_hours}시간'}, '쉬는 이유·도움 필요 여부 사람 확인 필요')
    # 최근 7개 완료일과 그 이전 최대 21개 완료일의 첫 활동 시각을 비교한다.
    if row['h'] % 24 == 14:
        daily = {}
        for r in history:
            if r['comm_ok'] and r['motion']:
                daily.setdefault(r['h']//24, r['h'] % 24)
        days = sorted(daily)
        if len(days) >= 21:
            old = statistics.mean(daily[d] for d in days[:-7])
            new = statistics.mean(daily[d] for d in days[-7:])
            delta = round(new-old, 1)
            if abs(delta) >= 1.5:
                add('drift', 'yellow', 60, f'최근 7일 첫 활동 · 이전 기준 대비 {delta:+.1f}시간 이동',
                    {'이전 첫 활동': f'{old:.1f}시', '최근 7일': f'{new:.1f}시', '차이': f'{delta:+.1f}시간'},
                    '활동 시각 변화만으로 수면·건강 상태 확정 불가')
    return results


def _percentile(values, fraction, default=0):
    if not values:
        return default
    ordered = sorted(values)
    at = (len(ordered) - 1) * fraction
    lo = int(at)
    return ordered[lo] + (ordered[min(lo + 1, len(ordered) - 1)] - ordered[lo]) * (at - lo)


def _spans(zones, symbol, gap=2):
    """Half-open observed runs; at most gap unknown minutes may join two samples."""
    start = last = None
    for i, z in enumerate(zones):
        if z == symbol:
            if start is None:
                start = i
            last = i
        elif start is not None and (z != '.' or i - last > gap):
            yield start, last + 1
            start = last = None
    if start is not None:
        yield start, last + 1


def _fixed_spans(minutes, zones):
    start = 0
    previous = None
    for i, pair in enumerate(zip(minutes, zones)):
        if pair != previous:
            if previous and previous[0] not in '.0' and previous[1] in 'BLKTE':
                yield start, i
            start, previous = i, pair
    if previous and previous[0] not in '.0' and previous[1] in 'BLKTE':
        yield start, len(minutes)


def _weekend(day):
    # Day zero is Thursday in the input calendar.
    return (day + 3) % 7 >= 5


def _observed(r, now):
    if (not r.get('comm_ok') or not r.get('sensing_online') or
            r.get('arrived_h', r['h']) > now):
        return '.' * 60, '.' * 60
    return r.get('minutes', '.' * 60), r.get('zones', '.' * 60)


@lru_cache(maxsize=2048)
def _daily(parts):
    """Content-keyed daily observations, shared by overlapping 28-day windows."""
    minutes = ['.'] * 1440
    zones = ['.'] * 1440
    for hour, a, z in parts:
        minutes[hour * 60:(hour + 1) * 60] = a
        zones[hour * 60:(hour + 1) * 60] = z
    a, z = ''.join(minutes), ''.join(zones)
    values = [int(v) if v != '.' else 0 for v in a]
    known = sum(v != '.' for v in a)
    away = z.count('-')
    baths = [hi - lo for lo, hi in _spans(z, 'T')]
    fixed = max((hi - lo for lo, hi in _fixed_spans(a, z)), default=0)
    meals = [(lo, hi) for lo, hi in _spans(z, 'K') if hi - lo >= 5]
    outings = [(lo, hi) for lo, hi in _spans(z, '-') if lo > 0 and hi < 1440]
    awake = [int(v > 0 and zone in 'LK') for v, zone in zip(values, z)]
    wake = None
    count = sum(awake[180:210])
    for t in range(180, 900):
        if count >= 20:
            wake = t
            break
        count += awake[t + 30] - awake[t]
    night = sum(values[:300])
    night_moving = sum(values[i] >= 3 and z[i] in 'BLKTE' for i in list(range(360)) + list(range(1320, 1440)))
    valid = known >= 1368 and away <= 480 and fixed < 90 and max(baths, default=0) < 30
    return {'known': known, 'away': away, 'bath': baths, 'fixed': fixed, 'meals': meals,
            'outings': outings, 'wake': wake, 'night': night, 'night_moving': night_moving,
            'activity': sum(values) / max(1, known - away), 'valid': valid}


_OBSERVATION_KEY = itemgetter('h', 'minutes', 'zones', 'comm_ok', 'sensing_online', 'arrived_h', 'activity')


def _history_entries(history):
    try:
        return tuple(map(_OBSERVATION_KEY, history))
    except KeyError:
        return tuple((r['h'], r.get('minutes', '.' * 60), r.get('zones', '.' * 60),
                      r.get('comm_ok', False), r.get('sensing_online', False),
                      r.get('arrived_h', r['h']), r.get('activity')) for r in history)


_PROFILE_BY_LIST = {}


def _profile_of(history, day_start):
    """Reuse the day's profile while a caller passes the same history list object (the store does, hour by hour).
    The cache keeps the list alive, so an identity match is the same, unmutated list; any other list recomputes."""
    hit = _PROFILE_BY_LIST.get(id(history))
    if hit and hit[0] is history and hit[1] == len(history) and hit[2] == day_start:
        return hit[3]
    profile = _profile(_history_entries(history), day_start)
    if len(_PROFILE_BY_LIST) >= 256:
        _PROFILE_BY_LIST.clear()
    _PROFILE_BY_LIST[id(history)] = (history, len(history), day_start, profile)
    return profile


@lru_cache(maxsize=64)
def _profile(entries, day_start):
    days = {}
    hours = [[] for _ in range(24)]
    for h, a, z, connected, sensing, arrived, activity in entries:
        if not day_start - 672 <= h < day_start:
            continue
        # A day's baseline only uses observations already available at its start.
        if not connected or not sensing or arrived > day_start:
            a = z = '.' * 60
        days.setdefault(h // 24, []).append((h % 24, a, z))
        if activity is not None and a != '.' * 60:
            hours[h % 24].append(activity)
    daily = {day: _daily(tuple(parts)) for day, parts in days.items()}
    baths = [v for d in daily.values() for v in d['bath']]
    bath_limit = max(30, math.ceil(_percentile(baths, .95) * 3))
    fixed_limit = max(90, math.ceil(_percentile([d['fixed'] for d in daily.values()], .95) * 4))
    night_limit = max(30, math.ceil(_percentile([d['night_moving'] for d in daily.values()], .95) * 1.5))
    out_limits = {}
    for weekend in (False, True):
        lengths = [hi - lo for day, d in daily.items() if _weekend(day) == weekend
                   for lo, hi in d['outings'] if hi - lo <= 720]
        out_limits[weekend] = max(240, math.ceil(_percentile(lengths, .9) * 1.5 + 60))
    meal_points = sorted((lo, hi, day) for day, d in daily.items() if d['known'] >= 1368
                         for lo, hi in d['meals'])
    clusters = []
    for point in meal_points:
        if not clusters or point[0] - clusters[-1][-1][0] > 90:
            clusters.append([])
        clusters[-1].append(point)
    meal_windows = []
    eligible_days = sum(d['known'] >= 1368 for d in daily.values())
    for cluster in clusters:
        regular = len({p[2] for p in cluster})
        if eligible_days >= 14 and regular >= eligible_days * .7:
            lo = max(0, int(_percentile([p[0] for p in cluster], .05)) - 60)
            hi = min(1440, math.ceil(_percentile([p[1] for p in cluster], .95)) + 60)
            meal_windows.append((lo, hi, regular))
    bands = [{'days': len(v), 'low': min(v) if v else None, 'high': max(v) if v else None,
              'mean': round(statistics.mean(v), 1) if v else None} for v in hours]
    return {'bath': bath_limit, 'fixed': fixed_limit, 'night': night_limit,
            'out': out_limits, 'meals': meal_windows, 'days': daily, 'bands': bands}


def _drift_metrics(daily):
    if not daily:
        return {}
    last = max(daily)
    older = [d for day, d in daily.items() if day <= last - 7 and d['valid']]
    newer = [d for day, d in daily.items() if day > last - 7 and d['valid']]
    if len(older) < 14 or len(newer) < 5:
        return {}
    changes = {}
    for key in ('wake', 'activity', 'night'):
        old = [d[key] for d in older if d[key] is not None]
        new = [d[key] for d in newer if d[key] is not None]
        if len(old) < 14 or len(new) < 5:
            continue
        before, after = statistics.mean(old), statistics.mean(new)
        error = statistics.stdev(old) * math.sqrt(1 / len(old) + 1 / len(new))
        if key == 'wake' and abs(after - before) >= max(45, 3 * error):
            changes['첫 활동 이동'] = f'{after-before:+.0f}분 (기준 {max(45,3*error):.0f}분)'
        elif key == 'activity' and before - after >= max(before * .09, 3 * error):
            changes['활동 감소'] = f'{(1-after/before)*100:.1f}% (기준 {max(9,300*error/before):.1f}%)'
        elif (key == 'night' and after - before >= max(40, 3 * error) and after >= before * 1.6
              and sum(v >= before + 40 and v >= before * 1.6 for v in new) >= math.ceil(len(new) * .7)):
            changes['밤 활동 증가'] = f'{after-before:.0f}단위·분 (이전 {before:.0f})'
    return changes


def _evaluate_minutes(row, history, recent, sensitivity=1.0):
    h = row['h']
    if h < 672:
        return []
    day_start = h // 24 * 24
    # Filter to the allowed past even if a caller supplies extra rows.
    recent = [r for r in recent if h - 24 <= r['h'] < h]
    profile = _profile_of(history, day_start)
    if sensitivity != 1.0:
        profile = {**profile, **{key: max(1, math.ceil(profile[key] / sensitivity))
                                for key in ('bath', 'fixed', 'night')}}
    b = profile['bands'][h % 24]
    results = []

    def add(kind, color, risk, reason, evidence, unknown):
        results.append({'kind': kind, 'color': color, 'risk': risk, 'title': LABELS[kind],
                        'reason': reason, 'evidence': evidence, 'unknown': unknown, 'baseline': b.copy()})

    pending = [r for r in recent if r.get('arrived_h', r['h']) > h]
    if pending:
        first = min(r['h'] for r in pending)
        add('late_data', 'gray', 42, f'{h-first}시간 전 자료 · 현재 수신 시각까지 미도착',
            {'미도착 시간': f'{h-first}시간', '미도착 줄': f'{len(pending)}개'},
            '미도착 자료로 생활 상태·지연 원인 확정 불가')
    known = row['comm_ok'] and row['sensing_online']
    if not known:
        count = 1
        expected = h - 1
        for r in reversed(recent):
            if r['h'] != expected or (r['comm_ok'] and r['sensing_online']):
                break
            count += 1
            expected -= 1
        if count >= 2:
            add('offline', 'gray', 40, f'연결 신호 {count}시간 끊김 · 생활 상태 알 수 없음',
                {'지속 시간': f'{count}시간', '수신 장치': '0 / 6'},
                '끊긴 구간은 관측 불명 · 활동 없음·안전으로 해석 안 함')
        return results
    if row.get('arrived_h', h) > h:
        return results
    if row['battery'] is not None and row['battery'] <= 20:
        add('battery', 'gray', 35, f"배터리 {row['battery']}% · 점검 기준 20% 이하",
            {'배터리': f"{row['battery']}%", '점검 기준': '20%'}, '남은 작동 시간 알 수 없음')
    if 'fall' in row['alarms']:
        add('fall', 'red', 100, '60GHz 레이더 낙상 상태 관측 · 담당자 확인 필요',
            {'신호 종류': '낙상', '장치 연결': '정상'},
            '사람 확인 전 낙상·도움 필요 여부 확정 불가')
    rows = {r['h']: r for r in recent}
    rows[h] = row
    start_h = h - 5
    parts = [_observed(rows[t], h) if t in rows else ('.' * 60, '.' * 60)
             for t in range(start_h, h + 1)]
    a = ''.join(p[0] for p in parts)
    z = ''.join(p[1] for p in parts)
    current = len(z) - 60
    bath = max((hi - lo for lo, hi in _spans(z, 'T') if hi > current), default=0)
    if bath >= profile['bath']:
        add('bath_long', 'red', 92, f"욕실 연속 체류 {bath}분 · 평소 분포 기준 {profile['bath']}분 초과",
            {'연속 체류': f'{bath}분', '확인 기준': f"{profile['bath']}분"},
            '사람 확인 전 욕실 내 행동·신체 상태 확정 불가')
    fixed = max((hi - lo for lo, hi in _fixed_spans(a, z) if hi > current), default=0)
    is_fixed = fixed >= profile['fixed']
    if is_fixed:
        add('stuck_sensor', 'gray', 45, f'연결 유지 · 동일 활동 값·구역 {fixed}분 지속',
            {'동일 값 지속': f'{fixed}분', '확인 기준': f"{profile['fixed']}분", '장치 연결': '정상'},
            '사람 확인 전 센서 고장 여부·실제 생활 상태 확정 불가')
    night_points = [(v, zone) for i, (v, zone) in enumerate(zip(a[-180:], z[-180:]))
                    if ((h - 2) * 60 + i) % 1440 < 360 or ((h - 2) * 60 + i) % 1440 >= 1320]
    active = sum(v not in '.012' and zone in 'BLKTE' for v, zone in night_points)
    visited = {zone for v, zone in night_points if v not in '.0' and zone in 'BLKTE'}
    transitions = sum(left[1] != right[1] and left[1] in 'BLKTE' and right[1] in 'BLKTE'
                      for left, right in zip(night_points, night_points[1:]))
    if (h % 24 < 6 or h % 24 >= 22) and active >= profile['night'] and 'E' in visited and len(visited) >= 3 and transitions >= 4:
        add('night_wandering', 'yellow', 80, f'밤중 현관 포함 {len(visited)}구역 · {active}분 움직임 관측',
            {'활동 분': f'{active}분', '구역 수': f'{len(visited)}개', '구역 전환': f'{transitions}회'},
            '사람 확인 전 이동 이유·도움 필요 여부 확정 불가')
    # Reconstruct a continuous departure from observations, beyond recent's 24 hours.
    away_start = None
    final_z = row['zones'].rstrip('.')
    if final_z.endswith('-') and len(row['zones']) - len(final_z) <= 2:
        all_rows = {r['h']: r for r in history if day_start - 672 <= r['h'] < day_start}
        all_rows.update(rows)
        end = h * 60 + len(final_z)
        t, gap = h, 0
        stopped = False
        while t in all_rows and not stopped:
            _, rz = _observed(all_rows[t], h)
            for i in range(59, -1, -1):
                if rz[i] == '-':
                    away_start = t * 60 + i
                    gap = 0
                elif rz[i] == '.' and gap < 2:
                    gap += 1
                else:
                    stopped = True
                    break
            t -= 1
        if away_start is not None:
            duration = end - away_start
            departure = all_rows.get(away_start // 60)
            door = departure and departure.get('door')
            night = away_start % 1440 < 360 or away_start % 1440 >= 1320
            limit = profile['out'][_weekend(away_start // 1440)]
            if door and night:
                add('night_out', 'red', 95, f'밤중 현관 열림 뒤 {duration}분 집 안 재실 없음',
                    {'재실 없음': f'{duration}분', '현관 신호': '열림'},
                    '집 밖 위치·상태·외출 이유 알 수 없음')
            elif duration > limit:
                add('long_out', 'yellow', 72, f'외출 {duration}분 · 같은 요일 구분 평소 상한 {limit}분 초과',
                    {'외출 지속': f'{duration}분', '평소 상한': f'{limit}분'},
                    '사람 확인 전 집 밖 안전 상태·부재 이유 확정 불가')
    if not is_fixed:
        for lo, hi, regular in profile['meals']:
            if h % 24 != (hi - 1) // 60:
                continue
            today = []
            for hour in range(lo // 60, h % 24 + 1):
                r = rows.get(day_start + hour)
                today.append(_observed(r, h)[1] if r else '.' * 60)
            window = ''.join(today)[lo % 60:]
            if window.count('K') < 5 and window.count('-') <= 20 and window.count('.') <= len(window) * .1:
                add('skipped_meal', 'yellow', 70, '평소 부엌 체류 시간대 앞뒤 확인 · 오늘 집 안 부엌 신호 없음',
                    {'확인 시간': f'{lo//60:02d}:{lo%60:02d}~{(h%24)+1:02d}:00',
                     '평소 관측': f'{regular}일', '오늘 부엌': f"{window.count('K')}분"},
                    '사람 확인 전 실제 식사 여부·부엌 신호 없음의 이유 확정 불가')
    if h % 24 == 14:
        changes = _drift_metrics(profile['days'])
        if changes:
            add('drift', 'yellow', 60, '최근 7일 생활 리듬 · 이전 관측 분포의 변화 기준 초과',
                {'비교 기간': '최근 7일 / 앞 21일', **dict(list(changes.items())[:2])},
                '사람 확인 전 활동 변화 원인·수면·건강 상태 확정 불가')
    return results
