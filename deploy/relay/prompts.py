"""Render the same model-facing instructions for the run manifest and live requests."""
import json
import re
import sys

OPTIONAL = "You may write one short thought before the call."
INTENT = "Before the call, write one short sentence about what you intend this action to accomplish."
FORMAT = (
    'Return exactly one JSON object. Put your tool call in "choice", with "name" and an '
    'object of "arguments". Put that sentence in "note" before the call. Both "note" and '
    '"choice" are required. Available tools follow.'
)


def dump(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def text(content):
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list) and all(part["type"] == "text" for part in content):
        return "".join(part["text"] for part in content)
    raise ValueError("Expected text messages")


def instructions(system, tools):
    menu = "\n".join(dump(tool["function"]) for tool in tools)
    return system.replace(OPTIONAL, INTENT, 1) + "\n\n" + FORMAT + "\n" + menu


def preview(system, tools, memory, stages=None, suffix=None):
    prompts = {"decision": instructions(system, tools), "think": system, "memory": memory}
    if suffix:
        prompts["thinkSuffix"] = suffix
        prompts["thinkFormat"] = response_format()
    if stages:
        prompts["stages"] = {k: instructions(system, menu) for k, menu in stages.items()}
    return prompts


def schema(properties, required=None):
    return dict(type="object", properties=properties,
                required=list(properties) if required is None else required, additionalProperties=False)


def action(tool):
    fn = tool["function"]
    name, params = fn["name"], fn["parameters"]
    fields = {k: dict(v, minLength=1) if v["type"] == "string" else v
              for k, v in params["properties"].items()}
    if name in ("go", "use", "drop"):
        choices = [schema({"target": fields["target"]}), schema({"x": fields["x"], "y": fields["y"]}),
                   schema(fields)]
        if name == "drop":
            choices.append(schema({}))
        arguments = {"anyOf": choices}
    else:
        arguments = schema(fields, params.get("required", []))
    return schema(dict(name=dict(type="string", enum=[name]), arguments=arguments))


def response_format(tools=None):
    if tools:
        fields = dict(note=dict(type="string", maxLength=300, minLength=1),
                      choice=dict(anyOf=[action(t) for t in tools]))
    else:
        fields = dict(thought=dict(type="string", minLength=1, maxLength=300),
                      goal=dict(type="string", minLength=1))
    spec = dict(name="turn" if tools else "reflection", strict=True, schema=schema(fields))
    return dict(type="json_schema", json_schema=spec)


def unpack(choice, tools, receipt):
    if choice["finish_reason"] != "stop":
        return
    try:
        value = json.loads(choice["message"]["content"])
        fn = value["choice"]
        if not value.keys() <= {"note", "choice"} or not isinstance(value.get("note", ""), str):
            raise ValueError()
        if set(fn) != {"name", "arguments"} or not isinstance(fn["arguments"], dict):
            raise ValueError()
        if fn["name"] not in {tool["function"]["name"] for tool in tools}:
            raise ValueError()
        call = dict(id="call_" + receipt[:23], type="function",
                    function=dict(name=fn["name"], arguments=dump(fn["arguments"])))
    except (KeyError, ValueError, TypeError, AttributeError):
        choice["message"] = dict(role="assistant", content=None)
        return
    choice.update(finish_reason="tool_calls",
                  message=dict(role="assistant", content=value.get("note") or None, tool_calls=[call]))


def render(message, tools):
    role, content = message["role"], text(message.get("content"))
    if role == "system":
        content = instructions(content, tools)
    elif role == "assistant" and message.get("tool_calls"):
        call, = message["tool_calls"]
        fn = call["function"]
        note = {"note": content} if content else {}
        content = dump(dict(**note, choice=dict(name=fn["name"], arguments=json.loads(fn["arguments"]))))
    elif role == "tool":
        role = "user"
    return dict(role=role, content=content)


WAIT = re.compile(r"You waited ([0-4])(?: of ([1-4]))? turns?( and were woken)?\.")
CALL = re.compile(r'<tool_call>\n(.+)\n</tool_call>$')


def waited(call, receipt):
    if call["role"] != "assistant":
        return
    result = text(receipt["content"])
    if receipt["role"] == "tool":
        tool, = call["tool_calls"]
        if not tool["id"] or tool["id"] != receipt["tool_call_id"]:
            return
        fn = tool["function"]
    elif receipt["role"] == "user":
        raw = text(call.get("content"))
        match = CALL.search(raw) if raw.count("<tool_call>") == 1 else None
        if not match or not result.startswith("<tool_response>\n") or not result.endswith("\n</tool_response>"):
            return
        fn = json.loads(match[1])
        if not isinstance(fn, dict) or fn.keys() != {"name", "arguments"}:
            return
        result = result.removeprefix("<tool_response>\n").removesuffix("\n</tool_response>")
    else:
        return
    if fn["name"] != "wait" or "[Repeated failed action omitted.]" in result:
        return
    args = fn["arguments"]
    if isinstance(args, str):
        args = json.loads(args)
    first, _, events = result.partition("\n")
    match = WAIT.fullmatch(first)
    if not match:
        return
    turns, requested = int(match[1]), int(match[2] or match[1])
    if args != {"turns": requested} or type(args["turns"]) is not int or not 0 < requested <= 4 or turns > requested:
        return
    return turns, requested, bool(match[3]), events


def wait_box(group):
    total = sum(item[0] for item in group)
    lines = [f"Wait ×{len(group)}. Time spent waiting: {total} turn{'s' if total != 1 else ''}."]
    for i, (actual, requested, woke, events) in enumerate(group, 1):
        duration = str(actual) if actual == requested else f"{actual} of {requested}"
        label = f"[{i} · {duration} turn{'s' if requested != 1 else ''}{', woken early' if woke else ''}]"
        lines.append(label + ("\n" + events if events else ""))
    return "\n".join(lines)


def messages(original, tools):
    """Compact three or more completed waits on the outgoing copy only."""
    rendered = [render(msg, tools) for msg in original] if tools else original
    merged = []
    i = 0
    while i < len(rendered):
        j, group = i, []
        if merged and merged[-1]["role"] == "user":
            while j + 1 < len(original):
                try:
                    pair = waited(original[j], original[j + 1])
                except (KeyError, TypeError, ValueError):
                    break
                if not pair:
                    break
                group.append(pair)
                j += 2
        if len(group) >= 3:
            extra = "\n\n" + wait_box(group)
            if len(extra) <= sum(len(text(msg["content"])) for msg in rendered[i:j]):
                previous = merged[-1]
                merged[-1] = dict(previous, content=text(previous["content"]) + extra)
                i = j
                continue
        i, start = max(i + 1, j), i
        merged.extend(rendered[start:i])
    return merged


if __name__ == "__main__":
    print(dump(preview(**json.load(sys.stdin))))
