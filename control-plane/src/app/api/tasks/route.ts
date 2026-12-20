import { NextResponse } from "next/server";
import { getTasks } from "@/lib/gateway";
import { pool } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const tasks = await getTasks();
    if (process.env.DATABASE_URL) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const task of tasks) {
          await client.query(
            "INSERT INTO task_snapshots(task_id, owner_id, agent, title, status, progress, progress_note, attempts, updated_at, snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) ON CONFLICT(task_id) DO UPDATE SET status=EXCLUDED.status, progress=EXCLUDED.progress, progress_note=EXCLUDED.progress_note, attempts=EXCLUDED.attempts, updated_at=EXCLUDED.updated_at, snapshot=EXCLUDED.snapshot",
            [task.id, task.owner, task.agent, task.title, task.status, task.progress || 0, task.progress_note || "", task.attempts || 0, task.updated_at, JSON.stringify(task)]
          );
        }
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    }
    return NextResponse.json({ tasks, count: tasks.length, synced_to_postgres: !!process.env.DATABASE_URL }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: String((error as Error).message || error) }, { status: 502 });
  }
}
