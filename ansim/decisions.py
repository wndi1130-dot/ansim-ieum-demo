"""판단 보조 의견: systemone 꼴 외부 판단 API 어댑터와 카드 근거만 쓰는 고정 모의 의견.

설정은 환경 변수로만 받는다(ANSIM_DECISIONS_MODE·URL·MODEL·KEY). 기본은 모의(mock)이고 밖을 부르지 않는다.
live 에서 키가 없거나, 늦거나, HTTP 오류이거나, 응답 꼴이 깨지면 조용히 모의 의견으로 돌아간다(모의도 못 내면 '의견 없음').
카드·원장은 읽기만 한다. 키는 요청 머리글(Authorization)에만 싣고 응답·기록·화면에 남기지 않는다. 결정은 담당자.
"""
from datetime import datetime, timedelta
import hashlib
import json
import logging
import os
import re
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from .workflow import STATES

LOG = logging.getLogger('ansim.decisions')
URL = 'https://decisions-api.dev/v1/systemone'
MODEL = 'typesafe/jev-1.13'
QUESTIONS = ('지금 바로 연락 필요 여부(예·아니오)', '가장 먼저 확인할 것 한 가지', '긴급도 점수(0~100)')
LABELS = {'mock': '모의 의견', 'live': '외부 모델 의견 · 참고용 · 결정은 담당자', 'none': '의견 없음'}
TIMEOUT = 8          # 초. 이보다 늦으면 모의 의견
TTL = 120            # 초. 같은 카드·같은 상태 문장의 의견을 잠깐 다시 쓴다
LIMIT = 64 * 1024    # 받는 응답 최대 바이트
KEEP = 512           # 기억해 두는 의견 수 상한
LOOPBACK = ('127.0.0.1', 'localhost', '::1')
START = datetime(2026, 1, 1)
COLORS = {'red': '긴급 확인', 'yellow': '확인 필요', 'gray': '장비 점검'}
HOUSING = {'single_space': '원룸', 'small_home': '작은 집', 'split_rooms': '방 나뉨', 'blind_spots': '사각 있음'}
ROUTINE = {'early_riser': '일찍 일어남', 'late_riser': '늦게 일어남', 'quiet_day': '조용한 낮',
           'frequent_visitors': '방문 잦음', 'frequent_outing': '외출 잦음', 'night_bathroom': '밤 화장실'}
FIRST_CHECK = {'fall': '낙상 표시 뒤 움직임 재개 여부', 'fall_still': '낙상 표시 뒤 움직임 재개 여부',
               'm_still': '멈춘 뒤 움직임 재개 여부', 'bath_long': '욕실 체류 뒤 다른 구역 움직임',
               'm_bath': '욕실 체류 뒤 다른 구역 움직임', 'inactive': '평소 활동 시간대 움직임 재개 여부',
               'm_quiet': '평소 활동 시간대 움직임 재개 여부', 'night_out': '현관 문 신호와 귀가 여부',
               'long_out': '현관 문 신호와 귀가 여부', 'm_away': '현관 문 신호와 귀가 여부',
               'm_hidden': '마지막 움직임 구역과 현관 문 신호', 'night_wandering': '밤중 이동 뒤 잠자리 복귀 여부',
               'skipped_meal': '평소 식사 시간 부엌 신호', 'drift': '최근 2주 기상·취침 시각 변화',
               'm_rest': '누워 지낸 시간과 낮 활동 변화', 'offline': '센서 연결과 전원', 'm_lost': '센서 연결과 전원',
               'late_data': '센서 연결과 전원', 'battery': '배터리 잔량과 교체 일정', 'stuck_sensor': '같은 값에 멈춘 센서'}
PHONE = re.compile(r'0\d{1,2}[-. ]?(?:\d{3,4}|\*{3,4})[-. ]?\d{4}')


