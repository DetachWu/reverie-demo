"""Visitor credentials live in memory, never in .env or process environment."""
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from threading import RLock
import hashlib
import os
import secrets
import time

from starlette.responses import JSONResponse

_visitor = ContextVar('reverie_visitor', default=None)
_sessions = {}
_lock = RLock()
_root = Path(os.environ.get('REVERIE_DATA_DIR', str(Path(__file__).parent / '.runtime')))
_key_names = {'OPENAI_API_KEY', 'WLT_API_KEY', 'RODIN_API_KEY', 'FAL_KEY'}
COOKIE = 'reverie_visitor'
TTL = 12 * 60 * 60
MAX_SESSIONS = 500


@dataclass
class Visitor:
    directory: Path
    keys: dict = field(default_factory=dict)
    seen: float = field(default_factory=time.monotonic)


def current_session():
    value = _visitor.get()
    if value is None:
        raise RuntimeError('A visitor session is required.')
    return value


def workspace():
    return current_session().directory


def provider_setting(name, default=''):
    if name in _key_names:
        value = _visitor.get()
        return value.keys.get(name, '') if value else ''
    return os.environ.get(name, default).strip()


def install_sessions(app):
    @app.middleware('http')
    async def visitor_session(request, call_next):
        path = request.url.path
        # Only the maintained studio flow is exposed for generation.
        if request.method == 'POST' and path.startswith('/api/photos'):
            return JSONResponse({'detail': 'Use the public studio workflow.'}, status_code=404)
        if path.startswith(('/api/', '/file/')):
            with _lock:
                now = time.monotonic()
                for token, value in list(_sessions.items()):
                    if now - value.seen > TTL:
                        value.keys.clear()
                        del _sessions[token]
                token = request.cookies.get(COOKIE)
                fresh = token not in _sessions
                if fresh:
                    if len(_sessions) >= MAX_SESSIONS:
                        return JSONResponse({'detail': 'The demo is busy. Please try again later.'}, status_code=503)
                    token = secrets.token_urlsafe(32)
                    directory = _root / hashlib.sha256(token.encode()).hexdigest()
                    (directory / 'projects').mkdir(parents=True, exist_ok=True)
                    _sessions[token] = Visitor(directory)
                visitor = _sessions[token]
                visitor.seen = now
            context_token = _visitor.set(visitor)
            try:
                response = await call_next(request)
            finally:
                _visitor.reset(context_token)
            if fresh:
                local = request.url.hostname in ('localhost', '127.0.0.1', 'testserver')
                response.set_cookie(COOKIE, token, httponly=True, secure=not local,
                                    samesite='strict', max_age=TTL, path='/')
            # Only bundled, read-only media set their own browser cache policy.
            response.headers.setdefault('Cache-Control', 'no-store')
        else:
            response = await call_next(request)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
        response.headers['X-Frame-Options'] = 'DENY'
        return response
