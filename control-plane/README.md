# Mills Control Plane

A separate, private Next.js dashboard for read-only task monitoring. It reads tasks from the authenticated Mills companion gateway and optionally mirrors task snapshots into PostgreSQL.

## Deploy

Deploy the `control-plane/` directory as the Vercel project root. Configure these environment variables in the deployment:

- `DASHBOARD_USERNAME` and `DASHBOARD_PASSWORD`: HTTP Basic Auth credentials. Use a unique long password.
- `MILLS_COMPANION_URL`: private HTTPS URL for the companion gateway.
- `MILLS_COMPANION_TOKEN`: the same gateway bearer token configured on Mills.
- `DATABASE_URL`: PostgreSQL connection string.

Run `db/schema.sql` once against the PostgreSQL database. The dashboard's task endpoint mirrors the latest gateway task snapshots into `task_snapshots`. It does not replace the gateway's task journal.

The gateway defaults to loopback-only. For a separately hosted dashboard, put the gateway behind a private VPN or authenticated TLS reverse proxy and use that private HTTPS URL. Do not expose the raw gateway port publicly.

## Routes

- `/`: read-only task dashboard.
- `/api/tasks`: fetch and mirror recent task snapshots.
- `/api/health`: dashboard, gateway configuration and PostgreSQL health.

All routes are protected by HTTP Basic Auth middleware. No task execution controls are exposed in this first dashboard build.
