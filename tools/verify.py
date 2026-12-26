"""Validate and test an isolated marketplace copy with one or more local Claude Code engines."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NAME = "nest-egg"
PLUGIN_ID = f"{NAME}@{NAME}"


def check_distribution():
    marketplace = json.loads((ROOT / ".claude-plugin/marketplace.json").read_text(encoding="utf-8"))
    plugin = json.loads((ROOT / NAME / ".claude-plugin/plugin.json").read_text(encoding="utf-8"))
    entries = [(p["name"], p["source"]) for p in marketplace["plugins"]]
    if marketplace["name"] != NAME or plugin["name"] != NAME or entries != [(NAME, f"./{NAME}")]:
        raise ValueError(f"Expected one plugin named {PLUGIN_ID} in ./{NAME}")
    for guide in (ROOT / "README.md", ROOT / NAME / "README.md", ROOT / NAME / "README.zh-CN.md"):
        text = guide.read_text(encoding="utf-8")
        commands = re.findall(r"(?m)^[ \t]*claude plugin install (.+)$", text)
        if not commands or any(cmd != PLUGIN_ID for cmd in commands):
            raise ValueError(f"Check the install command in {guide.relative_to(ROOT)}")
    return plugin["version"]


def environment(home):
    paths = {
        "HOME": home,
        "CFFIXED_USER_HOME": home,
        "CLAUDE_CONFIG_DIR": home / ".claude",
        "TMPDIR": home / "tmp",
        "TMP": home / "tmp",
        "TEMP": home / "tmp",
        "XDG_CONFIG_HOME": home / ".config",
        "XDG_CACHE_HOME": home / ".cache",
        "XDG_DATA_HOME": home / ".local/share",
        "XDG_STATE_HOME": home / ".local/state",
        "BUN_INSTALL_CACHE_DIR": home / ".bun",
    }
    for folder in paths.values():
        folder.mkdir(exist_ok=True, parents=True)
    # No inherited account, API keys, proxy or IPC environment.
    return {
        **{key: str(folder) for key, folder in paths.items()},
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "LANG": "en_US.UTF-8",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "1",
        "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS": "1",
        "DISABLE_AUTOUPDATER": "1",
        "DISABLE_TELEMETRY": "1",
        "DISABLE_ERROR_REPORTING": "1",
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_TERMINAL_PROMPT": "0",
        "NO_COLOR": "1",
        "CI": "1",
    }


def verify(cli, version):
    with tempfile.TemporaryDirectory(prefix=".verify-", dir=ROOT) as tmp:
        root = Path(tmp)
        home = root / "home"
        env = environment(home)
        work = root / "marketplace"
        shutil.copytree(ROOT / ".claude-plugin", work / ".claude-plugin")
        shutil.copytree(ROOT / "nest-egg", work / "nest-egg")
        for args in (["--version"], ["plugin", "validate", "--strict", "."],
                     ["plugin", "validate", "--strict", "./nest-egg"], ["plugin", "test", "./nest-egg"],
                     ["plugin", "marketplace", "add", "./"], ["plugin", "install", PLUGIN_ID],
                     ["plugin", "list", "--json"]):
            print(" ".join(args), flush=True)
            result = subprocess.run([str(cli), *args], cwd=work, env=env,
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True, timeout=240)
            output = result.stdout.replace(tmp, "[isolated]")
            if result.returncode:
                print(output)
                return False
            if args == ["--version"]:
                print(output.strip())
            elif "test" in args:
                print("\n".join(output.strip().splitlines()[-3:]))
                if not re.search(r"(?m)^\s*[1-9]\d* pass$", output) or not re.search(r"(?m)^\s*0 fail$", output):
                    return False
            elif args == ["plugin", "list", "--json"]:
                matches = [p for p in json.loads(result.stdout) if p["id"].startswith(NAME + "@")]
                if (len(matches) != 1 or matches[0]["id"] != PLUGIN_ID
                        or matches[0]["version"] != version or matches[0]["enabled"] is not True):
                    print(f"Expected exactly one enabled {PLUGIN_ID} {version}")
                    return False
                print(f"OK: {PLUGIN_ID} {version}")
            else:
                print("OK")
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("engines", nargs="*", type=Path, help="Path to a local Claude Code CLI binary")
    args = parser.parse_args()
    base = Path.home() / "Library/Application Support/Claude/claude-code-fixed"
    engines = args.engines or sorted(base.glob("*/claude.app/Contents/MacOS/claude"))
    if not engines:
        parser.error("Provide the path to a local Claude Code binary")
    version = check_distribution()
    results = []
    for cli in engines:
        results.append(verify(cli.expanduser().resolve(strict=True), version))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
