"""Map native game calls to an explicitly priced, single-provider OpenRouter route."""
import hashlib
import math
import re

from prompts import dump, messages, response_format, text

MAX_INPUT = 262_144
TRANSCRIPT = (
    'Transcript of this period, oldest first ("you:" is the player\'s action and its result; '
    '"saw:" happened nearby; "game:" is a game notice; "claim:" is what someone said, '
    'not checked; "goal:" is what the player set out to do):'
)
SECRET = re.compile(
    r"\b(?:sk-|hf_|ghp_|rp_|github_pat_)[a-z0-9_-]{12,}|\bAKIA[A-Z0-9]{16}|"
    r"\bBearer\s+[\w-]{18,}|-----BEGIN|\bapi[ _-]?key|\b(?:authorization|password|secret|token)\s*[:=]|"
    r"/(?:Users|home|private|var|tmp|root)/|\b(?:127\.0\.0\.1|localhost|runpod\.net|modal\.host)\b", re.I,
)
PRIVATE = re.compile(
    r'https?://|\bwww\.|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|</?(?:think|tool_call|tool_response|system)\b|'
    r'\b(?:life_id|relayLifeId|playerId|agentId|traits|genome|personality|weights|control|model|role)'
    r'["\x27]?\s*[:=]|[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f]', re.I,
)


class BadTranscript(ValueError):
    pass


def require(condition):
    if not condition:
        raise ValueError("Unexpected route, request or receipt")


def memory_messages(data, allowed):
    system, transcript = data
    require(system["role"] == "system" and transcript["role"] == "user")
    s, t = text(system["content"]), text(transcript["content"])
    lines = t.split("\n")
    ages = re.fullmatch(r"The player's ages during this period: (\d{1,2})(?: to (\d{1,2}))?\.", lines[0])
    if (s not in allowed or len(t) > 36_000 or PRIVATE.search(s) or PRIVATE.search(t)
            or not ages or not 0 <= int(ages[1]) <= int(ages[2] or ages[1]) <= 60
            or len(lines) < 4 or lines[1] or lines[2] != TRANSCRIPT
            or not all(re.fullmatch(r"- (?:you|saw|game|claim|goal): \S.*", line) for line in lines[3:])):
        raise BadTranscript()
    return [dict(role="system", content=s), dict(role="user", content=t)]


