import httpx
import pytest

from data_lookup.polite import CrawlAborted, PoliteClient


class FakeTime:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def sleep(self, s):
        self.sleeps.append(s)
        self.now += s

    def clock(self):
        return self.now


def client(handler, delay=5.0):
    t = FakeTime()
    c = PoliteClient("test-agent", {"example.org": delay}, transport=httpx.MockTransport(handler), sleep=t.sleep, clock=t.clock)
    return c, t


def json_response(status=200, data=None, headers=None):
    return httpx.Response(status, json=data if data is not None else {"ok": True}, headers=headers)


def test_robots_disallow_aborts():
    def handler(req):
        if req.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /private\n", headers={"content-type": "text/plain"})
        return json_response()

    c, _ = client(handler)
    assert c.get_json("https://example.org/public") == {"ok": True}
    with pytest.raises(CrawlAborted, match="robots.txt"):
        c.get_json("https://example.org/private/x")


def test_crawl_delay_is_honoured_and_requests_are_spaced():
    def handler(req):
        if req.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nCrawl-delay: 20\n", headers={"content-type": "text/plain"})
        return json_response()

    c, t = client(handler, delay=5.0)
    c.get_json("https://example.org/a")
    c.get_json("https://example.org/b")
    assert len(t.sleeps) == 2 and all(s >= 20 * 0.85 for s in t.sleeps)


def test_unavailable_robots_is_unrestricted_but_5xx_robots_aborts():
    c, _ = client(lambda req: httpx.Response(403, text="challenge", headers={"content-type": "text/html"}) if req.url.path == "/robots.txt" else json_response())
    assert c.get_json("https://example.org/a") == {"ok": True}
    c, _ = client(lambda req: httpx.Response(503))
    with pytest.raises(CrawlAborted, match="assume disallowed"):
        c.get_json("https://example.org/a")


def test_retry_after_then_success_and_404():
    calls = {"n": 0}

    def handler(req):
        if req.url.path == "/robots.txt":
            return httpx.Response(404)
        if req.url.path == "/gone":
            return httpx.Response(404)
        calls["n"] += 1
        return json_response(429, headers={"Retry-After": "42"}) if calls["n"] == 1 else json_response()

    c, t = client(handler)
    assert c.get_json("https://example.org/a") == {"ok": True}
    assert 42 in t.sleeps
    assert c.get_json("https://example.org/gone") is None


def test_403_and_html_and_exhausted_retries_abort():
    robots404 = lambda path: httpx.Response(404) if path == "/robots.txt" else None
    c, _ = client(lambda req: robots404(req.url.path) or httpx.Response(403))
    with pytest.raises(CrawlAborted, match="403"):
        c.get_json("https://example.org/a")
    c, _ = client(lambda req: robots404(req.url.path) or httpx.Response(200, text="<html>", headers={"content-type": "text/html"}))
    with pytest.raises(CrawlAborted, match="bot-protection"):
        c.get_json("https://example.org/a")
    c, t = client(lambda req: robots404(req.url.path) or httpx.Response(500))
    with pytest.raises(CrawlAborted, match="failed 5 times"):
        c.get_json("https://example.org/a")