def settings():
    """환경 변수에서만 읽는다. 키는 여기서 꺼내지 않고 보낼 때만 읽는다."""
    mode = 'live' if os.environ.get('ANSIM_DECISIONS_MODE', '').strip().lower() == 'live' else 'mock'
    return (mode, os.environ.get('ANSIM_DECISIONS_URL', '').strip() or URL,
            os.environ.get('ANSIM_DECISIONS_MODEL', '').strip() or MODEL)


def clean(text, limit=240):
    """한 줄로 줄이고 전화번호 꼴은 가린다."""
    return PHONE.sub('번호 가림', ' '.join(str(text).split()))[:limit]


def stamp(h):
    t = START + timedelta(hours=h)
    return f'{t.month}/{t.day} {t.hour:02d}:00'


def state_text(card, house):
    """외부 판단에 보낼 사람이 읽는 상태 문장. 가구 번호·연령대·주거·생활 결과 카드 근거만 쓴다(이름·전화·주소 없음)."""
    life = house.get('persona') or ROUTINE.get(house.get('routine'), '')
    evidence = ', '.join(f'{k} {v}' for k, v in list((card.get('evidence') or {}).items())[:6])
    parts = [f"합성 시연 자료 · 가구 {card['hid']:02d}",
             f"{house.get('age_band', '연령대 불명')} 1인 가구 · {HOUSING.get(house.get('housing'), '주거 형태 불명')}"
             + (f' · 생활 결 {life}' if life else ''),
             f"확인 카드 {card['title']}({COLORS[card['color']]} · 위험 점수 {int(card['risk'])}/100)",
             f"{stamp(card['first_h'])}부터 {stamp(card['last_h'])}까지 신호 {card['signals']}묶음",
             f"판단 이유 {card['reason']}", f'근거 {evidence}' if evidence else '근거 없음',
             f"모르는 것 {card['unknown']}", f"처리 단계 {STATES.get(card['state'], card['state'])}"]
    return clean(' · '.join(parts), 900)


def mock_answers(card):
    """카드 색·종류·단계·위험 점수만으로 정하는 고정 의견. 같은 카드면 언제나 같은 답."""
    color, state, risk = card['color'], card['state'], max(0, min(100, int(card['risk'])))
    if state == 'closed':
        contact = '아니오 · 닫힌 카드'
    elif color == 'red':
        contact = '예 · 긴급 확인 · 사람 확인 전' if state in ('new', 'review') else '아니오 · 연락 기록 있음 · 메모와 결과 확인'
    elif color == 'gray':
        contact = '아니오 · 장비 점검 먼저'
    else:
        contact = '아니오 · 오늘 안 안부전화 모의'
    return [contact, FIRST_CHECK.get(card['kind'], '카드 근거 신호 다시 확인'), f'{risk} · 카드 위험 점수 기준']


def allowed(url):
    """키를 실어 보낼 주소: https, 또는 이 컴퓨터 안(시험용 가짜 서버)만."""
    try:
        parts = urlsplit(url)
        return bool(parts.hostname) and (parts.scheme == 'https' or (parts.scheme == 'http' and parts.hostname in LOOPBACK))
    except ValueError:
        return False


