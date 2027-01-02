// Built app -> Tauri seam -> real Python/Subsonic fixture -> real silent media playback.
// Kept files/cache persist in this fixture across a WebView reload; production data is untouched.
const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const {spawn}=require('child_process'),{createInterface}=require('readline');
const engines=require('./_pw.cjs');
const root=path.join(__dirname,'../player/ui/dist');
(async()=>{
 const backend=spawn('python3',['-u','tests/player_fixture.py'],{cwd:path.join(__dirname,'..'),env:{...process.env,TMPDIR:'/tmp',PYTHONPATH:'tests:.'},stdio:['pipe','pipe','pipe']});
 let stderr='';backend.stderr.on('data',d=>stderr+=d);
 const lines=createInterface({input:backend.stdout}),waiting=[];let startup;
 const ready=new Promise((resolve,reject)=>{startup=resolve;backend.once('error',reject);backend.once('exit',code=>{if(code)reject(new Error(stderr));});});
 lines.on('line',line=>{try{const data=JSON.parse(line);if(startup){startup(data);startup=null;}else waiting.shift()?.(data);}catch{}});
 const config=await ready;
 const api=async(endpoint,params={})=>{
  const q=new URLSearchParams({u:config.device.username,p:config.device.password,f:'json',...Object.fromEntries(Object.entries(params).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]))});
  return fetch(`http://127.0.0.1:${config.port}/rest/${endpoint}.view?${q}`);
 };
 const command=action=>new Promise(resolve=>{waiting.push(resolve);backend.stdin.write(JSON.stringify({action})+'\n');});
 let offline=false,remoteRequests=0,failNextPlaylistAddAfterCommit=false,failNextPlaylistRefresh=false;const bridgeCalls={};
 const kept=new Map(),snapshots=new Map(),art=new Set();
 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://fixture');
   if(url.pathname.startsWith('/api/')){
    let raw='';for await(const chunk of req)raw+=chunk;
    const response=await fetch(`http://127.0.0.1:${config.port}${req.url}`,{method:req.method,
      headers:{cookie:config.cookie,origin:'https://music.example','accept-encoding':'identity',...(req.headers['content-type']?{'content-type':req.headers['content-type']}:{}),...(req.headers.range?{range:req.headers.range}:{})},
      ...(!['GET','HEAD'].includes(req.method)?{body:raw}:{})});
    const headers={'content-type':response.headers.get('content-type')||'application/octet-stream'};
    if(response.headers.get('content-range'))headers['content-range']=response.headers.get('content-range');
    return res.writeHead(response.status,headers).end(Buffer.from(await response.arrayBuffer()));
   }
   if(url.pathname.startsWith('/art/'))return res.writeHead(200,{'content-type':'image/png'}).end(fs.readFileSync(path.join(__dirname,'../player/src-tauri/icons/128x128.png')));
   if(url.pathname==='/bridge'){
    let raw='';for await(const chunk of req)raw+=chunk;
    const {command:cmd,args={}}=JSON.parse(raw);bridgeCalls[cmd]=(bridgeCalls[cmd]||0)+1;let result=null;
    if(cmd==='art_cached')result=art.has(args.coverArt)?`/art/${args.coverArt}`:null;
    else if(cmd==='art_keep'){art.add(args.coverArt);result=`/art/${args.coverArt}`;}
    else if(cmd==='subsonic_cover')result=`/art/${args.coverArtId}`;
    else if(cmd==='native_audio_available')result=false;
    else if(cmd==='accounts_mode')result='file';
    else if(cmd==='cache_get')result=snapshots.get(args.accountId)||null;
    else if(cmd==='cache_put'){snapshots.set(args.accountId,args.value);}
    else if(cmd==='keep_list')result=[...kept.values()].map(({bytesBuffer,...row})=>row);
    else if(cmd==='keep_source')result=kept.has(args.songId)?`http://127.0.0.1:${server.address().port}/kept/${args.songId}`:null;
    else if(cmd==='keep_remove')kept.delete(args.songId);
    else if(cmd==='subsonic_source')result={url:`http://127.0.0.1:${server.address().port}/remote/${args.songId}`};
    else if(cmd==='keep_add'){
     if(offline)throw new Error('No connection');
     const response=await api('stream',{id:args.song.id});assert(response.ok);
     const bytesBuffer=Buffer.from(await response.arrayBuffer());
     const row={...args.song,bytesBuffer,bytes:bytesBuffer.length,keptAt:1};kept.set(row.id,row);result={...args.song,bytes:row.bytes,keptAt:1};
    }else if(cmd==='subsonic_request'){
     remoteRequests++;if(offline)throw new Error('No connection');
     if(failNextPlaylistRefresh&&args.endpoint==='getPlaylist'){failNextPlaylistRefresh=false;throw new Error('Transient playlist refresh failure');}
     const response=await api(args.endpoint,args.params);
     if(failNextPlaylistAddAfterCommit&&args.endpoint==='updatePlaylist'&&args.params?.songIdToAdd){
      failNextPlaylistAddAfterCommit=false;failNextPlaylistRefresh=true;await response.json();throw new Error('Lost playlist write response after commit');
     }
     result=await response.json();
    }
    return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({result}));
   }
   if(url.pathname.startsWith('/kept/')){
    const row=kept.get(url.pathname.split('/').pop());if(!row)return res.writeHead(404).end();
    return res.writeHead(200,{'content-type':'audio/wav','content-length':row.bytesBuffer.length}).end(row.bytesBuffer);
   }
   if(url.pathname.startsWith('/remote/')){
    if(offline)return res.writeHead(503).end();
    const upstream=await api('stream',{id:url.pathname.split('/').pop()});
    return res.writeHead(upstream.status,{'content-type':'audio/wav'}).end(Buffer.from(await upstream.arrayBuffer()));
   }
   let file=path.join(root,url.pathname==='/'?'index.html':url.pathname);
   if(url.pathname==='/site/')file=path.join(__dirname,'../web/index.html');
   else if(!fs.existsSync(file))file=path.join(__dirname,'../web',url.pathname);
   if(!fs.existsSync(file))return res.writeHead(404).end();
   res.writeHead(200,{'content-type':{'.html':'text/html','.css':'text/css','.js':'text/javascript'}[path.extname(file)]||'application/octet-stream'}).end(fs.readFileSync(file));
  }catch(error){res.writeHead(503,{'content-type':'application/json'}).end(JSON.stringify({error:error.message}));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const out=process.env.HL_CAPTURE_DIR; if(out)fs.mkdirSync(out,{recursive:true});
 try{
  for(const engine of (process.env.HL_SITE_ONLY?[]:(process.env.HL_BROWSER||'chromium').split(','))){
   offline=false;kept.clear();snapshots.clear();remoteRequests=0;
   const browser=await engines[engine].launch();
   try{
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,
      userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'});page.setDefaultTimeout(10000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
     window.__eqFilters=[];
     window.__audioElements=[];
     const AudioCtor=window.Audio;
     window.Audio=new Proxy(AudioCtor,{construct(target,args){const audio=Reflect.construct(target,args);window.__audioElements.push(audio);return audio;}});
     const createFilter=AudioContext.prototype.createBiquadFilter;
     AudioContext.prototype.createBiquadFilter=function(){const filter=createFilter.call(this);window.__eqFilters.push(filter);return filter;};
     window.__audioSources=[];window.__audioStarts=[];const play=HTMLMediaElement.prototype.play;
     HTMLMediaElement.prototype.play=function(){window.__audioSources.push(this.src);window.__audioStarts.push({element:window.__audioElements.indexOf(this),src:this.src});return play.call(this);};
     if(!localStorage.getItem('hl.player.accounts'))localStorage.setItem('hl.player.accounts',JSON.stringify({version:1,activeId:'fixture',accounts:[{id:'fixture',server:'https://fixture.invalid',username:'phone',label:'Fixture',form:'password',added:'2026-12-01'}]}));
     window.__TAURI__={core:{invoke:async(command,args={})=>{
      const body=await(await fetch('/bridge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({command,args})})).json();
      if(body.error)throw new Error(body.error);return body.result;
     }}};
    });
    const base=`http://127.0.0.1:${server.address().port}`;
    await page.goto(base,{waitUntil:'domcontentloaded'});
    await page.locator('[data-album]').first().waitFor();
    await page.waitForFunction(()=>[...document.querySelectorAll('[data-album] img')].some(img=>img.complete&&img.naturalWidth>1));
    const sectionBar=page.locator('#libviews');
    assert(await sectionBar.isVisible(),'the native phone keeps the library section navigation');
    const nav=page.getByRole('navigation',{name:'Main navigation'});
    assert(await nav.isVisible(),'the app bottom destinations remain available');
    for(const destination of ['Library','Activity','Downloads','Settings'])assert.equal(await nav.getByRole('button',{name:destination,exact:true}).count(),1,`the bottom bar offers ${destination}`);
    for(const destination of ['playlists','artists','albums','songs','favorites'])assert.equal(await sectionBar.locator(`[data-view="${destination}"]`).count(),1,`the section menu keeps ${destination}`);
    assert(await page.locator('#appnav-queue').isVisible(),'playback queue remains a header action');
    const showSection=async(view)=>{await page.locator(`#libviews [data-view="${view}"]`).tap();};
    const showLibraryRoot=async()=>{await nav.getByRole('button',{name:'Library',exact:true}).tap();await page.locator('#libviews').waitFor();};
    await page.locator('#libviews [data-view="playlists"]').tap();
    await page.getByRole('button',{name:/^Set\b/}).waitFor();
    await showSection('albums');
    await page.locator('#liblist [data-album]').first().waitFor();
    await page.locator('#layoutseg [data-layout="grid"]').tap();
    await page.locator('#liblist .album-cover-grid .cover-tile').first().waitFor();
    assert.equal(await page.locator('#layoutseg [data-layout="grid"]').getAttribute('aria-pressed'),'true','the album grid control reflects the rendered mode');
    assert.equal(await page.locator('#liblist .songtable').count(),0,'album grid does not leave the row table underneath');
    assert.equal(await page.locator('#liblist .album-cover-grid .cover-tile').first().locator('.cover-download').count(),1,'album grid keeps an offline download action');
    await page.locator('#layoutseg [data-layout="list"]').tap();
    await page.locator('#liblist .songtable .albumrow').first().waitFor();
    await page.locator('#layoutseg [data-layout="cards"]').tap();
    await page.locator('#liblist .songgrid .album-card').first().waitFor();
    assert.equal(await page.locator('#layoutseg [data-layout="cards"]').getAttribute('aria-pressed'),'true','the album cards control reflects the rendered mode');
    const playlistOriginal=(await command('seed_playlist_order')).ids;
    if(out)await page.screenshot({path:path.join(out,`${engine}-albums.png`)});
    await showSection('playlists');
    // The playlist button's accessible name includes its song count; match the title prefix.
    await page.getByRole('button',{name:/^Set\b/}).waitFor();
    await command('add_playlist');
    await page.getByRole('button',{name:'Refresh playlists',exact:true}).tap();
    await page.getByRole('button',{name:/^Fresh playlist\b/}).waitFor();
    if(out)await page.screenshot({path:path.join(out,`${engine}-playlists-debug.png`)});
    await page.getByRole('button',{name:'Download Set for offline',exact:true}).tap();
    await page.waitForFunction(()=>document.getElementById('toast')?.textContent.includes('Downloaded for offline'),null,{polling:100});
    assert(kept.size>=1,'playlist audio was actually fetched');
    assert((await page.locator('.playlist-open').count())>=2,'refresh must show current server playlists');
    await page.getByRole('button',{name:/^Set\b/}).tap();
    await page.locator('#floatingnav #navback').waitFor();
    await page.getByText('Available offline',{exact:true}).waitFor();
    const playlistRows=page.locator('#liblist .songrow');
    await playlistRows.first().dispatchEvent('contextmenu');
    await page.getByRole('dialog',{name:/^Actions for /}).getByRole('button',{name:'Select for bulk actions'}).tap();
    await playlistRows.nth(1).tap();
    const bulk=page.getByRole('toolbar',{name:'Selected song actions'});
    const removeButton=bulk.getByRole('button',{name:'Remove',exact:true});
    await removeButton.tap();
    await page.getByRole('status').filter({hasText:'Removed 2 songs from playlist'}).waitFor();
    failNextPlaylistAddAfterCommit=true;
    await page.getByRole('button',{name:'Undo',exact:true}).tap();
    await page.getByRole('status').filter({hasText:'Playlist restore is unfinished'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Retry restore',exact:true}).count(),1,'failed Undo retains a separate recovery action');
    await playlistRows.first().dispatchEvent('contextmenu');
    await page.getByRole('dialog',{name:/^Actions for /}).getByRole('button',{name:'Play next',exact:true}).tap();
    await page.waitForFunction(()=>document.getElementById('toast')?.textContent.includes('Playing next'));
    assert.equal(await page.getByRole('button',{name:'Retry restore',exact:true}).count(),1,'a later toast cannot discard playlist recovery');
    if(out)await page.screenshot({path:path.join(out,`${engine}-playlist-recovery.png`)});
    await showLibraryRoot();
    await showSection('playlists');
    await page.getByRole('button',{name:/^Fresh playlist\b/}).tap();
    await page.getByRole('heading',{name:'Fresh playlist',exact:true}).waitFor();
    const freshRows=page.locator('#liblist .songrow');
    await freshRows.first().waitFor();
    await freshRows.first().dispatchEvent('contextmenu');
    await page.getByRole('dialog',{name:/^Actions for /}).getByRole('button',{name:'Remove from this playlist'}).tap();
    await page.getByRole('status').filter({hasText:'Removed from playlist'}).waitFor();
    await page.getByRole('button',{name:'Undo',exact:true}).tap();
    await page.getByRole('status').filter({hasText:'Restored to playlist'}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Retry restore',exact:true}).count(),1,'another playlist undo does not discard an unfinished recovery');
    assert.equal(await page.getByRole('status').filter({hasText:'Playlist restore is unfinished'}).count(),1,'the original recovery control remains visible');
    await showLibraryRoot();
    await page.getByRole('button',{name:'Retry restore',exact:true}).tap();
    await page.locator('#playlist-recovery').waitFor({state:'detached'});
    await page.getByRole('status').filter({hasText:'Restored to playlist'}).waitFor();
    assert.equal(await page.locator('#playlist-recovery').count(),0,'successful recovery clears the persistent action');
    assert.deepEqual((await command('playlist_order')).ids,playlistOriginal,'bulk undo restores the original playlist order');
    await showSection('playlists');
    await page.getByRole('button',{name:/^Set\b/}).tap();
    const detailBack=page.getByRole('button',{name:'Back',exact:true});
    await detailBack.waitFor();
    await detailBack.tap();
    await page.waitForFunction(()=>!document.querySelector('#view-library')?.classList.contains('detail-open'));
    assert.equal(await page.getByRole('button',{name:/^Set\b/}).count(),1,'native detail Back returns to its root playlist list');
    await page.getByRole('button',{name:/^Set\b/}).tap();
    await page.getByText('Available offline',{exact:true}).waitFor();
    if(out)await page.screenshot({path:path.join(out,`${engine}-playlist-detail.png`)});
    await showLibraryRoot();
    await showSection('playlists');
    if(out)await page.screenshot({path:path.join(out,`${engine}-playlists.png`)});
    await showSection('albums');
    await page.locator('.album-card .album-more').first().tap();
    await page.getByRole('button',{name:'Download album',exact:true}).tap();
    await page.waitForFunction(()=>document.getElementById('toast')?.textContent.includes('Downloaded for offline'),null,{polling:100}).catch(async e=>{console.error('album download state',await page.locator('#toast').textContent(),bridgeCalls);if(out)await page.screenshot({path:path.join(out,`${engine}-album-failure.png`)});throw e;});
    assert.equal(await page.locator('#view-library.detail-open').count(),0,'download keeps the album wall open');
    await showSection('songs');
    await page.locator('#layoutseg [data-layout="grid"]').tap();
    await page.locator('#liblist .song-cover-grid .cover-tile').first().waitFor();
    assert.equal(await page.locator('#layoutseg [data-layout="grid"]').getAttribute('aria-pressed'),'true','the song grid control reflects the rendered mode');
    assert.equal(await page.locator('#liblist .songtable').count(),0,'song grid renders cover tiles instead of the list table');
    assert.equal(await page.locator('#liblist .song-cover-grid .cover-tile').first().locator('.cover-download').count(),1,'song grid preserves the offline download action');
    await page.locator('#layoutseg [data-layout="cards"]').tap();
    await page.locator('#liblist .song-card-grid .songrow').first().waitFor();
    assert.equal(await page.locator('#layoutseg [data-layout="cards"]').getAttribute('aria-pressed'),'true','the song cards control reflects the rendered mode');
    assert(await page.locator('#liblist .song-card-grid .sdl').count()>0,'song cards keep per-song offline controls');
    const cardActionsFit=await page.locator('#liblist .song-card-grid .songrow').first().evaluate(card=>{
      const box=card.getBoundingClientRect();
      const buttons=[...card.querySelectorAll('.rowacts > button')].filter(button=>button.getClientRects().length).map(button=>button.getBoundingClientRect());
      return {count:buttons.length,inside:buttons.every(button=>button.left>=box.left-1&&button.right<=box.right+1),noOverflow:card.scrollWidth<=card.clientWidth+1};
    });
    assert(cardActionsFit.count>=2&&cardActionsFit.inside&&cardActionsFit.noOverflow,`song card actions stay inside the card at phone width: ${JSON.stringify(cardActionsFit)}`);
    await page.locator('#layoutseg [data-layout="list"]').tap();
    await page.locator('#liblist .songtable .songrow').first().waitFor();
    assert.equal(await page.locator('#layoutseg [data-layout="list"]').getAttribute('aria-pressed'),'true','the song list control reflects the rendered mode');
    const firstSongRow=page.locator('#liblist .songrow').first();
    await firstSongRow.focus();await page.keyboard.press('Shift+F10');
    const actions=page.locator('[role="dialog"][aria-label^="Actions for "]');
    await actions.waitFor();
    assert(await actions.evaluate(dialog=>dialog.contains(document.activeElement)),'song actions take keyboard focus');
    assert(await page.evaluate(()=>{
      const shell=document.querySelector('#view-library'),overlay=shell?.querySelector('.song-action-scrim');
      const surface=document.querySelector('.app-surface');
      return !!shell&&!!overlay&&[...shell.children].filter(el=>el!==overlay).every(el=>el.inert)
        &&!!surface&&[...surface.children].filter(el=>el!==shell).every(el=>el.inert);
    }),'song actions make the library and compact player inert');
    const lastAction=actions.locator('button:not([disabled])').last();
    await page.keyboard.press('Shift+Tab');assert(await lastAction.evaluate(el=>el===document.activeElement),'Shift+Tab wraps inside song actions');
    await page.keyboard.press('Tab');assert(await actions.locator('button:not([disabled])').first().evaluate(el=>el===document.activeElement),'Tab wraps inside song actions');
    await page.keyboard.press('Escape');
    assert(await firstSongRow.evaluate(el=>el===document.activeElement),'closing song actions restores focus to the row');
    assert.equal(await firstSongRow.locator('.rowmore').count(),0,'song rows have no more button');
    await firstSongRow.click({button:'right',position:{x:24,y:24}});await actions.waitFor();
    assert(await actions.evaluate(dialog=>dialog.contains(document.activeElement)),'right-clicking a row moves focus into its dialog');
    await page.keyboard.press('Escape');
    assert(await firstSongRow.evaluate(el=>el===document.activeElement),'closing song actions restores focus to the row');
    const rowLike=firstSongRow.locator('.lsave');
    const initialLiked=await rowLike.getAttribute('aria-pressed')==='true';
    await firstSongRow.locator('.st').click();
    await page.waitForFunction(expected=>document.getElementById('pllike')?.getAttribute('aria-pressed')===String(expected),initialLiked);
    const compactWidth=await page.locator('#player').evaluate(el=>({width:el.getBoundingClientRect().width,viewport:innerWidth}));
    assert(compactWidth.width>=compactWidth.viewport*.9,`compact player keeps full phone width (${compactWidth.width}/${compactWidth.viewport})`);
    await page.locator('#pllike').click();
    await page.waitForFunction(expected=>document.querySelector('#liblist .songtable .songrow .lsave')?.getAttribute('aria-pressed')===String(expected),!initialLiked);
    await page.locator('#pllike').click();
    await page.waitForFunction(expected=>document.querySelector('#liblist .songtable .songrow .lsave')?.getAttribute('aria-pressed')===String(expected),initialLiked);
    await firstSongRow.click({button:'right',position:{x:24,y:24}});await actions.waitFor();await actions.getByRole('button',{name:'Add to playlist',exact:true}).click();
    const playlistPicker=page.locator('[role="dialog"][aria-label="Add to playlist"]');
    await playlistPicker.waitFor();
    assert(await playlistPicker.evaluate(dialog=>dialog.contains(document.activeElement)),'playlist picker takes keyboard focus');
    await page.keyboard.press('Escape');
    assert(await firstSongRow.evaluate(el=>el===document.activeElement),'closing the playlist picker restores focus to the original song row');
    const songDownload=page.getByRole('button',{name:'Download song for offline',exact:true});
    if(await songDownload.count()){
      await songDownload.first().tap();await page.getByRole('button',{name:'Downloaded for offline',exact:true}).nth(2).waitFor();
    }
    await page.locator('#btn-shuffle-mobile').tap();
    await page.waitForFunction(()=>document.getElementById('plplay')?.getAttribute('aria-label')==='Pause');
    const firstPlay=await page.evaluate(()=>window.__audioStarts.at(-1));
    await page.evaluate(()=>window.__audioElements.find(audio=>!audio.paused)?.dispatchEvent(new Event('ended')));
    await page.waitForFunction(({src})=>window.__audioStarts.some(start=>start.src!==src),firstPlay,{polling:100});
    const nextPlay=await page.evaluate(()=>window.__audioStarts.at(-1));
    assert.equal(nextPlay.element,firstPlay.element,'iPhone track advance keeps the same media element for Bluetooth');
    await page.locator('#plplay').tap();
    // Open by dragging artwork, then retreat/cancel and reopen from the title.
    const drag=async(selector,distance,cancel=false)=>{
      const box=await page.locator(selector).boundingBox();assert(box);
      const x=box.x+box.width/2,y=box.y+box.height/2;
      if(engine==='chromium'){
        const cdp=await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
        for(let n=1;n<=8;n++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-distance*n/8}]});
        await cdp.send('Input.dispatchTouchEvent',{type:cancel?'touchCancel':'touchEnd',touchPoints:[]});await cdp.detach();
      }else{
        await page.locator(selector).dispatchEvent('pointerdown',{pointerId:9,isPrimary:true,pointerType:'touch',button:0,clientX:x,clientY:y});
        await page.locator(selector).dispatchEvent('pointermove',{pointerId:9,isPrimary:true,pointerType:'touch',clientX:x,clientY:y-distance});
        await page.locator(selector).dispatchEvent(cancel?'pointercancel':'pointerup',{pointerId:9,isPrimary:true,pointerType:'touch',clientX:x,clientY:y-distance});
      }
    };
    await drag('#plartwrap',100,true);
    await page.waitForFunction(()=>!document.getElementById('player-full').classList.contains('drag-preview'),null,{polling:100});
    assert.equal(await page.locator('#player-full.on').count(),0,'cancelled drag stays compact');
    await drag('#plartwrap',90);
    await page.locator('#player-full.on').waitFor();
    await page.waitForFunction(()=>!document.getElementById('player-full').classList.contains('drag-preview'),null,{polling:100});

    await page.locator('#pfclose').waitFor();
    await page.waitForTimeout(350);
    if(out)await page.screenshot({path:path.join(out,`${engine}-fullscreen.png`)});
    await page.getByRole('button',{name:'Equalizer',exact:true}).tap();
    await page.waitForFunction(()=>{
      const panel=document.querySelector('#pf-eq'),heading=document.querySelector('#player-full .pf-text'),seek=document.querySelector('#pfseek');
      if(!panel||!heading||!seek)return false;
      const p=panel.getBoundingClientRect(),h=heading.getBoundingClientRect(),s=seek.getBoundingClientRect();
      return p.top>=h.bottom-1&&p.bottom<=s.top+1;
    },null,{polling:50});
    if(out)await page.screenshot({path:path.join(out,`${engine}-equalizer.png`)});
    await page.getByRole('slider',{name:'60 Hz gain',exact:true}).fill('8');
    await page.waitForFunction(()=>window.__eqFilters[0]?.gain.value>7,null,{polling:100});
    const response=await page.evaluate(()=>{
      const magnitude=new Float32Array(1),phase=new Float32Array(1);
      window.__eqFilters[0].getFrequencyResponse(new Float32Array([40]),magnitude,phase);return magnitude[0];
    });
    assert(response>1.5,'EQ changes the real audio filter response');
    const beforeBypass=await page.evaluate(()=>({count:window.__audioElements.length,source:window.__audioElements.find(audio=>audio.crossOrigin==='anonymous'&&audio.src)?.src}));
    assert(beforeBypass.source,'EQ graph has a source to restore');
    await page.getByRole('button',{name:'Bypass',exact:true}).tap();
    await page.waitForFunction(()=>window.__eqFilters[0]?.context.state==='closed',null,{polling:100});
    await page.waitForFunction(({count,source})=>{
      const restored=window.__audioElements.slice(count);
      return restored.length>=2&&restored.some(audio=>audio.src===source&&audio.crossOrigin!=='anonymous');
    },beforeBypass,{polling:100});
    await page.locator('#pf-eq-close').tap();

    await page.locator('#pfclose').tap();
    await nav.getByRole('button',{name:'Downloads',exact:true}).tap();
    await page.locator('.songrow').first().waitFor();
    const navBox=await nav.boundingBox(),barBox=await page.locator('#player').boundingBox();
    assert(navBox&&barBox&&Math.abs(barBox.y+barBox.height-navBox.y)<=5,'compact player sits directly above mobile navigation');
    await nav.getByRole('button',{name:'Settings',exact:true}).tap();
    if(out)await page.screenshot({path:path.join(out,`${engine}-settings.png`)});
    const settingsIdentity=page.locator('.settings-identity');
    assert.equal(await settingsIdentity.evaluate(el=>getComputedStyle(el,'::before').content),'none','profile text must not inherit the website header presence dot');
    assert(await page.locator('.signed-in').evaluate(el=>el.getBoundingClientRect().height<80),'profile card should stay compact on a phone');
    await page.getByRole('button',{name:/Appearance & layout/}).tap();
    assert.equal(await page.locator('.sheet-body > h3').first().evaluate(el=>getComputedStyle(el).borderTopWidth),'0px','Settings title and first section should not have duplicate dividers');
    const customAccent=page.getByLabel('Custom accent colour');
    await customAccent.evaluate(el=>{el.value='#123456';el.dispatchEvent(new Event('input',{bubbles:true}));});
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),'#123456','custom accent picker applies the selected colour');
    assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent-ink').trim()),'#ffffff','dark custom accents receive readable foreground contrast');
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('hl.player.appearance.v1')).customAccent),'#123456','custom accent persists on this device');
    await page.getByRole('radio',{name:'Mint'}).tap();
    const artMotion=page.getByRole('switch',{name:'Subtle artwork motion'});
    await artMotion.uncheck();
    await page.waitForFunction(()=>document.documentElement.dataset.artmotion==='off');
    await artMotion.check();
    await page.waitForFunction(()=>document.documentElement.dataset.artmotion==='on');
    await page.getByRole('button',{name:'Close settings',exact:true}).tap();
    assert(snapshots.size>0,'library snapshot persisted before offline relaunch');
    offline=true;remoteRequests=0;
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.documentElement.dataset.artmotion==='on');
    await page.locator('#btn-shuffle-mobile').waitFor();
    await nav.getByRole('button',{name:'Downloads',exact:true}).tap();
    await page.locator('.songrow').first().waitFor();
    await page.locator('#btn-shuffle-mobile').tap();
    await page.waitForFunction(()=>document.getElementById('plplay')?.getAttribute('aria-label')==='Pause');
    await page.waitForFunction(()=>document.getElementById('plart')?.naturalWidth>1,null,{polling:100});
    assert(await page.evaluate(()=>window.__audioSources.some(src=>src.includes('/kept/'))),'offline media reads the kept file');
    await page.locator('#plplay').tap();
    await page.waitForTimeout(300);
    assert(remoteRequests<20,'offline startup must not enter a request/retry loop');
    if(errors.length)console.error('full app errors',JSON.stringify(errors));
    assert.deepEqual(errors,[],'no unhandled full-app errors');
    if(out)await page.screenshot({path:path.join(out,`${engine}-offline.png`)});
    console.log(`PASS ${engine}: real Subsonic playlist refresh; playlist/album/song audio downloads; playback; fullscreen; persisted offline cold launch/local playback; bounded failures`);
    await page.close();
   }finally{await browser.close();}
  }
  if(process.env.HL_WEB_JOURNEY==='1')for(const engine of (process.env.HL_BROWSER||'chromium').split(',')){
   offline=false;
   const browser=await engines[engine].launch();
   try{
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:'block'});
    page.setDefaultTimeout(10000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/site/`,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>typeof libAll!=='undefined'&&libAll.length>=3);
    await page.locator('#btn-shuffle').tap();
    await page.waitForFunction(()=>typeof playerAudio!=='undefined'&&!playerAudio.paused);
    await page.locator('#plplay').tap();
    await page.waitForTimeout(400);
    await page.locator('#pltitle').tap();
    await page.locator('#player-full.on').waitFor().catch(async error=>{console.error('website state',await page.evaluate(()=>({playingId,errors:document.getElementById('toast')?.textContent,cls:document.getElementById('player-full').className,click:typeof document.getElementById('plmeta').onclick})));throw error;});
    await page.waitForTimeout(350);
    if(out)await page.screenshot({path:path.join(out,`${engine}-website-fullscreen.png`)});
    await page.locator('#pfeq').tap();
    await page.locator('#pf-eq-bands input').first().waitFor();
    await page.locator('#pf-eq-close').tap();
    await page.locator('#pfclose').tap();
    await page.waitForFunction(()=>!document.body.classList.contains('fullplayer'));
    assert.deepEqual(errors,[],'website has no unhandled page errors');
    console.log(`PASS ${engine} website: real library, header shuffle/media playback, fullscreen and EQ panel/close`);
    await page.close();
   }finally{await browser.close();}
  }
 }finally{
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  backend.stdin.write('{"action":"stop"}\n');backend.stdin.end();
  await new Promise(resolve=>backend.once('exit',resolve));
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
