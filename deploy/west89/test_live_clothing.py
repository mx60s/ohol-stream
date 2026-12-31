"""Small fixtures for the read-only request audit."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from verify_live_clothing import audit

MODEL = 'deepseek/deepseek-v4.1-flash-1214'


def row(age, names):
    menu = [{'function': {'name': name, 'parameters': {'properties': {}, 'required': ['slot']}}}
            for name in names.split()]
    return json.dumps(dict(decisionAge=age, round=61917, request=dict(model=MODEL, tools=menu)))+'\n'


class TestRequests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        status = dict(model=MODEL, mock=False, phase='playing', checkpoint={'admitted': True, 'turn': 61916},
                      eventsDir='test', turn=61922)
        (self.root/'status.json').write_text(json.dumps(status))
        self.log = self.root/'logs/test/llm.jsonl'
        self.log.parent.mkdir(parents=True)

    def test_logged_menu(self):
        self.log.write_text(row(1, 'look jump') + row(20, 'look use wear undress') + '{"incomplete":')
        with patch('builtins.print'), patch('time.sleep'):
            audit(self.root, {})

    def test_reject_wrong_menu(self):
        for bad in (row(20, 'look use'), row(22, 'look use wear'), row(1, 'look jump wear')):
            self.log.write_text(bad + row(20, 'look use wear undress'))
            with self.assertRaises(AssertionError):
                audit(self.root, {})
