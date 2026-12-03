import assert from 'node:assert/strict';

import {chromium} from 'playwright';
const origin=process.env.MARKETPILOT_TEST_ORIGIN;
const cookie=process.env.MARKETPILOT_TEST_COOKIE;
const event=process.env.MARKETPILOT_TEST_EVENT;
const reference=process.env.MARKETPILOT_TEST_PROVIDER_REF;
assert.ok(origin&&cookie&&event&&reference);
const client=await chromium.launch({channel:'chrome'});
try {
 const context=await client.newContext({baseURL:origin,viewport:{width:1440,height:1100}});
 const equal=cookie.indexOf('=');
 await context.addCookies([{name:cookie.slice(0,equal),value:cookie.slice(equal+1),url:origin}]);
 const page=await context.newPage();
 const errors=[];
 page.on('pageerror',error=>errors.push(String(error)));
 await page.goto('/');
 await page.getByRole('heading',{name:'Command Center',exact:true}).waitFor();
 await page.getByLabel('Business event',{exact:true}).selectOption(event);
 const timeline=page.locator('.operations-timeline');
 for(const label of ['Business event detected','Supervisor delegation','Inventory Agent task','Signed n8n callback verified','Workflow execution recorded'])await timeline.getByText(label,{exact:true}).waitFor();
 const task=timeline.getByRole('listitem').filter({hasText:'Inventory Agent task'});
 await task.getByText('completed',{exact:true}).waitFor();
 const execution=timeline.getByRole('listitem').filter({hasText:'Workflow execution recorded'});
 await execution.getByText('completed',{exact:true}).waitFor();
 await timeline.getByText('Provider execution '+reference,{exact:true}).waitFor();
 await timeline.getByText(/Policy Engine/).first().waitFor();
 if(process.env.MARKETPILOT_BROWSER_SCREENSHOT) await page.screenshot({path:process.env.MARKETPILOT_BROWSER_SCREENSHOT,fullPage:true});
 await page.getByRole('link',{name:'Inventory Pro',exact:true}).click();
 await page.getByRole('button',{name:'Reorder intelligence',exact:true}).click();
 await page.locator('summary').filter({hasText:'Related agent and workflow activity'}).first().click();
 await page.locator('.operations-timeline').getByText('Provider execution '+reference,{exact:true}).waitFor();
 assert.deepEqual(errors,[]);
 console.log('Chrome showed the same low-stock event, completed Inventory task, Policy Engine record and signed n8n callback in Command Center and Inventory Pro.');
} finally {await client.close();}
