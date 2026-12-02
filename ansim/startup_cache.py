"""검증된 합성 초기 상태만 담는 배포 캐시. 토큰·세션·실측 자료 제외."""
import gzip
import hashlib
import json
from pathlib import Path
import uuid

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / 'data/hack1_cache'
SOURCES = ('data/households.json', 'data/settings.json', 'sim/richdata.py',
           'ansim/store.py', 'ansim/engine.py', 'ansim/predict.py', 'ansim/rhythm2.py',
           'ansim/control.py', 'ansim/notify.py', 'ansim/workflow.py', 'ansim/demo.py',
           'ansim/model_params.json', 'ansim/forecast_rhythm2.json', 'ansim/startup_cache.py')
MAX_BYTES = 256 * 1024 * 1024
TEXT_SUFFIXES = ('.py', '.json')


def fingerprint():
    # 글자 파일은 꺼내는 방식(윈도우 CRLF·리눅스 LF)과 상관없이 같은 지문이 되도록 CRLF→LF 뒤 해시한다.
    # 그 밖(이진)은 바이트 그대로: 바이트가 바뀌었는데 같은 지문이 나와 낡은 캐시를 푸는 일이 없게.
    def digest(name):
        data = (ROOT / name).read_bytes()
        return hashlib.sha256(data.replace(b'\r\n', b'\n') if Path(name).suffix in TEXT_SUFFIXES else data).hexdigest()
    return {name: digest(name) for name in SOURCES}


def require_local(path):
    path = Path(path).resolve()
    if not path.is_relative_to(ROOT):
        raise ValueError('작업 폴더 안 캐시 경로 필요')
    return path


def make_archive(database, directory=CACHE, inputs=None):
    database, directory = require_local(database), require_local(directory)
    payload = database.read_bytes()
    if not payload.startswith(b'SQLite format 3\x00') or len(payload) > MAX_BYTES:
        raise ValueError('합성 SQLite 캐시 형식·크기 확인 필요')
    compressed = gzip.compress(payload, compresslevel=6, mtime=0)
    result = {'schema': 'hack1-startup-1', 'synthetic': True, 'inputs': inputs or fingerprint(),
              'sqlite_bytes': len(payload), 'sqlite_sha256': hashlib.sha256(payload).hexdigest(),
              'gzip_bytes': len(compressed), 'gzip_sha256': hashlib.sha256(compressed).hexdigest(),
              'notice': '100가구 합성 관측과 첫 시각까지의 기본 판정 · 인증 토큰·세션 없음'}
    directory.mkdir(parents=True, exist_ok=True)
    temp = directory / ('startup-' + uuid.uuid4().hex + '.tmp')
    temp.write_bytes(compressed)
    temp.replace(directory / 'startup.sqlite.gz')
    temp = directory / ('manifest-' + uuid.uuid4().hex + '.tmp')
    temp.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    temp.replace(directory / 'manifest.json')
    return result


def restore_archive(directory, target, inputs=None):
    # 배포 데이터 폴더는 ANSIM_DATA_DIR로 앱 밖에 둘 수 있다. 신뢰하는 캐시의
    # 원본/생성 경계는 유지하고, 복원 대상은 호출자가 지정한 실행 폴더를 따른다.
    directory, target = require_local(directory), Path(target).resolve()
    destination = target / 'demo.sqlite3'
    if destination.exists():
        return {'restored': False, 'reason': '기존 재생 자료 보존'}
    try:
        manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
        if (manifest.get('schema') != 'hack1-startup-1' or not manifest.get('synthetic')
                or manifest.get('inputs') != (inputs or fingerprint())):
            return {'restored': False, 'reason': '캐시 입력 해시 불일치'}
        compressed = (directory / 'startup.sqlite.gz').read_bytes()
        if hashlib.sha256(compressed).hexdigest() != manifest['gzip_sha256']:
            return {'restored': False, 'reason': '캐시 압축 해시 불일치'}
        # The trusted size is checked before writing any database.
        if not 0 < manifest['sqlite_bytes'] <= MAX_BYTES:
            return {'restored': False, 'reason': '캐시 크기 범위 초과'}
        payload = gzip.decompress(compressed)
        if (len(payload) != manifest['sqlite_bytes'] or len(payload) > MAX_BYTES
                or hashlib.sha256(payload).hexdigest() != manifest['sqlite_sha256']):
            return {'restored': False, 'reason': '캐시 원본 해시 불일치'}
    except (OSError, ValueError, KeyError, TypeError):
        return {'restored': False, 'reason': '사용 가능한 합성 캐시 없음'}
    try:
        target.mkdir(parents=True, exist_ok=True)
        temp = target / ('startup-' + uuid.uuid4().hex + '.tmp')
        temp.write_bytes(payload)
        temp.replace(destination)
    except OSError:
        return {'restored': False, 'reason': '캐시 복원 쓰기 실패 · 일반 생성 경로'}
    return {'restored': True, 'sqlite_sha256': manifest['sqlite_sha256'], 'gzip_sha256': manifest['gzip_sha256'],
            'sqlite_bytes': len(payload), 'inputs': manifest['inputs']}
