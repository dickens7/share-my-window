(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const labels = { queued:'准备中', starting:'启动中', ready:'使用中', attention:'等待重试', releasing:'关闭中', orphaned:'清理中', failed:'已结束 / 失败', released:'已关闭' };
  const active = ['queued','starting','ready','attention','releasing','orphaned'];
  const state = { mode:'admin', tab:'browsers', token:sessionStorage.getItem('manage.token') || '',
    authenticated:false, noAuth:false, data:null, userId:'', browserId:'', candidates:[],
    scanned:false, scanning:false, antInitialized:false, antScanning:false, antProfiles:[],
    generation:0, loading:null, busy:new Set() };
  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  const button = (text, fn, cls='button small') => {
    const el = node('button',text,cls); el.type='button'; el.addEventListener('click',fn); return el;
  };
  function notice(text, error=false) {
    $('#notice').textContent=text; $('#notice').hidden=!text; $('#notice').className=error?'notice error':'notice';
  }
  async function api(path, options={}, mode=state.mode) {
    const headers=new Headers(options.headers || {});
    if (state.noAuth) {
      if (mode==='user' && state.userId) headers.set('x-swm-user-id',state.userId);
      else if (mode==='user' && state.token) headers.set('Authorization','Bearer '+state.token);
    }
    else headers.set('Authorization','Bearer '+state.token);
    if (options.body) headers.set('content-type','application/json');
    const response=await fetch(path,{...options,headers,cache:'no-store'});
    const value=await response.json().catch(()=>null);
    if (!response.ok) {
      const error=new Error((value?.error || `请求失败（${response.status}）`).replaceAll('资源','网址').replaceAll('主机','浏览器'));
      error.status=response.status; throw error;
    }
    return value;
  }
  const post = (path,body) => api(path,{method:'POST',body:JSON.stringify(body)});
  const patch = (path,body) => api(path,{method:'PATCH',body:JSON.stringify(body)});
  function options(select, items, placeholder, label=item=>item.name) {
    const previous=select.value;
    if (select===document.activeElement && items.some(item=>item.id===previous)) return;
    select.replaceChildren(new Option(placeholder,''));
    for (const item of items) select.add(new Option(label(item),item.id));
    if (items.some(item=>item.id===previous)) select.value=previous;
  }
  function copy(value, text='复制链接') {
    const el=button(text,()=>{}); el.dataset.copyValue=value || ''; return el;
  }
  function linkLine(url) {
    const line=node('div',undefined,'access-link'), input=node('input');
    input.readOnly=true; input.value=url; input.setAttribute('aria-label','用户访问链接');
    line.append(input,copy(url)); return line;
  }
  function secret(identity) {
    const line=node('div',undefined,'key-line');
    line.append(node('code',identity.token || '未生成密钥'),copy(identity.token,'复制密钥')); return line;
  }
  function navigate(tab) {
    state.tab=tab;
    for (const el of document.querySelectorAll('[data-tab]')) {
      el.classList.toggle('selected',el.dataset.tab===tab);
      if (el.dataset.tab===tab) el.setAttribute('aria-current','page'); else el.removeAttribute('aria-current');
    }
    for (const name of ['browsers','grants','users']) $('#tab-'+name).hidden=name!==tab;
  }
  async function load(fresh=false) {
    if (!state.authenticated) return;
    if (state.loading) { await state.loading; if (!fresh || !state.authenticated) return; }
    const generation=state.generation;
    const task=(async()=>{
      try {
        let admin;
        if (state.noAuth) {
          admin=await api('/api/manage/state',{},'admin');
          if (generation!==state.generation) return;
          options($('#debug-user'),admin.users,'选择调试用户');
          if (!admin.users.some(u=>u.id===state.userId)) state.userId=admin.users[0]?.id || '';
          $('#debug-user').value=state.userId;
        }
        const data=state.mode==='admin' ? admin || await api('/api/manage/state') :
          state.noAuth && !state.userId ? {resources:[],assignments:[],user:null} : await api('/api/manage/me');
        if (generation!==state.generation || !state.authenticated) return;
        state.data=data; render();
      } catch(error) {
        if (generation!==state.generation) return;
        if (!state.noAuth && [401,403].includes(error.status)) logout();
        notice(error.message,true);
        if (!state.authenticated) { $('#login-error').textContent=error.message; $('#login-error').hidden=false; }
      }
    })();
    state.loading=task;
    try { await task; } finally { if (state.loading===task) state.loading=null; }
  }
  async function action(key, operation, success) {
    if (state.busy.has(key)) return;
    const generation=state.generation; state.busy.add(key);
    try {
      const result=await operation();
      if (generation!==state.generation || !state.authenticated) return;
      await load(true);
      if (generation!==state.generation || !state.authenticated) return;
      notice(success); return result;
    } catch(error) { if (generation===state.generation) notice(error.message,true); }
    finally { state.busy.delete(key); }
  }
  async function scan() {
    if (state.scanning || !state.authenticated || state.mode!=='admin') return;
    const generation=state.generation;
    state.scanning=true; $('#scan-browsers').disabled=true; $('#discovery-status').textContent='正在读取浏览器安装信息…';
    try {
      const result=await api('/api/manage/browsers/discover');
      if (generation!==state.generation) return;
      state.candidates=result.browsers; state.scanned=true; renderDetected();
    } catch(error) { if (generation===state.generation) $('#discovery-status').textContent=error.message; }
    finally { state.scanning=false; $('#scan-browsers').disabled=false; }
  }
  function renderDetected() {
    const list=$('#detected-list'); list.replaceChildren();
    $('#discovery-status').textContent=state.candidates.length ? `发现 ${state.candidates.length} 个已安装的浏览器` : '未检测到支持的浏览器。安装 Edge 或 Chrome 后点击“重新检测”。';
    for (const candidate of state.candidates) {
      const card=node('article',undefined,'detected-browser');
      const icon=node('span',candidate.name.includes('Edge')?'E':candidate.name.includes('Chrome')?'C':candidate.name[0],'browser-icon');
      const text=node('div',undefined,'detected-copy');
      text.append(node('strong',candidate.name),node('small',candidate.path,'program-path'),node('small',candidate.note,'muted'));
      const register=button(candidate.supported?'注册':'暂不支持',()=>openRegistration(candidate),'button small '+(candidate.supported?'primary':'quiet'));
      register.disabled=!candidate.supported; register.dataset.candidateId=candidate.id;
      card.append(icon,text,register); list.append(card);
    }
  }
  function openRegistration(candidate) {
    const form=$('#register-form'); form.elements.candidateId.value=candidate.id;
    form.elements.profileId.value='';
    $('#register-title').textContent='注册浏览器';
    $('#register-help').textContent='会自动配置扩展并保存独立的登录目录。目标网站需要在此配置中首次登录。';
    let name=candidate.name, count=2;
    while (state.data.hosts.some(h=>h.name===name)) name=candidate.name+' '+count++;
    form.elements.name.value=name;
    $('#register-program').textContent=candidate.path; $('#register-error').hidden=true;
    $('#register-dialog').showModal(); form.elements.name.focus();
  }
  async function initAnt() {
    state.antInitialized=true; const generation=state.generation;
    try {
      const settings=await api('/api/manage/ant/settings');
      if (generation!==state.generation) return;
      const form=$('#ant-settings-form');
      form.elements.port.value=settings.port;
      form.elements.executablePath.value=settings.executablePath || '';
      form.elements.apiKey.placeholder=settings.apiKeyConfigured?'已保存密钥，留空保留':'未启用认证可留空';
      await scanAnt();
    } catch(error) { if (generation===state.generation) $('#ant-status').textContent=error.message; }
  }
  async function scanAnt() {
    if (state.antScanning || !state.authenticated || state.mode!=='admin') return;
    const generation=state.generation;
    state.antScanning=true; $('#scan-ant').disabled=true; $('#ant-status').textContent='正在读取 AntBrowser 环境…';
    try {
      const result=await api('/api/manage/ant/profiles');
      if (generation!==state.generation) return;
      state.antProfiles=result.profiles; renderAnt();
      $('#ant-status').textContent=`已连接 AntBrowser · ${result.profiles.length} 个环境`;
    } catch(error) {
      if (generation===state.generation) {
        state.antProfiles=[]; renderAnt(); $('#ant-status').textContent=error.message;
      }
    } finally { state.antScanning=false; $('#scan-ant').disabled=false; }
  }
  function renderAnt() {
    const list=$('#ant-list'); list.replaceChildren();
    for (const profile of state.antProfiles) {
      const registered=state.data.hosts.find(h=>h.antProfile?.profileId===profile.profileId);
      const safeProfileName=String(profile.profileName||'Ant 环境')
        .replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')
        .replace(/\s+/g,' ').trim() || 'Ant 环境';
      const card=node('article',undefined,'detected-browser'); card.dataset.antProfileId=profile.profileId;
      const text=node('div',undefined,'detected-copy');
      text.append(node('strong',profile.profileName),node('small',`${profile.running?'Ant 中运行中':'未启动'} · 保留原环境登录状态`,'muted'));
      const choose=button(registered?'配置网址':'接入环境',()=>{
        if (registered) {
          state.browserId=registered.id; $('#site-form').reset(); $('#browser-settings').open=false;
          renderBrowsers(); renderBrowser(); $('#site-form input').focus(); return;
        }
        const form=$('#register-form'); form.elements.candidateId.value=''; form.elements.profileId.value=profile.profileId;
        let name='Ant · '+safeProfileName,count=2;
        while (state.data.hosts.some(h=>h.name===name)) name='Ant · '+safeProfileName+' '+count++;
        form.elements.name.value=name.slice(0,80);
        $('#register-title').textContent='接入 Ant 环境'; $('#register-program').textContent=profile.profileName;
        $('#register-help').textContent='使用 Ant 原有环境，不复制登录目录。同一环境分配给多位用户时，他们共享网站登录状态。';
        $('#register-error').hidden=true; $('#register-dialog').showModal(); form.elements.name.focus();
      },'button small '+(registered?'quiet':'primary'));
      card.append(node('span','A','browser-icon'),text,choose); list.append(card);
    }
  }
  function render() {
    if (!state.data) return;
    state.mode==='admin'?renderAdmin():renderUser();
  }
  function renderAdmin() {
    const data=state.data;
    $('#metric-browsers').textContent=data.hosts.length; $('#metric-sites').textContent=data.resources.length;
    $('#metric-grants').textContent=data.resources.reduce((n,r)=>n+(r.accessLinks?.length || 0),0);
    $('#metric-active').textContent=data.assignments.filter(a=>active.includes(a.status)).length;
    if (!data.hosts.some(h=>h.id===state.browserId)) state.browserId=data.hosts.find(h=>h.localManaged)?.id || data.hosts[0]?.id || '';
    renderBrowsers(); renderBrowser(); renderUsers(); renderGrants(); renderSessions($('#assignments-list'),true);
    $('#assignment-count').textContent=`${data.assignments.length} 条记录`;
    options($('#assign-form select[name=userId]'),data.users,'选择用户');
    options($('#assign-form select[name=browserId]'),data.hosts,'选择浏览器'); assignmentSites();
    if (!state.scanned) void scan();
    if (!state.antInitialized) void initAnt(); else renderAnt();
  }
  function renderBrowsers() {
    const list=$('#browser-list'); list.replaceChildren(); $('#browser-count').textContent=state.data.hosts.length+' 个';
    for (const browser of state.data.hosts) {
      const count=state.data.resources.filter(s=>s.hostId===browser.id).length;
      const row=button('',()=>{
        if (state.browserId===browser.id) return;
        state.browserId=browser.id; $('#site-form').reset(); $('#browser-settings').open=false;
        renderBrowsers(); renderBrowser();
      },'browser-choice'+(browser.id===state.browserId?' selected':''));
      row.dataset.browserId=browser.id;
      row.append(node('strong',browser.name),node('small',`${count} 个网址 · ${browser.antProfile?'Ant 环境':browser.localManaged?'自动托管':'旧配置'} · ${browser.online?'已连接':'待连接'}`));
      list.append(row);
    }
    if (!list.firstChild) list.append(node('p','尚未注册浏览器','empty'));
  }
  function renderBrowser() {
    const browser=state.data.hosts.find(h=>h.id===state.browserId);
    $('#browser-empty').hidden=Boolean(browser); $('#browser-workspace').hidden=!browser;
    if (!browser) return;
    $('#browser-name').textContent=browser.name;
    $('#browser-description').textContent=browser.antProfile?`Ant 环境：${browser.antProfile.profileName}。沿用原有登录状态，使用同一环境的用户共享网站账号。`:browser.localManaged?'用户打开链接时自动启动，登录状态保存在此浏览器配置中。':'已有浏览器配置，保留原有网址及访问链接。';
    $('#browser-status').textContent=browser.online?'运行中':'按需启动';
    const settings=$('#browser-settings-content');
    if (settings.dataset.browserId!==browser.id || !$('#browser-settings').open) {
      settings.dataset.browserId=browser.id; settings.replaceChildren();
      const form=node('form',undefined,'settings-form');
      form.innerHTML='<label>注册名称<input name="name" required maxlength="80"></label><label>程序路径<input name="path" readonly></label><button class="button small">保存名称</button>';
      form.elements.name.value=browser.name; form.elements.path.value=browser.antProfile?`Ant 环境 ID：${browser.antProfile.profileId}`:browser.launchPath || '未设置';
      form.addEventListener('submit',e=>{e.preventDefault();void action('browser:'+browser.id,()=>patch('/api/manage/hosts/'+browser.id,{name:form.elements.name.value}),'浏览器名称已更新。');});
      settings.append(form,secret(browser),button(browser.antProfile?'移除接入':'删除浏览器',()=>remove('hosts',browser),'button small danger'));
    }
    const windows=browser.windows || [], occurrences=new Map();
    for (const current of windows) if (current.assignmentId) occurrences.set(current.assignmentId,(occurrences.get(current.assignmentId)||0)+1);
    $('#window-count').textContent=windows.length+' 个窗口';
    const windowList=$('#current-windows'); windowList.replaceChildren();
    for (const current of windows) {
      const duplicate=current.assignmentId && occurrences.get(current.assignmentId)>1;
      const row=node('article',undefined,'window-card'+(duplicate?' duplicate':''));
      const heading=node('div',undefined,'section-heading'), title=node('div');
      title.append(node('strong',current.assignmentId
        ? `${current.userName || '未知用户'} · ${current.resourceName || '未知网址'}`
        : '未托管窗口'));
      title.append(node('small',`窗口 #${current.windowId}${current.tabId ? ` · 标签页 #${current.tabId}`:''}${current.tabCount>1 ? ` · ${current.tabCount} 个标签页`:''}`,'muted'));
      const statusText=current.assignmentId
        ? (labels[current.assignmentStatus] || current.state || '托管中')
        : '现场窗口';
      heading.append(title,node('span',statusText,'status '+(current.assignmentId?'ready':'released')));
      row.append(heading,node('small',current.title || current.url || '无标题','window-title'),node('small',current.url || '没有可读取的网址','site-url'));
      if (current.assignmentId && active.includes(current.assignmentStatus)) {
        const actions=node('div',undefined,'form-actions');
        actions.append(
          button('定位窗口',()=>action('window-focus:'+current.assignmentId,
            ()=>post('/api/manage/assignments/'+current.assignmentId+'/focus',{}),
            '已发送定位请求。'),'button small'),
          button('关闭此分享',()=>action('window-release:'+current.assignmentId,
            ()=>post('/api/manage/assignments/'+current.assignmentId+'/release',{}),
            '已提交关闭，只会回收这个分享窗口。'),'button small danger'),
        );
        row.append(actions);
      }
      if (duplicate) row.append(node('small','同一个分享当前对应多个窗口，请关闭多余窗口后再刷新。','assignment-error'));
      windowList.append(row);
    }
    if (!windowList.firstChild) windowList.append(node('p',browser.online?'暂未收到窗口状态，等待浏览器扩展上报。':'浏览器当前离线，暂无最新窗口状态。','empty'));
    const sites=state.data.resources.filter(s=>s.hostId===browser.id);
    $('#site-count').textContent=sites.length+' 个网址';
    const list=$('#site-list'), editors=new Map([...list.children].map(el=>[el.dataset.siteId,el.querySelector('details[open]')]));
    list.replaceChildren();
    for (const site of sites) {
      const row=node('article',undefined,'site-card'); row.dataset.siteId=site.id;
      const heading=node('div',undefined,'section-heading'), title=node('div');
      title.append(node('strong',site.name),node('small',site.url,'site-url'));
      const allocate=button('分配给用户',()=>{
        navigate('grants'); $('#assign-form select[name=browserId]').value=browser.id; assignmentSites();
        $('#assign-form select[name=siteId]').value=site.id; $('#assign-form select[name=userId]').focus();
      });
      allocate.disabled=site.enabled===false; heading.append(title,allocate);
      row.append(heading,node('small',`${site.allowedUserIds.length} 位用户已分配 · 同时可用 ${site.capacity} 个会话${site.enabled===false?' · 已停用':''}`,'muted'));
      const details=node('details',undefined,'site-edit'); details.append(node('summary','编辑网址'));
      const form=node('form',undefined,'edit-form');
      form.innerHTML='<label>网站名称<input name="name" maxlength="80" required></label><label>网址<input name="url" type="url" required></label><label>同时使用的会话数<input name="capacity" type="number" min="1" max="32" required></label><label class="toggle"><input name="enabled" type="checkbox">启用网址（停用会关闭当前会话）</label><div class="form-actions"><button class="button small primary">保存修改</button></div>';
      form.elements.name.value=site.name; form.elements.url.value=site.url; form.elements.capacity.value=site.capacity; form.elements.enabled.checked=site.enabled!==false;
      form.addEventListener('submit',e=>{
        e.preventDefault(); void action('site:'+site.id,()=>patch('/api/manage/resources/'+site.id,{
          name:form.elements.name.value,url:form.elements.url.value,capacity:Number(form.elements.capacity.value),enabled:form.elements.enabled.checked,
        }),'网址已更新。');
      });
      form.querySelector('.form-actions').append(button('删除网址',()=>remove('resources',site),'button small danger'));
      details.append(form); row.append(editors.get(site.id) || details); list.append(row);
    }
    if (!sites.length) list.append(node('p','为这个浏览器添加第一个网址，然后分配给用户。','empty'));
  }
  function assignmentSites() {
    const form=$('#assign-form'), browserId=form.elements.browserId.value;
    const sites=state.data.resources.filter(s=>s.hostId===browserId && s.enabled!==false);
    options(form.elements.siteId,sites,browserId?(sites.length?'选择网址':'此浏览器尚无可分配网址'):'先选择浏览器',s=>`${s.name} · ${s.url}`);
    form.elements.siteId.disabled=!sites.length;
  }
  function renderGrants() {
    const list=$('#grants-list'); list.replaceChildren(); const query=$('#grant-filter').value.trim().toLowerCase();
    const createdUrl=$('#created-url').value;
    if (createdUrl && !state.data.resources.some(site=>site.accessLinks?.some(grant=>grant.url===createdUrl))) clearCreatedLink();
    for (const site of state.data.resources) {
      const browser=state.data.hosts.find(h=>h.id===site.hostId);
      for (const grant of site.accessLinks || []) {
        const user=state.data.users.find(u=>u.id===grant.userId);
        if (query && ![user?.name,browser?.name,site.name,site.url].join(' ').toLowerCase().includes(query)) continue;
        const row=node('article',undefined,'grant-card'), heading=node('div',undefined,'section-heading'), title=node('div');
        title.append(node('strong',user?.name || '已删除用户'),node('small',`${browser?.name || '浏览器'} → ${site.name}`,'grant-route'));
        heading.append(title,button('收回分配',()=>{
          if (!confirm(`收回“${user?.name}”对“${site.name}”的访问？旧链接会立即失效。`)) return;
          void action('grant:'+site.id+grant.userId,()=>api(`/api/manage/grants/${site.id}/${grant.userId}`,{method:'DELETE'}),'已收回分配，旧链接已失效。');
        },'button small danger'));
        row.append(heading,node('small',site.url+(site.enabled===false?' · 已停用':''),'site-url'),linkLine(grant.url)); list.append(row);
      }
    }
    if (!list.firstChild) list.append(node('p',query?'没有符合搜索条件的分配。':'尚未分配，选择用户、浏览器和网址生成第一个链接。','empty'));
  }
  function renderUsers() {
    const list=$('#users-list'), expanded=new Set([...list.querySelectorAll('details[open]')].map(el=>el.dataset.userId));
    list.replaceChildren(); $('#user-count').textContent=state.data.users.length+' 位';
    for (const user of state.data.users) {
      const row=node('article',undefined,'user-card'), heading=node('div',undefined,'section-heading');
      const count=state.data.resources.filter(s=>s.allowedUserIds.includes(user.id)).length;
      const title=node('div'); title.append(node('strong',user.name),node('small',count+' 个已分配网址','muted'));
      heading.append(title,button('删除用户',()=>remove('users',user),'button small danger'));
      const details=node('details'); details.dataset.userId=user.id; details.open=expanded.has(user.id);
      const manageLink=node('a','打开用户管理','button small');
      manageLink.href=user.manageUrl; manageLink.target='_blank'; manageLink.rel='noopener';
      details.append(node('summary','查看用户密钥'),secret(user),node('small','用户专属管理链接','muted'),manageLink,linkLine(user.manageUrl));
      row.append(heading,details); list.append(row);
    }
    if (!list.firstChild) list.append(node('p','先创建一个用户名称，再为他分配浏览器与网址。','empty'));
  }
  function renderSessions(list,admin) {
    list.replaceChildren();
    for (const session of [...state.data.assignments].reverse()) {
      const site=state.data.resources.find(s=>s.id===session.resourceId), user=state.data.users?.find(u=>u.id===session.userId), browser=state.data.hosts?.find(h=>h.id===session.hostId);
      const row=node('article',undefined,'assignment'), title=node('div'), controls=node('div',undefined,'form-actions');
      title.append(node('strong',`${admin?(user?.name || '用户')+' · ':''}${site?.name || '已删除网址'}`),
        node('small',`${browser?.name || site?.hostName || '浏览器'} · ${new Date((session.updatedAt || session.createdAt)*1000).toLocaleString('zh-CN')}`,'muted'));
      controls.append(node('span',labels[session.status] || session.status,'status '+session.status));
      const url=session.accessUrl || site?.accessUrl || site?.accessLinks?.find(l=>l.userId===session.userId)?.url;
      if (url) { const a=node('a','打开','button small'); a.href=url; a.target='_blank'; a.rel='noopener'; controls.append(a); }
      if (active.includes(session.status)) controls.append(button('关闭会话',()=>action('session:'+session.id,()=>post('/api/manage/assignments/'+session.id+'/release',{}),'会话正在关闭，用户的访问链接仍可使用。')));
      row.append(title,controls);
      if (session.error) row.append(node('small',session.error.replaceAll('资源','网址').replaceAll('主机','浏览器'),'assignment-error'));
      list.append(row);
    }
    if (!list.firstChild) list.append(node('p','尚无使用记录。','empty'));
  }
  function renderUser() {
    const data=state.data; $('#user-title').textContent=(data.user?.name || '我')+'的访问链接';
    $('#user-token-value').textContent=data.user?.token || ''; $('#user-key-copy').dataset.copyValue=data.user?.token || '';
    const list=$('#available-list'); list.replaceChildren();
    for (const site of data.resources) {
      const row=node('article',undefined,'grant-card'); row.append(node('strong',site.name),node('small',site.hostName || '浏览器','muted'));
      if (site.accessUrl) {
        const a=node('a','打开网址','button primary'); a.href=site.accessUrl; a.target='_blank'; a.rel='noopener'; row.append(a,linkLine(site.accessUrl));
      }
      list.append(row);
    }
    if (!list.firstChild) list.append(node('p','管理员尚未为你分配网址。','empty'));
    renderSessions($('#my-assignments'),false);
  }
  function remove(kind,item) {
    const label=kind==='hosts'?'浏览器':kind==='resources'?'网址':'用户';
    const dependent=kind==='hosts' ? state.data.resources.filter(site=>site.hostId===item.id).length : 0;
    const message=kind==='hosts'
      ? (item.antProfile
        ? `移除“${item.name}”的接入${dependent?`并删除其下 ${dependent} 个网址`:''}？Ant 中的环境和登录数据会保留。`
        : `删除浏览器“${item.name}”${dependent?`及其下 ${dependent} 个网址`:''}？`)
      : `删除${label}“${item.name}”？`;
    if (!confirm(message)) return;
    void action('delete:'+item.id,()=>api('/api/manage/'+kind+'/'+item.id,{method:'DELETE'}),label+'已删除。');
  }
  function setMode(mode) {
    state.mode=mode==='user'?'user':'admin';
    document.querySelectorAll('[data-mode]').forEach(el=>el.classList.toggle('selected',el.dataset.mode===state.mode));
  }
  function showApp() {
    $('#login-view').hidden=true; $('#app-view').hidden=false; $('#logout').hidden=state.noAuth;
    $('#admin-panel').hidden=state.mode!=='admin'; $('#user-panel').hidden=state.mode!=='user'; $('#debug-toolbar').hidden=!state.noAuth;
    $('#who').textContent=state.noAuth?'调试模式':state.mode==='admin'?'管理员':'用户'; void load(true);
  }
  function clearCreatedLink() {
    $('#created-link').hidden=true; $('#created-url').value=''; $('#created-link button').dataset.copyValue='';
  }
  async function consumeLocalAuth() {
    const match = /^#local=([a-f0-9]{64})$/.exec(location.hash);
    if (!match) return null;
    const response = await fetch('/api/manage/local-auth', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({code: match[1]}),
      cache: 'no-store',
    });
    const value = await response.json().catch(() => null);
    history.replaceState(null, '', location.pathname + location.search);
    if (!response.ok || !value?.token) {
      throw new Error(value?.error || '本机管理会话已失效，请从系统托盘重新打开');
    }
    return value.token;
  }
  function consumeUserLink() {
    const match = /^#user=([a-f0-9]{64})$/.exec(location.hash);
    if (!match) return null;
    history.replaceState(null, '', location.pathname + location.search);
    return match[1];
  }
  function logout() {
    const wasUser=state.mode==='user';
    state.generation++; state.authenticated=false; state.token=''; state.data=null; state.scanned=false; state.candidates=[];
    state.antInitialized=false; state.antProfiles=[]; $('#ant-settings-form').reset(); $('#ant-list').replaceChildren();
    sessionStorage.removeItem('manage.token'); sessionStorage.removeItem('manage.mode');
    if (wasUser) localStorage.removeItem('manage.user.token');
    $('#token').value=''; $('#user-token-value').textContent=''; $('#register-dialog').close();
    $('#app-view').hidden=true; $('#login-view').hidden=false; $('#logout').hidden=true; $('#who').textContent='';
    clearCreatedLink();
    for (const id of ['site-list','grants-list','users-list','browser-settings-content','available-list']) $('#'+id).replaceChildren();
  }
  $('#login-form').addEventListener('submit',async e=>{
    e.preventDefault(); const generation=++state.generation; state.token=$('#token').value.trim(); $('#login-error').hidden=true;
    try {
      await api(state.mode==='admin'?'/api/manage/state':'/api/manage/me');
      if (generation!==state.generation) return;
      sessionStorage.setItem('manage.token',state.token); sessionStorage.setItem('manage.mode',state.mode);
      if (state.mode==='user') localStorage.setItem('manage.user.token',state.token);
      state.authenticated=true; $('#token').value=''; showApp();
    } catch(error) { if (generation===state.generation) { state.token=''; $('#login-error').textContent=error.message; $('#login-error').hidden=false; } }
  });
  $('#register-form').addEventListener('submit',async e=>{
    e.preventDefault(); const form=e.currentTarget, submit=form.querySelector('.primary'), generation=state.generation;
    submit.disabled=true; $('#register-error').hidden=true;
    try {
      const ant=Boolean(form.elements.profileId.value);
      const browser=await post(ant?'/api/manage/browsers/ant':'/api/manage/browsers',ant?{
        profileId:form.elements.profileId.value,name:form.elements.name.value,
      }:Object.fromEntries(new FormData(form)));
      if (generation!==state.generation) return;
      state.browserId=browser.id; $('#site-form').reset(); $('#register-dialog').close(); await load(true);
      if (generation===state.generation && state.authenticated) notice('浏览器已注册，现在为它添加网址。');
    } catch(error) { if (generation===state.generation) { $('#register-error').textContent=error.message; $('#register-error').hidden=false; } }
    finally { submit.disabled=false; }
  });
  $('#cancel-register').onclick=()=>$('#register-dialog').close();
  $('#scan-ant').onclick=()=>void scanAnt();
  $('#ant-settings-form').addEventListener('submit',async e=>{
    e.preventDefault(); const form=e.currentTarget, generation=state.generation, submit=form.querySelector('button');
    const body={port:Number(form.elements.port.value),executablePath:form.elements.executablePath.value.trim()};
    if (form.elements.clearApiKey.checked) body.apiKey='';
    else if (form.elements.apiKey.value) body.apiKey=form.elements.apiKey.value;
    submit.disabled=true;
    try {
      await patch('/api/manage/ant/settings',body);
      if (generation!==state.generation) return;
      form.elements.apiKey.value=''; form.elements.clearApiKey.checked=false;
      notice('AntBrowser 连接设置已保存。'); await scanAnt();
    } catch(error) { if (generation===state.generation) notice(error.message,true); }
    finally { submit.disabled=false; }
  });
  $('#site-form').addEventListener('submit',async e=>{
    e.preventDefault(); const form=e.currentTarget, id=state.browserId, submit=form.querySelector('button'), generation=state.generation;
    submit.disabled=true;
    const result=await action('new-site:'+id,()=>post('/api/manage/browsers/'+id+'/sites',Object.fromEntries(new FormData(form))),'网址已添加，可以直接分配给用户。');
    if (result && generation===state.generation && id===state.browserId) form.reset(); submit.disabled=false;
  });
  $('#user-form').addEventListener('submit',async e=>{
    e.preventDefault(); const form=e.currentTarget, submit=form.querySelector('button'), generation=state.generation;
    submit.disabled=true;
    const result=await action('new-user',()=>post('/api/manage/users',Object.fromEntries(new FormData(form))),'用户已创建。');
    if (result && generation===state.generation) form.reset(); submit.disabled=false;
  });
  $('#assign-form').addEventListener('submit',async e=>{
    e.preventDefault(); const form=e.currentTarget, submit=form.querySelector('button'), generation=state.generation;
    submit.disabled=true;
    const result=await action('grant',()=>post('/api/manage/grants',Object.fromEntries(new FormData(form))),'已分配，把访问链接发给用户即可。');
    if (result && generation===state.generation) {
      $('#created-url').value=result.accessUrl; $('#created-link button').dataset.copyValue=result.accessUrl; $('#created-link').hidden=false;
    }
    submit.disabled=false;
  });
  $('#assign-form select[name=browserId]').addEventListener('change',()=>{ $('#assign-form select[name=siteId]').value=''; assignmentSites(); });
  $('#grant-filter').addEventListener('input',renderGrants);
  $('#scan-browsers').onclick=scan; $('#refresh').onclick=()=>load(true); $('#user-refresh').onclick=()=>load(true); $('#logout').onclick=logout;
  document.querySelectorAll('[data-tab]').forEach(el=>el.onclick=()=>navigate(el.dataset.tab));
  document.querySelectorAll('[data-mode]').forEach(el=>el.onclick=()=>{
    if (state.mode===el.dataset.mode) return;
    state.generation++; state.data=null; $('#token').value=''; setMode(el.dataset.mode); if (state.authenticated) showApp();
  });
  $('#debug-user').onchange=e=>{state.generation++;state.userId=e.target.value;void load(true);};
  document.addEventListener('click',async e=>{
    const source=e.target.closest('[data-copy-value]'); if (!source?.dataset.copyValue) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(source.dataset.copyValue);
      else {
        const input=node('textarea'); input.value=source.dataset.copyValue; input.className='copy-buffer'; document.body.append(input); input.select();
        try { if (!document.execCommand('copy')) throw Error('copy failed'); } finally { input.remove(); }
      }
      notice('链接或密钥已复制。');
    } catch { notice('复制失败，请选中旁边的内容手动复制。',true); }
  });
  async function bootstrap() {
    try {
      const localToken = await consumeLocalAuth();
      if (localToken) {
        state.token = localToken;
        sessionStorage.setItem('manage.token', localToken);
        sessionStorage.setItem('manage.mode', 'admin');
      }
      const userToken = consumeUserLink();
      if (userToken) {
        state.token = userToken;
        state.mode = 'user';
        sessionStorage.setItem('manage.token', userToken);
        sessionStorage.setItem('manage.mode', 'user');
      } else {
        state.mode = sessionStorage.getItem('manage.mode') || state.mode;
        if (!state.token && state.mode==='user') state.token=localStorage.getItem('manage.user.token') || '';
        if (!state.token && localStorage.getItem('manage.user.token')) {
          state.token=localStorage.getItem('manage.user.token');
          state.mode='user';
        }
      }
      const config=await api('/api/manage/config',{},'admin'); state.noAuth=config.noAuth===true;
      $('#debug-help').hidden=!state.noAuth; $('#secure-help').hidden=state.noAuth;
      if (state.token && state.mode==='user') {
        const me=await api('/api/manage/me',{},'user');
        state.userId=me.user?.id || state.userId;
        localStorage.setItem('manage.user.token',state.token);
        state.authenticated=true; setMode('user'); showApp();
      } else if (state.noAuth) { state.token='';state.authenticated=true;setMode('admin');showApp(); }
      else { setMode(sessionStorage.getItem('manage.mode') || 'admin'); if (state.token) {state.authenticated=true;showApp();} }
    } catch(error) { $('#login-error').textContent=error.message; $('#login-error').hidden=false; }
  }
  setInterval(()=>{if (!document.hidden && state.authenticated) void load();},5000);
  void bootstrap();
})();
