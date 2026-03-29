#!/usr/bin/env node
/**
 * OpenClaw Mission Control Dashboard - Node.js Server
 * Zero dependencies. Token auth via MC_AUTH_TOKEN env var.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const { readFileSync, readdirSync, statSync, existsSync, writeFileSync } = fs;
const { join, relative, basename } = path;

const PORT = parseInt(process.env.MC_PORT || '18801', 10);
const AUTH_TOKEN = process.env.MC_AUTH_TOKEN || 'changeme';
const OPENCLAW_DIR = process.env.OPENCLAW_DIR || join(process.env.HOME || '/root', '.openclaw');
const WORKSPACE_DIR = join(OPENCLAW_DIR, 'workspace');
const SESSIONS_DIR = join(OPENCLAW_DIR, 'agents/main/sessions');
const CRON_FILE = join(OPENCLAW_DIR, 'cron/jobs.json');
const SCHEDULE_FILE = join(__dirname, 'schedule.json');
const DASHBOARD_DIR = __dirname;

function checkAuth(query) {
  return query.token === AUTH_TOKEN;
}

function sendJSON(res, data) {
  const body = JSON.stringify(data);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  });
  res.end(body);
}

function sendHTML(res, filePath) {
  try {
    const content = readFileSync(filePath);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': content.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  }
}

function sendError(res, code, msg) {
  const body = JSON.stringify({ error: msg });
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function getSessionFiles() {
  try {
    return readdirSync(SESSIONS_DIR)
      .filter(f => f.endsWith('.jsonl'))
      .map(f => join(SESSIONS_DIR, f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch { return []; }
}

function parseJsonlLines(filePath) {
  const lines = [];
  try {
    const content = readFileSync(filePath, 'utf-8');
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      try { lines.push(JSON.parse(line)); } catch {}
    }
  } catch {}
  return lines;
}

function toUTC8DateStr(d) {
  const utc8 = new Date(d.getTime() + 8 * 3600000);
  const y = utc8.getUTCFullYear();
  const m = String(utc8.getUTCMonth() + 1).padStart(2, '0');
  const day = String(utc8.getUTCDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}

function getStats() {
  let totalTokens = 0, totalMessages = 0, totalInput = 0, totalOutput = 0;
  const modelStats = {};

  for (const sf of getSessionFiles()) {
    for (const obj of parseJsonlLines(sf)) {
      if (obj.type === 'message') {
        const msg = obj.message || {};
        if (msg.role === 'assistant') {
          totalMessages++;
          const usage = msg.usage || {};
          const tokens = usage.totalTokens || 0;
          const input = usage.input || 0;
          const output = usage.output || 0;
          totalTokens += tokens;
          totalInput += input;
          totalOutput += output;
          const model = msg.model || 'unknown';
          if (!modelStats[model]) {
            modelStats[model] = { count: 0, totalTokens: 0, input: 0, output: 0, cost: 0 };
          }
          modelStats[model].count++;
          modelStats[model].totalTokens += tokens;
          modelStats[model].input += input;
          modelStats[model].output += output;
          modelStats[model].cost += ((usage.cost || {}).total || 0);
        }
      }
    }
  }

  let workspaceFiles = 0;
  function countFiles(dir) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) countFiles(full);
        else workspaceFiles++;
      }
    } catch {}
  }
  countFiles(WORKSPACE_DIR);

  let cronJobs = 0;
  try {
    const data = JSON.parse(readFileSync(CRON_FILE, 'utf-8'));
    cronJobs = (data.jobs || []).length;
  } catch {}

  return {
    totalTokens, totalMessages, totalInput, totalOutput,
    modelStats, workspaceFiles, cronJobs,
    sessions: getSessionFiles().length,
  };
}

function getDailyStats(days) {
  days = days || 7;
  const now = new Date();
  const recentDates = new Set();
  for (let i = 0; i < days; i++) {
    const d = new Date(now.getTime() - i * 86400000);
    recentDates.add(toUTC8DateStr(d));
  }

  const daily = {};
  const allModels = new Set();

  for (const sf of getSessionFiles()) {
    for (const obj of parseJsonlLines(sf)) {
      if (obj.type !== 'message') continue;
      const msg = obj.message || {};
      if (msg.role !== 'assistant') continue;
      const ts = obj.timestamp;
      if (!ts) continue;
      let d;
      try { d = new Date(ts); if (isNaN(d.getTime())) continue; } catch { continue; }
      const dayStr = toUTC8DateStr(d);
      if (!recentDates.has(dayStr)) continue;

      const model = msg.model || 'unknown';
      allModels.add(model);
      const usage = msg.usage || {};
      if (!daily[dayStr]) daily[dayStr] = {};
      if (!daily[dayStr][model]) daily[dayStr][model] = { tokens: 0, input: 0, output: 0, count: 0 };
      daily[dayStr][model].tokens += (usage.totalTokens || 0);
      daily[dayStr][model].input += (usage.input || 0);
      daily[dayStr][model].output += (usage.output || 0);
      daily[dayStr][model].count++;
    }
  }

  const dates = Array.from(recentDates).sort();
  const result = dates.map(date => ({ date, models: daily[date] || {} }));
  return { days: result, models: Array.from(allModels).sort() };
}

function getSessions() {
  const sessions = [];
  for (const sf of getSessionFiles()) {
    const key = basename(sf).replace('.jsonl', '');
    let messageCount = 0, assistantCount = 0, totalTokens = 0, totalInput = 0, totalOutput = 0;
    let firstTs = '', lastTs = '';
    const modelsUsed = {};

    for (const obj of parseJsonlLines(sf)) {
      if (obj.type === 'message') {
        const msg = obj.message || {};
        messageCount++;
        const ts = obj.timestamp || '';
        if (!firstTs || ts < firstTs) firstTs = ts;
        if (!lastTs || ts > lastTs) lastTs = ts;
        if (msg.role === 'assistant') {
          assistantCount++;
          const usage = msg.usage || {};
          totalTokens += (usage.totalTokens || 0);
          totalInput += (usage.input || 0);
          totalOutput += (usage.output || 0);
          const model = msg.model || 'unknown';
          modelsUsed[model] = (modelsUsed[model] || 0) + 1;
        }
      }
    }

    const stat = statSync(sf);
    sessions.push({
      key, messageCount, assistantCount, totalTokens, totalInput, totalOutput,
      modelsUsed, firstActivity: firstTs, lastActivity: lastTs, fileSize: stat.size,
    });
  }
  sessions.sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  return sessions;
}

function getActivity(limit) {
  limit = limit || 100;
  const activities = [];
  for (const sf of getSessionFiles()) {
    for (const obj of parseJsonlLines(sf)) {
      if (obj.type === 'message') {
        const msg = obj.message || {};
        if (msg.role !== 'assistant') continue;
        const parts = msg.content || [];
        const textParts = [], fullTextParts = [], toolCalls = [];
        for (const p of parts) {
          if (p.type === 'text' && (p.text || '').trim()) {
            textParts.push(p.text.slice(0, 200));
            fullTextParts.push(p.text.slice(0, 2000));
          } else if (p.type === 'toolCall') {
            toolCalls.push({ name: p.name || '', arguments: String(p.arguments || '').slice(0, 200) });
          }
        }
        const usage = msg.usage || {};
        activities.push({
          timestamp: obj.timestamp || '',
          type: toolCalls.length ? 'tool_use' : 'response',
          model: msg.model || '',
          provider: msg.provider || '',
          text: textParts.join(' ').slice(0, 300),
          fullText: fullTextParts.join('\n').slice(0, 2000),
          tools: toolCalls,
          tokens: usage.totalTokens || 0,
          inputTokens: usage.input || 0,
          outputTokens: usage.output || 0,
          cost: (usage.cost || {}).total || 0,
          session: basename(sf).replace('.jsonl', '').slice(0, 8),
        });
      }
    }
  }
  activities.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
  return activities.slice(0, limit);
}

function getCronJobs() {
  try {
    const data = JSON.parse(readFileSync(CRON_FILE, 'utf-8'));
    return (data.jobs || []).map(job => {
      const nextMs = (job.state || {}).nextRunAtMs || 0;
      return {
        id: job.id, name: job.name || '', enabled: job.enabled || false,
        schedule: job.schedule || {}, payload: job.payload || {},
        delivery: job.delivery || {},
        nextRun: nextMs ? new Date(nextMs).toISOString() : '',
        nextRunMs: nextMs,
        createdAt: job.createdAtMs ? new Date(job.createdAtMs).toISOString() : '',
      };
    });
  } catch { return []; }
}

function getSchedule() {
  try { return JSON.parse(readFileSync(SCHEDULE_FILE, 'utf-8')); }
  catch { return { recurring: [], tasks: [] }; }
}

function saveSchedule(data) {
  writeFileSync(SCHEDULE_FILE, JSON.stringify(data, null, 2), 'utf-8');
}

function searchWorkspace(query) {
  const results = [];
  const ql = query.toLowerCase();
  function walkDir(dir) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { walkDir(full); continue; }
        if (!entry.name.endsWith('.md') && !entry.name.endsWith('.json')) continue;
        try {
          const content = readFileSync(full, 'utf-8');
          if (!content.toLowerCase().includes(ql)) continue;
          const matches = [];
          content.split('\n').forEach((line, i) => {
            if (line.toLowerCase().includes(ql))
              matches.push({ line: i + 1, text: line.trim().slice(0, 200) });
          });
          results.push({ file: relative(WORKSPACE_DIR, full), matches: matches.slice(0, 5), matchCount: matches.length });
        } catch {}
      }
    } catch {}
  }
  walkDir(WORKSPACE_DIR);

  for (const sf of getSessionFiles()) {
    for (const obj of parseJsonlLines(sf)) {
      if (obj.type === 'message') {
        const msg = obj.message || {};
        for (const part of (msg.content || [])) {
          const text = part.text || '';
          if (text.toLowerCase().includes(ql)) {
            const idx = text.toLowerCase().indexOf(ql);
            const start = Math.max(0, idx - 50);
            const end = Math.min(text.length, idx + query.length + 50);
            results.push({
              file: '[session] ' + basename(sf).slice(0, 8),
              matches: [{ line: 0, text: '...' + text.slice(start, end) + '...' }],
              matchCount: 1, timestamp: obj.timestamp || '', role: msg.role || '',
            });
          }
        }
      }
    }
  }
  return results.slice(0, 50);
}

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname;
  const query = parsed.query || {};

  if (req.method === 'OPTIONS') {
    res.writeHead(200, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Content-Length': '0',
    });
    return res.end();
  }

  if (pathname.startsWith('/api/')) {
    if (!checkAuth(query)) return sendError(res, 401, 'unauthorized');
    try {
      if (req.method === 'POST' && pathname === '/api/schedule') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
          try { saveSchedule(JSON.parse(body)); sendJSON(res, { ok: true }); }
          catch (e) { sendError(res, 400, 'invalid json: ' + e.message); }
        });
        return;
      }
      if (pathname === '/api/stats') return sendJSON(res, getStats());
      if (pathname === '/api/stats/daily') return sendJSON(res, getDailyStats(parseInt(query.days) || 7));
      if (pathname === '/api/sessions') return sendJSON(res, getSessions());
      if (pathname === '/api/activity') return sendJSON(res, getActivity(parseInt(query.limit) || 100));
      if (pathname === '/api/calendar') return sendJSON(res, getCronJobs());
      if (pathname === '/api/schedule') return sendJSON(res, getSchedule());
      if (pathname === '/api/search') return sendJSON(res, query.q ? searchWorkspace(query.q) : []);
      if (pathname === '/api/runs') return sendJSON(res, []);
      return sendError(res, 404, 'not found');
    } catch (e) {
      console.error('API error:', e);
      return sendError(res, 500, 'internal error');
    }
  }

  sendHTML(res, join(DASHBOARD_DIR, 'index.html'));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🦞 Mission Control Dashboard running at http://localhost:${PORT}`);
});
