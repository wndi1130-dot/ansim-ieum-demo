"""앞으로 7일 위험도 rhythm-2(시연 전용, 봉인 판정 「시험 중」). 표준 라이브러리만 쓴다.

계수 파일 forecast_rhythm2.json 은 봉인 시험에 쓴 out/r2/champ0/results/best_model.json 과 같은 바이트다.
입력은 rhythm-1 입력(predict.forecast_features)에 그 사람의 전체 이력 기준 하루 지표를 더한 133개이고,
계산은 out/r2/champ0/experiments 의 feats.daily_features·model_final.design·predict_z 를 그대로 옮겼다.
봉인 자료의 하루 지표는 float32 로 저장돼 있어서, 여기서도 값을 float32 로 맞추고 누적 합도 float32 로 한다.
"""
import json
import math
from pathlib import Path
import struct

MODEL_PATH = Path(__file__).with_name('forecast_rhythm2.json')
# 높음 기준: 학습 행(seed 101~110 tune 가구, 111~120 전 가구, 397,208행) 확률의 95% 분위수. rhythm-1 cut_high 와 같은 방식.
CUT_HIGH = 0.324745
GROUPS = (('active', 'act_mean', 'out', 'kitchen', 'transitions', 'night_active'),
          ('bed_rest', 'day_bed'), ('bath_visits', 'night_bath'))
_F32 = struct.Struct('<f')
NAN = float('nan')


def _f32(x):
    return _F32.unpack(_F32.pack(x))[0]


def load(path=MODEL_PATH):
    """predict.PARAMS['forecast'] 자리에 넣을 dict. 파일이 없으면 None."""
    if not Path(path).exists():
        return None
    m = json.loads(Path(path).read_text(encoding='utf-8'))
    return {'kind': 'rhythm-2', 'model': m, 'base_rate': m['base_rate'], 'cut_high': CUT_HIGH,
            'status': '시험 중', 'version': 'rhythm-2'}


def as_f32(daily):
    """하루 지표 값을 봉인 자료처럼 float32 로 맞춘다(None 은 그대로)."""
    return {t: None if v is None else {k: None if x is None else _f32(x) for k, x in v.items()}
            for t, v in daily.items()}


def _history(daily, d, metric):
    """0일부터 d-1 일까지의 값으로 feats.daily_features 의 mean_all·z1·z3all·mean1·mean3 을 낸다."""
    p = [0.0]           # float32 누적 합(앞에 0)
    q = [0.0]
    n = [0]
    for t in range(d):
        v = daily.get(t)
        x = None if v is None else v.get(metric)
        if x is None or x != x:
            p.append(p[-1])
            q.append(q[-1])
            n.append(n[-1])
        else:
            p.append(_f32(p[-1] + x))
            q.append(_f32(q[-1] + _f32(x * x)))
            n.append(n[-1] + 1)
    mu = p[d] / n[d] if n[d] > 0 else NAN
    var = q[d] / n[d] - mu ** 2 if n[d] > 1 else NAN
    sd = math.sqrt(max(var, 0.0)) if var == var else NAN
    last = NAN
    if d >= 1 and n[d] > n[d - 1]:
        last = daily[d - 1][metric]
    a = max(d - 3, 0)
    m3 = (p[d] - p[a]) / (n[d] - n[a]) if n[d] - n[a] > 0 else NAN
    sdf = sd if sd > 1e-6 else NAN
    return mu, (last - mu) / sdf, (m3 - mu) / sdf, last, m3


def _nan(values, fn):
    ok = [v for v in values if v == v]
    return fn(ok) if ok else 0.0


