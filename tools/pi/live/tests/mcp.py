import json
import sys

for line in sys.stdin:
    request = json.loads(line)
    if 'id' not in request:
        continue
    match request['method']:
        case 'initialize':
            result = dict(protocolVersion=request['params']['protocolVersion'], capabilities={'tools': {}},
                          serverInfo=dict(name='fixture', version='1'))
        case 'tools/list':
            result = dict(tools=[dict(name='probe', description='Local test', inputSchema={'type': 'object'})])
        case 'tools/call':
            assert request['params']['name'] == 'probe'
            result = dict(content=[dict(type='text', text='MCP fixture reply')])
        case _:
            result = {}
    print(json.dumps(dict(jsonrpc='2.0', id=request['id'], result=result)), flush=True)
