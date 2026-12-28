// Reads newly uploaded pictures with Claude and saves the readings on
// production (artifact_transcripts). Runs on a developer's Mac, not on the
// server: each picture is read by a `claude -p` session (Claude Code must be
// installed and signed in), resized first with macOS `sips`.
//
//   node scripts/image-transcripts/run.js [--plans 12,34] [--dry-run] [--work DIR]
//
// Incremental by design: production's artifact_transcripts is the record of
// what has been read, so only pictures without a reading are fetched
// (scripts/listPendingImageTranscripts.js). A new upload identical to a file
// already read (same MD5) reuses that reading instead of being read again.
// Readings are saved plan by plan, so a run that stops (e.g. at a Claude
// usage limit) keeps what it finished; run it again to continue.
//
// Server access comes from scripts/deploy-aliyun.env (ECS_HOST, ECS_USER,
// ECS_SSH_KEY_PATH, ECS_DEPLOY_PATH). Readings replace people's names with
// 某同学 / 某老师 / 某家长 (read-prompt.txt).
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync, execFile } = require("child_process");
const { parseLlmJson } = require("../../app/services/llmJson");

const REPO = path.resolve(__dirname, "../../..");
const VOLUME = "/var/lib/docker/volumes/shinshin_curriculum_backend_upload/_data";
const MODEL = "claude-opus-5-6";
const CONCURRENCY = 4;
const PROMPT = fs.readFileSync(path.join(__dirname, "read-prompt.txt"), "utf8");

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const DRY = args.includes("--dry-run");
const PLANS = (opt("--plans") || "").split(",").map(Number).filter(Boolean);
const WORK = opt("--work") || path.join(os.tmpdir(), "image-transcripts");

const env = Object.fromEntries(
  fs
    .readFileSync(path.join(REPO, "scripts/deploy-aliyun.env"), "utf8")
    .split("\n")
    .map((l) => l.match(/^\s*(?:export\s+)?([A-Z_]+)=["']?(.*?)["']?\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^~(?=\/)/, os.homedir()).replace(/\$HOME|\$\{HOME\}/g, os.homedir())])
);
const sshArgs = ["-i", env.ECS_SSH_KEY_PATH, "-o", "ConnectTimeout=15"];
const host = `${env.ECS_USER}@${env.ECS_HOST}`;
const ssh = (cmd, input) =>
  execFileSync("ssh", [...sshArgs, host, cmd], { input, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" });
const inBackend = (cmd) => `cd ${env.ECS_DEPLOY_PATH} && docker compose exec -T backend sh -c '${cmd}'`;

const md5 = (file) => crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function readPicture(jpg) {
  return new Promise((resolve) => {
    execFile(
      "claude",
      ["-p", "--model", MODEL, "--allowedTools", "Read", "--add-dir", path.dirname(jpg), "--no-session-persistence",
        `${PROMPT}\nImage path: ${jpg}`],
      { maxBuffer: 16 * 1024 * 1024, timeout: 5 * 60 * 1000 },
      (err, stdout) => {
        const m = String(stdout || "").match(/\{[\s\S]*\}/);
        let parsed = null;
        try {
          parsed = m && parseLlmJson(m[0]);
        } catch (e) {}
        resolve(parsed && parsed.kind ? { ok: true, reading: parsed } : { ok: false, output: String(stdout || err || "").slice(0, 200) });
      }
    );
  });
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

function saveOnServer(planId, rows) {
  const file = path.join(WORK, `import-${planId}.json`);
  fs.writeFileSync(file, JSON.stringify(rows));
  if (DRY) return `[dry run] ${rows.length} rows -> ${file}`;
  const remote = `/tmp/image-transcripts-${planId}.json`;
  execFileSync("scp", ["-q", ...sshArgs, file, `${host}:${remote}`]);
  return ssh(
    `cd ${env.ECS_DEPLOY_PATH} && docker compose cp ${remote} backend:${remote} >/dev/null 2>&1 && ` +
      inBackend(`node scripts/importImageTranscripts.js ${remote} 2>&1 | grep -v ^Executing; rm -f ${remote}`) +
      `; rm -f ${remote}`
  ).trim();
}

async function main() {
  fs.mkdirSync(path.join(WORK, "files"), { recursive: true });
  fs.mkdirSync(path.join(WORK, "prep"), { recursive: true });
  const state = JSON.parse(ssh(inBackend(`node scripts/listPendingImageTranscripts.js ${PLANS.join(" ")} 2>/dev/null`)));
  const known = new Set(state.knownHashes);
  const byPlan = new Map();
  for (const p of state.pending) byPlan.set(p.planId, [...(byPlan.get(p.planId) || []), p]);
  log(`${state.pending.length} pictures without a reading in ${byPlan.size} plans (as of ${state.at})`);

  const summary = { at: state.at, plans: [], read: 0, reused: 0, failed: 0 };
  let stop = null;
  for (const [planId, pics] of byPlan) {
    // Fetch only this plan's pending files.
    const rel = pics.map((p) => p.path.replace(/^\/app\/upload\//, ""));
    fs.writeFileSync(path.join(WORK, "files.txt"), rel.join("\n") + "\n");
    execFileSync("rsync", ["-a", "--partial", "--files-from", path.join(WORK, "files.txt"), "-e", `ssh ${sshArgs.join(" ")}`,
      `${host}:${VOLUME}/`, path.join(WORK, "files") + "/"]);

    const rows = [];
    const toRead = new Map(); // hash -> jpg
    const rowsByHash = new Map();
    for (const p of pics) {
      const local = path.join(WORK, "files", p.path.replace(/^\/app\/upload\//, ""));
      if (!fs.existsSync(local)) continue;
      const hash = md5(local);
      if (known.has(hash)) {
        rows.push({ artifactId: p.artifactId, contentHash: hash, reuse: true });
        summary.reused += 1;
        continue;
      }
      const jpg = path.join(WORK, "prep", `${hash}.jpg`);
      if (!fs.existsSync(jpg)) execFileSync("sips", ["-s", "format", "jpeg", "-Z", "2000", local, "--out", jpg], { stdio: "ignore" });
      toRead.set(hash, jpg);
      rowsByHash.set(hash, [...(rowsByHash.get(hash) || []), p.artifactId]);
    }

    const hashes = [...toRead.keys()];
    const results = await pool(hashes, CONCURRENCY, (h) => readPicture(toRead.get(h)));
    let failed = 0;
    hashes.forEach((h, i) => {
      const r = results[i];
      if (!r.ok) {
        failed += 1;
        if (/limit/i.test(r.output)) stop = r.output;
        return;
      }
      known.add(h);
      for (const artifactId of rowsByHash.get(h)) {
        rows.push({ artifactId, contentHash: h, aiModel: MODEL, ...r.reading });
      }
      summary.read += 1;
    });
    summary.failed += failed;
    const saved = rows.length ? saveOnServer(planId, rows) : "nothing to save";
    log(`plan ${planId}: ${pics.length} pending, ${hashes.length} read, ${failed} failed -- ${saved}`);
    summary.plans.push({ planId, pending: pics.length, read: hashes.length - failed, failed });
    if (stop) {
      log(`stopping: ${stop}`);
      break;
    }
  }
  fs.writeFileSync(path.join(WORK, `run-${state.at.replace(/[:.]/g, "-")}.json`), JSON.stringify(summary, null, 1));
  log(`done: ${summary.read} read, ${summary.reused} reused, ${summary.failed} failed${stop ? " (stopped early -- run again later)" : ""}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
