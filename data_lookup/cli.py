"""Command line: `fetch` (slow, polite, resumable) and `build` (offline)."""

from __future__ import annotations

import argparse
import logging
import os
import sys
from pathlib import Path

from . import __version__, tvmaze, wiki
from .build import build
from .cache import Layout
from .polite import CrawlAborted, PoliteClient

log = logging.getLogger("data_lookup")

DEFAULT_DATA_DIR = Path(__file__).resolve().parent.parent / "data"
MIN_WIKI_DELAY = 5.0
MIN_TVMAZE_DELAY = 0.6  # TVmaze allows 20 requests per 10 seconds


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m data_lookup",
        description="Look up which characters appear in each One Piece anime episode.",
    )
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR, help="cache/ and out/ live here (default: %(default)s)")
    parser.add_argument("-v", "--verbose", action="store_true")
    sub = parser.add_subparsers(dest="command", required=True)

    f = sub.add_parser("fetch", help="download into the cache (slow; safe to Ctrl-C and rerun)")
    f.add_argument(
        "--contact",
        default=os.environ.get("OP_LINEAGE_CONTACT"),
        help="email or URL put in the User-Agent so site operators can reach you (or set OP_LINEAGE_CONTACT)",
    )
    f.add_argument("--start", type=int, default=1, help="first episode number (default: 1)")
    f.add_argument("--end", type=int, help="last episode number (default: latest aired episode on TVmaze)")
    f.add_argument("--wiki-delay", type=float, default=6.0, help=f"seconds between wiki API requests (min {MIN_WIKI_DELAY})")
    f.add_argument("--tvmaze-delay", type=float, default=1.5, help=f"seconds between TVmaze requests (min {MIN_TVMAZE_DELAY})")
    f.add_argument("--skip-wiki", action="store_true", help="do not contact the wiki")
    f.add_argument("--skip-tvmaze", action="store_true", help="do not contact TVmaze")
    f.add_argument("--refresh", action="store_true", help="re-download pages already in the cache")

    b = sub.add_parser("build", help="parse the cache into data/out (no network)")
    b.add_argument("--start", type=int)
    b.add_argument("--end", type=int)

    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        datefmt="%H:%M:%S",
    )
    logging.getLogger("httpx").setLevel(logging.INFO if args.verbose else logging.WARNING)
    layout = Layout(args.data_dir)

    if args.command == "build":
        paths = build(layout, args.start, args.end)
        for name, path in paths.items():
            print(f"{name:>10}: {path}")
        return 0
    return _fetch(args, layout)


def _fetch(args: argparse.Namespace, layout: Layout) -> int:
    if args.wiki_delay < MIN_WIKI_DELAY or args.tvmaze_delay < MIN_TVMAZE_DELAY:
        print(f"Refusing: keep --wiki-delay >= {MIN_WIKI_DELAY} and --tvmaze-delay >= {MIN_TVMAZE_DELAY}.", file=sys.stderr)
        return 2
    user_agent = f"one-piece-lineage/{__version__} (personal research; single-threaded, rate-limited"
    user_agent += f"; contact: {args.contact})" if args.contact else ")"
    if not args.contact:
        log.warning("No --contact given; site operators will have no way to reach you if the crawl bothers them.")

    delays = {wiki.HOST: args.wiki_delay, tvmaze.HOST: args.tvmaze_delay}
    try:
        with PoliteClient(user_agent, delays) as client:
            tv_episodes = None
            if not args.skip_tvmaze:
                tv_episodes = tvmaze.fetch_episode_list(client, layout)
            else:
                tv_episodes = tvmaze.load_episode_list(layout)

            end = args.end
            if end is None:
                if tv_episodes is None:
                    print("No TVmaze episode list cached: give --end, or fetch without --skip-tvmaze.", file=sys.stderr)
                    return 2
                end = tvmaze.aired_count(tv_episodes)
                log.info("Latest aired episode according to TVmaze: %d", end)
            if end < args.start:
                print(f"--end {end} is before --start {args.start}", file=sys.stderr)
                return 2

            if not args.skip_wiki:
                wiki.fetch_episodes(client, layout, range(args.start, end + 1), refresh=args.refresh)
            if not args.skip_tvmaze and tv_episodes:
                regular = tvmaze.regular_episodes(tv_episodes)
                # A little either side of the range, in case pairing has to look past the positional guess.
                lo, hi = max(args.start - 1 - 3, 0), min(end + 3, len(regular))
                aired = [e for e in regular[lo:hi] if e.get("airdate")]
                tvmaze.fetch_guestcast(client, layout, aired, refresh=args.refresh)
    except CrawlAborted as exc:
        log.error("Crawl stopped: %s", exc)
        log.error("Everything fetched so far is cached. Investigate before rerunning; do not work around blocks.")
        return 1
    except KeyboardInterrupt:
        log.warning("Interrupted. Everything fetched so far is cached; rerun the same command to resume.")
        return 130
    log.info("Fetch complete. Now run: uv run python -m data_lookup build")
    return 0
