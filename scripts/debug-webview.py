#!/usr/bin/env python3
"""Inspect the running local MiaoGit app through its same-user Unix socket."""
import argparse
import json
import pathlib
import socket
import sys

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('operation', choices=('list', 'eval', 'start', 'drain', 'stop'))
parser.add_argument('--webview', help='WebView label, defaults to the current page')
parser.add_argument('--file', type=pathlib.Path, help='JavaScript file for eval, defaults to stdin')
parser.add_argument('--socket', type=pathlib.Path, default=pathlib.Path.home() / 'Library/Application Support/app.aiyou178.miaogit/debug.sock')
args = parser.parse_args()
request = {'operation': args.operation}
if args.operation == 'eval':
    request['script'] = args.file.read_text() if args.file else sys.stdin.read()
if args.operation in ('start', 'drain', 'stop'):
    request = {'operation': 'capture', 'action': args.operation}
if args.webview:
    request['webview'] = args.webview
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(10)
    client.connect(str(args.socket))
    client.sendall(json.dumps(request).encode() + b'\n')
    response = json.loads(client.makefile('rb').readline())
print(json.dumps(response, indent=2, ensure_ascii=False))
if not response.get('ok') or (isinstance(response.get('result'), dict) and response['result'].get('ok') is False):
    sys.exit(1)
