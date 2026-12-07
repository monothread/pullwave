import contextlib
import json
import os
import threading
import time
from urllib.parse import urlsplit

GAP_SECONDS = 0.1
DEFAULT_PAUSE_SECONDS = 10
LONGEST_WAIT_SECONDS = 60
MEMORY_SECONDS = 6 * 3600
TOO_MANY_REQUESTS = 429


class Pace:
    def __init__(self, path, locked_file):
        self.path = path
        self.locked_file = locked_file
        self.lock = threading.Lock()

    def read(self, now):
        try:
            with open(self.path, encoding='utf-8') as file:
                hosts = json.load(file)
            return {
                host: {name: float(entry[name]) for name in ('since', 'next', 'closed')}
                for host, entry in hosts.items()
                if 0 <= now - entry['since'] < MEMORY_SECONDS
            }
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            return {}

    def write(self, hosts):
        with open(self.path, 'w', encoding='utf-8') as file:
            json.dump(hosts, file)

    @contextlib.contextmanager
    def shared(self):
        with self.lock, self.locked_file(f'{self.path}.lock', 'w'):
            yield

    def reserve(self, host):
        with self.shared():
            now = time.time()
            hosts = self.read(now)
            entry = hosts.get(host)
            if entry is None:
                return 0
            turns = [turn for turn in (entry['next'], entry['closed']) if turn - now <= LONGEST_WAIT_SECONDS]
            turn = max(now, *turns)
            entry['next'] = turn + GAP_SECONDS
            self.write(hosts)
            return turn - now

    def is_closed(self, host):
        with self.shared():
            now = time.time()
            entry = self.read(now).get(host)
            return entry is not None and 0 < entry['closed'] - now <= LONGEST_WAIT_SECONDS

    def wait(self, host):
        while True:
            seconds = self.reserve(host)
            if seconds <= 0:
                return
            time.sleep(seconds)
            if not self.is_closed(host):
                return

    def close(self, host, seconds):
        with self.shared():
            now = time.time()
            hosts = self.read(now)
            entry = hosts.setdefault(host, {'since': now, 'next': now, 'closed': 0})
            entry['closed'] = now + seconds
            entry['next'] = entry['closed']
            self.write(hosts)


def host_of(info_dict, frag_url):
    try:
        return urlsplit(info_dict['url']).hostname or ''
    except (KeyError, TypeError, ValueError):
        return urlsplit(frag_url).hostname or ''


def pause_of(error):
    try:
        return min(max(int(error.response.headers.get('Retry-After')), 1), LONGEST_WAIT_SECONDS)
    except (AttributeError, TypeError, ValueError):
        return DEFAULT_PAUSE_SECONDS


def install(path):
    from yt_dlp.downloader.fragment import FragmentFD
    from yt_dlp.networking.exceptions import HTTPError
    from yt_dlp.utils import locked_file

    pace = Pace(path, locked_file)
    download = FragmentFD._download_fragment

    def paced_download(self, ctx, frag_url, info_dict, *args, **kwargs):
        host = host_of(info_dict, frag_url)
        with contextlib.suppress(Exception):
            pace.wait(host)
        try:
            return download(self, ctx, frag_url, info_dict, *args, **kwargs)
        except HTTPError as error:
            if error.status == TOO_MANY_REQUESTS:
                with contextlib.suppress(Exception):
                    pace.close(host, pause_of(error))
            raise

    FragmentFD._download_fragment = paced_download


if os.environ.get('PULLWAVE_PACE_FILE'):
    with contextlib.suppress(Exception):
        install(os.environ['PULLWAVE_PACE_FILE'])
