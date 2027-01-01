import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { apply } from "../../../dsh-plugin/index.mjs";
import { linkTarget } from "../../../dsh-plugin/links.mjs";

test("the DSH bundle shares only current origins and does not replay ambiguous opens", {
  skip: !["darwin","linux"].includes(process.platform), timeout: 10000,
}, async t => {
  const profile = await mkdtemp("/tmp/mg-dsh-");
  t.after(() => rm(profile,{recursive:true,force:true}));
  process.env.HOME = process.env.XDG_DATA_HOME = profile;
  const root = process.platform === "darwin" ? join(profile,"Library","Application Support") : profile;
  const dir = join(root, "app.aiyou178.miaogit");
  const path = join(dir,"dsh-v1.sock");
  await mkdir(dir,{recursive:true,mode:0o700});
  let provider;
  apply({provide(name,value){ assert.equal(name,"miaogitDesktop"); provider=value; }});
  let changed = 0;
  const bridge = provider.createHandoff(() => changed++);
  t.after(() => bridge.close());
  assert.equal(await bridge.connect(),false);
  const generation = randomUUID();
  const origin = "https://git.example.test";
  const accepted = origin+"/project/-/merge_requests/1#L5";
  const calls = [];
  let peer;
  const server = createServer(socket => {
    peer = socket;
    const update = JSON.stringify({type:"sites",version:1,generation,origins:[origin]})+"\n";
    socket.write(update.slice(0,10));
    socket.write(update.slice(10));
    createInterface({input:socket}).on("line", line => {
      const req = JSON.parse(line);
      calls.push(req);
      if (req.url?.endsWith("/lost")) return socket.destroy();
      socket.write(JSON.stringify({type:"result",id:req.id,opened:true})+"\n");
    });
  });
  server.listen(path);
  await once(server, "listening");
  t.after(() => { peer?.destroy(); server.close(); });
  await chmod(path,0o660);
  assert.equal(await bridge.connect(),false);
  await chmod(path,0o600);
  assert.deepEqual(await Promise.all([bridge.connect(),bridge.connect()]),[true,true]);
  assert.deepEqual(bridge.sites(),{generation,origins:[origin]});
  bridge.sites().origins.length = 0;
  assert.equal(await bridge.open("stale",accepted),false);
  for (const url of [origin+".other/a","http://git.example.test/",origin+":8080/x",origin+"/login",origin+"/?code=123"]) {
    assert.equal(await bridge.open(generation,url),false);
  }
  assert.equal(await bridge.focus(),true);
  assert.equal(await bridge.open(generation,accepted),true);
  assert.equal(await bridge.open(generation,"HTTPS://GIT.EXAMPLE.TEST:443/team/repo/-/merge_requests/1"),true);
  await assert.rejects(bridge.open(generation,origin+"/lost"),/MIAOGIT_OUTCOME_UNKNOWN/);
  assert.equal(bridge.sites(),undefined);
  assert.equal(changed,2);
  assert.deepEqual(calls.map(c => [c.type,c.url]),[["focus",undefined],["open",accepted],["open",origin+"/team/repo/-/merge_requests/1"],["open",origin+"/lost"]]);
  bridge.close();
  assert.equal(await bridge.connect(),false);
});

