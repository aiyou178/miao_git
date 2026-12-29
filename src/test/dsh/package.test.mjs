import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, chmod, mkdir } from "node:fs/promises";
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
  await assert.rejects(bridge.open(generation,origin+"/lost"),/MIAOGIT_OUTCOME_UNKNOWN/);
  assert.equal(bridge.sites(),undefined);
  assert.equal(changed,2);
  assert.deepEqual(calls.map(c => [c.type,c.url]),[["focus",undefined],["open",accepted],["open",origin+"/lost"]]);
  bridge.close();
  assert.equal(await bridge.connect(),false);
});

test("normal links survive; login, credentials and application schemes stay out", () => {
  assert.equal(linkTarget("HTTPS://Code.TEST:443/a?diff_id=2#L1").href,"https://code.test/a?diff_id=2#L1");
  for (const link of ["miaogit://oauth","javascript:alert(1)","file:///test","https://x:y@code.test/",
    "https://code.test/oauth2/authorize","https://code.test/users/%73ign_in","https://code.test/#return?code=s",
    "https://code.test/?private_token=key","https://asset.localhost/file","https://code.test/"+ "a".repeat(4096)]) {
    assert.equal(linkTarget(link),undefined);
  }
});
