import {describe,it,expect} from 'vitest';
import {audioEnvelope} from './envelope';
describe('compact audio waveform',()=>{
  it('normalizes each track independently while preserving quiet passages',()=>{
    const render=(scale:number)=>audioEnvelope({length:1024,numberOfChannels:1,getChannelData:()=>Float32Array.from({length:1024},(_,i)=>(i<512?.1:.5)*scale)} as unknown as AudioBuffer);
    const loud=render(1),quiet=render(.1);
    expect(loud[10]).toBeLessThan(loud[400]!*.2);
    expect(loud[400]).toBe(1);
    quiet.forEach((value,i)=>expect(value).toBeCloseTo(loud[i]!,5));
  });
  it('keeps genuine silence flat',()=>{
    const wave=audioEnvelope({length:1024,numberOfChannels:1,getChannelData:()=>new Float32Array(1024)} as unknown as AudioBuffer);
    expect(wave.every(value=>value===0)).toBe(true);
  });
});
