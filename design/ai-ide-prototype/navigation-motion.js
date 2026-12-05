/* Native DOM/WAAPI adaptation of the user's NVP navigation-motion.js/view-motion.js.
 * Selection backgrounds move independently of labels. No HTML strings or action handlers.
 */
(() => {
  'use strict';
  if (window.IDEMotion?.version === 'nvp-native-1') return;
  const states = new WeakMap(), roots = new Set();
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const duration = 160, easing = 'cubic-bezier(.2,.8,.2,1)';
  const reduced = root => media.matches || !!root.closest('.no-motion') || document.body?.classList.contains('no-motion');
  const pageNode = root => root.querySelector('.page-host > .page, .page-host > .chat-screen') || root.querySelector('.page-host');
  const detailNode = root => root.querySelector('.providers-layout > .stack');
  const selection = (root, kind) => kind === 'sidebar'
    ? root.querySelector('.sidebar .nav-row[aria-current="page"], .sidebar .nav-row.active') || root.querySelector('.sidebar .thread-row.selected')
    : root.querySelector('.provider-nav .provider-item.selected, .provider-nav .provider-item[aria-selected="true"]');
  function rect(node) {
    if (!node?.isConnected) return null;
    const r = node.getBoundingClientRect();
    return [r.left,r.top,r.width,r.height].every(Number.isFinite) && r.width > 0 && r.height > 0
      ? {left:r.left,top:r.top,width:r.width,height:r.height} : null;
  }
  function opacity(node) {
    const value = node ? Number.parseFloat(getComputedStyle(node).opacity) : 1;
    return Number.isFinite(value) ? Math.min(1,Math.max(0,value)) : 1;
  }
  function getState(root) {
    let state = states.get(root);
    if (state) return state;
    state = {root,ready:false,pageKey:null,providerKey:null,slots:{},fades:{},markerAnimations:new Set(),observer:null};
    state.onScroll = () => sync(state);
    root.addEventListener('scroll',state.onScroll,{capture:true,passive:true});
    state.observer = new ResizeObserver(() => sync(state));
    states.set(root,state); roots.add(root); return state;
  }
  function cancelFade(state, channel) {
    const current = state.fades[channel];
    if (!current) return;
    state.fades[channel] = null;
    current.animation.cancel();
  }
  function cancelMarkers(state) {
    for (const animation of state.markerAnimations) animation.cancel();
    state.markerAnimations.clear();
    for (const slot of Object.values(state.slots)) slot.animation = null;
  }
  function fadeState(state, channel, node) {
    const current = state.fades[channel];
    const active = !!(current && current.node === node && current.animation.playState !== 'finished' && current.animation.playState !== 'idle');
    return {active,opacity:opacity(node),remaining:active ? Math.max(0,current.deadline-performance.now()) : 0};
  }
  function capture(root) {
    if (!(root instanceof Element)) return null;
    const state = getState(root), sidebar = root.querySelector('.sidebar-selection'), provider = root.querySelector('.provider-selection');
    return {pageKey:state.pageKey,providerKey:state.providerKey,
      sidebar:rect(sidebar) || rect(selection(root,'sidebar')),
      provider:rect(provider) || rect(selection(root,'provider')),
      page:fadeState(state,'page',pageNode(root)),
      details:fadeState(state,'details',detailNode(root))};
  }
  function layoutSlot(slot) {
    const target = rect(slot.target), host = rect(slot.host);
    if (!target || !host) {slot.marker.hidden=true;return null;}
    slot.marker.hidden=false;
    Object.assign(slot.marker.style,{
      left:(target.left-host.left-slot.host.clientLeft+slot.host.scrollLeft)+'px',
      top:(target.top-host.top-slot.host.clientTop+slot.host.scrollTop)+'px',
      width:target.width+'px',height:target.height+'px'
    });
    slot.expected = target; return target;
  }
  const changedRect = (a,b) => !a || !b || ['left','top','width','height'].some(k=>Math.abs(a[k]-b[k])>.5);
  function sync(state) {
    if (!state.root.isConnected) {dispose(state.root);return;}
    for (const slot of Object.values(state.slots)) {
      const next = rect(slot.target);
      if (!changedRect(slot.expected,next)) continue;
      if (slot.animation) {state.markerAnimations.delete(slot.animation);slot.animation.cancel();slot.animation=null;}
      layoutSlot(slot); // Direct resize/scroll: snap the background, never tween layout.
    }
  }
  function mountMarker(state,kind,previous) {
    const root=state.root, target=selection(root,kind);
    const host=kind==='sidebar' ? target?.closest('.sidebar-scroll') || root.querySelector('.sidebar') : root.querySelector('.provider-nav');
    if (!host || !target || !rect(target)) return;
    const className=kind==='sidebar'?'sidebar-selection':'provider-selection';
    host.querySelector(':scope > .'+className)?.remove();
    host.querySelectorAll('.motion-selected').forEach(node=>node.classList.remove('motion-selected'));
    host.classList.add(kind==='sidebar'?'sidebar-motion':'provider-motion');
    target.classList.add('motion-selected');
    const marker=document.createElement('span');
    marker.className=className+' ide-selection-marker';marker.setAttribute('aria-hidden','true');
    host.append(marker);
    const slot={host,target,marker,expected:null,animation:null};state.slots[kind]=slot;
    const next=layoutSlot(slot);state.observer.observe(host);
    if (!next || reduced(root) || !previous || !changedRect(previous,next) || typeof marker.animate!=='function') return;
    const animation=marker.animate([
      {transform:`translate(${previous.left-next.left}px,${previous.top-next.top}px) scale(${previous.width/next.width},${previous.height/next.height})`},
      {transform:'translate(0px,0px) scale(1,1)'}
    ],{duration,easing});
    slot.animation=animation;state.markerAnimations.add(animation);
    const done=()=>{state.markerAnimations.delete(animation);if(slot.animation===animation)slot.animation=null;};
    animation.finished.then(done,done);
  }
  function fade(state,channel,node,previous,changed) {
    if (!node || reduced(state.root) || typeof node.animate!=='function') return;
    const continuing=previous?.active && previous.remaining>0;
    if (!changed && !continuing) return;
    // An interrupted render continues from the currently visible opacity and deadline.
    const from=continuing?previous.opacity:0, length=continuing?previous.remaining:duration;
    if (length<1 || from>=.999) return;
    const animation=node.animate([{opacity:from},{opacity:1}],{duration:length,easing:'ease-out'});
    const record={node,animation,deadline:performance.now()+length};state.fades[channel]=record;
    const done=()=>{if(state.fades[channel]===record)state.fades[channel]=null;};
    animation.finished.then(done,done);
  }
  function after(root,snapshot,options={}) {
    if (!(root instanceof Element)) return;
    const state=getState(root), old=snapshot || {}, pageKey=options.pageKey??'', providerKey=options.providerKey??'';
    const pageChanged=state.ready && old.pageKey!==pageKey, providerChanged=state.ready && old.providerKey!==providerKey;
    cancelMarkers(state);cancelFade(state,'page');cancelFade(state,'details');state.observer.disconnect();
    for (const slot of Object.values(state.slots)) {
      slot.marker.remove();slot.target.classList.remove('motion-selected');
      slot.host.classList.remove('sidebar-motion','provider-motion');
    }
    state.slots={};
    mountMarker(state,'sidebar',old.sidebar);mountMarker(state,'provider',old.provider);
    fade(state,'page',pageNode(root),old.page,pageChanged);
    if (!pageChanged && !old.page?.active) fade(state,'details',detailNode(root),old.details,providerChanged);
    state.pageKey=pageKey;state.providerKey=providerKey;state.ready=true;
  }
  function stop(state) {cancelMarkers(state);cancelFade(state,'page');cancelFade(state,'details');sync(state);}
  function dispose(root) {
    const state=states.get(root);if(!state)return;
    stop(state);state.observer.disconnect();root.removeEventListener('scroll',state.onScroll,true);
    for(const slot of Object.values(state.slots)){slot.marker.remove();slot.target.classList.remove('motion-selected');slot.host.classList.remove('sidebar-motion','provider-motion');}
    roots.delete(root);states.delete(root);
  }
  function respectReduction() {for(const root of roots){const state=states.get(root);if(state && reduced(root))stop(state);}}
  media.addEventListener('change',respectReduction);
  const observeBody=()=>{if(document.body)new MutationObserver(respectReduction).observe(document.body,{attributes:true,attributeFilter:['class']});};
  if(document.body)observeBody();else document.addEventListener('DOMContentLoaded',observeBody,{once:true});
  document.fonts?.ready.then(()=>{for(const root of roots){const state=states.get(root);if(state)sync(state);}});
  window.addEventListener('pagehide',()=>{for(const root of [...roots])dispose(root);},{once:true});
  window.IDEMotion=Object.freeze({version:'nvp-native-1',capture,after,dispose});
})();
