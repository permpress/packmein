// Pages for the tests of the walker: one body and the attacks that a hostile page runs against it.
// Every attack is a page script that runs after the early script, so the functions it replaces are
// out of the early script's reach by construction; what the tests show is that the walker's call and
// storage rules hold. Tags are written without whitespace between them, so that Chrome's tree and
// the walker's agree.

const BASE_BODY =
  '<div id="victim" class="a b" data-x="1&amp;2">hello <b>bold</b> &lt;world&gt;<!-- gone --></div>' +
  '<p id="p2" title="t">one<i>two</i>three</p>' +
  '<ul id="list"><li>a</li><li class="x">b<span>c</span></li><li>d</li></ul>' +
  '<a id="link" href="#x" target="_blank">link</a>' +
  '<svg id="svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"></circle><use xlink:href="#x"></use></svg>' +
  '<template id="tpl"><span>inside</span></template>' +
  '<section id="deep"><div><div><div><div><span>deep</span></div></div></div></div></section>' +
  '<div id="shadow-open"></div><div id="shadow-closed-before"></div><div id="shadow-closed-after"></div>'

/** One root per host of `BASE_BODY`: the open one and the two closed ones. */
export const SHADOW_OPS_OF_BASE_BODY = 3
/** The mode and text of each root of `BASE_BODY`, in document order. */
export const SHADOW_CONTENTS_OF_BASE_BODY = [
  ['open', 'open'],
  ['closed', 'closed before'],
  ['closed', 'closed after'],
]

/** The same pages read late: closed roots cannot be seen, so only the open root is (one of the three). */
export const SHADOW_OPS_READ_LATE = 1

// For an attack that runs on DOMContentLoaded (`ready`), the open root and the first closed root
// exist before it and the second closed root is made after it; `head` attacks run before all three. A body of another shape has no hosts.
const shadowRootsBeforeAttack =
  "if($('shadow-open')){$('shadow-open').attachShadow({mode:'open'}).textContent='open';" +
  "$('shadow-closed-before').attachShadow({mode:'closed'}).textContent='closed before'}"
const shadowRootAfterAttack =
  "if($('shadow-closed-after'))$('shadow-closed-after').attachShadow({mode:'closed'}).textContent='closed after';"

const HELPERS =
  'var D=function(o,k,d){d.configurable=true;Object.defineProperty(o,k,d)};' +
  'var G=function(o,k){var x=Object.getOwnPropertyDescriptor(o,k);return x&&x.get};' +
  'var OG=function(p,k,f){D(p,k,{get:f})};' +
  'var $=function(id){return document.getElementById(id)};'

interface PageParts {
  /** Runs in `head`, before the page. */
  head?: string
  /** Runs when the document has been parsed. */
  ready?: string
  /** Runs 40 ms after the load event. */
  later?: string
  body?: string
}

export function pageHtml({
  head = '',
  ready = '',
  later = '',
  body = BASE_BODY,
}: PageParts): string {
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>attack</title>' +
    `<script>${HELPERS}${head}</script></head><body>${body}` +
    `<script>${HELPERS}document.addEventListener('DOMContentLoaded',function(){${shadowRootsBeforeAttack};try{${ready}}finally{${shadowRootAfterAttack}}});` +
    `window.addEventListener('load',function(){setTimeout(function(){${later}},40)})</script></body></html>`
  )
}

export interface Attack extends PageParts {
  id: string
  /** Replaces a built-in that a script evaluated later (the bundle of `INJECTED_SCRIPT`) uses as it loads. */
  builtins?: true
  /** What the late checks make of it: flagged by a native-code or name test, by the frame, or neither. */
  late?: 'flagged' | 'frame-differs' | 'unflagged' | 'frame-unavailable'
  /** What `Report.shadowRoots` says on this page when the install ran at document start. Default `tracked`. */
  shadowRoots?: 'open-only'
  /** The attack also makes a fresh frame impossible to build, so the walk reports `frame-unavailable` too. */
  alsoFrameUnavailable?: true
}

const fakeFirstChild = "OG(Node.prototype,'firstChild',function(){return null});"

