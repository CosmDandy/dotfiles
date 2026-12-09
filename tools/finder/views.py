import argparse
import plistlib
import subprocess


def desktop(domain, check):
    defaults = "/usr/bin/defaults"
    prefs = plistlib.loads(subprocess.check_output([defaults, "export", domain, "-"]))
    view = prefs.get("DesktopViewSettings", {})
    icons = view.get("IconViewSettings")
    if icons is None:
        icons = prefs.get("StandardViewSettings", {}).get("IconViewSettings") or {
            "viewOptionsVersion": 1,
            "iconSize": 64.0,
            "gridSpacing": 54.0,
            "gridOffsetX": 0.0,
            "gridOffsetY": 0.0,
            "textSize": 12.0,
            "backgroundType": 0,
            "backgroundColorRed": 1.0,
            "backgroundColorGreen": 1.0,
            "backgroundColorBlue": 1.0,
            "showItemInfo": False,
            "labelOnBottom": True,
            "showIconPreview": True,
        }
    if view.get("GroupBy") == "Kind" and icons.get("arrangeBy") == "dateAdded":
        return False
    print("Desktop surface: group by kind; sort icons by date added")
    if not check:
        view["GroupBy"] = "Kind"
        view["IconViewSettings"] = {**icons, "arrangeBy": "dateAdded"}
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check", action="store_true", help="Report pending changes without writing"
    )
    check = parser.parse_args().check
    pending = desktop("com.apple.finder", check)
    raise SystemExit(int(check and pending))
