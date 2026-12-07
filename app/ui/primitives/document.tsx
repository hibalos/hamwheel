import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

export interface DocumentOptions {
  lang: string;
  title: string;
  /** Compiled stylesheet inlined into `<style>`. Must be trusted, build-time CSS. */
  css: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inline scripts are fixed constants: no request or user data is ever interpolated into them.

/**
 * Runs before first paint: marks the document as script-enabled (so `[data-js-only]` controls appear)
 * and applies the persisted theme to avoid a light/dark flash.
 */
const THEME_INIT_SCRIPT = `(function(){var root=document.documentElement;root.setAttribute('data-js','true');try{var t=localStorage.getItem('ui-theme');if(t==='dark'||t==='light')root.setAttribute('data-theme',t);}catch(e){}})();`;

/**
 * Progressive enhancement for server-rendered (non-hydrated) markup:
 * - `select[data-auto-submit]` submits its form on change (via the prototype, so a control named
 *   `submit` cannot shadow `form.submit`);
 * - `[data-theme-toggle]` flips and persists `<html data-theme>`;
 * - `[data-password-toggle]` reveals/masks its `aria-controls` input without stealing focus, and every
 *   revealed input is masked again when its form submits;
 * - `[data-segmented-choice]` radio groups react to clicks and arrow keys, keeping `aria-checked`,
 *   `data-checked`/`data-unchecked`, roving `tabindex` and the hidden native radio in sync.
 */
const ENHANCEMENT_SCRIPT = `(function(){
var submitForm=HTMLFormElement.prototype.submit;
var SEG_ITEM='[data-segmented-choice="true"] [role="radio"]';
function closest(t,sel){return t&&t.closest?t.closest(sel):null;}
function enabled(b){return !b.disabled&&!b.hasAttribute('data-disabled');}
function segSelect(item){
var group=item.closest('[data-segmented-choice="true"]');var all=group.querySelectorAll('[role="radio"]');
for(var i=0;i<all.length;i++){var b=all[i];var on=b===item;
b.setAttribute('aria-checked',on?'true':'false');b.setAttribute('tabindex',on?'0':'-1');
b.setAttribute(on?'data-checked':'data-unchecked','');b.removeAttribute(on?'data-unchecked':'data-checked');
var radio=b.nextElementSibling;if(radio&&radio.getAttribute('data-slot')==='segmented-control-input'){radio.checked=on;}}
}
function segSync(group){
var all=group.querySelectorAll('[role="radio"]');var checked=null;
for(var i=0;i<all.length;i++){var r=all[i].nextElementSibling;if(r&&r.getAttribute('data-slot')==='segmented-control-input'&&r.checked){checked=all[i];break;}}
for(var j=0;j<all.length;j++){var b=all[j];var on=b===checked;
b.setAttribute('aria-checked',on?'true':'false');b.setAttribute('tabindex',on||(checked===null&&j===0)?'0':'-1');
b.setAttribute(on?'data-checked':'data-unchecked','');b.removeAttribute(on?'data-unchecked':'data-checked');}
}
function keepFocus(e){if(closest(e.target,'[data-password-toggle="true"]'))e.preventDefault();}
document.addEventListener('pointerdown',keepFocus);
document.addEventListener('mousedown',keepFocus);
document.addEventListener('change',function(e){var el=e.target;if(el&&el.matches&&el.matches('select[data-auto-submit="true"]')&&el.form)submitForm.call(el.form);});
document.addEventListener('click',function(e){
var t=e.target;
var themeBtn=closest(t,'[data-theme-toggle="true"]');
if(themeBtn){var root=document.documentElement;var cur=root.getAttribute('data-theme');var dark=cur?cur==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches;var next=dark?'light':'dark';root.setAttribute('data-theme',next);try{localStorage.setItem('ui-theme',next);}catch(err){}return;}
var pwBtn=closest(t,'[data-password-toggle="true"]');
if(pwBtn){var input=document.getElementById(pwBtn.getAttribute('aria-controls')||'');if(input&&input.tagName==='INPUT'){var show=input.type==='password';var focused=document.activeElement===input;var s=input.selectionStart,en=input.selectionEnd,dir=input.selectionDirection;input.type=show?'text':'password';pwBtn.setAttribute('aria-pressed',show?'true':'false');if(focused){try{input.setSelectionRange(s,en,dir||undefined);}catch(err){}}}return;}
var item=closest(t,SEG_ITEM);
if(item&&enabled(item))segSelect(item);
});
document.addEventListener('keydown',function(e){
var item=closest(e.target,SEG_ITEM);if(!item)return;
var step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key];if(!step)return;
var items=Array.prototype.filter.call(item.closest('[data-segmented-choice="true"]').querySelectorAll('[role="radio"]'),enabled);
var idx=items.indexOf(item);if(idx<0||items.length===0)return;
e.preventDefault();var next=items[(idx+step+items.length)%items.length];segSelect(next);next.focus();
});
document.addEventListener('submit',function(e){
var form=e.target;if(!form||!form.querySelectorAll)return;var toggles=form.querySelectorAll('[data-password-toggle="true"]');
for(var i=0;i<toggles.length;i++){var input=document.getElementById(toggles[i].getAttribute('aria-controls')||'');if(input&&input.tagName==='INPUT'&&input.type==='text')input.type='password';toggles[i].setAttribute('aria-pressed','false');}
});
document.addEventListener('reset',function(e){
var form=e.target;if(!form||!form.querySelectorAll)return;var groups=form.querySelectorAll('[data-segmented-choice="true"]');
if(!groups.length)return;
setTimeout(function(){for(var i=0;i<groups.length;i++)segSync(groups[i]);},0);
});
})();`;

const START_TAG = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'=<>/]+(?:="[^"]*")?)*)(\s*\/?)>/g;
const ATTRIBUTE = /(\s+)([^\s"'=<>/]+)(="[^"]*")?/g;

/**
 * Rewrites React's SSR attribute spellings to canonical HTML5 (`selected=""` -> `selected`,
 * `hrefLang=` -> `hreflang=`). Only attributes inside start tags are touched; React escapes `<`, `>`
 * and `"` in text and attribute values, so text content can never match.
 */
export function normalizeHtmlAttributes(html: string): string {
  return html.replace(START_TAG, (_tag, name: string, attrs: string, end: string) => {
    const normalized = attrs.replace(ATTRIBUTE, (attr: string, ws: string, attrName: string, value?: string) => {
      if (attrName === 'selected' && value === '=""') return `${ws}selected`;
      if (attrName === 'hrefLang') return `${ws}hreflang${value ?? ''}`;
      return attr;
    });
    return `<${name}${normalized}${end}>`;
  });
}

/** Renders a React tree into a complete HTML5 document with inlined CSS and enhancement scripts. */
export function renderDocumentHtml(element: React.ReactElement, options: DocumentOptions): string {
  const body = normalizeHtmlAttributes(renderToStaticMarkup(element));
  return `<!DOCTYPE html>
<html lang="${escapeHtml(options.lang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(options.title)}</title>
  <script>${THEME_INIT_SCRIPT}</script>
  <style>${options.css}</style>
</head>
<body class="min-h-screen bg-canvas text-ink antialiased">
${body}
<script>${ENHANCEMENT_SCRIPT}</script>
</body>
</html>`;
}
