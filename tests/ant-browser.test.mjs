import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

test('Ant integration scopes profiles, protects credentials and deduplicates asynchronous startup', async () => {
  const root=await mkdtemp(join(tmpdir(),'swm-ant-api-'));
  const antData=join(root,'ant-data');
  const antProfile=join(antData,'profile-A');
  await mkdir(antData);
  await writeFile(join(root,'fake-ant.exe'), '');
  const antDb=new DatabaseSync(join(antData,'app.db'));
  antDb.exec(`
    CREATE TABLE browser_extensions (
      extension_id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '', manifest_json TEXT NOT NULL DEFAULT '{}',
      source_url TEXT NOT NULL DEFAULT '', install_dir TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, installed_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '', install_mode TEXT NOT NULL DEFAULT 'persistent',
      package_path TEXT NOT NULL DEFAULT '', package_hash TEXT NOT NULL DEFAULT '',
      default_install INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE browser_profile_extensions (
      profile_id TEXT NOT NULL, extension_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '', PRIMARY KEY (profile_id, extension_id)
    );
    CREATE TABLE browser_profile_extension_settings (
      profile_id TEXT PRIMARY KEY, configured INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT ''
    );
  `);
  antDb.close();
  let child, launches=0, launchBody, receivedKey, stopCalls=0;
  let finishLaunch;
  const launchGate=new Promise(resolveGate=>{finishLaunch=resolveGate;});
  const ant=createServer(async(req,res)=>{
    receivedKey=req.headers['x-ant-api-key'];
    res.setHeader('content-type','application/json');
    const send=value=>res.end(JSON.stringify(value));
    if (req.url==='/api/profiles') return send({ok:true,items:[
      {profileId:'profile-A',profileName:'\tExisting account',running:false,userDataDir:antProfile,proxyConfig:'SECRET-PROXY'},
      {profileId:'profile-B',profileName:'Other account',running:true},
    ]});
    if (req.url==='/api/health') return send({ok:true});
    if (req.url==='/api/profiles/profile-A/status') return send({ok:true,profileId:'profile-A',running:false});
    if (req.url==='/api/profiles/profile-B/status') return send({ok:true,profileId:'profile-B',running:true});
    if (req.method==='POST' && req.url==='/api/profiles/profile-B/stop') {
      stopCalls++;
      return send({ok:true,running:false});
    }
    if (req.url==='/api/runtime/session') {
      launches++;
      let text='';for await (const chunk of req) text+=chunk;
      launchBody=JSON.parse(text);
      await launchGate;
      res.statusCode=500;return send({ok:false,error:'SECRET-PROXY upstream error'});
    }
    res.statusCode=404;send({ok:false});
  });
  const probe=createServer();
  try {
    await new Promise(r=>ant.listen(0,'127.0.0.1',r));
    await new Promise(r=>probe.listen(0,'127.0.0.1',r));
    const port=probe.address().port;await new Promise(r=>probe.close(r));
    const origin=`http://127.0.0.1:${port}`, token='ant-integration-admin-'.repeat(3);
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('SWM_')));
    Object.assign(env,{SWM_BIND:`127.0.0.1:${port}`,SWM_PUBLIC_ORIGIN:origin,SWM_ADMIN_TOKEN:token,
      SWM_DATA_FILE:join(root,'data.json'),SWM_BROWSER_DATA_DIR:join(root,'browsers')});
    child=spawn(process.env.SWM_TEST_SERVER || resolve('target/debug/share-my-window'+(process.platform==='win32'?'.exe':'')),[],{env,stdio:'ignore',windowsHide:true});
    const request=async(path,body,method=body?'POST':'GET',auth=true)=>{
      const res=await fetch(origin+path,{method,headers:{'content-type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});
      return {status:res.status,body:await res.json().catch(()=>null)};
    };
    for (let i=0;i<150;i++) {
      try { if ((await request('/health')).status===200) break; } catch {}
      await delay(50);
    }
    for (const path of ['/api/manage/ant/settings','/api/manage/ant/profiles']) {
      assert.equal((await request(path,null,'GET',false)).status,401);
    }
    assert.equal((await request('/api/manage/browsers/ant',{profileId:'profile-A',name:'Denied'},'POST',false)).status,401);
    assert.equal((await request('/api/manage/ant/settings',{port:0},'PATCH')).status,400);
    assert.equal((await request('/api/manage/ant/settings',{
      port:ant.address().port,apiKey:'SECRET-ANT',executablePath:join(root,'fake-ant.exe')
    },'PATCH')).status,204);
    const settings=(await request('/api/manage/ant/settings')).body;
    assert.equal(settings.apiKeyConfigured,true);
    assert.ok(!JSON.stringify(settings).includes('SECRET-ANT'));
    const discovered=(await request('/api/manage/ant/profiles')).body;
    assert.equal(receivedKey,'SECRET-ANT');
    assert.equal(discovered.profiles.length,2);
    assert.ok(!JSON.stringify(discovered).includes('SECRET-PROXY'));
    assert.equal((await request('/api/manage/browsers/ant',{profileId:'../escape',name:'Invalid'})).status,400);
    assert.equal((await request('/api/manage/browsers/ant',{profileId:'missing',name:'Missing'})).status,404);
    const registered=await request('/api/manage/browsers/ant',{profileId:'profile-A',name:'Ant · Existing account'});
    assert.equal(registered.status,201);const host=registered.body;
    assert.equal(host.provider,'ant');assert.equal(host.antProfile.profileId,'profile-A');assert.equal(host.launchPath,null);
    assert.equal((await request('/api/manage/browsers/ant',{profileId:'profile-A',name:'Duplicate'})).status,409);
    assert.equal((await request('/api/manage/ant/settings',{port:port},'PATCH')).status,409);
    assert.equal((await request(`/api/manage/hosts/${host.id}`,{launchPath:'other.exe'},'PATCH')).status,400);
    const site=(await request(`/api/manage/browsers/${host.id}/sites`,{name:'Site',url:origin+'/test-page'})).body;
    const user=(await request('/api/manage/users',{name:'User'})).body;
    const grant=(await request('/api/manage/grants',{browserId:host.id,siteId:site.id,userId:user.id})).body;
    const accessPath=new URL(grant.accessUrl).pathname.replace('/access/','/api/access/')+'/open';
    // Discover the existing durable-link API rather than exposing the access token in assertions.
    const accessScript=await readFile(resolve('web/access.js'),'utf8');
    assert.ok(accessScript.includes('/api/access/'));
    const open=()=>request(accessPath,{},'POST',false);
    const first=await open();
    assert.equal(first.status,200);assert.equal(first.body.status,'queued');
    const pending=await Promise.all([open(),open(),open()]);
    assert.ok(pending.every(r=>r.body.assignmentId===first.body.assignmentId));
    for (let i=0;i<50 && !launchBody;i++) await delay(20);
    assert.equal(launches,1);assert.deepEqual(launchBody.selector,{profileId:'profile-A'});
    assert.equal(launchBody.skipDefaultStartUrls,true);
    assert.ok(launchBody.startUrls[0].endsWith('/managed-start#'+host.id));
    assert.ok(launchBody.launchArgs.includes('--enable-unsafe-extension-debugging'));
    assert.ok(!launchBody.launchArgs.some(arg=>arg.startsWith('--load-extension=')));
    assert.ok(!launchBody.launchArgs.some(arg=>/user-data-dir|proxy-server|fingerprint/.test(arg)));
    const state=(await request('/api/manage/state')).body;
    assert.equal(state.assignments.length,1,'management must remain responsive while Ant is starting');
    assert.ok(!JSON.stringify(state).includes('SECRET-ANT'));
    const extensionDb=new DatabaseSync(join(antData,'app.db'));
    const extensionRows=extensionDb.prepare(
      'SELECT COUNT(*) AS count FROM browser_profile_extensions WHERE profile_id = ?'
    ).get('profile-A');
    assert.equal(extensionRows.count,1);
    extensionDb.close();
    finishLaunch();
    let failed;
    for (let i=0;i<100;i++) {
      failed=(await request('/api/manage/state')).body.assignments[0];
      if (failed.status==='failed') break;
      await delay(25);
    }
    assert.equal(failed.status,'failed');assert.match(failed.error,/AntBrowser/);
    assert.ok(!failed.error.includes('SECRET-PROXY'));
    const stale=await request(accessPath,{assignmentId:first.body.assignmentId},'POST',false);
    assert.equal(stale.status,409,'polling a failed request must not relaunch it in a loop');
    assert.equal(launches,1);
    assert.equal((await request(`/api/manage/resources/${site.id}`,null,'DELETE')).status,204);
    assert.equal((await request(`/api/manage/hosts/${host.id}`,null,'DELETE')).status,204);
    assert.equal((await request('/api/manage/ant/profiles')).body.profiles.length,2,'removing a binding must not delete Ant profiles');

    const runningHost=(await request('/api/manage/browsers/ant',{profileId:'profile-B',name:'Running account'})).body;
    const runningSite=(await request(`/api/manage/browsers/${runningHost.id}/sites`,{name:'Running site',url:origin+'/running-page'})).body;
    const runningGrant=(await request('/api/manage/grants',{browserId:runningHost.id,siteId:runningSite.id,userId:user.id})).body;
    const runningPath=new URL(runningGrant.accessUrl).pathname.replace('/access/','/api/access/')+'/open';
    const runningOpen=await request(runningPath,{},'POST',false);
    assert.equal(runningOpen.status,200);
    for (let i=0;i<100;i++) {
      const current=(await request('/api/manage/state')).body.assignments.find(a=>a.id===runningOpen.body.assignmentId);
      if (current?.status==='failed') break;
      await delay(25);
    }
    const runningState=(await request('/api/manage/state')).body.assignments.find(a=>a.id===runningOpen.body.assignmentId);
    assert.equal(runningState.status,'failed');
    assert.match(runningState.error,/已在运行/);
    assert.equal(stopCalls,0,'a running Ant profile must never be stopped implicitly');
  } finally {
    finishLaunch();
    if (child && child.exitCode===null) {
      const done=new Promise(r=>child.once('exit',r));child.kill();await done;
    }
    ant.closeAllConnections();await new Promise(r=>ant.close(r));
    if (probe.listening) await new Promise(r=>probe.close(r));
    if (resolve(root).startsWith(resolve(tmpdir())+ '\\swm-ant-api-') || resolve(root).startsWith(resolve(tmpdir())+'/swm-ant-api-')) {
      await rm(root,{recursive:true,force:true});
    }
  }
});
