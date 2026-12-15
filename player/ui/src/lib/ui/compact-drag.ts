/** Compact artwork/title are drag handles; transport and seek controls retain their input. */
export function bindCompactDrag(bar: HTMLElement, open: () => void): () => void {
  const full = bar.ownerDocument.getElementById('player-full');
  if (!full) return () => {};
  let start: { id: number; x: number; y: number; time: number; distance: number; active: boolean } | null = null;
  let animation: Animation | null = null;
  let shield = 0;
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reset = () => { full.classList.remove('drag-preview'); full.style.removeProperty('transform'); };
  const down = (e: PointerEvent) => {
    if (!e.isPrimary || e.button > 0 || full.classList.contains('on')) return;
    const target = e.target as Element;
    if (target.closest('input,a,button,select,[role="slider"]') && !target.closest('#plartwrap,.pmeta-open')) return;
    animation?.cancel(); reset();
    start = { id:e.pointerId, x:e.clientX, y:e.clientY, time:performance.now(), distance:0, active:false };
  };
  const move = (e: PointerEvent) => {
    const s = start; if (!s || s.id !== e.pointerId) return;
    const dy = s.y-e.clientY, dx = Math.abs(e.clientX-s.x);
    if (!s.active) {
      if (Math.max(Math.abs(dy),dx)<8) return;
      if (dy<=0 || dx>dy) { start=null; return; }
      s.active=true; try { bar.setPointerCapture?.(e.pointerId); } catch { /* pointer already cancelled */ }
      full.classList.add('drag-preview');
    }
    s.distance=Math.max(0,dy);
    full.style.transform=`translateY(${Math.max(0,innerHeight-s.distance)}px)`;
    e.preventDefault();
  };
  const finish = (e: PointerEvent, cancel=false) => {
    const s=start; if (!s || s.id!==e.pointerId) return; start=null;
    if (!s.active) return;
    shield=performance.now()+450;
    const distance=Math.max(0,s.y-e.clientY);
    const velocity=distance/Math.max(1,performance.now()-s.time);
    const commit=!cancel && (distance>=64 || (distance>=24 && velocity>.45));
    const from=full.style.transform;
    if (commit) open();
    animation=full.animate([{transform:from},{transform:commit?'translateY(0)':'translateY(100%)'}],
      {duration:reduced()?0:commit?240:180,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'});
    const current=animation;
    void current.finished.then(()=>{if(animation===current){reset();current.cancel();animation=null;}}).catch(()=>{});
    try { bar.releasePointerCapture?.(e.pointerId); } catch { /* released by the browser */ }
  };
  const up=(e:PointerEvent)=>finish(e);
  const cancel=(e:PointerEvent)=>finish(e,true);
  const click=(e:Event)=>{if(performance.now()<shield){e.preventDefault();e.stopPropagation();}};
  bar.addEventListener('pointerdown',down);
  bar.addEventListener('pointermove',move,{passive:false});
  bar.addEventListener('pointerup',up);bar.addEventListener('pointercancel',cancel);
  bar.addEventListener('click',click,true);
  return ()=>{animation?.cancel();reset();bar.removeEventListener('pointerdown',down);bar.removeEventListener('pointermove',move);bar.removeEventListener('pointerup',up);bar.removeEventListener('pointercancel',cancel);bar.removeEventListener('click',click,true);};
}
