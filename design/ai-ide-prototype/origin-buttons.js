// Origin Button interaction from 21st.dev (@lyanchouss / @edwinvakayil).
// Native DOM adaptation: buttons, links, forms and their existing click handlers stay native.
// White actions stay static; Origin is reserved for dark utility controls.
const selector = '.origin-button.origin-utility';
const whiteSelector = 'button.primary:not(.nav-row),.team-summary .actions button.icon-btn,.send-split > button,button.send';
const origins = new WeakMap();
const sizes = new WeakMap();
const active = new Set();

const eligible = button => button && !button.matches(whiteSelector) && !button.matches(':disabled,[aria-disabled="true"],[aria-busy="true"]');
const findButton = target => target instanceof Element ? target.closest(selector) : null;

function clear(button) {
  observer.unobserve(button);
  active.delete(button);
}

function measure(button, measured) {
  if (!button.isConnected) { clear(button); return; }
  const rect = measured || button.getBoundingClientRect();
  sizes.set(button,{width:rect.width,height:rect.height});
  const origin = origins.get(button) || {x: 0.5, y: 0.5};
  const x = origin.x * rect.width, y = origin.y * rect.height;
  const diameter = Math.ceil(2 * Math.max(
    Math.hypot(x, y), Math.hypot(rect.width - x, y),
    Math.hypot(x, rect.height - y), Math.hypot(rect.width - x, rect.height - y)
  )) + 4;
  for(const [name,value] of [['--origin-x',x+'px'],['--origin-y',y+'px'],['--origin-cover',diameter+'px']]) {
    if(button.style.getPropertyValue(name)!==value)button.style.setProperty(name,value);
  }
}

const observer = new ResizeObserver(entries => entries.forEach(entry => {
  const box=entry.borderBoxSize?.[0],previous=sizes.get(entry.target);
  if(box&&previous?.width===box.inlineSize&&previous?.height===box.blockSize)return;
  measure(entry.target,box?{width:box.inlineSize,height:box.blockSize}:null);
}));

function start(button, event) {
  if (!eligible(button)) return;
  // Keep the entry point stable through pointerdown/focus; retargeting a live
  // fill makes it jump, especially on small close controls.
  if (active.has(button)) return;
  const rect = button.getBoundingClientRect();
  origins.set(button, event ? {
    x: rect.width ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0.5,
    y: rect.height ? Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) : 0.5
  } : {x: 0.5, y: 0.5});
  measure(button,rect);
  active.add(button);
  observer.observe(button);
}

function finish(button) {
  if (button && !button.matches(':hover,:focus-visible')) clear(button);
}

// Delegation covers new dialog buttons and pages mounted after API responses.
document.addEventListener('pointerover', event => {
  const button = findButton(event.target);
  if (!button || event.relatedTarget instanceof Node && button.contains(event.relatedTarget)) return;
  start(button, event);
});
document.addEventListener('pointerdown', event => {
  if (event.button === 0) start(findButton(event.target), event);
});
document.addEventListener('pointerout', event => {
  const button = findButton(event.target);
  if (!button || event.relatedTarget instanceof Node && button.contains(event.relatedTarget)) return;
  finish(button);
});
document.addEventListener('pointercancel', event => finish(findButton(event.target)));
document.addEventListener('focusin', event => {
  const button = findButton(event.target);
  if (button?.matches(':focus-visible')) start(button);
});
document.addEventListener('focusout', event => finish(findButton(event.target)));
document.addEventListener('keydown', event => {
  if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) start(findButton(event.target));
});
// Re-measure only active controls when a font or its label changes their size.
document.fonts?.ready.then(() => active.forEach(button=>measure(button)));

// Delegation also covers dynamically mounted dark utility actions; white actions are excluded.
function markOriginUtilities(){for(const button of document.querySelectorAll(".composer-tools button.icon-btn,.node-head [data-action=role-edit],.account-table [data-action=account-edit]"))if(!button.matches(whiteSelector))button.classList.add("origin-button","origin-utility");}
markOriginUtilities();
const originMountObserver=new MutationObserver(markOriginUtilities);
for(const root of document.querySelectorAll("#app,#portal"))originMountObserver.observe(root,{childList:true,subtree:true});


