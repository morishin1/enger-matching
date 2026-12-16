// Server-side adapter. Only restore fields after the caller's original
// PostgREST credentials and filters have authorised the corresponding row.
type Mail = { id: string; body: string | null; body_html: string | null; body_archive?: string };
async function unpack(origin: string, key: string, digest: string): Promise<Map<string, Mail>> {
  if (!/^[a-f0-9]{64}$/.test(digest) || !key || typeof window !== "undefined") throw Error("archive");
  const url = origin + "/storage/v1/object/authenticated/enger-inbox-cold-v1/" + digest + ".gz";
  const download = () => fetch(url, {
    headers: { apikey: key, Authorization: "Bearer " + key },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12000),
  });
  let res = await download();
  if (res.status >= 500 || res.status === 429) {
    await res.body?.cancel();
    await new Promise(resolve => setTimeout(resolve, 300));
    res = await download();
  }
  if (!res.ok || !res.body) throw Error("read");
  const data = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  const sha = await crypto.subtle.digest("SHA-256", data);
  const checksum = Array.from(new Uint8Array(sha), x => x.toString(16).padStart(2, "0")).join("");
  if (checksum !== digest) throw Error("checksum");
  const rows: Mail[] = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(data));
  return new Map(rows.map(r => [r.id, r]));
}

export function mailFetch(url: string, key: string): typeof fetch {
  const origin = new URL(url).origin;
  return async (input, init) => {
    if (typeof window !== "undefined") throw Error("Server only");
    const u = new URL(input instanceof Request ? input.url : String(input), origin);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const cols = (u.searchParams.get("select") || "*").split(",").map(v=>v.trim());
    const all = cols.includes("*");
    if (method !== "GET" || u.origin !== origin || u.pathname !== "/rest/v1/inbox_emails" ||
        (!all && !cols.includes("body") && !cols.includes("body_html"))) return fetch(input, init);
    if (!all) u.searchParams.set("select", [...new Set([...cols,"id","body_archive"])].join(","));
    const request = input instanceof Request ? new Request(u, input) : u.toString();
    const res = await fetch(request, { ...init, cache: "no-store" });
    if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("json")) return res;
    try {
      const payload = await res.json();
      const rows: Mail[] = Array.isArray(payload) ? payload : payload ? [payload] : [];
      const groups = new Map<string, Mail[]>();
      for (const row of rows) {
        if (!row.body_archive) continue;
        if (!groups.has(row.body_archive)) groups.set(row.body_archive, []);
        groups.get(row.body_archive)!.push(row);
      }
      const jobs = [...groups.entries()];
      const worker = async () => {
        while (jobs.length) {
          const [digest, records] = jobs.pop()!;
          const pack = await unpack(origin, key, digest);
          for (const r of records) {
            const saved = pack.get(r.id);
            if (!saved) throw Error("missing");
            for (const k of ["body","body_html"] as const) {
              if ((all || cols.includes(k)) && r[k] == null) r[k] = saved[k];
            }
          }
        }
      };
      await Promise.all(Array.from({length:Math.min(4, jobs.length)}, worker));
      for (const row of rows) {
        if (!all && !cols.includes("id")) Reflect.deleteProperty(row, "id");
        if (!cols.includes("body_archive")) delete row.body_archive;
      }
      const headers = new Headers(res.headers);
      for (const h of ["content-length","content-encoding","etag"]) headers.delete(h);
      headers.set("cache-control","private, no-store");
      return new Response(JSON.stringify(payload), {status:res.status,headers});
    } catch {
      return Response.json({message:"保管した原文を読み戻せません。再度お試しください。",code:"ARCHIVE_READ"}, {status:503});
    }
  };
}
