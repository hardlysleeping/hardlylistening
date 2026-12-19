import { clearPlayerFrame, paintPlayerFrame, settlePlayer } from "./player-transition";

/** Compact artwork/title are drag handles; transport and seek controls retain their input. */
export function bindCompactDrag(bar: HTMLElement, open: () => void): () => void {
  const full = bar.ownerDocument.getElementById('player-full');
  if (!full) return () => {};
  let start: { id: number; x: number; y: number; time: number; distance: number; active: boolean } | null = null;
  let settling = false;
  let shield = 0;
  const reset = () => { full.classList.remove('drag-preview'); clearPlayerFrame(full); };
  const down = (e: PointerEvent) => {
    if (!e.isPrimary || e.button > 0 || settling || full.classList.contains('on')) return;
    const target = e.target as Element;
    if (target.closest('input,a,button,select,[role="slider"]') && !target.closest('#plartwrap,.pmeta-open')) return;
    reset();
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
    paintPlayerFrame(full, s.distance / Math.max(1, bar.getBoundingClientRect().top));
    e.preventDefault();
  };
  const finish = (e: PointerEvent, cancel=false) => {
    const s=start; if (!s || s.id!==e.pointerId) return; start=null;
    if (!s.active) return;
    shield=performance.now()+450;
    const distance=Math.max(0,s.y-e.clientY);
    const velocity=distance/Math.max(1,performance.now()-s.time);
    const commit=!cancel && (distance>=64 || (distance>=24 && velocity>.45));
    const progress = Math.min(1, s.distance / Math.max(1, bar.getBoundingClientRect().top));
    settling = true;
    if (commit) open();
    void settlePlayer(full, progress, commit ? 1 : 0).finally(() => {
      reset();
      settling = false;
    });
    try { bar.releasePointerCapture?.(e.pointerId); } catch { /* released by the browser */ }
  };
  const up=(e:PointerEvent)=>finish(e);
  const cancel=(e:PointerEvent)=>finish(e,true);
  const click=(e:Event)=>{if(performance.now()<shield){e.preventDefault();e.stopPropagation();}};
  bar.addEventListener('pointerdown',down);
  bar.addEventListener('pointermove',move,{passive:false});
  bar.addEventListener('pointerup',up);bar.addEventListener('pointercancel',cancel);
  bar.addEventListener('click',click,true);
  return ()=>{reset();bar.removeEventListener('pointerdown',down);bar.removeEventListener('pointermove',move);bar.removeEventListener('pointerup',up);bar.removeEventListener('pointercancel',cancel);bar.removeEventListener('click',click,true);};
}
