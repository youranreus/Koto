"""Exercise only a freshly staged launcher. Never read or print live credentials."""

import json
from pathlib import Path
import subprocess
import tempfile
import time


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(root):
    launcher = Path(__file__).resolve().parents[1] / (
        "dist/KotoMac.app/Contents/Resources/koto-machine/koto-machine-launcher"
    )
    home = root / ".koto"
    record = home / "userdata/daemon.json"
    env = {
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(root),
        "TMPDIR": str(root),
        "KOTO_HOME": str(home),
        "KOTO_MACHINE_SKIP_SHELL_REFRESH": "1",
    }
    args = [str(launcher), "--base-dir", str(home), "--port", "0"]

    def start():
        return subprocess.Popen(args, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    owner = start()
    try:
        deadline = time.monotonic() + 15
        while not record.is_file():
            check(owner.poll() is None, "launcher exited before discovery")
            check(time.monotonic() < deadline, "discovery timed out")
            time.sleep(0.05)
        original = record.read_bytes()
        data = json.loads(original)
        check(data["pid"] == owner.pid, "unexpected owner")
        check(data["managedBy"] == "app", "missing app ownership")
        check(data["executablePath"] == str(launcher), "wrong launcher path")
        check(data["host"] == "127.0.0.1" and data["port"] > 0, "wrong local binding")
        check(not (home / "userdata/secrets/hub-credentials.json").exists(), "unexpected Hub")
        competitor = start()
        try:
            check(competitor.wait(timeout=15) == 78, "duplicate launcher was not rejected")
        finally:
            if competitor.poll() is None:
                competitor.kill()
                competitor.wait()
        check(owner.poll() is None and record.read_bytes() == original, "owner changed")
        owner.terminate()
        check(owner.wait(timeout=15) == 0 and not record.exists(), "unclean exit")
        print(f"Machine {data['version']} pid={owner.pid} app-managed, duplicate=78, exit=0")
    finally:
        if owner.poll() is None:
            owner.kill()
            owner.wait()


with tempfile.TemporaryDirectory(prefix="koto-embedded-") as directory:
    run(Path(directory).resolve())