def design(x, daily, d, model):
    """x: predict.forecast_features 결과(float32 로 맞춘 daily 로 낸 것). 반환 133개 입력(이름 순서는 model['design'])."""
    from .predict import METRICS
    spec = model['design']
    r1 = [NAN if x[n] is None else float(x[n]) for n in spec['r1_keep']]
    lev, z1, z3, day1 = [], {}, [], []
    for m in METRICS:
        mu, a, b, last, m3 = _history(daily, d, m)
        lev.append(mu)
        z1[m] = a
        z3.append(b)
        day1 += [last, m3]
    age = x['age']
    zs = [z1[m] for m in METRICS]
    az, a3 = [abs(v) for v in zs], [abs(v) for v in z3]
    agg = [_nan(az, lambda v: sum(v) / len(v)), _nan(az, max), float(sum(v > 2 for v in az)),
           float(sum(v > 3 for v in az)), _nan(zs, min), _nan(zs, max),
           _nan(a3, lambda v: sum(v) / len(v)), _nan(a3, max)]
    agg2 = [_nan([abs(z1[m]) for m in ms], max) for ms in GROUPS]
    return r1 + lev + [v * age for v in lev] + zs + z3 + day1 + agg + agg2


def names(model):
    """design() 이 내는 133개 입력의 이름(나이대 곱은 age*mean_all_*)."""
    spec = model['design']
    return (spec['r1_keep'] + spec['daily_mean_all'] + ['age*' + n for n in spec['daily_mean_all']] + spec['daily_z1']
            + spec['daily_z3all'] + spec['daily_recent'] + spec['agg_names'] + spec['agg2_names'])


def score(x, daily, d, model):
    """확률과 입력별 {이름: (기여, 결측을 채운 값, 학습 평균)}."""
    X = design(x, daily, d, model)
    if len(X) != int(model['n_features']):
        raise ValueError(f"입력 수가 다르다: {len(X)} != {model['n_features']}")
    s = float(model['intercept'])
    parts = {}
    for name, v, med, mu, sd, c in zip(names(model), X, model['med'], model['mu'], model['sd'], model['coef']):
        v = med if v != v else v
        part = c * (v - mu) / sd
        s += part
        parts[name] = (part, v, mu)
    cal = model.get('calibration') or {'a': 1.0, 'b': 0.0}
    z = max(-35.0, min(35.0, float(cal['a']) * s + float(cal['b'])))
    return 1.0 / (1.0 + math.exp(-z)), parts


def _metric(name):
    for prefix in ('age*mean_all_', 'mean_all_', 'z3all_', 'z1_', 'mean1_', 'mean3_', 'z7_', 'z3_', 'raw7_'):
        if name.startswith(prefix):
            return prefix, name[len(prefix):]
    return None, None


def factors(parts, labels, limit=3, floor=0.15):
    """위험도를 올린 쪽으로 기여가 큰 입력을 지표별로 묶어 문장으로 낸다(묶음 합이 floor 넘는 것, 큰 순).
    평소 수준(기록 전체 평균과 그 나이대 곱)은 모델을 만든 가상 가구 평균과, 최근 값(1·3·7일)은 그 사람의 평소와 견준다."""
    groups = {}
    for name, (part, v, mu) in parts.items():
        prefix, m = _metric(name)
        if prefix in ('age*mean_all_', 'mean_all_'):
            key = ('level', m)
        elif prefix:
            key = ('recent', m)
        elif name in ('age', 'house_one_room', 'house_blind_spots'):
            key = ('static', None)
        else:
            key = ('spread', None)
        groups[key] = groups.get(key, 0.0) + part
    out = []
    for (kind, m), total in sorted(groups.items(), key=lambda kv: -kv[1]):
        if total <= floor or len(out) >= limit:
            break
        if kind == 'level':
            _, v, mu = parts[f'mean_all_{m}']
            up = v > mu
            way = ('늦음' if up else '이름') if m == 'wake' else ('많음' if up else '적음')
            out.append(f'평소 {labels[m]}: 모델을 만든 가상 가구 평균보다 {way}')
        elif kind == 'recent':
            z = next((parts[n][1] for n in (f'z3all_{m}', f'z1_{m}', f'z7_{m}') if parts[n][1] != 0), 0.0)
            up = z > 0
            way = ('늦어짐' if up else '빨라짐') if m == 'wake' else ('늘어남' if up else '줄어듦')
            out.append(f'최근 {labels[m]}: 그 사람의 평소보다 {way}')
        elif kind == 'spread':
            out.append('여러 생활 지표가 한꺼번에 평소와 달라짐')
        else:
            out.append('나이대·집 형태')
    return out
