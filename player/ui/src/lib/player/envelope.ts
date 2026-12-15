/** Same RMS envelope as the website, decoded off the output device at a phone-friendly rate. */
export function audioEnvelope(buffer: AudioBuffer): Float32Array {
  const out=new Float32Array(512), channels=Array.from({length:Math.min(2,buffer.numberOfChannels)},(_,i)=>buffer.getChannelData(i));
  for(let i=0;i<out.length;i++){
    const a=Math.floor(i*buffer.length/out.length),b=Math.floor((i+1)*buffer.length/out.length);
    let sum=0,count=0;
    for(let j=a;j<b;j++)for(const channel of channels){sum+=channel[j]!**2;count++;}
    out[i]=count?Math.sqrt(sum/count):0;
  }
  const max=Math.max(...out);
  if(max>.0001)for(let i=0;i<out.length;i++)out[i]=Math.pow(out[i]!/max,1.4);
  return out;
}

let decoding: Promise<unknown>=Promise.resolve();
/** Serialized decodes bound peak memory; aborts stop stale network work. No output AudioContext. */
export function loadEnvelope(url:string,signal:AbortSignal):Promise<Float32Array|null>{
  const task=decoding.catch(()=>{}).then(async()=>{
    if(signal.aborted)return null;
    const response=await fetch(url,{signal});if(!response.ok)return null;
    const limit=32*1024*1024;
    if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel();return null;}
    const reader=response.body?.getReader();if(!reader)return null;
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();return null;}chunks.push(value);}
    if(signal.aborted)return null;
    const bytes=new Uint8Array(size);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}
    const context=new OfflineAudioContext(1,1,8000);
    const buffer=await context.decodeAudioData(bytes.buffer);
    return signal.aborted?null:audioEnvelope(buffer);
  }).catch(()=>null);
  decoding=task;return task;
}