class _Refuse(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None   # 넘겨주기를 따르지 않는다. 다른 주소로 키가 옮겨 가지 않게


def post(url, body, key, timeout):
    """systemone 요청 한 번. 응답 JSON 을 돌려주고, 실패는 예외로 알린다."""
    handlers = [_Refuse] + ([urllib.request.ProxyHandler({})] if urlsplit(url).hostname in LOOPBACK else [])
    request = urllib.request.Request(url, data=body, method='POST', headers={
        'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': 'Bearer ' + key})
    try:
        with urllib.request.build_opener(*handlers).open(request, timeout=timeout) as response:
            data = response.read(LIMIT + 1)
    except urllib.error.HTTPError as error:
        error.close()
        raise
    if len(data) > LIMIT:
        raise ValueError('응답 크기 초과')
    return json.loads(data.decode('utf-8'))


def parse(payload):
    """질문 수만큼의 답과 usage. 꼴이 다르거나 빈 답이면 ValueError."""
    if not isinstance(payload, dict) or not isinstance(payload.get('answers'), list):
        raise ValueError('answers 없음')
    answers = []
    for item in payload['answers']:
        if isinstance(item, dict):
            item = item.get('answer', item.get('text'))
        if isinstance(item, bool) or not isinstance(item, (str, int, float)) or not str(item).strip():
            raise ValueError('빈 답')
        answers.append(clean(item))
    if len(answers) != len(QUESTIONS):
        raise ValueError('답 수 불일치')
    usage = payload.get('usage')
    if isinstance(usage, dict):
        usage = {str(k)[:40]: v for k, v in list(usage.items())[:8] if isinstance(v, (int, float)) and not isinstance(v, bool)}
    return answers, usage if isinstance(usage, dict) else None


def reason(error):
    """실패 갈래만 남긴다(주소·키·응답 본문 없음)."""
    if isinstance(error, urllib.error.HTTPError):
        return f'HTTP {error.code}'
    if isinstance(error, TimeoutError) or isinstance(getattr(error, 'reason', None), TimeoutError):
        return '응답 시간 초과'
    if isinstance(error, (ValueError, KeyError, TypeError)):
        return '응답 형식 오류'
    return '연결 실패'


class Advisor:
    """카드별 판단 보조 의견. 같은 카드·같은 상태 문장의 의견은 ttl 초 동안 다시 쓴다."""

    def __init__(self, timeout=TIMEOUT, ttl=TTL, transport=post):
        self.timeout, self.ttl, self.transport = timeout, ttl, transport
        self.cache, self.lock = {}, threading.Lock()

    def opinion(self, card, house):
        mode, url, model = settings()
        try:
            state = state_text(card, house)
        except (KeyError, TypeError, ValueError):
            return self.result(card, 'none', '', None, [], None, '카드 내용 부족')
        key = (card.get('id'), mode, url, model, hashlib.sha256(state.encode('utf-8')).hexdigest())
        with self.lock:
            hit = self.cache.get(key)
            if hit and hit[0] > time.monotonic():
                return {**hit[1], 'cached': True}
        result = self.ask(card, state, mode, url, model)
        with self.lock:
            now = time.monotonic()
            for old in [k for k, (until, _) in self.cache.items() if until <= now]:
                del self.cache[old]
            while len(self.cache) >= KEEP:
                del self.cache[next(iter(self.cache))]
            self.cache[key] = (now + self.ttl, result)
        return result

    def ask(self, card, state, mode, url, model):
        fallback = None
        if mode == 'live':
            key = os.environ.get('ANSIM_DECISIONS_KEY', '').strip()
            if not key:
                fallback = '키 없음'
            elif not allowed(url):
                fallback = '주소 확인 필요'
            else:
                body = json.dumps({'model': model, 'state': state, 'questions': list(QUESTIONS)}, ensure_ascii=False)
                try:
                    answers, usage = parse(self.transport(url, body.encode('utf-8'), key, self.timeout))
                    return self.result(card, 'live', state, model, answers, usage, None)
                except Exception as error:   # 어떤 실패든 카드 흐름은 그대로 두고 모의 의견으로
                    fallback = reason(error)
            LOG.info('판단 보조 외부 의견 대신 모의 의견 · %s', fallback)
        try:
            return self.result(card, 'mock', state, None, mock_answers(card), None, fallback)
        except (KeyError, TypeError, ValueError):
            return self.result(card, 'none', state, None, [], None, fallback or '모의 의견 불가')

    def result(self, card, source, state, model, answers, usage, fallback):
        return {'card': card.get('id'), 'hid': card.get('hid'), 'source': source, 'label': LABELS[source],
                'model': model, 'state': state, 'questions': list(QUESTIONS), 'answers': answers,
                'usage': usage, 'fallback': fallback, 'cached': False}
