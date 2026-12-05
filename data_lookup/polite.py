"""A deliberately slow, single-threaded HTTP client.

Every request to a host waits for that host's delay (with jitter) since the
previous request, obeys robots.txt (RFC 9309) and Crawl-delay, honours
Retry-After, backs off exponentially on 429/5xx/network errors, and aborts the
crawl outright on 403 or when retries are exhausted. Aborting is the point:
a blocked crawl should stop and be looked at by a human, not push harder.
"""

from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit
from urllib.robotparser import RobotFileParser

import httpx

log = logging.getLogger(__name__)

MAX_BACKOFF_SECONDS = 300.0


class CrawlAborted(RuntimeError):
    """The crawl must stop. Everything fetched so far is cached; rerun to resume."""


@dataclass
class _HostState:
    delay: float
    robots: RobotFileParser | None  # None: robots.txt unavailable (4xx), all allowed
    last_request: float = float("-inf")


class PoliteClient:
    def __init__(
        self,
        user_agent: str,
        host_delays: dict[str, float],
        *,
        max_attempts: int = 5,
        timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._user_agent = user_agent
        self._host_delays = host_delays
        self._max_attempts = max_attempts
        self._sleep = sleep
        self._clock = clock
        self._hosts: dict[str, _HostState] = {}
        self._http = httpx.Client(
            headers={"User-Agent": user_agent},
            timeout=timeout,
            follow_redirects=True,
            transport=transport,
            # No connection reuse: requests are seconds apart, and an idle kept-alive
            # connection was seen to stall for minutes before being reset.
            limits=httpx.Limits(max_keepalive_connections=0),
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> PoliteClient:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def pause(self, seconds: float) -> None:
        """Extra wait asked for by a server in-band (e.g. MediaWiki maxlag)."""
        self._sleep(min(seconds, MAX_BACKOFF_SECONDS))

    def get_json(self, url: str, params: dict[str, str] | None = None) -> object | None:
        """GET a JSON resource. Returns None on 404; raises CrawlAborted when blocked."""
        response = self._get(url, params)
        if response is None:
            return None
        content_type = response.headers.get("content-type", "")
        if "json" not in content_type:
            # An HTML page where JSON was expected is almost always bot protection.
            raise CrawlAborted(
                f"{url} returned {content_type or 'no content type'} instead of JSON "
                "(probably a bot-protection page). Stopping rather than working around it."
            )
        return response.json()

    def _get(self, url: str, params: dict[str, str] | None) -> httpx.Response | None:
        host = urlsplit(url).netloc
        state = self._host(host, url)
        full_url = str(httpx.URL(url, params=params))
        if state.robots is not None and not state.robots.can_fetch(self._user_agent, full_url):
            raise CrawlAborted(f"robots.txt for {host} disallows {full_url}")

        for attempt in range(1, self._max_attempts + 1):
            self._wait_turn(state)
            started = self._clock()
            try:
                response = self._http.get(url, params=params)
                elapsed = self._clock() - started
                if elapsed > 10:
                    log.warning("%s: slow response (%.0fs) for %s", host, elapsed, full_url)
            except httpx.TransportError as exc:
                wait = self._backoff(state, attempt)
                log.warning("%s: %s (attempt %d/%d), waiting %.0fs", host, exc, attempt, self._max_attempts, wait)
                self._sleep(wait)
                continue

            status = response.status_code
            if status == 200:
                return response
            if status == 404:
                return None
            if status in (401, 403):
                raise CrawlAborted(f"{full_url} answered {status}: we are blocked or unwelcome. Stopping.")
            if status == 429 or status >= 500:
                wait = _retry_after(response) or self._backoff(state, attempt)
                wait = min(wait, MAX_BACKOFF_SECONDS)
                log.warning("%s: HTTP %d (attempt %d/%d), waiting %.0fs", host, status, attempt, self._max_attempts, wait)
                self._sleep(wait)
                continue
            raise CrawlAborted(f"{full_url} answered unexpected HTTP {status}. Stopping.")

        raise CrawlAborted(f"{full_url} failed {self._max_attempts} times in a row. Stopping; rerun later to resume.")

    def _host(self, host: str, url: str) -> _HostState:
        if host in self._hosts:
            return self._hosts[host]
        delay = self._host_delays.get(host, max(self._host_delays.values(), default=5.0))
        state = _HostState(delay=delay, robots=None)
        self._hosts[host] = state

        scheme = urlsplit(url).scheme
        robots_url = f"{scheme}://{host}/robots.txt"
        self._wait_turn(state)
        try:
            response = self._http.get(robots_url)
        except httpx.TransportError as exc:
            raise CrawlAborted(f"could not fetch {robots_url}: {exc}") from exc

        status = response.status_code
        if status == 200 and "text/plain" in response.headers.get("content-type", "text/plain"):
            parser = RobotFileParser()
            parser.parse(response.text.splitlines())
            state.robots = parser
            crawl_delay = parser.crawl_delay(self._user_agent)
            if crawl_delay and float(crawl_delay) > state.delay:
                log.info("%s: robots.txt Crawl-delay %ss is longer than ours; using it", host, crawl_delay)
                state.delay = float(crawl_delay)
            log.info("%s: robots.txt loaded", host)
        elif 400 <= status < 500 or status == 200:
            # RFC 9309 2.3.1.3: an unavailable robots.txt (4xx) means no restrictions.
            log.warning(
                "%s: robots.txt unavailable (HTTP %d, %s); RFC 9309 treats that as unrestricted. "
                "Continuing at the configured delay.",
                host, status, response.headers.get("content-type", "?"),
            )
        else:
            # RFC 9309 2.3.1.4: unreachable (5xx) means assume complete disallow.
            raise CrawlAborted(f"{robots_url} answered HTTP {status}; RFC 9309 says assume disallowed. Stopping.")
        return state

    def _wait_turn(self, state: _HostState) -> None:
        jittered = state.delay * random.uniform(0.85, 1.35)
        wait = state.last_request + jittered - self._clock()
        if wait > 0:
            self._sleep(wait)
        state.last_request = self._clock()

    @staticmethod
    def _backoff(state: _HostState, attempt: int) -> float:
        return min(max(state.delay, 5.0) * 2 ** (attempt - 1), MAX_BACKOFF_SECONDS)


def _retry_after(response: httpx.Response) -> float | None:
    value = response.headers.get("retry-after")
    if not value:
        return None
    try:
        return max(float(value), 0.0)
    except ValueError:
        pass
    try:
        when = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    return max(when.timestamp() - time.time(), 0.0)
