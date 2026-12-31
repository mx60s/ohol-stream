"""A restricted transport for one OHOL period transcript per OpenRouter request."""
import json
import math
from pathlib import Path
import re

URL = 'https://openrouter.ai/api/v1/chat/completions'
# The historical module and prompt filenames remain in the archive format.
# Use only the same 1214 route and price ceilings as actions and reflections.
from check import MODEL, PROVIDER, TAG, MAX_IN as PROMPT_RATE, MAX_OUT as COMPLETION_RATE
MAX_TOKENS = 200
PROMPT_FILE = Path(__file__).with_name('sonnet_prompts.json')
TRANSCRIPT = (
    'Transcript of this period, oldest first ("you:" is the player\'s action and its result; '
    '"saw:" happened nearby; "game:" is a game notice; "claim:" is what someone said, '
    'not checked; "goal:" is what the player set out to do):'
)
AGES = re.compile(r"The player's ages during this period: ([0-9]{1,2})(?: to ([0-9]{1,2}))?\.")
EVENT = re.compile(r'- (?:you|saw|game|claim|goal): \S.*')
PRIVATE = re.compile(
    r'https?://|\bwww\.|\b(?:sk-|hf_|ghp_|rp_|github_pat_)[a-z0-9_-]{12,}|\bAKIA[A-Z0-9]{16}|'
    r'\bBearer\s+|-----BEGIN|\bapi[ _-]?key|\b(?:authorization|password|secret|token)\s*[:=]|'
    r'/(?:Users|home|private|var|tmp|root)/|\b(?:127\.0\.0\.1|localhost|runpod\.net|modal\.host)\b|'
    r'\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|</?(?:think|tool_call|tool_response|system)\b|'
    r'\b(?:life_id|relayLifeId|playerId|agentId|traits|genome|personality|weights|control|model|role)'
    r'["\x27]?\s*[:=]|[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f]',
    re.I,
)


class Invalid(ValueError):
    """A local validation failure. Never interpolate transcript or provider text."""


def _require(condition):
    if not condition:
        raise Invalid('Unexpected Flash memory request or response')


def query(system, user):
    """Construct a fresh body solely from an approved system prompt and game events."""
    allowed = json.loads(PROMPT_FILE.read_text(encoding='utf-8'))
    _require(type(allowed) is list and type(system) is str and system and system in allowed)
    _require(type(user) is str and 0 < len(user) <= 36_000)
    _require(not PRIVATE.search(system) and not PRIVATE.search(user))
    lines = user.split('\n')
    ages = AGES.fullmatch(lines[0])
    _require(ages and 0 <= int(ages[1]) <= int(ages[2] or ages[1]) <= 60)
    _require(len(lines) >= 4 and lines[1] == '' and lines[2] == TRANSCRIPT)
    _require(all(EVENT.fullmatch(line) for line in lines[3:]))
    return dict(
        model=MODEL, messages=[dict(role='system', content=system), dict(role='user', content=user)],
        provider=dict(only=[TAG], allow_fallbacks=False, data_collection='deny', zdr=True,
                      max_price=dict(prompt=PROMPT_RATE, completion=COMPLETION_RATE)),
        max_tokens=MAX_TOKENS, temperature=0.8, reasoning=dict(enabled=False, exclude=True),
        usage=dict(include=True), stream=False,
    )


def _result(raw, body):
    _require(type(raw) is dict and 'error' not in raw)
    _require(raw.get('model') == MODEL and raw.get('provider') == PROVIDER)
    receipt = raw.get('id')
    _require(type(receipt) is str and re.fullmatch(r'[A-Za-z0-9_.:-]{1,256}', receipt))
    choices = raw.get('choices')
    _require(type(choices) is list and len(choices) == 1)
    choice = choices[0]
    _require(type(choice) is dict and choice.get('finish_reason') == 'stop' and not choice.get('error'))
    msg = choice.get('message')
    _require(type(msg) is dict and msg.get('role') == 'assistant')
    _require(not any(msg.get(k) for k in ('tool_calls', 'function_call', 'refusal', 'reasoning',
                                         'reasoning_details', 'reasoning_content')))
    answer = msg.get('content')
    _require(type(answer) is str and answer.strip() and not PRIVATE.search(answer))
    u = raw.get('usage')
    _require(type(u) is dict)
    prompt, completion, cost = u.get('prompt_tokens'), u.get('completion_tokens'), u.get('cost')
    maximum = sum(len(m['content'].encode()) for m in body['messages']) + 1024
    _require(type(prompt) is int and 0 < prompt <= maximum)
    _require(type(completion) is int and 0 < completion <= body['max_tokens'])
    _require(u.get('total_tokens', prompt + completion) == prompt + completion)
    details = u.get('completion_tokens_details')
    _require(details is None or (type(details) is dict and details.get('reasoning_tokens') in (None, 0)))
    _require(type(cost) in (int, float) and math.isfinite(cost) and
             0 <= cost <= (prompt * PROMPT_RATE + completion * COMPLETION_RATE) / 1e6 + 1e-12)
    # Drop vendor metadata and expose only evidence for this single answer.
    return dict(id=receipt, model=MODEL, provider=PROVIDER,
                choices=[dict(index=0, finish_reason='stop', message=dict(role='assistant', content=answer))],
                usage=dict(prompt_tokens=prompt, completion_tokens=completion,
                           total_tokens=prompt + completion, cost=cost))


async def send(session, key, q):
    """One attempt. Never send a relay envelope or follow a redirect with the key."""
    _require(type(key) is str and re.fullmatch('sk-or-[a-zA-Z0-9-]+', key))
    _require(type(q) is dict and type(q.get('messages')) is list and len(q['messages']) == 2)
    _require(all(type(m) is dict for m in q['messages']))
    body = query(*(m.get('content') for m in q['messages']))
    _require(q == body)
    try:
        async with session.post(URL, json=body, headers={'Authorization': 'Bearer ' + key},
                                allow_redirects=False) as response:
            if response.status != 200:
                raise Invalid(f'Flash memory HTTP {response.status}')
            raw = await response.json(content_type=None)
    except Invalid:
        raise
    except Exception:
        raise Invalid('Flash memory request failed') from None
    return _result(raw, body)


async def complete(session, key, system, user):
    result = await send(session, key, query(system, user))
    return result['choices'][0]['message']['content'].strip()
