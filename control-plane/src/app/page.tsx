import { getTasks } from "@/lib/gateway";
export const dynamic = "force-dynamic";
export default async function Home() {
  let tasks: Awaited<ReturnType<typeof getTasks>> = [];
  let error = "";
  try { tasks = await getTasks(); } catch (e) { error = String((e as Error).message || e); }
  const count = (status: string) => tasks.filter(t => t.status === status).length;
  return <main>
    <p className="muted">UNKNOWN TECH · PRIVATE OPERATIONS</p>
    <h1>Mills Control Plane</h1>
    <p className="muted">Task journal · Telegram runtime · companion workers</p>
    {error && <section className="panel error"><strong>Gateway unavailable</strong><p>{error}</p><p className="muted">Check the private gateway URL and token in the deployment environment.</p></section>}
    <section className="grid">
      <div className="stat"><span className="muted">Total tasks</span><strong>{tasks.length}</strong></div>
      <div className="stat"><span className="muted">Running</span><strong>{count("running")}</strong></div>
      <div className="stat"><span className="muted">Awaiting approval</span><strong>{count("waiting_approval")}</strong></div>
      <div className="stat"><span className="muted">Failed</span><strong>{count("failed")}</strong></div>
    </section>
    <section className="panel">
      <h2>Recent tasks</h2>
      {tasks.length === 0 ? <p className="muted">No tasks returned. Start a Telegram task or connect a companion worker.</p> :
      <table><thead><tr><th>Task</th><th>Agent</th><th>Status</th><th>Progress</th><th>Updated</th></tr></thead>
      <tbody>{tasks.map(task => <tr key={task.id}><td><strong>{task.title}</strong><br/><small className="muted">{task.id}</small></td><td>{task.agent}</td><td><span className="pill">{task.status}</span></td><td>{task.progress || 0}%<br/><small className="muted">{task.progress_note}</small></td><td>{new Date(task.updated_at).toLocaleString()}</td></tr>)}</tbody></table>}
    </section>
    <p className="muted">Protected by HTTP Basic Auth. Task actions remain on the Telegram controller; this dashboard is read-only.</p>
  </main>;
}