test("normal links survive; login, credentials and application schemes stay out", () => {
  assert.equal(linkTarget("HTTPS://Code.TEST:443/a?diff_id=2#L1").href,"https://code.test/a?diff_id=2#L1");
  assert.equal(linkTarget("https://code.test/issues?search=hello world").href,"https://code.test/issues?search=hello%20world");
  assert.equal(linkTarget("https://code.test/login/../repo").href,"https://code.test/repo");
  assert.equal(linkTarget("https://code.test/src/app.ts").href,"https://code.test/src/app.ts");
  assert.equal(linkTarget("http://g/repo").href,"http://g/repo");
  for (const link of ["miaogit://oauth","javascript:alert(1)","file:///test","https://x:y@code.test/",
    "https://code.test/oauth2/authorize","https://code.test/users/%73ign_in","https://code.test/#return?code=s",
    "https://code.test/a%5Clogin","https://code.test\\login","https://code.test/saml/callback",
    "https://code.test/?API_KEY=1","https://code.test/#a?SAMLResponse=x",
    "https://code.test/repo/../login","https://code.test/./login","https://code.test/src/app.ts/login",
    "https://code.test/a?code ","https://tauri.localhost:8080/","https://tauri%2elocalhost/","https://ipc.localhost./",
    "https://code.test/?private_token=key","https://asset.localhost/file","https://code.test/"+ "a".repeat(4096)]) {
    assert.equal(linkTarget(link),undefined);
  }
});

test("handoff validates strict UUIDs, isolates callback errors, and handles burst/UTF-8/oversized frames", {
  skip: !["darwin","linux"].includes(process.platform), timeout: 10000,
}, async t => {
  const profile = await mkdtemp("/tmp/mg-dsh-edge-");
  t.after(() => rm(profile,{recursive:true,force:true}));
  process.env.HOME = process.env.XDG_DATA_HOME = profile;
  const root = process.platform === "darwin" ? join(profile,"Library","Application Support") : profile;
  const dir = join(root, "app.aiyou178.miaogit");
  const sock = join(dir,"dsh-v1.sock");
  await mkdir(dir,{recursive:true,mode:0o700});
  let provider;
  apply({provide(name,value){ if (name === "miaogitDesktop") provider = value; }});

  let mode = "bad-uuid";
  const peers = [];
  const server = createServer(socket => {
    peers.push(socket);
    if (mode === "bad-uuid") {
      socket.write(JSON.stringify({type:"sites",version:1,generation:"a".repeat(36),origins:["https://git.example.test"]})+"\n");
      return;
    }
    if (mode === "oversized") {
      socket.write("x".repeat(21_000));
      return;
    }
    const g1 = randomUUID();
    const g2 = randomUUID();
    const frame1 = Buffer.from(JSON.stringify({type:"sites",version:1,generation:g1,origins:["https://git.example.test"]})+"\n","utf8");
    const frame2 = Buffer.from(JSON.stringify({type:"sites",version:1,generation:g2,origins:["https://git.example.test","https://xn--fiqs8s.example.test"]})+"\n","utf8");
    if (mode === "close-on-changed") {
      socket.write(frame1);
      return;
    }
    const combined = Buffer.concat([frame1, frame2]);
    socket.write(combined.subarray(0, 17));
    socket.write(combined.subarray(17));
  });
  server.listen(sock);
  await once(server, "listening");
  await chmod(sock, 0o600);
  t.after(() => { for (const p of peers) p.destroy(); server.close(); });

  const badUuid = provider.createHandoff(() => {});
  t.after(() => badUuid.close());
  assert.equal(await badUuid.connect(), false);

  mode = "oversized";
  const huge = provider.createHandoff(() => {});
  t.after(() => huge.close());
  assert.equal(await huge.connect(), false);

  mode = "close-on-changed";
  const closing = provider.createHandoff(() => { closing.close(); });
  t.after(() => closing.close());
  assert.equal(await closing.connect(), false);
  assert.equal(closing.sites(), undefined);

  mode = "burst";
  let calls = 0;
  const resilient = provider.createHandoff(() => {
    calls++;
    if (calls === 1) throw new Error("consumer listener failed");
  });
  t.after(() => resilient.close());
  assert.equal(await resilient.connect(), true);
  assert.equal(calls, 2);
  assert.deepEqual(resilient.sites()?.origins, ["https://git.example.test","https://xn--fiqs8s.example.test"]);
});