class Policy:
    def __init__(self, manifest):
        env, route = manifest["env"], manifest["route"]
        main = env["LLM_MODEL"]
        side = env.get("LLM_SIDE_MODEL") or main
        think = env.get("THINK_MODEL", "route")
        self.models = {"decision": main, "think": side if think in ("", "route") else think,
                       "summary": env.get("MEMORY_PERIOD_MODEL") or side}
        self.memory = manifest["prompts"]["memory"]
        self.tag = route["provider"]
        self.provider = route["providerName"]
        self.reasoning = route["reasoning"]
        self.prices = dict(prompt=route["maxPromptPrice"], completion=route["maxCompletionPrice"])
        self.think_tokens = route["thinkTokens"]
        self.local_think = int(env.get("THINK_TOKENS", 1400))
        self.local_answer = int(env.get("THINK_ANSWER_TOKENS", 500))
        self.reply = int(env.get("LLM_REPLY_MAX_TOKENS", 400))
        self.context = int(env.get("THINK_MAX_MODEL_LEN") or 24576)
        require(all(isinstance(model, str) and model.strip() for model in self.models.values()))
        require(re.fullmatch(r"[a-z0-9_.-]+(?:/[a-z0-9_.-]+)*", self.tag) and self.provider)
        require(self.reasoning in ("none", "minimal", "low", "medium", "high", "xhigh"))
        require(all(type(p) in (int, float) and math.isfinite(p) and p >= 0 for p in self.prices.values()))
        require(all(type(t) is int and 0 < t <= MAX_INPUT for t in (self.context, self.reply, self.think_tokens)))

    def prepare(self, q):
        history = q["messages"]
        require(isinstance(history, list) and 1 <= len(history) <= 250 and history[0]["role"] == "system")
        require(all(m["role"] in ("system", "user", "assistant", "tool") for m in history))
        require(q["temperature"] == 0.8 and q["usage"] == {"include": True})
        require(q["provider"] == dict(order=[self.tag.split("/")[0]], allow_fallbacks=False))
        require(q.keys() <= {"model", "temperature", "usage", "messages", "max_tokens", "stream", "provider",
                             "stream_options", "tools", "tool_choice", "parallel_tool_calls", "response_format",
                             "reasoning", "chat_template_kwargs"})
        raw = dump(q)
        require(len(raw) < 240_000 and not SECRET.search(raw) and '"x-ohol-' not in raw.lower())
        tools = q.get("tools")
        reason = dict(enabled=False, exclude=True)
        limit = q["max_tokens"]
        if tools:
            kind = "decision"
            require(q.get("tool_choice") == "required" and q.get("parallel_tool_calls") is False)
            require(all(t["type"] == "function" for t in tools) and limit == self.reply)
            require(not q.get("response_format") and q.get("reasoning") == {"effort": "none"})
        elif q.get("response_format"):
            kind = "think"
            require(q["response_format"] == {"type": "json_object"})
            require(q["reasoning"] == {"max_tokens": self.local_think})
            require(limit == self.local_think + self.local_answer)
            require(q["stream_options"] == {"include_usage": True})
            limit = self.think_tokens
            if self.reasoning != "none":
                reason = dict(effort=self.reasoning)
        else:
            kind = "summary"
            require(limit == 200 and q.get("chat_template_kwargs") == {"enable_thinking": False})
            require(not q.get("reasoning") and not q.get("tool_choice"))
        require(q.get("stream", False) is (kind == "think"))
        require(q["model"] == self.models[kind])
        route = dict(only=[self.tag], allow_fallbacks=False, zdr=True, data_collection="deny", max_price=self.prices)
        if kind == "summary":
            body = memory_messages(history, self.memory)
        else:
            body = messages(history, tools)
        out = dict(messages=body, max_tokens=limit, temperature=0.8, model=q["model"], stream=False,
                   usage=dict(include=True), provider=route, reasoning=reason)
        if kind != "summary":
            out["response_format"] = response_format(tools)
        return kind, out

    def price(self, prompt, completion):
        return math.ceil(prompt * self.prices["prompt"] + completion * self.prices["completion"]) + 3

    def reservation(self, out):
        return self.price(MAX_INPUT, out["max_tokens"] + 4)

    def validate(self, result, kind, out):
        require("error" not in result and result["model"] == out["model"] and result["provider"] == self.provider)
        require(isinstance(result["id"], str) and result["id"])
        usage = result["usage"]
        a, b, cost = usage["prompt_tokens"], usage["completion_tokens"], usage["cost"]
        require(type(a) is int and 0 < a <= MAX_INPUT and type(b) is int and 0 <= b <= out["max_tokens"] + 4)
        require(type(cost) in (float, int) and math.isfinite(cost) and 0 <= cost)
        require(math.ceil(cost * 1e6) <= self.price(a, b))
        tokens = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0
        require(type(tokens) is int and 0 <= tokens <= b)
        choice, = result["choices"]
        message = choice["message"]
        require(message["role"] == "assistant")
        captured = bool(message.get("reasoning") or message.get("reasoning_content") or message.get("reasoning_details"))
        if kind != "think":
            require(tokens == 0 and not captured)
        if kind == "summary":
            require(choice["finish_reason"] == "stop" and not choice.get("error"))
            require(not any(message.get(k) for k in ("refusal", "tool_calls", "function_call")))
            answer = message["content"]
            require(isinstance(answer, str) and answer.strip() and not PRIVATE.search(answer) and not SECRET.search(answer))
            require(0 < b <= out["max_tokens"] and usage.get("total_tokens", a + b) == a + b)
        if kind == "think":
            require(choice["finish_reason"] in ("stop", "length"))
            require(not any(message.get(k) for k in ("refusal", "tool_calls", "function_call")))
            require(message.get("content") is None or isinstance(message["content"], str))
        return dict(model=result["model"], provider=self.provider, providerTag=self.tag, cost=cost,
                    prompt=a, completion=b, finish=choice["finish_reason"], reasoning=tokens,
                    captured=captured, receipt=hashlib.sha256(result["id"].encode()).hexdigest())
