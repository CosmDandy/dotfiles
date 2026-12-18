import base64
import sys

from ansible import context
from ansible.playbook.task import Task
from ansible.plugins.callback import CallbackBase


class CallbackModule(CallbackBase):
    CALLBACK_VERSION = 2.0
    CALLBACK_TYPE = 'notification'
    CALLBACK_NAME = 'terminal_activity'
    CALLBACK_NEEDS_ENABLED = True

    def __init__(self):
        super().__init__()
        self.total = None
        self.play = 0
        self.task = 0

    def v2_playbook_on_play_start(self, play):
        self.play += 1
        self.task = 0
        self.total = None
        if (play.gather_facts is not False or play.roles or play.serial or play.strategy != 'linear'
                or context.CLIARGS.get('start_at_task') or context.CLIARGS.get('skip_tags')
                or set(context.CLIARGS.get('tags') or []) - {'all'}):
            return
        tasks = []
        for block in play.pre_tasks + play.tasks + play.post_tasks:
            if block.rescue or block.always:
                return
            tasks.extend(block.block)
        if all(type(step) is Task and 'never' not in step.tags and step.action.split('.')[-1] != 'meta' for step in tasks):
            self.total = len(tasks)

    def v2_playbook_on_task_start(self, task, is_conditional):
        self.task += 1
        if not sys.stderr.isatty():
            return
        action = 'private' if task.no_log else task.action.split('.')[-1]
        number = f'{self.task}/{self.total}' if self.total and self.task <= self.total else str(self.task)
        label = f'Play {self.play} · Task {number} · {action}'
        msg = base64.b64encode(label.encode()).decode()
        print(f'\033]7501;id=command:app=ansible:state=working:msg={msg}\007',
              end='', file=sys.stderr, flush=True)
