import { NextResponse } from "next/server";
import { pool } from "@/lib/db";
export const dynamic = "force-dynamic";
export async function GET() {
  const status: Record<string, string> = { app: "ok", gateway: process.env.MILLS_COMPANION_URL ? "configured" : "missing", postgres: "missing" };
  if (process.env.DATABASE_URL) {
    try { await pool.query("SELECT 1"); status.postgres = "ok"; }
    catch { status.postgres = "error"; }
  }
  const ok = status.app === "ok" && status.gateway === "configured" && status.postgres === "ok";
  return NextResponse.json({ ok, status }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