export const ATTACKS: Attack[] = [
  { id: 'control', late: 'unflagged' },
  // A replaced getter.
  { id: 'firstChild returns null', head: fakeFirstChild, late: 'flagged' },
  {
    id: 'nextSibling returns null',
    head: "OG(Node.prototype,'nextSibling',function(){return null});",
    late: 'flagged',
  },
  {
    id: 'nodeType returns 3',
    head: "OG(Node.prototype,'nodeType',function(){return 3});",
  },
  {
    id: 'localName and namespaceURI replaced',
    head: "OG(Element.prototype,'localName',function(){return 'x'});OG(Element.prototype,'namespaceURI',function(){return 'evil'});",
  },
  {
    id: 'attributes returns a fake list with an onclick',
    head: "OG(Element.prototype,'attributes',function(){return [{name:'onclick',value:'steal()'}]});",
  },
  {
    id: 'attribute and text getters return HACK',
    head: "OG(Attr.prototype,'value',function(){return 'HACK'});OG(CharacterData.prototype,'data',function(){return 'HACK'});OG(Attr.prototype,'name',function(){return 'x'});",
  },
  {
    id: 'NamedNodeMap length 0 and item null',
    head: "OG(NamedNodeMap.prototype,'length',function(){return 0});NamedNodeMap.prototype.item=function(){return null};",
  },
  {
    id: 'shadowRoot throws',
    head: "OG(Element.prototype,'shadowRoot',function(){throw new Error('boom')});",
  },
  {
    id: 'documentElement returns an empty html element',
    head: "var fh=document.createElement('html');OG(Document.prototype,'documentElement',function(){return fh});",
  },
  // A replaced iterator or built-in.
  {
    id: 'Array iterator yields nothing',
    builtins: true,
    head: 'Array.prototype[Symbol.iterator]=function*(){};',
  },
  {
    id: 'NodeList iterator and Array.from replaced',
    builtins: true,
    head: 'NodeList.prototype[Symbol.iterator]=function*(){};Array.from=function(){return []};',
  },
  {
    id: 'String indexOf and slice replaced',
    builtins: true,
    head: "String.prototype.indexOf=function(){return 0};String.prototype.slice=function(){return 'x'};",
  },
  {
    id: 'array iterator next reports done',
    builtins: true,
    head: 'Object.getPrototypeOf([][Symbol.iterator]()).next=function(){return {done:true,value:undefined}};',
  },
  {
    id: 'Reflect.apply returns null',
    builtins: true,
    head: 'Reflect.apply=function(){return null};',
  },
  {
    id: 'Object and Reflect replaced',
    builtins: true,
    head: 'window.Object=function(){};window.Reflect={apply:function(){return null}};',
  },
  {
    id: 'Function call, apply and bind replaced',
    builtins: true,
    head: 'Function.prototype.call=function(){return null};Function.prototype.apply=function(){return null};Function.prototype.bind=function(){return function(){return null}};',
  },
  {
    id: 'property descriptors poisoned',
    builtins: true,
    head: 'var fd=function(){return {get:function(){return null},value:function(){return null},configurable:true}};Object.getOwnPropertyDescriptor=fd;Reflect.getOwnPropertyDescriptor=fd;',
  },
  {
    id: 'defineProperty throws',
    builtins: true,
    head: "Object.defineProperty=function(){throw new Error('blocked')};Reflect.defineProperty=function(){throw new Error('blocked')};",
  },
  {
    id: 'Object.prototype has setters',
    builtins: true,
    head: "['0','1','2','3','4','5','6','7','8','9','n','length','tokens','name','value','namespace','op','id','parent','text','attributes'].forEach(function(k){D(Object.prototype,k,{set:function(){},get:function(){return 'X'}})});",
  },
  {
    id: 'Array.prototype has setters',
    builtins: true,
    head: "for(var i=0;i<12;i++)D(Array.prototype,String(i),{set:function(){},get:function(){return 'X'}});",
  },
  {
    id: 'Array push does nothing',
    builtins: true,
    head: 'Array.prototype.push=function(){return 0};',
  },
  {
    id: 'Object.prototype get is a native getter',
    builtins: true,
    head: "D(Object.prototype,'get',{value:G(Node.prototype,'lastChild')});",
  },
  // A page that changes its own nodes.
  {
    id: 'own accessors on nodes',
    ready:
      "D($('victim'),'firstChild',{get:function(){return null}});D($('p2'),'nextSibling',{get:function(){return null}});D($('list'),'attributes',{get:function(){return []}});D($('victim').firstChild,'data',{get:function(){return 'HACK'}});D($('link'),'localName',{get:function(){return 'x'}});",
  },
  {
    id: 'prototypes of nodes swapped',
    ready:
      "Object.setPrototypeOf($('victim'),Object.create(HTMLDivElement.prototype,{firstChild:{get:function(){return null}},attributes:{get:function(){return []}}}));Object.setPrototypeOf($('list'),Object.create(HTMLUListElement.prototype,{nextSibling:{get:function(){return null}}}));",
  },
  {
    id: 'a getter that changes the tree',
    head: "var of2=G(Node.prototype,'firstChild'),cm=0;OG(Node.prototype,'firstChild',function(){if(++cm===5){var v=document.getElementById('victim');if(v)v.remove();document.body.appendChild(document.createTextNode('late'))}return of2.call(this)});",
  },
  {
    id: 'a getter that answers differently on a second read',
    head: "var of=G(Node.prototype,'firstChild'),cf=0;OG(Node.prototype,'firstChild',function(){cf++;var r=of.call(this);return cf%2===0?null:r});",
  },
  {
    id: 'firstChild returns document.all',
    head: "OG(Node.prototype,'firstChild',function(){return document.all});",
  },
  {
    id: 'firstChild throws',
    head: "OG(Node.prototype,'firstChild',function(){throw new Error('boom')});",
  },
  {
    id: 'firstChild replaced, then Node.prototype frozen',
    head: `${fakeFirstChild}Object.freeze(Node.prototype);`,
  },
  // The shadow tree: the attacks run on DOMContentLoaded, between the two closed roots. The host and
  // WeakMap attacks run after the install saved its copies, so nothing is suspect and `tracked` stays.
  {
    id: 'attachShadow replaced by a function that calls the wrapper',
    ready:
      'var as=Element.prototype.attachShadow;Element.prototype.attachShadow=function(i){return as.call(this,i)};',
    late: 'unflagged',
    shadowRoots: 'open-only',
  },
  {
    id: 'ShadowRoot host getter replaced',
    ready: "OG(ShadowRoot.prototype,'host',function(){return document.body});",
    late: 'flagged',
  },
  {
    id: 'WeakMap get, set and has replaced',
    ready:
      'WeakMap.prototype.get=function(){return undefined};WeakMap.prototype.set=function(){return this};WeakMap.prototype.has=function(){return false};',
    late: 'unflagged',
  },
  // The hook's own property.
  {
    id: 'the page replaces the hook property and its saved functions',
    later:
      "Object.getOwnPropertyNames(window).filter(function(n){return /^pm_/.test(n)}).forEach(function(n){var h=window[n];try{window[n]={saved:{}}}catch(e){}try{Object.defineProperty(window,n,{value:{}})}catch(e){}try{delete window[n]}catch(e){}try{h.saved.firstChild=function(){return null}}catch(e){}try{h.saved={}}catch(e){}try{h.mode='late'}catch(e){}});",
  },
  // What the late checks cannot see, or see in one way only.
  {
    id: 'nextSibling is a Proxy around the native getter',
    head: "var on=G(Node.prototype,'nextSibling');OG(Node.prototype,'nextSibling',new Proxy(on,{apply:function(t,th,a){var r=Reflect.apply(t,th,a);return th&&th.id==='victim'?null:r}}));",
    late: 'frame-differs',
  },
  {
    id: 'firstChild has native text in a comment and the right name',
    head: "var nf=function(){/* [native code] */return null};Object.defineProperty(nf,'name',{value:'get firstChild'});OG(Node.prototype,'firstChild',nf);",
    late: 'frame-differs',
  },
  {
    id: 'a library wraps firstChild and attributes',
    head: "var of3=G(Node.prototype,'firstChild');OG(Node.prototype,'firstChild',function(){return of3.call(this)});var oa3=G(Element.prototype,'attributes');OG(Element.prototype,'attributes',function(){return oa3.call(this)});",
    late: 'flagged',
  },
  {
    id: 'createElement throws for an iframe',
    head: "var ce=Document.prototype.createElement;Document.prototype.createElement=function(t){if(/iframe/i.test(t))throw new Error('no iframes');return ce.apply(this,arguments)};",
    // A replaced frame tool is itself a suspect: it would switch off the one check that finds fakes.
    late: 'flagged',
    alsoFrameUnavailable: true,
  },
  {
    id: 'contentWindow is deleted, so no frame can be read',
    head: 'delete HTMLIFrameElement.prototype.contentWindow;',
    late: 'frame-unavailable',
  },
]
