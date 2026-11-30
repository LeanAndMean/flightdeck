"""A scripted Chat Completions provider for trying Flightdeck without a real model: each request
gets the next reply of a script, streamed. Standard library only.

A reply is a list of parts: {"text": "...", "pace": seconds per word}, {"thinking": "..."} or
{"call": "bash", "arguments": {...}, "pace": seconds between its name and its arguments};
a reply of one {"status": 400, "error": "..."} is that HTTP error, its message the provider's. After the script, every reply says `No more replies.`
`keyed` holds other scripts, each taken by the requests whose body has all of its markers, first
match first, before the main script; one run out gives way to the next match.
"""
import json
import re
import socket
import threading
import time

# Every request's body, in the order they came.
BODIES = []


def _chunk(delta, finish=None):
    return {'id': 'chatcmpl-1', 'object': 'chat.completion.chunk',
            'choices': [{'index': 0, 'delta': delta, 'finish_reason': finish}]}


def _pieces(reply, number):
    pieces = [(0, _chunk({'role': 'assistant'}))]
    calls = 0
    for part in reply:
        if 'thinking' in part:
            pieces.append((0, _chunk({'reasoning_content': part['thinking']})))
        elif 'text' in part:
            pace = part.get('pace', 0)
            words = re.findall(r'\S+\s*', part['text']) if pace else [part['text']]
            pieces += [(pace, _chunk({'content': word})) for word in words]
        else:
            arguments = json.dumps(part.get('arguments', {}))
            call = {'index': calls, 'id': 'call_%d_%d' % (number, calls), 'type': 'function',
                    'function': {'name': part['call'], 'arguments': '' if 'pace' in part else arguments}}
            pieces.append((0, _chunk({'tool_calls': [call]})))
            if 'pace' in part:
                rest = {'index': calls, 'function': {'arguments': arguments}}
                pieces.append((part['pace'], _chunk({'tool_calls': [rest]})))
            calls += 1
    pieces.append((0, _chunk({}, 'tool_calls' if calls else 'stop')))
    usage = {'id': 'chatcmpl-1', 'object': 'chat.completion.chunk', 'choices': [],
             'usage': {'prompt_tokens': 5200, 'completion_tokens': 310, 'total_tokens': 5510}}
    pieces.append((0, usage))
    return [(wait, b'data: %s\n\n' % json.dumps(piece).encode()) for wait, piece in pieces] + [(0, b'data: [DONE]\n\n')]


def _receive(connection):
    data = b''
    while b'\r\n\r\n' not in data:
        chunk = connection.recv(65536)
        if not chunk:
            return data, b''
        data += chunk
    head, _, body = data.partition(b'\r\n\r\n')
    length = re.search(rb'(?i)\r\ncontent-length: *(\d+)', head)
    while length and len(body) < int(length.group(1)):
        chunk = connection.recv(65536)
        if not chunk:
            break
        body += chunk
    return head, body


def serve(replies, keyed=()):
    """Serves `replies` on a free local port, from a thread; the base URL. `keyed`:
    (markers, replies) pairs."""
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen(8)
    script = iter(enumerate(replies))
    keyed = [(tuple(marker.encode() for marker in markers), list(queue)) for markers, queue in keyed]

    def take(body):
        for markers, queue in keyed:
            if queue and all(marker in body for marker in markers):
                return 1000 + len(BODIES), queue.pop(0)
        return next(script, (len(replies), [{'text': 'No more replies.'}]))

    def answer(connection, number, reply):
        if reply and 'status' in reply[0]:
            body = json.dumps({'error': {'message': reply[0]['error'], 'type': 'invalid_request_error'}}).encode()
            connection.sendall(b'HTTP/1.1 %d Error\r\ncontent-type: application/json\r\ncontent-length: %d\r\n'
                               b'connection: close\r\n\r\n%s' % (reply[0]['status'], len(body), body))
            connection.close()
            return
        head = b'HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n'
        try:
            connection.sendall(head)
            for wait, piece in _pieces(reply, number):
                time.sleep(wait)
                connection.sendall(piece)
        except OSError:
            pass
        connection.close()

    def accept():
        while True:
            connection, _ = listener.accept()
            head, body = _receive(connection)
            # Other programs on this machine have posted to this port.
            if not head.startswith(b'POST /v1/chat/completions '):
                connection.sendall(b'HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n')
                connection.close()
                continue
            BODIES.append(body)
            number, reply = take(body)
            threading.Thread(target=answer, args=(connection, number, reply), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    return 'http://127.0.0.1:%d/v1' % listener.getsockname()[1]
