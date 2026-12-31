import math
import re
import sys


def duration(answer):
    match = re.fullmatch(r"(\d+)([smhd]?)", answer)
    if not match:
        raise ValueError("Enter whole seconds or a duration like 90m, 2h or 1d")
    return int(match[1]) * {"": 1, "s": 1, "m": 60, "h": 3600, "d": 86400}[match[2]]


def dollars(answer):
    value = float(answer.removeprefix("$"))
    if value < 0 or not math.isfinite(value):
        raise ValueError("Enter a nonnegative amount")
    return value


def ask(label, parse, default):
    while True:
        answer = input(f"{label} [{default or 'off'}] ").strip().lower()
        if not answer:
            return default
        try:
            return parse("0" if answer in ("off", "none") else answer)
        except ValueError as err:
            print(err, file=sys.stderr)


def interactive(args):
    return not (args.plan or args.json or args.expect) and sys.stdin.isatty()


def choose(args, settings, explicit):
    choices = {}
    if interactive(args):
        print(f"{args.name} · {'paid' if args.paid else 'rehearsal'} · {settings['model']}")
        if "durationSeconds" not in explicit:
            choices["durationSeconds"] = ask("Time limit (e.g. 2h, 90m or off)", duration, settings["durationSeconds"])
        if args.paid and settings["route"]["kind"] == "openrouter" and "budgetUsd" not in explicit:
            choices["budgetUsd"] = ask("Player spending limit (USD or off)", dollars, settings["budgetUsd"])
    settings.update(choices)
    return choices
