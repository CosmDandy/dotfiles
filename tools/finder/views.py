import argparse
import os
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path

from ds_store import DSStore
from ds_store.store import codecs

DATE = "dateAdded"
FOLDERS = ("Desktop", "Downloads")


def desktop(domain, check):
    defaults = "/usr/bin/defaults"
    prefs = plistlib.loads(subprocess.check_output([defaults, "export", domain, "-"]))
    view = prefs.get("DesktopViewSettings", {})
    icons = view.setdefault("IconViewSettings", {})
    if view.get("GroupBy") == "Kind" and icons.get("arrangeBy") == DATE:
        return False
    print("Desktop surface: group by kind; sort icons by date added")
    if not check:
        view["GroupBy"] = "Kind"
        icons["arrangeBy"] = DATE
        subprocess.run(
            [
                defaults,
                "write",
                domain,
                "DesktopViewSettings",
                plistlib.dumps(view).decode(),
            ],
            check=True,
        )
    return True


def folder_changes(store):
    changes = []
    for folder in FOLDERS:
        records = {e.code: (e.type, e.value) for e in store[folder]} if store else {}
        if b"vSrn" not in records:
            changes.append((folder, b"vSrn", (b"long", 1)))
        if b"vstl" not in records:
            changes.append((folder, b"vstl", (b"type", b"icnv")))
        for code, key in (
            (b"icvp", "arrangeBy"),
            (b"lsvp", "sortColumn"),
            (b"lsvC", "sortColumn"),
            (b"lsvP", "sortColumn"),
        ):
            if code not in records and code in (b"lsvC", b"lsvP"):
                continue
            options = (
                plistlib.loads(records[code][1])
                if code in records
                else {"viewOptionsVersion": 1}
            )
            if options.get(key) != DATE:
                options[key] = DATE
                changes.append(
                    (
                        folder,
                        code,
                        (b"blob", plistlib.dumps(options, fmt=plistlib.FMT_BINARY)),
                    )
                )
    return changes


def folder_views(home, check):
    codecs.clear()
    path = home / ".DS_Store"
    before = path.stat() if path.exists() else None
    if before:
        with path.open("rb") as source, DSStore.open(source, "r") as store:
            changes = folder_changes(store)
    else:
        changes = folder_changes(None)
    if not changes:
        return False
    for folder in sorted({c[0] for c in changes}):
        print(f"{folder} folder window: sort by date added")
    if check:
        return True
    with tempfile.TemporaryDirectory(prefix=".finder-views-", dir=home) as tmp:
        copy = Path(tmp) / path.name
        if before:
            shutil.copy2(path, copy)
        with DSStore.open(str(copy), "r+" if before else "w+") as store:
            for folder, code, value in changes:
                store[folder][code] = value
        with DSStore.open(str(copy), "r") as store:
            if folder_changes(store):
                raise RuntimeError("Finder window settings did not persist")
        current = path.stat() if path.exists() else None
        if (
            before
            and current
            and (current.st_ino, current.st_mtime_ns, current.st_size)
            == (before.st_ino, before.st_mtime_ns, before.st_size)
        ):
            os.replace(copy, path)
        elif before is None and current is None:
            os.link(copy, path)
        else:
            raise RuntimeError(
                "Finder changed its window settings during activation; retry"
            )
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check", action="store_true", help="Report pending changes without writing"
    )
    args = parser.parse_args()
    surface = desktop("com.apple.finder", args.check)
    windows = folder_views(Path.home(), args.check)
    return int(args.check and (surface or windows))


if __name__ == "__main__":
    raise SystemExit(main())
