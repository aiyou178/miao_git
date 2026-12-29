// Run inside dbus-run-session and Xvfb: no user's browser, keyring or session bus.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createHandoff } from "../../../dsh-plugin/index.mjs";

assert.equal(process.platform, "linux");
assert.ok(process.env.DBUS_SESSION_BUS_ADDRESS && process.env.DISPLAY);
const binary = resolve(process.argv[2]);
const pkg = JSON.parse(await readFile(new URL("../../../dsh-plugin/package.json", import.meta.url)));
assert.equal(execFileSync(binary, ["--version"], {encoding:"utf8"}).trim(), `MiaoGit ${pkg.version} dsh/1`);
const home = await mkdtemp("/tmp/miaogit-ci-");
process.env.HOME = home;
process.env.XDG_DATA_HOME = join(home, "data");
const requests = [];
const server = createServer((req, res) => {
  requests.push(req.url);
  res.writeHead(200, {"content-type": "text/html; charset=utf-8", "cache-control": "no-store"});
  res.end("<title>Test repository</title><p>Issue</p>");
});
const bridge = createHandoff(() => {});
let app;
async function until(probe, label) {
  for (let round = 0; round < 150; round++) {
    assert.equal(app.exitCode, null, "MiaoGit exited");
    if (await probe()) return;
    await delay(100);
  }
  assert.fail("Not ready: " + label);
}
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const site = "http://127.0.0.1:" + server.address().port;
  const root = join(process.env.XDG_DATA_HOME, "app.aiyou178.miaogit");
  await mkdir(root, {recursive:true, mode:0o700});
  const db = new DatabaseSync(join(root, "miaogit.sqlite"));
  try {
    db.exec(await readFile("src-tauri/src/schema.sql", "utf8"));
    db.exec("PRAGMA user_version=1");
    db.prepare("INSERT INTO gitlab_connections(id,display_name,base_url,api_base_url,normalized_origin) VALUES(?,?,?,?,?)")
      .run(randomUUID(), "Local GitLab", site, site+"/api/v4", site);
  } finally { db.close(); }
  app = spawn(binary, [], {
    env: { ...process.env, XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache") },
    stdio: "inherit",
  });
  await once(app, "spawn");
  await until(() => bridge.connect(), "socket");
  await until(() => bridge.sites()?.origins.includes(site), "local site");
  assert.deepEqual(bridge.sites().origins, [site]);
  assert.equal(await bridge.focus(), true);
  const { generation } = bridge.sites();
  const path = "/group/repository/-/issues/17";
  assert.equal(await bridge.open(generation, site + "/users/sign_in"), false);
  assert.equal(await bridge.open(generation, site + path), true);
  await until(() => requests.includes(path), "issue in website view");
  assert.equal(await bridge.open(generation, site + path), true);
  assert.equal(requests.filter(url => url === path).length, 1);
  assert.ok(!requests.includes("/users/sign_in"));
  console.log("DSH: focus, site handoff, website GET, tab reuse and login exclusion passed");
} finally {
  bridge.close();
  server.closeAllConnections();
  server.close();
  if (app?.pid && app.exitCode === null && app.signalCode === null) {
    const closed = once(app, "exit");
    app.kill();
    await closed;
  }
  await rm(home, { recursive: true, force: true, maxRetries: 4 });
}
