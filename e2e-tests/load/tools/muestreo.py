"""Muestreador de CPU y memoria de los procesos del stack durante una prueba de carga (lee /proc, solo Linux).

Cada --interval segundos mide, por proceso, el % de CPU (100 % = un núcleo completo) y la memoria residente, y
la CPU total de la máquina. Al recibir SIGTERM/SIGINT escribe un resumen JSON (media y máximo) en --out.

Uso:
    python tools/muestreo.py --out resultados/cpu.json --interval 2 backend=1234 motor=1235 tsa=1236
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import threading
import time
from pathlib import Path

CLK_TCK = os.sysconf("SC_CLK_TCK")
PAGE = os.sysconf("SC_PAGE_SIZE")


def proc_ticks(pid: int) -> tuple[int, int] | None:
    """(ticks de CPU de usuario+sistema, bytes residentes) o None si el proceso ya no existe."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
        fields = stat[stat.rindex(")") + 2:].split()
        ticks = int(fields[11]) + int(fields[12])  # utime + stime
        return ticks, int(fields[21]) * PAGE        # rss en páginas
    except (OSError, ValueError, IndexError):
        return None


def machine_ticks() -> tuple[int, int]:
    """(ticks totales, ticks ociosos) de todas las CPU."""
    values = [int(v) for v in Path("/proc/stat").read_text(encoding="utf-8").splitlines()[0].split()[1:]]
    return sum(values), values[3] + values[4]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--interval", type=float, default=2.0)
    parser.add_argument("procesos", nargs="+", help="nombre=pid")
    args = parser.parse_args()
    targets = {name: int(pid) for name, pid in (p.split("=", 1) for p in args.procesos)}

    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())

    cpu: dict[str, list[float]] = {name: [] for name in targets}
    rss: dict[str, int] = dict.fromkeys(targets, 0)
    total_cpu: list[float] = []
    prev = {name: proc_ticks(pid) for name, pid in targets.items()}
    prev_machine = machine_ticks()
    prev_time = time.monotonic()
    ncpu = os.cpu_count() or 1

    while not stop.wait(args.interval):
        now = time.monotonic()
        elapsed = now - prev_time
        for name, pid in targets.items():
            cur = proc_ticks(pid)
            if cur is not None and prev[name] is not None:
                cpu[name].append((cur[0] - prev[name][0]) / CLK_TCK / elapsed * 100)  # type: ignore[index]
                rss[name] = max(rss[name], cur[1])
            prev[name] = cur
        machine = machine_ticks()
        used = (machine[0] - prev_machine[0]) - (machine[1] - prev_machine[1])
        total_cpu.append(used / max(machine[0] - prev_machine[0], 1) * 100 * ncpu)
        prev_machine, prev_time = machine, now

    def summary(values: list[float]) -> dict[str, float | None]:
        if not values:
            return {"avg": None, "max": None}
        return {"avg": round(sum(values) / len(values), 1), "max": round(max(values), 1)}

    result = {
        "nucleosDeLaMaquina": ncpu,
        "intervaloSegundos": args.interval,
        "muestras": len(total_cpu),
        "cpuPorProcesoPct": {name: summary(v) for name, v in cpu.items()},
        "memoriaMaximaMiB": {name: round(v / 1048576, 1) for name, v in rss.items()},
        "cpuTotalMaquinaPct": summary(total_cpu),
        "nota": "100 % = un núcleo completo; el total de la máquina llega a 100 x núcleos",
    }
    args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
