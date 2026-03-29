# 🦞 OpenClaw Mission Control Dashboard

A lightweight, self-hosted dashboard for monitoring your [OpenClaw](https://github.com/nicepkg/openclaw) AI agent — sessions, token usage, cron jobs, activity feed, and more.

![Dashboard Preview](https://img.shields.io/badge/status-beta-blue)

## Features

- 📊 **Overview** — Total tokens, messages, sessions, model breakdown with pie chart
- 📈 **Daily Stats** — 7-day token consumption trend (stacked bar chart, per-model)
- 📋 **Activity Feed** — Real-time AI response & tool-use log with expandable details
- 💬 **Sessions** — Session list with token/message stats and model usage
- 📅 **Week Schedule** — Visual weekly calendar with fixed events, cron jobs, and tasks
- ⏰ **Cron Jobs** — View all scheduled cron tasks and next run times
- 🔍 **Global Search** — Search across workspace files and conversation history

## Quick Start

```bash
# Clone
git clone https://github.com/YOUR_USERNAME/openclaw-mission-control.git
cd openclaw-mission-control

# Set auth token (required)
export MC_AUTH_TOKEN="your-secret-token"

# Optional: custom port (default: 18801)
export MC_PORT=18801

# Optional: custom OpenClaw directory (default: ~/.openclaw)
export OPENCLAW_DIR="$HOME/.openclaw"

# Run
node server.js
```

Open `http://localhost:18801/?token=your-secret-token` in your browser.

### Run as systemd service

```bash
cat > /etc/systemd/system/openclaw-dashboard.service << 'EOF'
[Unit]
Description=OpenClaw Mission Control Dashboard
After=network.target

[Service]
Type=simple
WorkingDirectory=/path/to/openclaw-mission-control
ExecStart=/usr/bin/node server.js
Environment=MC_AUTH_TOKEN=your-secret-token
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now openclaw-dashboard
```

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `MC_AUTH_TOKEN` | `changeme` | Auth token for dashboard access |
| `MC_PORT` | `18801` | Server port |
| `OPENCLAW_DIR` | `~/.openclaw` | OpenClaw data directory |

## Schedule

Edit `schedule.json` to add your recurring events and tasks:

```json
{
  "recurring": [
    {
      "day": 1,
      "hour": 9,
      "duration": 30,
      "title": "Weekly standup",
      "type": "fixed",
      "color": "#ef4444",
      "role": "user"
    }
  ],
  "tasks": [
    {
      "date": "2026-03-01",
      "hour": 14,
      "duration": 60,
      "title": "Project review",
      "type": "task",
      "status": "in-progress",
      "role": "both"
    }
  ]
}
```

### Schedule fields

- `day`: 1=Monday ... 7=Sunday (for recurring)
- `hour`: Start hour (24h format, UTC+8)
- `duration`: Duration in minutes
- `type`: `fixed` | `cron` | `task`
- `role`: `user` | `ai` | `both` (controls left border color)
- `status`: `done` | `in-progress` (for tasks)

## Tech Stack

- **Backend**: Node.js (zero dependencies) or Python 3 (zero dependencies)
- **Frontend**: Single HTML file, vanilla JS, CSS variables, no build step
- **Auth**: Token-based (query param or Bearer header)

## Python Alternative

```bash
export MC_AUTH_TOKEN="your-secret-token"
python3 server.py
```

## License

MIT
