"""Server-side provider configuration and resumable asset transfers."""
import os
from urllib.parse import urlsplit

import requests
from dotenv import dotenv_values

from vision import ROOT


def setting(name, default=""):
    from public_sessions import provider_setting
    return provider_setting(name, default)


class ProviderError(RuntimeError):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def request(service, method, url, **kwargs):
    try:
        response = requests.request(method, url, timeout=(15, 150), **kwargs)
    except requests.RequestException:
        raise ProviderError(f"{service} 连接失败，请检查后端到该服务的网络，再重试。") from None
    if not response.ok:
        code = response.status_code
        response.close()
        hints = {401: "请检查密钥。", 403: "请检查 API 权限。", 402: "请检查账户余额。",
                 429: "服务限流或额度不足，请稍后重试。", 422: "服务拒绝了本次输入。"}
        raise ProviderError(f"{service} 返回 HTTP {code}。{hints.get(code, '')}", code)
    return response


def fetch_file(service, url, target):
    if urlsplit(url).scheme != "https":
        raise ProviderError(f"{service} 返回了无效的下载地址。")
    part = target.with_suffix(target.suffix + ".part")
    try:
        with request(service, "GET", url, stream=True) as response, part.open("wb") as output:
            for chunk in response.iter_content(1024 * 1024):
                output.write(chunk)
        if not part.stat().st_size:
            raise ProviderError(f"{service} 返回了空文件。")
        part.replace(target)
    except requests.RequestException:
        raise ProviderError(f"{service} 下载中断，重新生成可继续下载。") from None
