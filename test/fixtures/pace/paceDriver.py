import importlib.util
import json
import os
import sys
import time

sys.dont_write_bytecode = True

WHOLE_FILE_LOW = 0xFFFFFFFF
WHOLE_FILE_HIGH = 0x7FFFFFFF
EXCLUSIVE_LOCK = 0x2


class FakeClock:
    def __init__(self, start):
        self.now = start

    def time(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


def windows_lock_functions():
    import ctypes
    import ctypes.wintypes
    import msvcrt

    class Overlapped(ctypes.Structure):
        _fields_ = [
            ('Internal', ctypes.wintypes.LPVOID),
            ('InternalHigh', ctypes.wintypes.LPVOID),
            ('Offset', ctypes.wintypes.DWORD),
            ('OffsetHigh', ctypes.wintypes.DWORD),
            ('hEvent', ctypes.wintypes.HANDLE),
        ]

    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    lock_file_ex = kernel32.LockFileEx
    lock_file_ex.argtypes = [ctypes.wintypes.HANDLE, ctypes.wintypes.DWORD, ctypes.wintypes.DWORD, ctypes.wintypes.DWORD, ctypes.wintypes.DWORD, ctypes.POINTER(Overlapped)]
    lock_file_ex.restype = ctypes.wintypes.BOOL
    unlock_file_ex = kernel32.UnlockFileEx
    unlock_file_ex.argtypes = [ctypes.wintypes.HANDLE, ctypes.wintypes.DWORD, ctypes.wintypes.DWORD, ctypes.wintypes.DWORD, ctypes.POINTER(Overlapped)]
    unlock_file_ex.restype = ctypes.wintypes.BOOL

    def lock(descriptor):
        overlapped = Overlapped()
        if not lock_file_ex(msvcrt.get_osfhandle(descriptor), EXCLUSIVE_LOCK, 0, WHOLE_FILE_LOW, WHOLE_FILE_HIGH, ctypes.byref(overlapped)):
            raise ctypes.WinError(ctypes.get_last_error())

    def unlock(descriptor):
        overlapped = Overlapped()
        if not unlock_file_ex(msvcrt.get_osfhandle(descriptor), 0, WHOLE_FILE_LOW, WHOLE_FILE_HIGH, ctypes.byref(overlapped)):
            raise ctypes.WinError(ctypes.get_last_error())

    return lock, unlock


def posix_lock_functions():
    import fcntl

    def lock(descriptor):
        fcntl.flock(descriptor, fcntl.LOCK_EX)

    def unlock(descriptor):
        fcntl.flock(descriptor, fcntl.LOCK_UN)

    return lock, unlock


LOCK, UNLOCK = windows_lock_functions() if os.name == 'nt' else posix_lock_functions()


class LockedFile:
    def __init__(self, path, mode):
        flags = os.O_CREAT | os.O_RDWR | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOINHERIT', 0)
        self.descriptor = os.open(path, flags, 0o666)
        self.truncates = 'w' in mode

    def __enter__(self):
        LOCK(self.descriptor)
        if self.truncates:
            os.ftruncate(self.descriptor, 0)
        return self

    def __exit__(self, *details):
        try:
            UNLOCK(self.descriptor)
        finally:
            os.close(self.descriptor)


class ByteLockedFile:
    def __init__(self, path, mode):
        self.path = path
        self.mode = mode
        self.file = None

    def __enter__(self):
        import msvcrt

        self.file = open(self.path, self.mode)
        msvcrt.locking(self.file.fileno(), msvcrt.LK_LOCK, 1)
        return self.file

    def __exit__(self, *details):
        import msvcrt

        self.file.seek(0)
        msvcrt.locking(self.file.fileno(), msvcrt.LK_UNLCK, 1)
        self.file.close()


class Problems:
    def __init__(self):
        self.seen = []

    def traced_open(self, path, *args, **kwargs):
        try:
            return open(path, *args, **kwargs)
        except OSError as error:
            self.seen.append(f'open {os.path.basename(path)} {args[0] if args else "r"}: {error!r}')
            raise

    def traced_load(self, file):
        try:
            return json.load(file)
        except ValueError as error:
            self.seen.append(f'load: {error!r}')
            raise


class TracedJson:
    def __init__(self, problems):
        self.load = problems.traced_load
        self.dump = json.dump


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
    problems = Problems()
    plugin.open = problems.traced_open
    plugin.json = TracedJson(problems)
    start = time.time()
    if request.get('clock') == 'fake':
        plugin.time = FakeClock(start)
    clock = plugin.time
    pace = plugin.Pace(request['paceFile'], ByteLockedFile if request.get('lock') == 'byte' else LockedFile)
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
    return {'start': start, 'results': results, 'problems': problems.seen}


print(json.dumps(run(json.loads(sys.stdin.read()))))
