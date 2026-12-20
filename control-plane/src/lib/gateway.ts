export type MillsTask = {
  id: string; owner: string; agent: string; title: string; status: string;
  created_at: string; updated_at: string; progress: number; progress_note: string;
  attempts: number; checkpoints: Array<{id:string;label:string;at:string}>;
};
export async function getTasks(): Promise<MillsTask[]> {
  const base = process.env.MILLS_COMPANION_URL;
  const token = process.env.MILLS_COMPANION_TOKEN;
  if (!base || !token) throw new Error("MILLS_COMPANION_URL and MILLS_COMPANION_TOKEN are required");
  const response = await fetch(base.replace(/\/$/, "") + "/v1/tasks?limit=100", {
    headers: { authorization: "Bearer " + token, "cache-control": "no-store" },
    cache: "no-store"
  });
  if (!response.ok) throw new Error("Mills gateway returned HTTP " + response.status);
  const body = await response.json();
  return Array.isArray(body.tasks) ? body.tasks : [];
}
