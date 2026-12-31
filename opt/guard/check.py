"""West 89's only model routes. Consume the credential once in the parent process."""
import os, re, time
from dataclasses import dataclass, field
from decimal import Decimal

GAME='v38-89-west'
MODEL='deepseek/deepseek-v4.1-flash-1214'
PROVIDER='Wafer'
ORDER='wafer'
TAG='wafer/us'
MAX_IN=.036
MAX_OUT=.35
CONCURRENCY=24
PROMPT_TOKENS=24576
THINK_TOKENS=65536
DURATION=86400
MARGIN=90
API='https://openrouter.ai/api/v1/'

def budget():
    value=Decimal(os.getenv('OHOL_API_BUDGET_USD','120'))
    if not value.is_finite() or not 0<value<=120:raise ValueError('Invalid API allowance')
    return int(value*1_000_000)

@dataclass
class Route:
    token:str=field(repr=False)
    balance:int=0
    checked:float=0.0
    def __post_init__(self):
        if not re.fullmatch('sk-or-[a-zA-Z0-9-]{8,}',self.token):raise ValueError('Invalid API credential')
    @classmethod
    def consume(cls):
        return cls(os.environ.pop('OPENROUTER_API_KEY'))
    @property
    def headers(self):
        return {'Authorization':'Bearer '+self.token, 'Content-Type':'application/json'}
