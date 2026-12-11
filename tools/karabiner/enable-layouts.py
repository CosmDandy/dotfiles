import plistlib
import subprocess
import sys


def enable(domain, layouts):
    prefs = plistlib.loads(subprocess.check_output(['/usr/bin/defaults', 'export', domain, '-']))
    enabled = prefs.get('AppleEnabledInputSources', [])
    if not isinstance(enabled, list):
        raise ValueError('AppleEnabledInputSources is not an array')
    missing = []
    for number, name in layouts:
        entry = {'InputSourceKind': 'Keyboard Layout', 'KeyboardLayout ID': number, 'KeyboardLayout Name': name}
        if not any(isinstance(item, dict) and entry.items() <= item.items() for item in enabled):
            missing.append(plistlib.dumps(entry).decode())
    if missing:
        subprocess.run(['/usr/bin/defaults', 'write', domain, 'AppleEnabledInputSources', '-array-add', *missing], check=True)


def configure(domain, args):
    layouts = [(252, 'ABC')]
    if '--graphite' in args:
        layouts.append((-12172, 'Russian'))
    if '--apple-russian' in args:
        layouts.append((19456, 'Russian'))
    enable(domain, layouts)


if __name__ == '__main__':
    configure('com.apple.HIToolbox', sys.argv[1:])
