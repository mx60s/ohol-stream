"""Check real agent requests and answer on loopback without an upstream client."""
import asyncio
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/relay"))
from prompts import text
from serve import Ledger, Relay, digest, dump


class Rehearsal(Relay):
    async def refresh_credit(self):
        self.ceiling = 1

    async def send(self, life, kind, out):
        self.ledger.count += 1
        i = self.ledger.count
        system = text(out["messages"][0]["content"])
        self.ledger.record(mock=True, life_id=life, i=i, kind=kind, cost=0, systemSha=digest(system))
        if kind == "decision":
            call = "think" if i == 3 and '"think"' in system else "look"
            content = dump(dict(note="I want to see my surroundings.", choice=dict(name=call, arguments={})))
        elif kind == "think":
            content = dump(dict(thought="The path is clear.", goal="Look around."))
        else:
            content = "You looked around."
        message = dict(role="assistant", content=content)
        if kind == "think":
            message["reasoning"] = "Rehearsal"
        return dict(model=out["model"], provider=self.policy.provider, choices=[
            dict(index=0, message=message, finish_reason="stop")],
            usage=dict(prompt_tokens=320, completion_tokens=30, cost=0)), digest(str(i))


async def main(folder):
    plan = json.loads((folder / "resolved.json").read_bytes())
    if not plan["mock"]:
        raise ValueError("Expected a mock run")
    parent = os.getppid()
    with (folder / "receipts.jsonl").open("xb") as f:
        relay = Rehearsal(folder, plan, None, "", Ledger(f, 0))
        print(dump(await relay.start()), flush=True)
        while os.getppid() == parent:
            await asyncio.sleep(1)


if __name__ == "__main__":
    asyncio.run(main(Path(sys.argv[1])))
