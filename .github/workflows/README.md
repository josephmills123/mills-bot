The `mills-session.yml` workflow runs the bot on a temporary GitHub-hosted runner. The Cloudflare Worker remains online separately and queues MCP tasks until the runner polls them.
