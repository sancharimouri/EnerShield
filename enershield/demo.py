"""Start the whole demo with one command; Ctrl+C stops it all. Needs the broker: docker compose up -d mosquitto.
    python -m enershield.demo [--open-demo op-demo] [--camera cam-3 --camera cam-4] [--speed 1]
Starts the simulator (playing the plant tour: one real fault per zone in turn), every Guard, fusion, the sensor trust
service, the notifier and the twin (http://127.0.0.1:8080). VisionGuard only with --camera (about one detector frame
per second on a laptop CPU: pick the cameras). Each service logs to logs/<name>.log.
"""
import socket
import subprocess
import sys
import time
from pathlib import Path


def main(argv):
    arg = lambda k, d=None: argv[argv.index(k) + 1] if k in argv else d   # noqa: E731
    demo, speed = arg("--open-demo"), arg("--speed", "1")
    cams = [argv[i + 1] for i, a in enumerate(argv) if a == "--camera"]
    try:
        socket.create_connection(("127.0.0.1", 1883), timeout=2).close()
    except OSError:
        sys.exit("no broker on 127.0.0.1:1883: run  docker compose up -d mosquitto")
    if not Path("models/motor-1.npz").exists():
        print("learning motor-1's healthy vibration first (a few seconds)", flush=True)
        subprocess.run([sys.executable, "-m", "enershield.machineguard", "fit"], check=True)
    services = [("sim", ["run", "--speed", speed, "--tour"]), ("machineguard", []), ("electroguard", []),
                ("airguard", []), ("processguard", []),
                ("fusion", ["run", "--speed", speed] + (["--demo-account", demo] if demo else [])),
                ("trust", []), ("notify", []), ("twin", ["--open-demo", demo] if demo else [])]
    if cams:
        services.append(("visionguard", ["run"] + [x for c in cams for x in ("--camera", c)]))
    Path("logs").mkdir(exist_ok=True)
    procs = []
    for name, args in services:
        log = open(f"logs/{name}.log", "w")
        procs.append((name, subprocess.Popen([sys.executable, "-m", f"enershield.{name}", *args],
                                             stdout=log, stderr=subprocess.STDOUT)))
    print(f"started {', '.join(n for n, _ in procs)}; twin on http://127.0.0.1:8080 (logs in logs/). Ctrl+C stops all.",
          flush=True)
    try:
        while True:
            time.sleep(2)
            for name, p in procs:
                if p.poll() is not None:
                    raise SystemExit(f"{name} stopped (exit {p.returncode}): see logs/{name}.log")
    except KeyboardInterrupt:
        pass
    finally:
        for _, p in procs:
            p.terminate()
        for _, p in procs:
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()


if __name__ == "__main__":
    main(sys.argv[1:])
