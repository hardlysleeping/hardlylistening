export const EQ_FREQUENCIES=[60,170,350,1000,3500,10000];
export const EQ_LABELS=['60 Hz','170 Hz','350 Hz','1 kHz','3.5 kHz','10 kHz'];
export interface EqualizerSettings { enabled:boolean; gains:number[]; loudness:boolean; }
export function equalizerSettings(value:unknown):EqualizerSettings {
  const raw=(value&&typeof value==='object'?value:{}) as Partial<EqualizerSettings>;
  return {enabled:raw.enabled===true,loudness:raw.loudness===true,gains:EQ_FREQUENCIES.map((_,i)=>Math.max(-12,Math.min(12,Number(raw.gains?.[i])||0)))};
}
/** One graph for both buffers: a warmed track receives exactly the current curve. */
export class Equalizer {
  #context:AudioContext;
  #bands:BiquadFilterNode[];
  #bass:BiquadFilterNode;
  #air:BiquadFilterNode;
  #headroom:GainNode;
  #limiter:DynamicsCompressorNode;
  #sources:MediaElementAudioSourceNode[]=[];
  constructor(elements:HTMLAudioElement[]){
    this.#context=new AudioContext();
    this.#bands=EQ_FREQUENCIES.map((frequency,i)=>{
      const filter=this.#context.createBiquadFilter();filter.frequency.value=frequency;
      filter.type=i===0?'lowshelf':i===5?'highshelf':'peaking';filter.Q.value=1;return filter;
    });
    this.#bass=this.#context.createBiquadFilter();this.#bass.type='lowshelf';this.#bass.frequency.value=120;
    this.#air=this.#context.createBiquadFilter();this.#air.type='highshelf';this.#air.frequency.value=3500;
    this.#headroom=this.#context.createGain();
    const limiter=this.#limiter=this.#context.createDynamicsCompressor();limiter.threshold.value=-1;limiter.ratio.value=20;
    const nodes:AudioNode[]=[...this.#bands,this.#bass,this.#air,this.#headroom,limiter,this.#context.destination];
    for(let i=0;i<nodes.length-1;i++)nodes[i]!.connect(nodes[i+1]!);
    for(const element of elements){const source=this.#context.createMediaElementSource(element);source.connect(this.#bands[0]!);this.#sources.push(source);}
  }
  apply(settings:EqualizerSettings):void{
    const ramp=(param:AudioParam,value:number)=>param.setTargetAtTime(value,this.#context.currentTime,.015);
    ramp(this.#limiter.ratio, settings.enabled?20:1);
    ramp(this.#limiter.threshold, settings.enabled?-1:0);
    const gains=settings.enabled?settings.gains:EQ_FREQUENCIES.map(()=>0);
    this.#bands.forEach((filter,i)=>ramp(filter.gain,gains[i]??0));
    const loud=settings.enabled&&settings.loudness;
    ramp(this.#bass.gain,loud?6:0);ramp(this.#air.gain,loud?-2.5:0);
    ramp(this.#headroom.gain,Math.pow(10,-(Math.max(0,...gains)+(loud?6:0))/20));
    this.resume();
  }
  resume():void{if(this.#context.state==='suspended')void this.#context.resume().catch(()=>{});}
  destroy():void{for(const source of this.#sources)source.disconnect();void this.#context.close().catch(()=>{});}
}