function syntheticBinary(target) {
  const buf = Buffer.alloc(64);
  if (target.startsWith("macos-")) {
    buf.writeUInt32LE(0xfeedfacf, 0);
    buf.writeUInt32LE(target === "macos-arm64" ? 0x0100000c : 0x01000007, 4);
    return buf;
  }
  buf[0] = 0x7f; buf[1] = 0x45; buf[2] = 0x4c; buf[3] = 0x46;
  buf[4] = 2; buf[5] = 1;
  buf.writeUInt16LE(target === "linux-arm64" ? 183 : 62, 18);
  return buf;
}

test("package-dsh validates dsh-vX.Y.Z tags, native binary architectures, and release finalization", async t => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const version = pkg.version;
  const tag = `dsh-v${version}`;

  const checked = JSON.parse(execFileSync(process.execPath, [
    "scripts/package-dsh.mjs", "--check-tag", tag,
  ], { encoding: "utf8" }));
  assert.deepEqual(checked, { tag, version, prerelease: version.includes("-") });

  for (const bad of ["v" + version, "dsh-v99.99.99", "dsh-v0.1", `dsh-v${version}+build`]) {
    assert.throws(() => execFileSync(process.execPath, [
      "scripts/package-dsh.mjs", "--check-tag", bad,
    ], { stdio: "pipe" }));
  }

  const work = await mkdtemp("/tmp/mg-dsh-pack-");
  t.after(() => rm(work, { recursive: true, force: true }));
  const out = join(work, "out");

  const wrongBin = join(work, "wrong-bin");
  await writeFile(wrongBin, syntheticBinary("linux-x64"));
  assert.throws(() => execFileSync(process.execPath, [
    "scripts/package-dsh.mjs", "--native-only", "--tag", tag,
    "--target", "macos-arm64", "--native", wrongBin, "--out", out,
  ], { stdio: "pipe" }));

  execFileSync(process.execPath, ["scripts/package-dsh.mjs", "--tag", tag, "--out", out], {
    encoding: "utf8",
  });
  for (const target of ["macos-arm64", "macos-x64", "linux-arm64", "linux-x64"]) {
    const bin = join(work, `miaogit-${target}`);
    await writeFile(bin, syntheticBinary(target));
    await chmod(bin, 0o644);
    execFileSync(process.execPath, [
      "scripts/package-dsh.mjs", "--native-only", "--tag", tag,
      "--target", target, "--native", bin, "--out", out,
    ], { encoding: "utf8" });
    const archive = join(out, `miaogit-dsh-${version}-${target}.tar.gz`);
    const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).trim().split("\n");
    assert.equal(entries.includes("icon.icns"), target.startsWith("macos-"));
    const modeLine = execFileSync("tar", ["-tvzf", archive, "miaogit"], { encoding: "utf8" });
    assert.match(modeLine, /^-rwxr-xr-x/);
  }

  const manifest = JSON.parse(execFileSync(process.execPath, [
    "scripts/package-dsh.mjs", "--finalize", out, "--tag", tag,
  ], { encoding: "utf8" }));
  assert.equal(manifest.version, version);
  assert.equal(manifest.tag, tag);
  assert.equal(manifest.npm.filename, `aiyou178-dsh-miaogit-${version}.tgz`);
  const sums = await readFile(join(out, "SHA256SUMS.txt"), "utf8");
  for (const [target, digest] of Object.entries(manifest.targets)) {
    const filename = `miaogit-dsh-${version}-${target}.tar.gz`;
    const actual = createHash("sha256").update(await readFile(join(out, filename))).digest("hex");
    assert.equal(digest, actual);
    assert.ok(sums.includes(`${actual}  ${filename}\n`));
  }
  const npmActual = createHash("sha256").update(await readFile(join(out, manifest.npm.filename))).digest("hex");
  assert.equal(manifest.npm.sha256, npmActual);
  assert.ok(sums.includes(`${npmActual}  ${manifest.npm.filename}\n`));
});
