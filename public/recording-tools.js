// Shared, side-effect-free recording edits and review rules. No device commands live here.
import { validateAdbArgs, adbTimeout } from './adb-tools.js';
import { canBeOptional } from './step-text.js';
import { blockEnd, blockProblems, CONDITIONAL, controlPatch, OPENS } from './logic-tools.js';
const copy = value => structuredClone(value);
const TYPES = new Set(['id','label','text','type','scoped','css','xpath']);
export function locatorExpression(parts,base='screen') {
  if(parts.by==='scoped'){
    let expression=`${base}.getByTestId(${JSON.stringify(parts.container)}).filter({ has: ${base}.getByText(${JSON.stringify(parts.anchorText)}, { exact: true }) })`;
    if(parts.inner)expression+='.'+locatorExpression(parts.inner,'').replace(/^\./,'');
    return expression;
  }
  if(['css','xpath'].includes(parts.by))return `web.locator(${JSON.stringify((parts.by==='xpath'?'xpath=':'')+parts.value)})`;
  const method={id:'getByTestId',label:'getByLabel',text:'getByText',type:'getByType'}[parts.by];
  const exact=['label','text'].includes(parts.by)?', { exact: true }':'';
  return `${base}.${method}(${JSON.stringify(parts.value)}${exact})`+(parts.index!==undefined?`.nth(${parts.index})`:'');
}
export function validateParts(parts) {
  if (!parts || !TYPES.has(parts.by)) throw Error('Choose a supported locator strategy.');
  if (parts.by === 'scoped') {
    if (!String(parts.container || '').trim() || !String(parts.anchorText || '').trim()) throw Error('A scoped locator needs a container ID and anchor text.');
    if (parts.inner && (!['id','label','text'].includes(parts.inner.by) || !String(parts.inner.value || '').trim())) throw Error('The inner locator must have an ID, label or text value.');
  } else if (!String(parts.value || '').trim()) throw Error('Locator value cannot be empty.');
  if (parts.index !== undefined && (!Number.isInteger(parts.index) || parts.index < 0)) throw Error('Locator index must be a nonnegative integer.');
  return copy(parts);
}
export function editStep(list, index, patch) {
  if (!list[index]) throw Error('This step no longer exists.');
  const next=[...list], step=next[index]=copy(list[index]);
  if (patch.title !== undefined) step.title=String(patch.title);
  if (patch.comment !== undefined) step.comment=String(patch.comment);
  if(patch.commandArgs!==undefined||patch.timeoutMs!==undefined){
    if(step.type!=='adb_command')throw Error('ADB arguments and timeout can only be edited on an ADB step.');
    const args=validateAdbArgs(patch.commandArgs??step.args?.commandArgs);
    let secretIndex=step.args?.secretIndex;
    if(step.secretEnv){const positions=args.flatMap((value,i)=>value==='<secret>'?[i]:[]);if(positions.length!==1)throw Error('Keep exactly one <secret> argument; the replay reads its value from the environment.');secretIndex=positions[0];}
    step.args={...step.args,commandArgs:args,timeoutMs:adbTimeout(patch.timeoutMs??step.args?.timeoutMs),...(step.secretEnv?{secretIndex}:{})};
  }
  if (patch.text !== undefined) {
    if (!['type','type_focused'].includes(step.type) || step.secretEnv) throw Error('Sensitive input uses its environment variable. Clear text cannot be stored here.');
    step.args={...step.args,text:String(patch.text)};
  }
  const control=controlPatch(step,patch);
  if(Object.keys(control).length)step.args={...step.args,...control};
  if (patch.expected !== undefined) {
    if (step.type !== 'assert' && !CONDITIONAL.has(step.type)) throw Error('Only assertion and condition steps have an expected value.');
    const expected=step.args?.assertion==='count'?Number(patch.expected):String(patch.expected);
    if (step.args?.assertion==='count' && (!Number.isInteger(expected) || expected<0)) throw Error('Expected count must be a nonnegative integer.');
    step.args={...step.args,expected};
  }
  if (patch.ms !== undefined) {
    const ms=Number(patch.ms); if(step.type!=='sleep'||!Number.isFinite(ms)||ms<0||ms>300000)throw Error('Wait must be between 0 and 300000 ms.');
    step.args={...step.args,ms};
  }
  if (patch.parts !== undefined) {
    const parts=validateParts(patch.parts);
    if (step.context!=='WEBVIEW'&&['css','xpath'].includes(parts.by)) throw Error('Native MobileWright locators use ID, label, text, type or scope.');
    step.target={...step.target,parts,expr:locatorExpression(parts),kind:parts.by==='id'?'testId':parts.index!==undefined?'nth':parts.by};
    if (step.visualTarget) { delete step.visualTarget; delete step.asset; delete step.visual; step.target.warnings = []; }
    if(list[index].target?.kind==='coordinate'){step.mode='name';step.pre=true;}
  }
  return next;
}
/** Copies a step below itself. An If / Repeat is copied with everything inside it. */
export function duplicateStep(list,index) {
  if(!list[index])throw Error('This step no longer exists.');
  const end=OPENS.has(list[index].type)?blockEnd(list,index):index, last=end<0?index:end;
  const added=copy(list.slice(index,last+1));
  for(const step of added){step.id=crypto.randomUUID();delete step.at;}
  const next=[...list];next.splice(last+1,0,...added);return next;
}
export function hitCandidates(nodes,x,y) {
  return nodes.filter(n=>n.visible!==false&&n.rect.w>0&&n.rect.h>0&&x>=n.rect.x&&x<n.rect.x+n.rect.w&&y>=n.rect.y&&y<n.rect.y+n.rect.h)
    .sort((a,b)=>a.rect.w*a.rect.h-b.rect.w*b.rect.h||b.depth-a.depth||b.id-a.id);
}
export function ambiguousHit(nodes,candidates) {
  const selected=candidates[0];if(!selected)return false;
  const ancestor=(a,b)=>{let n=b;const seen=new Set();while(n&&n.parentId!==null&&!seen.has(n.parentId)){seen.add(n.parentId);if(n.parentId===a.id)return true;n=nodes.find(x=>x.id===n.parentId);}return false;};
  return candidates.slice(1).some(n=>!ancestor(n,selected)&&!ancestor(selected,n)&&(n.text||n.label||/EditText|TextField|Button/i.test(n.type)));
}
/** Buttons that answer a cookie banner, an offer or a tip. "Close" and "Allow" alone are left out: they are often part of the test. */
const POPUP = /^(?:(?:accept|allow|reject|decline|deny)(?: all)?(?: the)? cookies|(?:accept|allow|reject|decline) all|(?:accept|allow|use) (?:only )?(?:necessary|essential)(?: cookies)?(?: only)?|got it|no,? thanks|no,? thank you|not now|maybe later|remind me later|ask me later|skip for now|dismiss|while using the app|only this time|don['’]t allow)[.!]?$/i;
/** Android's own permission question. Its buttons have fixed IDs in every language. */
const PERMISSION = /(?:^|:id\/)permission_(?:allow|deny)\w*button$/;
const CHECKS = new Set(['assert','wait_visible','wait_hidden','wait_enabled','check_activity','if','else_if','repeat_while']);
const TOUCHES = new Set(['tap','longpress','doubletap','type','type_focused','swipe','press']);
export function reviewRecording(steps) {
  const issues=[];
  const checks=s=>CHECKS.has(s.type)||s.post?.length>0||(s.sugg||[]).some(x=>x.on);
  // one or two steps are a recording that has just begun
  if(steps.filter(s=>TOUCHES.has(s.type)).length>2&&!steps.some(checks))issues.push({step:steps.length,code:'NO_CHECKS',message:'This test has no checks yet. It goes through the app, but does not notice a wrong result. Tick a suggested check, or add a check on what should be there.'});
  const fake=steps.findLastIndex(s=>s.type==='network');
  if(fake>=0&&!steps.slice(fake+1).some(checks))issues.push({step:fake+1,code:'FAKE_NOT_CHECKED',message:'The test fakes a server answer here, but does not check what the app shows after it. Add a check, for example that the error message is visible.'});
  steps.forEach((s,i)=>{
    const parts=s.target?.parts;
    if(canBeOptional(s)&&!s.optional&&(POPUP.test(String(s.title||'').trim())||parts?.by==='id'&&PERMISSION.test(parts.value)))issues.push({step:i+1,code:'POPUP',fix:'optional',message:'This looks like a popup that may not appear every time. Then the test would fail here.'});
    if(s.type==='type_focused')issues.push({step:i+1,code:'FOCUSED_INPUT',message:'Quick type appends to the focused input. Verify focus and add a result assertion; OTP values must be fresh for each run.'});
    if(s.type==='adb_command')issues.push({step:i+1,code:'ADB_COMMAND',message:'This step runs the recorded ADB arguments on the selected device. Add an assertion for the intended result.'});
    const coordinate=s.target?.kind==='coordinate'||s.mode==='coord';
    if(coordinate){
      const before=steps[i-1], after=steps[i+1];
      if(!s.visualTarget&&(!before||!['assert','wait_visible'].includes(before.type)))issues.push({step:i+1,code:'COORDINATE_PRECHECK',message:'Add a relevant assertion before this coordinate action.'});
      if(!(s.post?.length||(s.sugg||[]).some(x=>x.on)||after?.type==='assert'||after?.type==='wait_visible')){
        issues.push({step:i+1,code:s.visualTarget?'VISUAL_RESULT':'COORDINATE_RESULT',message:`Add a destination or result assertion after this ${s.visualTarget?'visual tap':'coordinate action'}.`});
      }
    }
    if(s.target?.parts?.index!==undefined)issues.push({step:i+1,code:'POSITIONAL_LOCATOR',message:'This locator depends on row/field order. Prefer a product-specific scope when possible.'});
    if(s.mode==='both')issues.push({step:i+1,code:'COORDINATE_FALLBACK',message:'The coordinate fallback is used only when the locator is absent. A failed delivered tap is never repeated.'});
    if(s.type==='launch_app'&&i===0)issues.push({step:1,code:'EXPLICIT_LAUNCH',message:'The generator uses this launch step without adding a duplicate startup launch.'});
    if(['repeat','repeat_while'].includes(s.type)&&steps[i+1]?.type==='end')issues.push({step:i+1,code:'EMPTY_LOOP',message:s.type==='repeat_while'?'This loop has no steps inside, so its condition can never change.':'This Repeat has no steps inside.'});
  });
  issues.push(...blockProblems(steps));
  return issues.sort((a,b)=>a.step-b.step);
}
export function safeDraft(data) {
  const draft=copy(data);
  for(const s of draft.steps||[])if(s.secretEnv){
    s.args={...s.args};delete s.args.text;
    if (s.scenarioKey && Array.isArray(draft.scenarios)) {
      for (const row of draft.scenarios) {
        if (!row?.values || !Object.hasOwn(row.values, s.scenarioKey)) continue;
        const value = row.values[s.scenarioKey];
        row.values[s.scenarioKey] = {env: typeof value?.env === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value.env) ? value.env : s.secretEnv};
      }
    }
    if(s.type==='adb_command'&&Array.isArray(s.args.commandArgs)){
      const index=s.args.secretIndex, valid=Number.isInteger(index)&&index>=0&&index<s.args.commandArgs.length;
      s.args.commandArgs=s.args.commandArgs.map((value,i)=>!valid||i===index?'<secret>':value);
    }
    if(s.target?.evidence)s.target.evidence.text='';
  }
  return draft;
}
