// Real touch events against the built app; fake only Tauri/network/audio boundaries.
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert');
const engines=require('./_pw.cjs');
const wave=Buffer.alloc(32044);wave.write('RIFF');wave.writeUInt32LE(32036,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(8000,24);wave.writeUInt32LE(16000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(32000,40);
const root=process.env.HL_PLAYER_DIST || path.join(__dirname,'../player/ui/dist');
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'};
const server=http.createServer((req,res)=>{
  const name=req.url.split('?')[0];
  if(name.endsWith('.wav'))return res.writeHead(200,{'content-type':'audio/wav','content-length':wave.length}).end(wave);
  const file=path.join(root,name==='/'?'index.html':name);
  if(!fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200,{'content-type':types[path.extname(file)]||'application/octet-stream'}).end(fs.readFileSync(file));
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const results=[];
  try {
    for(const engine of (process.env.HL_BROWSER || 'chromium,webkit').split(',')) {
      const browser=await engines[engine].launch();
      try {
        for(const scenario of ['loading','offline','offline-liked','offline-search','offline-artist','empty','scopes']) {
          const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
          page.setDefaultTimeout(6000);
          const errors=[]; page.on('pageerror',e=>errors.push(e.message));
          await page.addInitScript(({scenario})=>{
            const songs=[1,2,3].map(id=>({id:`s${id}`,title:`Song ${id}`,artist:'Artist',album:'Album'}));
            const kept=songs.map(s=>({...s,album:'Album',suffix:'mp3',bytes:100,keptAt:1}));
            const keptOnly=[1,2].map(id=>({id:`k${id}`,title:`Kept ${id}`,artist:'Artist',album:'Album',suffix:'mp3',bytes:100,keptAt:1}));
            const liked=[1,2].map(id=>({id:`l${id}`,title:`Liked ${id}`,artist:'Artist',album:'Album'}));
            const searched=[1,2].map(id=>({id:`q${id}`,title:`Query ${id}`,artist:'Artist',album:'Album'}));
            const artistSongs=[1,2].map(id=>({id:`ar-s${id}`,title:`Artist song ${id}`,artist:'Artist One',album:'Album One'}));
            const likedKept=[{...liked[0],suffix:'mp3',bytes:100,keptAt:1}];
            const searchKept=[{...songs[0],suffix:'mp3',bytes:100,keptAt:1}];
            const artistKept=[{...artistSongs[0],suffix:'mp3',bytes:100,keptAt:1}];
            const artist={id:'ar1',name:'Artist One',albumCount:1,album:[{id:'al1',name:'Album One',artist:'Artist One',songCount:artistSongs.length}]};
            window.__calls=[];window.__plays=[];window.__random=0;
            let released=false,resolveSongs;
            const gate=new Promise(r=>resolveSongs=r);
            window.__releaseSongs=()=>{released=true;resolveSongs();};
            const play=HTMLMediaElement.prototype.play;
            HTMLMediaElement.prototype.play=function(){window.__plays.push(this.src);return play.call(this);};
            const ok=payload=>({'subsonic-response':{status:'ok',version:'1.16.1',...payload}});
            localStorage.setItem('hl.player.accounts',JSON.stringify({version:1,activeId:'fixture',accounts:[{
              id:'fixture',server:'https://music.example.com',username:'fixture',label:'Fixture',form:'password',added:'2026-12-01'
            }]}));
            window.__TAURI__={core:{invoke:async(command,args={})=>{
              window.__calls.push({command,args});
              if(command==='accounts_mode')return 'file';
              if(command==='native_audio_available')return false;
              if(command==='keep_list')return scenario==='scopes'?keptOnly:scenario==='offline'?kept:scenario==='offline-liked'?likedKept:scenario==='offline-search'?searchKept:scenario==='offline-artist'?artistKept:[];
              if(command==='keep_source')return `${location.origin}/kept/${args.songId}.wav`;
              if(command==='cache_get')return JSON.stringify({version:1,savedAt:1,listType:'alphabeticalByName',albums:[],artists:scenario==='offline-artist'?[{id:'ar1',name:'Artist One',albumCount:1}]:[],playlists:[],songs:scenario==='offline'?[{id:'remote-only',title:'Not kept'}]:scenario==='offline-search'?songs:[],starred:{songs:scenario==='offline-liked'?liked:[],artists:[],albums:[]},starredIds:scenario==='offline-liked'?liked.map(song=>song.id):[],details:scenario==='offline-artist'?{albums:{al1:{id:'al1',name:'Album One',artist:'Artist One',song:artistSongs}},artists:{ar1:artist},playlists:{}}:undefined});
              if(command==='subsonic_source')return {url:`${location.origin}/remote/${args.songId}.wav`};
              if(command==='subsonic_request'){
                if(scenario==='offline'||scenario==='offline-liked'||scenario==='offline-search'||scenario==='offline-artist')throw new Error('The server is unreachable');
                const endpoint=args.endpoint;
                if(endpoint==='getAlbumList2')return ok({albumList2:{album:[]}});
                if(endpoint==='getArtists')return ok({artists:{index:scenario==='scopes'?[{name:'A',artist:[{id:artist.id,name:artist.name,albumCount:1}]}]:[]}});
                if(endpoint==='getArtist')return ok({artist});
                if(endpoint==='getAlbum')return ok({album:{id:'al1',name:'Album One',artist:'Artist One',song:artistSongs}});
                if(endpoint==='getPlaylists')return ok({playlists:{playlist:[]}});
                if(endpoint==='getStarred2')return ok({starred2:{song:scenario==='scopes'?liked:[],album:[],artist:[]}});
                if(endpoint==='search3')return ok({searchResult3:{song:searched,album:[],artist:[]}});
                if(endpoint==='getRandomSongs'){
                  window.__random++;
                  if(scenario==='loading'&&!released)await gate;
                  return ok({randomSongs:{song:scenario==='empty'?[]:songs}});
                }
                return ok({});
              }
              return null;
            }}};
          },{scenario});
          await page.goto(`http://127.0.0.1:${server.address().port}/`,{waitUntil:'domcontentloaded',timeout:12000});
          await page.locator('#btn-shuffle-mobile').waitFor();
          let failure;
          try {
            if(scenario==='loading'){
              await page.waitForFunction(()=>window.__random>0);
              await page.locator('[data-view="songs"]').tap();
              await page.locator('#btn-shuffle-mobile').tap();
              await page.evaluate(()=>window.__releaseSongs());
              await page.waitForFunction(()=>window.__plays.length>0);
              assert.equal(await page.evaluate(()=>window.__random),1,'shuffle must share the in-flight song request');
            } else if(scenario==='offline'){
              await page.locator('#btn-shuffle-mobile').tap();
              await page.waitForFunction(()=>window.__plays.length>0);
              const sources=await page.evaluate(()=>window.__plays);
              assert(sources.every(url=>url.includes('/kept/')),'offline shuffle must play kept audio, not remote-only cached rows');
            } else if(scenario==='offline-liked'){
              await page.locator('#libviews [data-view="favorites"]').tap();
              await page.locator('#liblist .songrow').first().waitFor();
              assert.equal(await page.locator('#liblist .songrow').count(),2,'offline Liked still lists every liked song');
              await page.locator('#btn-shuffle-mobile').tap();
              await page.waitForFunction(()=>window.__plays.length>0);
              const sources=await page.evaluate(()=>window.__plays);
              assert.deepEqual(sources.map(url=>new URL(url).pathname),['/kept/l1.wav'],'offline Liked shuffle queues only downloaded liked songs');
              const toast=await page.locator('#toast').textContent();
              assert(toast.includes('Shuffling 1 song'),`offline Liked shuffle reports its kept pool (${toast})`);
            } else if(scenario==='offline-search'){
              await page.locator('#libviews [data-view="songs"]').tap();
              await page.locator('#liblist .songrow').first().waitFor();
              await page.locator('#btn-search').tap();
              await page.locator('.libsearch').fill('song');
              await page.locator('.libsearch').press('Enter');
              await page.waitForFunction(()=>document.querySelectorAll('#liblist .songrow').length===3);
              await page.locator('#btn-shuffle-mobile').tap();
              await page.waitForFunction(()=>window.__plays.length>0);
              const sources=await page.evaluate(()=>window.__plays);
              assert.deepEqual(sources.map(url=>new URL(url).pathname),['/kept/s1.wav'],'offline search shuffle queues only downloaded matches');
              const toast=await page.locator('#toast').textContent();
              assert(toast.includes('Shuffling 1 song'),`offline search shuffle reports its kept pool (${toast})`);
            } else if(scenario==='offline-artist'){
              await page.locator('#libviews [data-view="artists"]').tap();
              await page.getByRole('button',{name:/Artist One/}).tap();
              await page.getByRole('heading',{name:'Artist One',exact:true}).waitFor();
              await page.setViewportSize({width:1280,height:900});
              await page.locator('#btn-shuffle').tap();
              await page.waitForFunction(()=>window.__plays.length>0);
              const sources=await page.evaluate(()=>window.__plays);
              assert.deepEqual(sources.map(url=>new URL(url).pathname),['/kept/ar-s1.wav'],'offline artist shuffle queues only downloaded tracks');
              const toast=await page.locator('#toast').textContent();
              assert(toast.includes('Shuffling 1 song'),`offline artist shuffle reports its kept pool (${toast})`);
            } else if(scenario==='scopes'){
              const nav=page.getByRole('navigation',{name:'Main navigation'});
              for(const name of ['Library','Activity','Downloads','Settings'])
                assert.equal(await nav.getByRole('button',{name,exact:true}).count(),1,`bottom navigation offers ${name}`);
              for(const old of ['Albums','Songs','Artists','Playlists','Liked'])
                assert.equal(await nav.getByRole('button',{name:old,exact:true}).count(),0,`bottom navigation does not duplicate ${old}`);
              const resetPlays=async()=>page.evaluate(()=>{window.__plays.length=0;});
              const assertScoped=async(pattern,count,label)=>{
                await page.waitForFunction(n=>window.__plays.length>0,n=0);
                const src=await page.evaluate(()=>window.__plays[0]);
                assert(pattern.test(src),`${label} shuffle must play its own scope (got ${src})`);
                const toast=await page.locator('#toast').textContent();
                assert(toast.includes(`Shuffling ${count} song`),`${label} shuffle reports its own scope (${toast})`);
              };
              await nav.getByRole('button',{name:'Downloads',exact:true}).tap();
              await page.locator('#liblist .songrow').first().waitFor();
              await resetPlays();
              await page.locator('#btn-shuffle-mobile').tap();
              await assertScoped(/\/kept\/k[12]\.wav$/,'2','Downloads');
              await page.locator('#appnav-queue').tap();
              await page.locator('#playback-panel.open').waitFor();
              await page.locator('#appnav-queue').tap();
              await page.locator('#playback-panel').waitFor({state:'hidden'});
              await page.locator('#libviews [data-view="favorites"]').tap();
              await page.locator('#liblist .songrow').first().waitFor();
              await resetPlays();
              await page.locator('#btn-shuffle-mobile').tap();
              await assertScoped(/\/remote\/l[12]\.wav$/,'2','Liked');
              await page.locator('#libviews [data-view="songs"]').tap();
              await page.locator('#liblist .songrow').first().waitFor();
              await resetPlays();
              await page.locator('#btn-shuffle-mobile').tap();
              await assertScoped(/\/remote\/s[123]\.wav$/,'3','Songs');
              await page.locator('#libviews [data-view="songs"]').tap();
              await page.locator('#btn-search').tap();
              await page.locator('.libsearch').fill('query');
              await page.locator('.libsearch').press('Enter');
              await page.getByText('Query 1',{exact:true}).waitFor();
              await resetPlays();
              await page.locator('#btn-shuffle-mobile').tap();
              await assertScoped(/\/remote\/q[12]\.wav$/,'2','search results');
              await page.locator('#libsearchclose').tap();
              await page.locator('#libviews [data-view="artists"]').tap();
              await page.getByRole('button',{name:/Artist One/}).tap();
              await page.getByRole('heading',{name:'Artist One',exact:true}).waitFor();
              await page.setViewportSize({width:1280,height:900});
              assert.equal(await page.locator('#btn-shuffle').getAttribute('aria-label'),'Shuffle Artist One','artist shuffle title names the open artist');
              await resetPlays();
              await page.locator('#btn-shuffle').tap();
              await assertScoped(/\/remote\/ar-s[12]\.wav$/,'2','artist');
              await page.setViewportSize({width:390,height:844});
              await nav.getByRole('button',{name:'Library',exact:true}).tap();
              await page.waitForFunction(()=>document.querySelector('#libtitle')?.textContent==='Albums');
              assert.equal(await nav.getByRole('button',{name:'Library',exact:true}).getAttribute('aria-current'),'page','Library destination shows the library root');
            } else {
              await page.locator('#btn-shuffle-mobile').tap();
              await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('No songs'));
            }
            if(scenario!=='empty')await page.waitForFunction(()=>document.querySelector('#plplay')?.getAttribute('aria-label')==='Pause');
            assert.deepEqual(errors,[],'no page errors');
          } catch(e){failure=e.message;}
          results.push({engine,scenario,result:failure?'FAIL':'PASS',detail:failure});
          console.log(JSON.stringify(results.at(-1)));
          await page.close();
        }
      } finally {await browser.close();}
    }
  } finally {await new Promise(r=>server.close(r));}
  assert(results.every(r=>r.result==='PASS'),'Header shuffle regressions');
})().catch(e=>{console.error(e);process.exitCode=1;});
