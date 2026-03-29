#!/usr/bin/env python3
"""OpenClaw Mission Control Dashboard - Python Backend (zero dependencies)"""

import json, os, glob, sys, threading
from datetime import datetime, timezone
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from socketserver import ThreadingMixIn

PORT = int(os.environ.get('MC_PORT', '18801'))
AUTH_TOKEN = os.environ.get('MC_AUTH_TOKEN', 'changeme')
OPENCLAW_DIR = os.environ.get('OPENCLAW_DIR', os.path.expanduser('~/.openclaw'))
WORKSPACE_DIR = os.path.join(OPENCLAW_DIR, 'workspace')
SESSIONS_DIR = os.path.join(OPENCLAW_DIR, 'agents/main/sessions')
CRON_FILE = os.path.join(OPENCLAW_DIR, 'cron/jobs.json')
DASHBOARD_DIR = os.path.dirname(os.path.abspath(__file__))


def get_activity_feed(limit=100):
    activities = []
    session_files = sorted(glob.glob(os.path.join(SESSIONS_DIR, '*.jsonl')),
                          key=os.path.getmtime, reverse=True)
    for sf in session_files:
        try:
            with open(sf, 'r') as f:
                for line in f:
                    try:
                        obj = json.loads(line.strip())
                        if obj.get('type') == 'message':
                            msg = obj.get('message', {})
                            if msg.get('role') != 'assistant': continue
                            content_parts = msg.get('content', [])
                            text_parts, tool_calls = [], []
                            for part in content_parts:
                                if part.get('type') == 'text' and part.get('text', '').strip():
                                    text_parts.append(part['text'][:200])
                                elif part.get('type') == 'toolCall':
                                    tool_calls.append({'name': part.get('name', ''), 'arguments': str(part.get('arguments', ''))[:100]})
                            usage = msg.get('usage', {})
                            activities.append({
                                'timestamp': obj.get('timestamp', ''),
                                'type': 'tool_use' if tool_calls else 'response',
                                'model': msg.get('model', ''),
                                'text': ' '.join(text_parts)[:300] if text_parts else '',
                                'tools': tool_calls,
                                'tokens': usage.get('totalTokens', 0),
                                'session': os.path.basename(sf).replace('.jsonl', '')[:8]
                            })
                    except json.JSONDecodeError: continue
        except Exception: continue
    activities.sort(key=lambda x: x['timestamp'], reverse=True)
    return activities[:limit]


def get_cron_jobs():
    try:
        with open(CRON_FILE, 'r') as f: data = json.load(f)
        jobs = []
        for job in data.get('jobs', []):
            next_run_ms = job.get('state', {}).get('nextRunAtMs', 0)
            next_run = datetime.fromtimestamp(next_run_ms / 1000, tz=timezone.utc).isoformat() if next_run_ms else ''
            jobs.append({
                'id': job['id'], 'name': job.get('name', ''), 'enabled': job.get('enabled', False),
                'schedule': job.get('schedule', {}), 'nextRun': next_run, 'nextRunMs': next_run_ms,
                'createdAt': datetime.fromtimestamp(job.get('createdAtMs', 0) / 1000, tz=timezone.utc).isoformat() if job.get('createdAtMs') else ''
            })
        return jobs
    except Exception: return []


def search_workspace(query):
    results = []
    query_lower = query.lower()
    for root, dirs, files in os.walk(WORKSPACE_DIR):
        dirs[:] = [d for d in dirs if not d.startswith('.') and d != 'node_modules']
        for fname in files:
            if not fname.endswith('.md') and not fname.endswith('.json'): continue
            fpath = os.path.join(root, fname)
            try:
                with open(fpath, 'r', errors='ignore') as f: content = f.read()
                if query_lower in content.lower():
                    matches = [{'line': i + 1, 'text': line.strip()[:200]}
                               for i, line in enumerate(content.split('\n')) if query_lower in line.lower()]
                    results.append({'file': os.path.relpath(fpath, WORKSPACE_DIR), 'matches': matches[:5], 'matchCount': len(matches)})
            except Exception: continue
    return results[:50]


def get_stats():
    total_tokens, total_messages = 0, 0
    models_used = {}
    for sf in glob.glob(os.path.join(SESSIONS_DIR, '*.jsonl')):
        try:
            with open(sf, 'r') as f:
                for line in f:
                    try:
                        obj = json.loads(line.strip())
                        if obj.get('type') == 'message':
                            msg = obj.get('message', {})
                            if msg.get('role') == 'assistant':
                                total_messages += 1
                                total_tokens += msg.get('usage', {}).get('totalTokens', 0)
                                model = msg.get('model', 'unknown')
                                models_used[model] = models_used.get(model, 0) + 1
                    except json.JSONDecodeError: continue
        except Exception: continue

    workspace_files = sum(len([f for f in files if f.endswith('.md')])
                         for root, dirs, files in os.walk(WORKSPACE_DIR)
                         if not any(p.startswith('.') for p in root.split(os.sep)))
    cron_count = 0
    try:
        with open(CRON_FILE, 'r') as f: cron_count = len(json.load(f).get('jobs', []))
    except Exception: pass

    return {'totalTokens': total_tokens, 'totalMessages': total_messages, 'modelsUsed': models_used,
            'workspaceFiles': workspace_files, 'cronJobs': cron_count,
            'sessions': len(glob.glob(os.path.join(SESSIONS_DIR, '*.jsonl')))}


class DashboardHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _send_json(self, data):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(body)

    def _send_html(self, fpath):
        try:
            with open(fpath, 'rb') as f: content = f.read()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(content)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Connection', 'close')
            self.end_headers()
            self.wfile.write(content)
        except FileNotFoundError: self._send_error(404, 'Not Found')

    def _send_error(self, code, msg):
        body = json.dumps({'error': msg}).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(body)

    def _check_auth(self, params):
        return params.get('token', [''])[0] == AUTH_TOKEN

    def do_GET(self):
        parsed = urlparse(self.path)
        params = parse_qs(parsed.query)
        if parsed.path.startswith('/api/'):
            if not self._check_auth(params): return self._send_error(401, 'unauthorized')
            if parsed.path == '/api/stats': self._send_json(get_stats())
            elif parsed.path == '/api/activity': self._send_json(get_activity_feed(int(params.get('limit', [100])[0])))
            elif parsed.path == '/api/calendar': self._send_json(get_cron_jobs())
            elif parsed.path == '/api/search':
                q = params.get('q', [''])[0]
                self._send_json(search_workspace(q) if q else [])
            else: self._send_error(404, 'not found')
            return
        self._send_html(os.path.join(DASHBOARD_DIR, 'index.html'))

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Content-Length', '0')
        self.send_header('Connection', 'close')
        self.end_headers()

    def log_message(self, format, *args):
        sys.stderr.write('[%s] %s\n' % (self.client_address[0], format % args))
        sys.stderr.flush()


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == '__main__':
    server = ThreadedHTTPServer(('0.0.0.0', PORT), DashboardHandler)
    print(f'🦞 Mission Control Dashboard running at http://localhost:{PORT}')
    server.serve_forever()
