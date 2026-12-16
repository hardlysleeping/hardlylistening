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
        for(const scenario of ['loading','offline','empty']) {
          const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
          page.setDefaultTimeout(6000);
          const errors=[]; page.on('pageerror',e=>errors.push(e.message));
          await page.addInitScript(({scenario})=>{
            const songs=[1,2,3].map(id=>({id:String(id),title:`Song ${id}`,artist:'Artist'}));
            const kept=songs.map(s=>({...s,album:'Album',suffix:'mp3',bytes:100,keptAt:1}));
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
              if(command==='keep_list')return scenario==='offline'?kept:[];
              if(command==='keep_source')return `${location.origin}/kept/${args.songId}.wav`;
              if(command==='cache_get')return JSON.stringify({version:1,savedAt:1,listType:'alphabeticalByName',albums:[],artists:[],playlists:[],songs:scenario==='offline'?[{id:'remote-only',title:'Not kept'}]:[],starred:{songs:[],artists:[],albums:[]},starredIds:[]});
              if(command==='subsonic_source')return {url:`${location.origin}/remote/${args.songId}.wav`};
              if(command==='subsonic_request'){
                if(scenario==='offline')throw new Error('The server is unreachable');
                const endpoint=args.endpoint;
                if(endpoint==='getAlbumList2')return ok({albumList2:{album:[]}});
                if(endpoint==='getArtists')return ok({artists:{index:[]}});
                if(endpoint==='getPlaylists')return ok({playlists:{playlist:[]}});
                if(endpoint==='getStarred2')return ok({starred2:{song:[],album:[],artist:[]}});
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
            } else {
              await page.locator('#btn-shuffle-mobile').tap();
              await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('No songs'));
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
