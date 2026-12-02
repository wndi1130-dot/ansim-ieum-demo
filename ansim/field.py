"""현장 실측 요약(data/field/field_summary.json, 스키마 field-summary-1) 읽기.

화면과 API 는 이 파일만 읽는다. 파일이 없거나 꼴이 다르면 「현장 요약 없음」만 돌려주고
경로·예외 글·스택은 밖으로 내지 않는다. 숫자는 파일에 있는 값만 쓰며 여기서 만들지 않는다.
"""
import json
from pathlib import Path

SCHEMA = 'field-summary-1'
DEFAULT = Path(__file__).resolve().parents[1] / 'data' / 'field' / 'field_summary.json'
MAX_SECONDS = 366 * 24 * 3600        # 한 해를 넘는 「초」 값은 꼴 오류로 본다


class FieldSummaryError(Exception):
    """현장 요약을 읽거나 검사할 수 없음(공개 문구는 고정)."""


def _text(value, name):
    if not isinstance(value, str) or not value.strip():
        raise FieldSummaryError(name)
    return value


def _count(value, name, low=0, high=None):
    if isinstance(value, bool) or not isinstance(value, int):
        raise FieldSummaryError(name)
    if value < low or (high is not None and value > high):
        raise FieldSummaryError(name)
    return value


def _check_devices(devices, name):
    if not isinstance(devices, list) or not devices:
        raise FieldSummaryError(name)
    for device in devices:
        if not isinstance(device, dict):
            raise FieldSummaryError(name)
        _text(device.get('id'), name)
        _text(device.get('label'), name)
        _text(device.get('kind'), name)
        _text(device.get('power'), name)


def _check_replay(replay):
    if not isinstance(replay, dict):
        raise FieldSummaryError('replay_check')
    _text(replay.get('title'), 'replay_check.title')
    _text(replay.get('window'), 'replay_check.window')
    _text(replay.get('method'), 'replay_check.method')
    total = _count(replay.get('seconds_total'), 'replay_check.seconds_total', 1, MAX_SECONDS)
    devices = replay.get('devices')
    if not isinstance(devices, list) or not devices:
        raise FieldSummaryError('replay_check.devices')
    for device in devices:
        if not isinstance(device, dict):
            raise FieldSummaryError('replay_check.devices')
        _text(device.get('id'), 'replay_check.devices.id')
        _text(device.get('label'), 'replay_check.devices.label')
        _count(device.get('frames'), 'replay_check.devices.frames')
        _count(device.get('before_counted_s'), 'replay_check.devices.before_counted_s', 0, total)
        _count(device.get('after_counted_s'), 'replay_check.devices.after_counted_s', 0, total)
    source = replay.get('source')
    if source is not None:
        if not isinstance(source, dict):
            raise FieldSummaryError('replay_check.source')
        for key in ('before', 'after', 'collector_commit'):
            _text(source.get(key), f'replay_check.source.{key}')


def _check_findings(findings):
    if not isinstance(findings, list):
        raise FieldSummaryError('findings')
    for finding in findings:
        if not isinstance(finding, dict):
            raise FieldSummaryError('findings')
        for key in ('date', 'device', 'observed', 'cause', 'changed', 'recheck', 'status'):
            _text(finding.get(key), f'findings.{key}')
        date = finding['date']
        if len(date) != 10 or date[4] != '-' or date[7] != '-' or not (date[:4] + date[5:7] + date[8:]).isdigit():
            raise FieldSummaryError('findings.date')


def load_summary(path=None):
    """검사를 통과한 현장 요약을 그대로 돌려준다. 읽기 전용이며 값을 더하지 않는다."""
    target = Path(path) if path is not None else DEFAULT
    try:
        value = json.loads(target.read_text(encoding='utf-8'))
    except (OSError, ValueError, UnicodeError):
        raise FieldSummaryError('현장 요약 없음') from None
    if not isinstance(value, dict) or value.get('schema') != SCHEMA:
        raise FieldSummaryError('현장 요약 없음')
    _text(value.get('notice'), 'notice')
    site = value.get('site')
    if not isinstance(site, dict):
        raise FieldSummaryError('site')
    _text(site.get('place'), 'site.place')
    _text(site.get('period'), 'site.period')
    _text(site.get('collector'), 'site.collector')
    _check_devices(site.get('devices'), 'site.devices')
    _check_replay(value.get('replay_check'))
    _check_findings(value.get('findings'))
    not_included = value.get('not_included')
    if not isinstance(not_included, list) or any(not isinstance(item, str) or not item.strip() for item in not_included):
        raise FieldSummaryError('not_included')
    return value


def field_response(path=None):
    """(HTTP 상태, 응답 본문). 오류에는 경로·예외 글을 넣지 않는다."""
    try:
        return 200, load_summary(path)
    except FieldSummaryError:
        return 503, {'error': '현장 요약 없음 · 읽을 수 있는 요약 파일 없음'}
