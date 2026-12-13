import contextlib
import json
import os
import threading
import time
from urllib.parse import urlsplit

GAP_SECONDS = 0.1
DEFAULT_PAUSE_SECONDS = 10
LONGEST_WAIT_SECONDS = 60
CALM_SECONDS = 60
TOO_MANY_REQUESTS = 429


def is_remembered(entry, now):
    since_pause_ended = now - entry['closed']
    return entry['since'] <= now and -LONGEST_WAIT_SECONDS <= since_pause_ended < CALM_SECONDS


class Pace:
    def __init__(self, path, locked_file):
        self.path = path
        self.locked_file = locked_file
        self.lock = threading.Lock()

    def read(self, now):
        try:
            with open(self.path, encoding='utf-8') as file:
                hosts = json.load(file)
            entries = {
                host: {name: float(entry[name]) for name in ('since', 'next', 'closed')}
                for host, entry in hosts.items()
            }
            return {host: entry for host, entry in entries.items() if is_remembered(entry, now)}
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
            opens = max(now, entry['closed'])
            turn = entry['next'] if opens <= entry['next'] <= opens + CALM_SECONDS else opens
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
            entry['closed'] = max(entry['closed'], now + seconds)
            entry['next'] = max(entry['next'], entry['closed'])
            self.write(hosts)


def playlist_of(info_dict):
    try:
        return urlsplit(info_dict['url'])
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


def host_of(info_dict, frag_url):
    playlist = playlist_of(info_dict)
    if playlist is not None and playlist.hostname:
        return playlist.hostname
    return urlsplit(frag_url).hostname or ''


def with_scheme_of_playlist(frag_url, info_dict):
    if not isinstance(frag_url, str) or not frag_url.startswith('//'):
        return frag_url
    playlist = playlist_of(info_dict)
    if playlist is None or not playlist.scheme:
        return frag_url
    return f'{playlist.scheme}:{frag_url}'


def pause_of(error):
    try:
        return min(max(int(error.response.headers.get('Retry-After')), 1), LONGEST_WAIT_SECONDS)
    except (AttributeError, TypeError, ValueError):
        return DEFAULT_PAUSE_SECONDS


def pace_from_environment():
    path = os.environ.get('PULLWAVE_PACE_FILE')
    if not path:
        return None
    from yt_dlp.utils import locked_file

    return Pace(path, locked_file)


def install(pace):
    from yt_dlp.downloader.fragment import FragmentFD
    from yt_dlp.networking.exceptions import HTTPError

    download = FragmentFD._download_fragment

    def paced_download(self, ctx, frag_url, info_dict, *args, **kwargs):
        frag_url = with_scheme_of_playlist(frag_url, info_dict)
        if pace is None:
            return download(self, ctx, frag_url, info_dict, *args, **kwargs)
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


with contextlib.suppress(Exception):
    install(pace_from_environment())
