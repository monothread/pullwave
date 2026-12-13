import importlib.util
import json
import os
import sys
import time

sys.dont_write_bytecode = True


class FakeClock:
    def __init__(self, start):
        self.now = start

    def time(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class LockedFile:
    def __init__(self, path, mode):
        self.path = path
        self.mode = mode
        self.file = None

    def __enter__(self):
        self.file = open(self.path, self.mode)
        if os.name == 'nt':
            import msvcrt

            msvcrt.locking(self.file.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(self.file, fcntl.LOCK_EX)
        return self.file

    def __exit__(self, *details):
        if os.name == 'nt':
            import msvcrt

            self.file.seek(0)
            msvcrt.locking(self.file.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(self.file, fcntl.LOCK_UN)
        self.file.close()


def load_plugin(path):
    os.environ.pop('PULLWAVE_PACE_FILE', None)
    spec = importlib.util.spec_from_file_location('pullwave_pace_under_test', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def relative(value, start):
    return round(value - start, 3)


def run(request):
    plugin = load_plugin(request['plugin'])
    start = time.time()
    if request.get('clock') == 'fake':
        plugin.time = FakeClock(start)
    clock = plugin.time
    pace = plugin.Pace(request['paceFile'], LockedFile)
    results = []
    for step in request['steps']:
        if 'advance' in step:
            clock.sleep(step['advance'])
            results.append(None)
        elif 'close' in step:
            pace.close(step['close'], step['seconds'])
            results.append(None)
        elif 'reserve' in step:
            turns = [relative(clock.time() + pace.reserve(step['reserve']), start) for _ in range(step['times'])]
            results.append(turns)
        elif 'entry' in step:
            entry = pace.read(clock.time()).get(step['entry'])
            results.append(None if entry is None else {name: relative(value, start) for name, value in entry.items()})
    return {'start': start, 'results': results}


print(json.dumps(run(json.loads(sys.stdin.read()))))
