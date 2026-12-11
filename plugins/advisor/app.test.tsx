// @vitest-environment jsdom
import {describe,it,expect} from "vitest";
import {fireEvent,cleanup,waitFor,act} from "@testing-library/react";
import {afterEach} from "vitest";
import {loadPluginApp,renderSlot} from "@get-bb/plugin-sdk/testing/app";
import {z} from "zod";
const app=await loadPluginApp(()=>import("./app"));
const toggle=app.composerCustomizations.find(x=>x.id==="advisor-switch")!.actions![0]!;
const slots:ReturnType<typeof renderSlot>[]=[];
afterEach(()=>{for(const slot of slots.splice(0))slot.unmount();cleanup();});
describe("Advisor explicit opt-in UI",()=>{
 it("reads disabled state without starting a review and enables only by explicit action",async()=>{
  const slot=renderSlot(toggle,{}, {composer:{scope:{kind:"thread",threadId:"advisor-ui-a"}},rpc:{
   threadToggle:()=>({enabled:false,override:null,globalEnabled:false}),
   setThreadToggle:input=>{const value=z.object({enabled:z.boolean()}).parse(input).enabled;return {enabled:value,override:value,globalEnabled:false};},
  }});
  slots.push(slot);
  const control=await slot.findByRole("switch",{name:"Advisor off"});expect(control.getAttribute("aria-checked")).toBe("false");
  expect(slot.rpcCalls.map(x=>x.method)).not.toContain("requestReview");
  fireEvent.click(control);await slot.findByRole("switch",{name:"Advisor on"});
  expect(slot.rpcCalls).toContainEqual({method:"setThreadToggle",input:{threadId:"advisor-ui-a",enabled:true}});
  expect(slot.rpcCalls.map(x=>x.method)).not.toContain("requestReview");
 });
 it("shows unknown/unavailable as retry and never as an enabled switch or approval",async()=>{
  const slot=renderSlot(toggle,{}, {composer:{scope:{kind:"thread",threadId:"advisor-ui-b"}},rpc:{threadToggle:()=>{throw Error("offline");}}});
  slots.push(slot);
  await slot.findByRole("button",{name:"Advisor switch unavailable, click to retry"});
  expect(slot.queryByRole("switch")).toBeNull();expect(slot.queryByText("The advisor reviewed this turn and found nothing actionable.")).toBeNull();
 });
 it("does not apply an old thread toggle response after scope changes",async()=>{
  let resolve!:(x:unknown)=>void;
  const slot=renderSlot(toggle,{}, {composer:{scope:{kind:"thread",threadId:"advisor-ui-old"}},rpc:{threadToggle:input=>z.object({threadId:z.string()}).parse(input).threadId==="advisor-ui-old"?new Promise(r=>{resolve=r;}):({enabled:false,override:null,globalEnabled:false})}});
  slots.push(slot);
  await waitFor(()=>expect(slot.rpcCalls.length).toBeGreaterThan(0));
  await slot.setComposerScope({kind:"thread",threadId:"advisor-ui-new"});
  await slot.findByRole("switch",{name:"Advisor off"});
  await act(async()=>resolve({enabled:true,override:true,globalEnabled:true}));
  expect(slot.getByRole("switch",{name:"Advisor off"}).getAttribute("aria-checked")).toBe("false");
 });
});
